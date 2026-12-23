'use strict';

// Run the native runtime with --app=test/cross-origin-image-smoke.js.
// Only loopback servers; no external DNS, proxy, or certificate dependencies.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, protocol } = require('electron');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-image-origin-'));
app.setPath('userData', profile);
const scheme = 'image-smoke';
protocol.registerSchemesAsPrivileged([{ scheme, privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true,
} }]);
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const servers = [];
const requests = [];
let window, finished = false;
const deadline = setTimeout(() => finish(new Error('Image smoke timed out')), 30000);
app.on('window-all-closed', () => {});
function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  if (window && !window.isDestroyed()) window.destroy();
  for (const server of servers) server.close();
  fs.rmSync(profile, { recursive: true, force: true });
  if (error) console.error(error.stack || error, requests);
  else console.log('PASS: image embedding, canvas taint, CORS, CORP, redirects and private-network preflights');
  app.exit(error ? 1 : 0);
}

async function listen(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

function image(url, cors) {
  return new Promise(resolve => {
    const img = new Image();
    if (cors) img.crossOrigin = cors;
    img.onerror = () => resolve('blocked');
    img.onload = () => {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(img, 0, 0);
      let pixels;
      try { pixels = Array.from(ctx.getImageData(0, 0, 1, 1).data); }
      catch (error) { pixels = error.name; }
      resolve([img.naturalWidth, img.naturalHeight, pixels]);
    };
    img.src = url;
  });
}

app.whenReady().then(async () => {
  const local = await listen((req, res) => {
    if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><body>');
    if (req.url === '/out') return res.writeHead(302, { Location: other + '/back' }).end();
    if (req.url === '/same') res.setHeader('Set-Cookie', 'originSmoke=1; Path=/');
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(pixel);
  });
  const other = await listen((req, res) => {
    requests.push([req.method, req.url, req.headers['access-control-request-private-network'], req.headers.cookie]);
    if (req.url.startsWith('/private-')) {
      res.setHeader('Access-Control-Allow-Origin', 'null');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET');
      if (req.url !== '/private-deny') res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.url === '/back') return res.writeHead(302, { Location: local + '/returned' }).end();
    if (req.url === '/private-redirect') return res.writeHead(302, { Location: '/private-deny' }).end();
    if (req.url === '/allowed') res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/restricted') res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.url === '/binary') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(pixel);
    res.writeHead(200, { 'Content-Type': 'image/png' }).end(pixel);
  });
  protocol.handle(scheme, () => new Response('<!doctype html><body>', { headers: { 'Content-Type': 'text/html' } }));
  window = new BrowserWindow({ show: false, webPreferences: {
    webSecurity: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  const execute = (fn, ...args) => window.webContents.executeJavaScript(
    `(${fn.toString()})(...${JSON.stringify(args)})`);
  const opaque = [1, 1, 'SecurityError'];
  const readable = [1, 1, [255, 0, 0, 255]];
  await window.loadURL(`${scheme}://app/`);
  assert.deepEqual(await execute(image, other + '/plain'), opaque, 'embed without granting canvas access');
  assert.deepEqual(requests.map(r => r.slice(0, 2)), [['GET', '/plain']]);
  assert.deepEqual(await execute(image, other + '/binary'), opaque, 'image bytes with generic content type');
  assert.equal(await execute(image, other + '/restricted'), 'blocked', 'CORP');
  assert.equal(await execute(image, other + '/plain', 'anonymous'), 'blocked', 'explicit CORS');
  assert.deepEqual(await execute(image, other + '/allowed', 'anonymous'), readable);
  assert.deepEqual(await execute(image, other + '/allowed'), opaque, 'no-cors is not a readable CORS load');
  for (const mode of ['cors', 'no-cors']) {
    const readableBody = await execute(async (url, mode) => {
      try { return (await (await fetch(url, { mode })).arrayBuffer()).byteLength; }
      catch { return 0; }
    }, other + '/plain', mode);
    assert.equal(readableBody, 0, mode);
  }
  await window.loadURL(local + '/');
  assert.deepEqual(await execute(image, '/same'), readable);
  assert.deepEqual(await execute(image, '/out'), opaque, 'cross-origin hop taints a same-origin final URL');

  // An opaque document has no local-app grant. Only the first hop opts into PNA.
  await window.loadURL('data:text/html,<title>untrusted initiator</title>');
  requests.length = 0;
  assert.deepEqual(await execute(image, other + '/private-allow'), opaque);
  assert.equal(await execute(image, other + '/private-redirect'), 'blocked');
  assert.deepEqual(requests.map(r => r.slice(0, 2)), [
    ['OPTIONS', '/private-allow'], ['GET', '/private-allow'],
    ['OPTIONS', '/private-redirect'], ['GET', '/private-redirect'], ['OPTIONS', '/private-deny'],
  ]);
  assert.equal(requests[1][3], 'originSmoke=1', 'only the authorized GET sends credentials');
  for (const [method, , privateNetwork, cookie] of requests) {
    if (method !== 'OPTIONS') continue;
    assert.equal(privateNetwork, 'true');
    assert.equal(cookie, undefined);
  }
}).then(() => finish(), finish);
