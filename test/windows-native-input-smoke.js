'use strict';
// Run with out/windows-x64/runtime-dist/electron.exe on an interactive Windows desktop.
// All edits and drops use SendInput / real OLE CF_HDROP, not synthetic DOM events.
const assert = require('node:assert/strict');
const { startNativeInput } = require('./windows-native-input-driver');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, clipboard } = require('electron');
const { spawnSync } = require('node:child_process');
function privateBytes(pid) {
  const sample = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `[int64](Get-Process -Id ${pid} -ErrorAction Stop).PrivateMemorySize64`],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(sample.status, 0, sample.stderr);
  const bytes = Number(sample.stdout.trim());
  assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
  return bytes;
}
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-windows-native-input-'));
const title = `mini-windows-native-input-${process.pid}`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let window, driver, server, finished = false;
const request = (...args) => driver.request(...args);
const deadline = setTimeout(() => finish(new Error('Windows native input smoke timed out')), 120000);
app.on('window-all-closed', () => {});

async function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  if (error && window && !window.isDestroyed()) {
    try {
      console.error('NATIVE_FAILURE_STATE ' + await evaluate(`JSON.stringify({
        active:document.activeElement&&document.activeElement.id,focused:document.hasFocus(),
        text:document.getElementById('plain')&&document.getElementById('plain').value,
        keys:window.keys,edits:window.edits,drag:window.dragState})`));
      console.error('NATIVE_FAILURE_GEOMETRY ' + JSON.stringify(await request('geometry')));
      if (process.env.MINI_NATIVE_INPUT_ARTIFACTS) {
        fs.mkdirSync(process.env.MINI_NATIVE_INPUT_ARTIFACTS, { recursive: true });
        await request('capture', { path: path.join(process.env.MINI_NATIVE_INPUT_ARTIFACTS, 'native-input-failure.png') });
      }
    } catch (diagnosticError) { console.error('Native failure diagnostics: ' + diagnosticError); }
  }
  if (driver) {
    try { await driver.close(); }
    catch (restoreError) { error = error || restoreError; }
  }
  if (window && !window.isDestroyed()) window.destroy();
  if (server) server.close();
  try { fs.rmSync(temporary, { recursive: true, force: true }); }
  catch (cleanupError) { error = error || cleanupError; }
  if (error) console.error(error.stack || error);
  else console.log('PASS: Windows native Unicode/rich/empty clipboard, PNG/DIB paste, keyboard policy, double-click, OLE Files and rejection boundaries');
  app.exit(error ? 1 : 0);
}
async function evaluate(source) {
  return window.webContents.executeJavaScript(source);
}
async function eventually(read, predicate, label) {
  const until = Date.now() + 5000;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await pause(30);
  } while (Date.now() < until);
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
const value = source => evaluate(`JSON.stringify(${source})`).then(JSON.parse);
const key = (...keys) => request('key', { keys });
const setText = text => request('clipboardWrite', { formats: [
  { name: 'UnicodeText', data: Buffer.from(text + '\0', 'utf16le').toString('base64') },
] });
const setFiles = files => {
  const paths = Buffer.from(files.join('\0') + '\0\0', 'utf16le');
  const drop = Buffer.alloc(20 + paths.length);
  drop.writeUInt32LE(20, 0); drop.writeUInt32LE(1, 16); paths.copy(drop, 20);
  return request('clipboardWrite', { formats: [{ name: 'CF_HDROP', data: drop.toString('base64') }] });
};
async function select(id) {
  await evaluate(`(() => { const element = document.getElementById(${JSON.stringify(id)}); element.focus();
    if ('select' in element) element.select();
    else { const range = document.createRange(); range.selectNodeContents(element);
      getSelection().removeAllRanges(); getSelection().addRange(range); } return true; })()`);
}
async function point(id) {
  const geometry = await request('geometry');
  const rect = await value(`(() => { const rect = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, dpr: devicePixelRatio }; })()`);
  return { x: Math.round(geometry.clientX + rect.x * rect.dpr), y: Math.round(geometry.clientY + rect.y * rect.dpr), cssX: rect.x, cssY: rect.y };
}
async function resetDrag(accept = true, hold = false) {
  await evaluate(`acceptNativeDrags=${accept}; holdFiles=${hold}; dragState={events:[],result:null}; true`);
}
async function drag(files, options = {}) {
  const location = await point('drop-target');
  const result = await request('drag', { files, x: location.x, y: location.y, ...options });
  return { ...result, location };
}
async function rejected(files, label, options = {}) {
  await resetDrag();
  const result = await drag(files, options);
  assert.equal(result.effect, 'None', label);
  await pause(120);
  assert.equal(await evaluate('dragState.result'), null, label);
}

