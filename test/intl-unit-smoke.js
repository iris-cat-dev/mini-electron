'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

// Run the same real format calls in both isolates. Constructing the formatter
// alone succeeds even when the linked ICU package lacks unit resources.
function formatUnits() {
  const result = {};
  for (const locale of ['en', 'zh-CN']) {
    for (const unitDisplay of ['narrow', 'long']) {
      result[`${locale}/${unitDisplay}`] = ['millisecond', 'second', 'minute', 'hour'].map(unit => {
        const formatter = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay });
        return formatter.format(12);
      });
    }
  }
  return result;
}

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-intl-unit-'));
app.setPath('userData', path.join(temporary, 'user-data'));
app.on('window-all-closed', () => {});
let window;
const deadline = setTimeout(() => finish(new Error('Intl unit smoke timed out')), 15000);

function finish(error) {
  clearTimeout(deadline);
  if (window && !window.isDestroyed()) window.destroy();
  fs.rmSync(temporary, { recursive: true, force: true });
  if (error) console.error(error.stack || error);
  else console.log('PASS: main and renderer Intl.NumberFormat duration units');
  app.exit(error ? 1 : 0);
}

app.whenReady().then(async () => {
  const main = formatUnits();
  assert.deepEqual(main['en/narrow'], ['12ms', '12s', '12m', '12h']);
  assert.deepEqual(main['en/long'], ['12 milliseconds', '12 seconds', '12 minutes', '12 hours']);
  assert.deepEqual(main['zh-CN/narrow'], ['12毫秒', '12秒', '12分钟', '12小时']);
  assert.deepEqual(main['zh-CN/long'], ['12毫秒', '12秒钟', '12分钟', '12小时']);

  window = new BrowserWindow({ show: false });
  await window.loadURL('data:text/html,<title>Intl units</title>');
  const renderer = await window.webContents.executeJavaScript(`(${formatUnits})()`);
  assert.deepEqual(renderer, main);
}).then(() => finish(), finish);
