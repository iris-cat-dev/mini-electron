'use strict';

// Run in a fresh test application with the native runtime. No window is shown.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setFlagsFromString } = require('node:v8');
const { runInNewContext } = require('node:vm');
const { app, BrowserWindow } = require('electron');

const nextTurn = () => new Promise(resolve => setImmediate(resolve));
let closed = 0;
const onClosed = () => { ++closed; };

function openHidden() {
  const window = new BrowserWindow({ show: false });
  assert.equal(window.isVisible(), false);
  window.once('closed', onClosed);
  return { id: window.id, reference: new WeakRef(window) };
}

function closeById(id, reference) {
  const window = reference.deref();
  assert.ok(window, 'an open native window lost its JavaScript wrapper');
  assert.equal(BrowserWindow.fromId(id), window);
  window.destroy();
  assert.equal(closed, 1);
  assert.equal(BrowserWindow.fromId(id), null);
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  assert.equal(process.platform, 'win32');
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc');
  const { id, reference } = openHidden();
  const witness = new WeakRef({});
  await nextTurn();
  collect();
  assert.equal(witness.deref(), undefined, 'test did not collect an unrooted object');
  closeById(id, reference);
  await nextTurn();
  collect();
  assert.equal(reference.deref(), undefined, 'the closed native window still holds its wrapper');
  fs.writeSync(1, 'PASS: the native window retains its wrapper until close and then releases it\n');
  app.exit(0);
}).catch(error => {
  fs.writeSync(2, (error.stack || String(error)) + '\n');
  app.exit(1);
});