app.whenReady().then(async () => {
  assert.equal(process.platform, 'win32');
  driver = await startNativeInput(temporary, title);
  await request('clipboardSave');
  const images = await request('images');
  const png = Buffer.from(images.png, 'base64');
  const dib = Buffer.from(images.dib, 'base64');
  assert.equal(dib.readUInt32LE(0), 40); assert.equal(dib.readUInt16LE(14), 32);
  const dibV5 = Buffer.alloc(124 + dib.length - 40);
  dib.copy(dibV5, 0, 0, 40); dib.copy(dibV5, 124, 40);
  dibV5.writeUInt32LE(124, 0); dibV5.writeUInt32LE(3, 16);
  for (const [offset, mask] of [[40, 0x00ff0000], [44, 0x0000ff00], [48, 0x000000ff], [52, 0xff000000], [56, 0x73524742]]) dibV5.writeUInt32LE(mask, offset);
  const textPath = path.join(temporary, '文本 café.txt');
  const imagePath = path.join(temporary, '图片 café 😀.png');
  const folderPath = path.join(temporary, 'native-folder');
  const textBytes = Buffer.from('native file café 中文 😀\n', 'utf8');
  fs.writeFileSync(textPath, textBytes); fs.writeFileSync(imagePath, png); fs.mkdirSync(folderPath);
  fs.writeFileSync(path.join(folderPath, 'nested.txt'), 'ordinary file behind a junction');
  const preload = path.join(temporary, 'preload.js');
  fs.writeFileSync(preload, `const { contextBridge, webUtils }=require('electron');
    contextBridge.exposeInMainWorld('nativeFileDrag',{getPath:file=>webUtils.getPathForFile(file)});`);
  window = new BrowserWindow({ x: 180, y: 70, width: 900, height: 650, title,
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const actions = { zoom: 0, disabled: 0, unregistered: 0, accelerator: null };
  const applicationMenu = Menu.buildFromTemplate([
    { label: 'Edit', submenu: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map(role => ({ role })) },
    { label: 'Probe', submenu: [
      { label: 'Zoom', accelerator: 'Ctrl+=', click: (item, focused, event) => {
        assert.equal(focused, window); actions.zoom++; actions.accelerator = event.triggeredByAccelerator;
        window.webContents.setZoomLevel(window.webContents.getZoomLevel() + 0.5);
      } },
      { role: 'resetZoom' },
      { label: 'Disabled', accelerator: 'Ctrl+J', enabled: false, click: () => actions.disabled++ },
      { label: 'Unregistered', accelerator: 'Ctrl+K', registerAccelerator: false, click: () => actions.unregistered++ },
    ] },
  ]);
  Menu.setApplicationMenu(applicationMenu);
  const fixtureHTML = `<!doctype html><meta charset="utf-8"><title>${title}</title>
    <style>body{background:#fff;font:16px sans-serif;margin:20px}textarea{width:340px;height:75px;display:block;margin:8px}
    #rich,#target{width:340px;min-height:35px;border:1px solid;margin:8px}#drop-target{position:absolute;left:430px;top:210px;width:300px;height:230px;background:#ddd}
    #click-target{position:absolute;left:440px;top:90px;width:280px;height:60px;background:#dde}</style>
    <textarea id="plain">café 中文 😀 clipboard</textarea><div id="rich" contenteditable><b>rich café 中文 😀</b></div>
    <div id="target" contenteditable></div><div id="empty" contenteditable>empty copy</div><textarea id="paste-target">old value</textarea>
    <div id="click-target">Native delayed double-click</div><div id="drop-target">Real native file/folder drop target</div>
    <script>window.keys=[];window.pastes=[];window.clicks=[];window.acceptNativeDrags=true;window.holdFiles=false;
    window.dragState={events:[],result:null};window.savedFiles=[];
    window.edits=[];for(const type of ['beforeinput','input','compositionstart','compositionupdate','compositionend'])
      addEventListener(type,event=>edits.push({type,data:event.data,inputType:event.inputType,target:event.target.id}));
    for(const type of ['keydown','keyup'])addEventListener(type,event=>keys.push({type,key:event.key,code:event.code,ctrl:event.ctrlKey,shift:event.shiftKey,alt:event.altKey,repeat:event.repeat,location:event.location}));
    document.getElementById('empty').addEventListener('copy',event=>{event.clipboardData.setData('text/plain','');event.preventDefault()});
    document.getElementById('click-target').addEventListener('click',event=>clicks.push(event.detail));
    addEventListener('paste',async event=>{const types=Array.from(event.clipboardData.types),text=event.clipboardData.getData('text/plain');
      const nativeFiles=Array.from(event.clipboardData.files);if(nativeFiles.length)event.preventDefault();window.savedPasteFiles=nativeFiles;
      const scriptPaste=!!window.scriptPasteDepth;
      const files=await Promise.all(nativeFiles.map(async file=>{const bytes=new Uint8Array(await file.arrayBuffer());
        return {name:file.name,type:file.type,size:file.size,path:nativeFileDrag.getPath(file),header:Array.from(bytes.slice(0,24))}}));
      pastes.push({types,text,files,scriptPaste,forgedPath:nativeFileDrag.getPath(new File(['forged'],'文本 café.txt'))})});
    for(const type of ['dragenter','dragover','dragleave'])addEventListener(type,event=>{dragState.events.push(type);
      if(type!=='dragleave'&&acceptNativeDrags&&event.target.id==='drop-target')event.preventDefault()});
    addEventListener('drop',async event=>{dragState.events.push('drop');if(acceptNativeDrags&&event.target.id==='drop-target')event.preventDefault();
      const files=Array.from(event.dataTransfer.files),types=Array.from(event.dataTransfer.types);savedFiles=files;
      const entries=Array.from(event.dataTransfer.items).map(item=>{const entry=item.webkitGetAsEntry();return entry&&{name:entry.name,isFile:entry.isFile,isDirectory:entry.isDirectory}});
      try{const described=await Promise.all(files.map(async file=>({name:file.name,type:file.type,size:file.size,path:nativeFileDrag.getPath(file),bytes:holdFiles?null:Array.from(new Uint8Array(await file.arrayBuffer()))})));
      dragState.result={target:event.target.id,x:event.clientX,y:event.clientY,types,files:described,entries,
        forgedPath:nativeFileDrag.getPath(new File(['forged'],'native-pixel.png',{type:'image/png'}))}}catch(error){dragState.result={error:String(error)}}});
    </script>`;
  server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(request.url === '/child.html'
      ? '<!doctype html><textarea id="editor"></textarea><script>addEventListener("paste",event=>{event.preventDefault();parent.childPastes.push(event.clipboardData.files.length)})</script>'
      : fixtureHTML);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await window.loadURL(`http://127.0.0.1:${server.address().port}/`);
  window.show(); window.focus();
  await eventually(() => window.isFocused(), value => value, 'fixture focus');
  const plainText = 'café 中文 😀 clipboard';
  await evaluate('plain.focus();plain.setSelectionRange(3,3);true'); await key(17, 65);
  await eventually(() => evaluate('plain.selectionEnd-plain.selectionStart'), count => count === plainText.length, 'Ctrl+A selection');
  await setText('stale copy sentinel'); await key(17, 67);
  await eventually(() => request('clipboardRead'), data => data.text === plainText, 'Ctrl+C native Unicode clipboard');
  await setText('stale cut sentinel'); await key(17, 88);
  await eventually(() => request('clipboardRead'), data => data.text === plainText, 'Ctrl+X must replace native clipboard');
  await eventually(() => evaluate('plain.value'), text => text === '', 'Ctrl+X deletion');
  await key(17, 90);
  await eventually(() => evaluate('plain.value'), text => text === plainText, 'Ctrl+Z');
  await key(17, 89);
  await eventually(() => evaluate('plain.value'), text => text === '', 'Ctrl+Y');
  await key(17, 86);
  await eventually(() => evaluate('plain.value'), text => text === plainText, 'Ctrl+V round trip');
  console.log('PASS: real Ctrl+A/C/X/Z/Y/V Unicode round trip');

  await select('rich'); await key(17, 67);
  const richClipboard = await eventually(() => request('clipboardRead'), data => data.text === 'rich café 中文 😀' && data.formats.includes(data.html), 'atomic rich copy');
  assert.ok(clipboard.readHTML().includes('rich café 中文 😀'));
  await select('target'); await key(17, 86);
  await eventually(() => evaluate('target.textContent'), text => text === richClipboard.text, 'rich paste');
  assert.equal(await evaluate('!!target.querySelector("b,span[style*=font-weight]")'), true);
  await select('plain'); await key(17, 88);
  const textOnly = await eventually(() => request('clipboardRead'), data => data.text === plainText, 'independent text-only commit');
  assert.equal(textOnly.formats.includes(textOnly.html), false, 'old HTML must not survive a text-only commit');
  await select('empty'); await key(17, 67);
  const empty = await eventually(() => request('clipboardRead'), data => data.text === '', 'empty text copy');
  assert.ok(empty.formats.includes(13)); assert.equal(empty.formats.includes(empty.html), false);
  await select('paste-target'); await setText('external λ 原生粘贴 😀\r\nnext'); await key(17, 86);
  await eventually(() => evaluate('document.getElementById("paste-target").value'), text => text === 'external λ 原生粘贴 😀\nnext', 'external native text paste');
  console.log('PASS: atomic rich copy, independent/empty commits and external text paste');
  for (const [name, formats] of [
    ['PNG', [{ name: 'PNG', data: images.png }]],
    ['DIB', [{ name: 'DIB', data: images.dib }]],
    ['DIBV5', [{ name: 'DIBV5', data: dibV5.toString('base64') }]],
    ['invalid PNG with valid DIB', [{ name: 'PNG', data: Buffer.from('invalid PNG').toString('base64') }, { name: 'DIB', data: images.dib }]],
  ]) {
    await select('target'); await evaluate('pastes=[];true');
    await request('clipboardWrite', { formats }); await key(17, 86);
    const pasted = await eventually(() => value('pastes'), pastes => pastes.length === 1, `${name} paste event`);
    assert.ok(pasted[0].types.includes('Files'));
    assert.equal(pasted[0].files.length, 1, `${name}: actual image File`);
    assert.equal(pasted[0].files[0].type, 'image/png');
    assert.deepEqual(pasted[0].files[0].header.slice(0, 8), [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.deepEqual(pasted[0].files[0].header.slice(16, 24), [0, 0, 0, 16, 0, 0, 0, 16]);
    console.log(`PASS: native ${name} image paste`);
  }
  const oversizedPng = Buffer.from(png);
  oversizedPng.writeUInt32BE(10000, 16); oversizedPng.writeUInt32BE(10000, 20);
  let crc = 0xffffffff;
  for (const byte of oversizedPng.subarray(12, 29)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; ++bit) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  oversizedPng.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 29);
  const oversizedDib = Buffer.from(dib);
  oversizedDib.writeInt32LE(10000, 4); oversizedDib.writeInt32LE(10000, 8);
  for (const [label, name, bytes] of [
    ['malformed PNG', 'PNG', Buffer.from('malformed PNG')],
    ['oversized PNG', 'PNG', oversizedPng],
    ['oversized DIB', 'DIB', oversizedDib],
  ]) {
    await select('target'); await evaluate('pastes=[];true');
    await request('clipboardWrite', { formats: [{ name, data: bytes.toString('base64') }] });
    await key(17, 86);
    const rejected = await eventually(() => value('pastes'), pastes => pastes.length === 1, `${label} paste`);
    assert.deepEqual(rejected[0].files, [], label);
    console.log(`PASS: ${label} rejection`);
  }
  console.log('PASS: native PNG/DIB/DIBV5 images, DIB fallback and malformed/oversized rejection');

  for (const files of [[textPath], [imagePath], [imagePath, textPath]]) {
    await select('paste-target'); await evaluate('pastes=[];true');
    await setFiles(files); await key(17, 86);
    const pasted = await eventually(() => value('pastes'), pastes => pastes.length === 1, 'native file-list paste');
    assert.ok(pasted[0].types.includes('Files'));
    assert.deepEqual(pasted[0].files.map(file => file.name), files.map(file => path.basename(file)));
    assert.deepEqual(pasted[0].files.map(file => file.path), files.map(file => fs.realpathSync(file)));
    assert.deepEqual(pasted[0].files.map(file => file.size), files.map(file => fs.statSync(file).size));
    assert.deepEqual(pasted[0].files.map(file => file.header), files.map(file => Array.from(fs.readFileSync(file).subarray(0,24))));
    assert.equal(pasted[0].forgedPath, '', 'script-created File has no filesystem authority');
    assert.equal(pasted[0].files[0].type, files[0] === imagePath ? 'image/png' : 'text/plain');
  }
  await select('paste-target'); await evaluate('pastes=[];true');
  await setFiles([textPath]); await key(16, 45);
  assert.equal((await eventually(() => value('pastes'), rows => rows.length === 1, 'Shift+Insert native file paste'))[0].files[0].name, path.basename(textPath));
  await select('paste-target'); await evaluate('pastes=[];true');
  await setText(textPath); await key(17, 86);
  const pathText = await eventually(() => value('pastes'), rows => rows.length === 1, 'text path remains text');
  assert.deepEqual(pathText[0].files, [], 'plain clipboard paths do not authorize files');
  assert.equal(await evaluate('document.getElementById("paste-target").value'), textPath);
  await setFiles([textPath]); await evaluate('pastes=[];document.execCommand("paste");true');
  await pause(100);
  assert.ok((await value('pastes')).every(paste => paste.files.length === 0), 'script paste has no native file-list grant');
  console.log('PASS: native CF_HDROP single/mixed PNG+TXT, UTF-16 names, Shift+Insert, text/forged/script authority boundaries');

  // Exercise actual key cancellation, not the menu accelerator which
  // intentionally bypasses DOM keydown dispatch. isTrusted is not a source
  // discriminator: execCommand also creates a user-agent ClipboardEvent.
  Menu.setApplicationMenu(null);
  await select('paste-target'); await setFiles([textPath]);
  await evaluate(`pastes=[];window.canceledPasteKeys=0;window.scriptPasteDepth=false;window.cancelPasteKey=event=>{
    if(event.ctrlKey&&event.code==='KeyV'){canceledPasteKeys++;event.preventDefault();scriptPasteDepth=true;
      try{document.execCommand('paste')}finally{scriptPasteDepth=false}}};
    addEventListener('keydown',cancelPasteKey,true);true`);
  await key(17,86);
  await eventually(() => evaluate('canceledPasteKeys'), count => count === 1, 'native canceled Ctrl+V');
  await evaluate(`removeEventListener('keydown',cancelPasteKey,true);scriptPasteDepth=true;
    try{document.execCommand('paste')}finally{scriptPasteDepth=false};true`);
  await pause(100);
  const canceled = await value('pastes');
  assert.ok(canceled.length > 0, 'DOM paste was exercised with a real native grant pending');
  assert.ok(canceled.every(paste => paste.scriptPaste && paste.files.length === 0), 'canceled shortcut cannot lend its grant to script paste');

  await evaluate(`pastes=[];window.nestedPaste=event=>{if(!scriptPasteDepth){event.preventDefault();scriptPasteDepth=true;
    try{document.execCommand('paste')}finally{scriptPasteDepth=false}}};addEventListener('paste',nestedPaste);true`);
  await key(17,86);
  const nested = await eventually(() => value('pastes'), rows => rows.some(row=>!row.scriptPaste)&&rows.some(row=>row.scriptPaste), 'nested DOM paste inside native paste');
  assert.equal(nested.find(row=>!row.scriptPaste).files.length,1);
  assert.ok(nested.filter(row=>row.scriptPaste).every(row=>row.files.length===0), 'DOM paste cannot reuse native snapshot');
  await evaluate(`removeEventListener('paste',nestedPaste);true`);

  await evaluate(`window.childPastes=[];window.child=document.createElement('iframe');
    child.src='/child.html';
    document.body.appendChild(child);true`);
  await eventually(() => evaluate('!!(child.contentDocument && child.contentDocument.getElementById("editor"))'), ready=>ready, 'owned child frame');
  await evaluate('child.contentDocument.getElementById("editor").focus();true');
  await key(17,86);
  const childPastes = await eventually(() => value('childPastes'), rows=>rows.length===1, 'native paste with child-frame focus');
  assert.equal(childPastes[0],0,'main-only file permission cannot be lent to the child');
  await select('paste-target'); await evaluate('pastes=[];document.execCommand("paste");true');
  await pause(100);
  assert.ok((await value('pastes')).every(row=>row.files.length===0), 'child-focused input leaves no main-frame file grant');
  await evaluate('child.remove();true'); Menu.setApplicationMenu(applicationMenu);

  await select('paste-target'); await evaluate('pastes=[];true');
  await setFiles([textPath]); await key(17,86);
  await eventually(() => value('pastes'),rows=>rows.length===1,'post-revocation positive paste');
  assert.equal(await evaluate('nativeFileDrag.getPath(savedPasteFiles[0])'),fs.realpathSync(textPath),'File-owned path survives paste scope');
  assert.deepEqual(JSON.parse(await evaluate('(async()=>JSON.stringify(Array.from(new Uint8Array(await savedPasteFiles[0].arrayBuffer()))))()')),
    Array.from(textBytes),'File-owned Blob survives paste scope');

  const memoryFile=path.join(temporary,'clipboard-lifetime.bin');
  fs.writeFileSync(memoryFile,Buffer.alloc(8*1024*1024,37));
  const memorySamples=[];
  for(let index=0;index<48;index++){
    await select('paste-target');await evaluate('pastes=[];savedPasteFiles=[];true');
    await setFiles([memoryFile]);await key(17,86);
    const rows=await eventually(()=>value('pastes'),rows=>rows.length===1,'repeated native Blob materialization');
    assert.equal(rows[0].files[0].size,8*1024*1024);
    await evaluate('pastes=[];savedPasteFiles=[];true');
    if(index===15||index===47){
      // Real allocation pressure lets V8/Oilpan finalize unreachable Files;
      // no testing-only GC flag or synthetic Files is involved.
      await evaluate('(()=>{const pressure=[];for(let i=0;i<8;i++)pressure.push(new Array(1024*1024).fill(i));return pressure.reduce((total,array)=>total+array.length,0)})()');
      await pause(300);memorySamples.push(privateBytes(window.webContents.getProcessId()));
    }
  }
  assert.ok(memorySamples[1]-memorySamples[0]<128*1024*1024,
    'ignored attachments must not permanently retain another 32x8 MiB of native blobs: '+JSON.stringify(memorySamples));
  console.log('PASS: canceled/native/DOM snapshot authority, child-frame focus, File lifetime and bounded native private bytes '+JSON.stringify(memorySamples));

  await select('plain'); await evaluate('keys=[];plain.value="";true');
  await key(17, 75); await key(17, 188); await key(17, 74);
  const keys = await eventually(() => value('keys'), events =>
    events.some(event => event.type === 'keyup' && event.code === 'KeyJ') &&
    events.some(event => event.type === 'keyup' && event.key === 'Control' && !event.ctrl), 'DOM shortcut key-up');
  for (const [keyName, code] of [['k', 'KeyK'], [',', 'Comma'], ['j', 'KeyJ']]) {
    assert.ok(keys.some(event => event.type === 'keydown' && event.key === keyName && event.code === code && event.ctrl), JSON.stringify(keys));
    assert.ok(keys.some(event => event.type === 'keyup' && event.key === keyName && event.code === code && event.ctrl), JSON.stringify(keys));
  }
  assert.ok(keys.some(event => event.type === 'keyup' && event.key === 'Control' && !event.ctrl));
  assert.ok(keys.filter(event => event.type === 'keyup').every(event => !event.repeat), 'key releases are never auto-repeat');
  assert.equal(actions.unregistered, 0); assert.equal(actions.disabled, 0);
  await key(16, 65);
  const shifted = await eventually(() => value('keys'), events =>
    events.some(event => event.type === 'keyup' && event.code === 'KeyA'), 'shifted native key delivery');
  for (const type of ['keydown', 'keyup']) {
    assert.ok(shifted.some(event => event.type === type && event.key === 'A' && event.code === 'KeyA' && event.shift));
  }
  // Pinyin may consume physical Shift+A without committing text, just like a
  // native Windows textbox. VK_PACKET verifies committed text independently.
  await evaluate('plain.value="";plain.setSelectionRange(0,0);true');
  await request('unicode', { text: 'A λ中文😀' });
  await eventually(() => evaluate('plain.value'), text => text === 'A λ中文😀', 'Unicode SendInput');
  await key(36); await key(35); await key(37);
  const navigation = await value('keys');
  for (const name of ['Home', 'End', 'ArrowLeft']) assert.ok(navigation.some(event => event.key === name && event.code === name));
  await key(17, 187);
  await eventually(() => actions.zoom, count => count === 1, 'registered zoom callback');
  assert.equal(actions.accelerator, true); assert.equal(window.webContents.getZoomLevel(), 0.5);
  await key(17, 48);
  await eventually(() => window.webContents.getZoomLevel(), zoom => zoom === 0, 'Ctrl+0 reset');
  const zoomItem = applicationMenu.items[1].submenu.items[0];
  zoomItem.enabled = false;
  await evaluate('keys=[];true'); await key(17, 187);
  await eventually(() => value('keys'), events =>
    events.some(event => event.type === 'keydown' && event.code === 'Equal' && event.ctrl) &&
    events.some(event => event.type === 'keyup' && event.code === 'Equal'), 'dynamically disabled accelerator forwarding');
  assert.equal(actions.zoom, 1); assert.equal(window.webContents.getZoomLevel(), 0);
  zoomItem.enabled = true;
  const clickPoint = await point('click-target');
  await request('doubleClick', clickPoint);
  await eventually(() => value('clicks'), clicks => clicks.length === 2, 'native delayed double-click');
  assert.deepEqual(await value('clicks'), [1, 2], 'honor the Windows double-click interval on both down and up');
  console.log('PASS: DOM key/code/modifiers/key-up, accelerator policy and delayed double-click');

  const paths = [textPath, imagePath, folderPath];
  const control = await drag(paths, { control: true });
  assert.equal(control.effect, 'Copy'); assert.equal(control.controlAccepted, 3, 'native CF_HDROP positive control');
  await resetDrag();
  const nativeDrop = await drag(paths);
  assert.equal(nativeDrop.effect, 'Copy');
  const dropped = await eventually(() => value('dragState'), state => state.result !== null, 'brokered native drop');
  assert.equal(dropped.result.error, undefined); assert.equal(dropped.result.target, 'drop-target');
  assert.ok(dropped.events.includes('dragenter') && dropped.events.includes('dragover') && dropped.events.includes('drop'));
  assert.ok(Math.abs(dropped.result.x - nativeDrop.location.cssX) < 1);
  assert.ok(Math.abs(dropped.result.y - nativeDrop.location.cssY) < 1);
  assert.ok(dropped.result.types.includes('Files'));
  assert.equal(dropped.result.forgedPath, '');
  assert.deepEqual(dropped.result.files.map(file => file.name), paths.map(file => path.basename(file)));
  assert.deepEqual(dropped.result.files.map(file => file.path), paths.map(file => fs.realpathSync(file)));
  assert.deepEqual(dropped.result.files[0].bytes, Array.from(textBytes));
  assert.deepEqual(dropped.result.files[1].bytes, Array.from(png));
  assert.deepEqual(dropped.result.files[2].bytes, []);
  assert.equal(dropped.result.files[1].type, 'image/png');
  assert.deepEqual(dropped.result.entries.map(entry => [entry.isFile, entry.isDirectory]), [[true, false], [true, false], [false, true]]);
  await resetDrag(false);
  assert.equal((await drag(paths)).effect, 'None', 'non-preventDefault target rejection');
  assert.equal(await evaluate('dragState.result'), null);
  await resetDrag();
  assert.equal((await drag(paths, { cancel: true })).effect, 'None');
  await eventually(() => value('dragState.events'), events => events.includes('dragleave'), 'native drag cancellation');
  assert.equal(await evaluate('dragState.result'), null);
  await rejected([], 'non-file IDataObject rejection', { nonFile: true });
  const crowded = path.join(temporary, 'too-many-files'); fs.mkdirSync(crowded);
  const excessiveEntries = Array.from({ length: 1025 }, (_, index) => {
    const file = path.join(crowded, `${index}.txt`); fs.writeFileSync(file, ''); return file;
  });
  await rejected(excessiveEntries, '1024 native-entry count boundary');
  const oversized = path.join(temporary, '大文件 café.png');
  const oversizedSize = 50 * 1024 * 1024 + 1;
  fs.writeFileSync(oversized, ''); fs.truncateSync(oversized, oversizedSize);
  for (const selection of [[oversized], [oversized, textPath]]) {
    await resetDrag(true, true);
    assert.equal((await drag(selection)).effect, 'Copy', 'oversized files do not reject the drop');
    const result = await eventually(() => value('dragState.result'), result => result !== null,
      'oversized native drop');
    assert.deepEqual(result.files.map(file => file.path), selection.map(file => fs.realpathSync(file)));
    assert.equal(result.files[0].size, oversizedSize);
    assert.equal(result.files[0].type, 'image/png');
    assert.equal(await evaluate(`savedFiles[0].arrayBuffer().then(() => 'readable', error => error.name)`),
      'NotReadableError', 'only the oversized file metadata is exposed');
    if (selection.length === 2) {
      const bytes = await evaluate('savedFiles[1].arrayBuffer().then(buffer => JSON.stringify(Array.from(new Uint8Array(buffer))))');
      assert.deepEqual(JSON.parse(bytes),
        Array.from(textBytes), 'small siblings remain readable');
    }
  }
  const aggregate = [];
  for (let i = 0; i < 6; ++i) {
    const file = path.join(temporary, `aggregate-${i}.bin`); fs.writeFileSync(file, ''); fs.truncateSync(file, 45 * 1024 * 1024); aggregate.push(file);
  }
  await rejected(aggregate, '256 MiB aggregate boundary');
  const junction = path.join(temporary, 'reparse-folder'); fs.symlinkSync(folderPath, junction, 'junction');
  await rejected([junction], 'Windows reparse point rejection');
  await rejected([path.join(junction, 'nested.txt')], 'ancestor Windows reparse point rejection');
  for (const [files, label] of [
    [excessiveEntries, 'clipboard entry count'], [[oversized], 'clipboard per-file size'],
    [aggregate, 'clipboard aggregate size'], [[junction], 'clipboard reparse point'],
    [[path.join(junction, 'nested.txt')], 'clipboard ancestor reparse point'],
  ]) {
    await select('paste-target'); await evaluate('pastes=[];true');
    await setFiles(files); await key(17, 86);
    const pasted = await eventually(() => value('pastes'), rows => rows.length === 1, label);
    assert.deepEqual(pasted[0].files, [], label);
  }
  const raceSelected=path.join(temporary,'race-selected');
  const raceVictim=path.join(temporary,'race-victim');
  const raceAlternate=path.join(temporary,'race-junction');
  const raceParked=path.join(temporary,'race-parked');
  fs.mkdirSync(raceSelected);fs.mkdirSync(raceVictim);
  const safeBytes=Buffer.from('SAFE authorized ordinary file');
  fs.writeFileSync(path.join(raceSelected,'race.txt'),safeBytes);
  fs.writeFileSync(path.join(raceVictim,'race.txt'),'VICTIM behind raced junction');
  fs.symlinkSync(raceVictim,raceAlternate,'junction');
  let safeReads=0,rejectedRaces=0,raceStats;
  await request('raceStart',{selected:raceSelected,alternate:raceAlternate,parked:raceParked});
  try{
    for(let index=0;index<40;index++){
      await select('paste-target');await evaluate('pastes=[];savedPasteFiles=[];true');
      await setFiles([path.join(raceSelected,'race.txt')]);await key(17,86);
      const rows=await eventually(()=>value('pastes'),rows=>rows.length===1,'real ancestor reparse race');
      if(rows[0].files.length===0){rejectedRaces++;continue}
      assert.equal(rows[0].files.length,1);
      assert.deepEqual(rows[0].files[0].header,Array.from(safeBytes.subarray(0,24)),
        'an ancestor replacement must never substitute junction-target bytes');
      assert.equal(rows[0].files[0].size,safeBytes.length);safeReads++;
    }
  }finally{raceStats=await request('raceStop')}
  assert.ok(raceStats.junctionSwitches>0&&raceStats.ordinaryRestores>0,'the actor really alternated ordinary directory and junction');
  assert.equal(fs.lstatSync(raceSelected).isSymbolicLink(),false,'owned fixture restored after race');
  await select('paste-target');await evaluate('pastes=[];true');
  await setFiles([path.join(raceSelected,'race.txt')]);await key(17,86);
  const restored=await eventually(()=>value('pastes'),rows=>rows.length===1,'post-race ordinary file');
  assert.deepEqual(restored[0].files[0].header,Array.from(safeBytes.subarray(0,24)));
  console.log('PASS: real reparse ancestor replacement '+JSON.stringify({safeReads,rejectedRaces,...raceStats}));
  console.log('PASS: real OLE Unicode files/folder, authorized bytes/paths and rejection boundaries');
  const originalDpr = await evaluate('devicePixelRatio');
  window.webContents.setZoomFactor(1.2);
  await eventually(() => evaluate('devicePixelRatio'), dpr => Math.abs(dpr - originalDpr * 1.2) < 0.01, 'zoom commit');
  await resetDrag();
  const zoomedDrop = await drag([imagePath]);
  assert.equal(zoomedDrop.effect, 'Copy');
  const zoomed = await eventually(() => value('dragState.result'), result => result !== null, 'zoomed native drop');
  assert.equal(zoomed.target, 'drop-target'); assert.deepEqual(zoomed.files[0].bytes, Array.from(png));
  assert.ok(Math.abs(zoomed.x - zoomedDrop.location.cssX) < 1 && Math.abs(zoomed.y - zoomedDrop.location.cssY) < 1);
  await resetDrag(true, true);
  assert.equal((await drag([textPath])).effect, 'Copy');
  await eventually(() => value('dragState.result'), result => result !== null, 'held native File');
  fs.writeFileSync(textPath, 'changed after authorization: stale native file');
  await evaluate(`window.heldRead=null;savedFiles[0].arrayBuffer().then(
    bytes=>{heldRead=Array.from(new Uint8Array(bytes))},
    error=>{heldRead={error:error.name}});true`);
  const snapshot = await eventually(() => value('heldRead'), result => result !== null, 'immutable dropped File snapshot');
  assert.deepEqual(snapshot, Array.from(textBytes), 'a materialized File must not read new host bytes after the grant is revoked');
  console.log('PASS: zoomed OLE coordinates and immutable authorized File snapshots');
  if (process.env.MINI_NATIVE_INPUT_ARTIFACTS) {
    await request('focus');
    await request('capture', { path: path.join(process.env.MINI_NATIVE_INPUT_ARTIFACTS, 'native-input-success.png') });
  }
}).then(() => finish(), finish);
