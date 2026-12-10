'use strict';

// Run with a rebuilt Windows runtime on an owned non-input desktop or an
// isolated GitHub-hosted Windows runner. Input targets only fixture WebContents.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mini-popup-frame-sink-'));
const outputDirectory = process.env.MINI_POPUP_SMOKE_OUTPUT;
if (outputDirectory) {
  assert.ok(path.isAbsolute(outputDirectory), 'evidence directory must be absolute');
  fs.mkdirSync(outputDirectory, { recursive: true });
}
let captures = 0;
let captureHostedPopup = false;
const probe = path.join(temporary, 'popup-probe.exe');
app.setName(`mini-popup-frame-sink-${process.pid}`);
app.setPath('userData', path.join(temporary, 'profile'));
const dumps = path.join(temporary, 'crash-dumps');
fs.mkdirSync(dumps);
app.setPath('crashDumps', dumps);
app.on('window-all-closed', () => {});
let window;
let settled = false;
const watchdog = setTimeout(() => finish(new Error('Popup frame sink smoke timed out')), 60000);

function finish(error) {
  if (settled) return;
  settled = true;
  clearTimeout(watchdog);
  if (error) fs.writeSync(2, `${error.stack || error}\nFixture files: ${temporary}\n`);
  if (window && !window.isDestroyed()) window.destroy();
  if (!error) {
    try {
      fs.rmSync(temporary, { recursive: true, force: true });
      fs.writeSync(1, 'PASS: popup show, dismissal, reopen, owner teardown and replacement\n');
    } catch (cleanupError) {
      error = cleanupError;
      fs.writeSync(2, `${error.stack || error}\nFixture files: ${temporary}\n`);
    }
  }
  app.exit(error ? 1 : 0);
}

function compileProbe() {
  const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const source = path.join(temporary, 'popup-probe.cs');
  fs.writeFileSync(source, `using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Drawing;
using System.Drawing.Imaging;
class PopupProbe {
  private delegate bool Visit(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern IntPtr GetThreadDesktop(uint threadId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, uint length, out uint needed);
  static void Main(string[] args) {
    if (args[0] == "--desktop") {
      var desktop = new StringBuilder(256);
      uint needed;
      if (!GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, desktop, 512, out needed))
        throw new System.ComponentModel.Win32Exception();
      Console.WriteLine(desktop.ToString());
      return;
    }
    uint expected = UInt32.Parse(args[0]);
    int total = 0, visible = 0;
    IntPtr popup = IntPtr.Zero;
    if (!EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      if (pid == expected) {
        var name = new StringBuilder(64);
        GetClassName(hwnd, name, name.Capacity);
        if (name.ToString() == "_WebWindow_") {
          total++;
          popup = hwnd;
          if (IsWindowVisible(hwnd)) visible++;
        }
      }
      return true;
    }, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception();
    if (args.Length == 3) {
      if (total != 1 || visible != 1) { Console.WriteLine("waiting"); return; }
      Rect rect;
      if (!GetWindowRect(popup, out rect)) throw new System.ComponentModel.Win32Exception();
      // Native window bounds can still include the host's initial surface.
      // Sample only the fixture's two-option menu at the window origin.
      int menuWidth = Int32.Parse(args[2]);
      int width = Math.Min(rect.Right - rect.Left, menuWidth);
      int height = Math.Min(rect.Bottom - rect.Top, (menuWidth * 50 + 65) / 130);
      if (width < menuWidth - 4 || height < 20) {
        Console.WriteLine("waiting");
        return;
      }
      using (var bitmap = new Bitmap(width, height))
      using (var graphics = Graphics.FromImage(bitmap)) {
        graphics.CopyFromScreen(rect.Left, rect.Top, 0, 0, bitmap.Size, CopyPixelOperation.SourceCopy);
        // The unselected second option uses dark text on a light row. Ignore
        // the border and wait for actual content, not just a visible HWND.
        int ink = 0, paper = 0;
        for (int y = height / 2 + 2; y < height - 3; ++y) {
          for (int x = 3; x < width / 2; ++x) {
            var pixel = bitmap.GetPixel(x, y);
            if (pixel.R < 64 && pixel.G < 64 && pixel.B < 64) ink++;
            if (pixel.R > 224 && pixel.G > 224 && pixel.B > 224) paper++;
          }
        }
        if (ink >= 4 && paper >= 4) {
          bitmap.Save(args[1], ImageFormat.Png);
          Console.WriteLine("painted");
          return;
        }
      }
      Console.WriteLine("waiting");
      return;
    }
    Console.WriteLine("{0},{1}", total, visible);
  }
}`);
  execFileSync(compiler, ['/nologo', '/reference:System.Drawing.dll', `/out:${probe}`, source],
    { windowsHide: true, timeout: 30000 });
}

const selectWidth = 130;
const html = `<!doctype html><meta charset=utf-8>
<style>body { margin: 0; background: rgb(53, 93, 157) }
button { position: absolute; top: 12px; left: 12px; width: 100px; height: 44px }
select { position: absolute; top: 100px; left: 12px; width: ${selectWidth}px }</style>
<button>Open</button>
<script>
  window.attempts = [];
  window.removeSelect = () => { document.querySelector('select')?.remove(); void document.body.offsetHeight; };
  document.querySelector('button').onclick = event => {
    const select = document.createElement('select');
    select.add(new Option('First', 'first'));
    select.add(new Option('Second', 'second'));
    document.body.append(select);
    try {
      if (!event.isTrusted) throw new Error('fixture click must be trusted input');
      select.showPicker();
      attempts.push('ok');
    } catch (error) { attempts.push(String(error)); }
  };
</script>`;

async function createWindow() {
  window = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true,
    width: 360, height: 280,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const contents = window.webContents;
  contents.on('render-process-gone', (_event, details) => {
    finish(new Error(`Renderer terminated: ${JSON.stringify(details)}`));
  });
  await window.loadURL(`data:text/html,${encodeURIComponent(html)}`);
  window.showInactive();
  await expectBackground(contents, [157, 93, 53, 255]);
  return contents;
}

async function waitForPaint(contents) {
  await contents.executeJavaScript(`new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('main widget paint deadline')), 5000);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); }));
  })`);
}

async function expectBackground(contents, expectedPixel) {
  await waitForPaint(contents);
  const frame = await contents.capturePage();
  if (outputDirectory)
    fs.writeFileSync(path.join(outputDirectory, `main-${++captures}.png`), frame.toPNG());
  assert.deepEqual([...frame.toBitmap().subarray(0, 4)], expectedPixel,
    'main widget must paint the requested background');
}

async function capturePopup(pid, name, width) {
  if (!captureHostedPopup || !outputDirectory) return;
  await eventually(() => execFileSync(probe,
    [String(pid), path.join(outputDirectory, name), String(width)],
    { windowsHide: true, timeout: 3000, encoding: 'utf8' }).trim(),
  state => state === 'painted', `${name}: popup options were not painted`);
}

function popupCount(pid) {
  assert.ok(Number.isInteger(pid) && pid > 0, 'missing renderer PID');
  const output = execFileSync(probe, [String(pid)], { windowsHide: true, timeout: 3000, encoding: 'utf8' });
  assert.match(output.trim(), /^\d+,\d+$/);
  return output.trim().split(',').map(Number);
}

async function eventually(read, predicate, label) {
  const deadline = Date.now() + 5000;
  do {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < deadline);
  assert.fail(label);
}

async function open(contents, attempt) {
  const point = await contents.executeJavaScript(`(() => {
    const rect = document.querySelector('button').getBoundingClientRect();
    return { x: Math.round((rect.left + rect.width / 2) * devicePixelRatio),
      y: Math.round((rect.top + rect.height / 2) * devicePixelRatio),
      scale: devicePixelRatio };
  })()`);
  for (const type of ['mouseDown', 'mouseUp'])
    contents.sendInputEvent({ type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
  const attempts = await eventually(() => contents.executeJavaScript('window.attempts'),
    values => values.length === attempt, `trusted picker click ${attempt} did not arrive`);
  assert.equal(attempts.at(-1), 'ok', `picker attempt ${attempt}`);
  return Math.round(selectWidth * point.scale);
}

app.whenReady().then(async () => {
  assert.equal(process.platform, 'win32');
  compileProbe();
  const expectedDesktop = process.env.MINI_POPUP_SMOKE_DESKTOP;
  const hostedRunner = process.env.GITHUB_ACTIONS === 'true'
    && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
  assert.match(expectedDesktop || '', hostedRunner
    ? /^(?:Default|OMPVerification_[0-9a-f]{32})$/
    : /^OMPVerification_[0-9a-f]{32}$/,
    'launch this smoke in an isolated Windows environment');
  const actualDesktop = execFileSync(probe, ['--desktop'],
    { windowsHide: true, timeout: 3000, encoding: 'utf8' }).trim();
  assert.equal(actualDesktop, expectedDesktop, 'native probe is not on the owned desktop');
  captureHostedPopup = hostedRunner && actualDesktop === 'Default';
  const contents = await createWindow();
  const pid = contents.getProcessId();
  const shown = ([total, visible]) => total === 1 && visible === 1;
  const closed = ([total]) => total === 0;
  const firstWidth = await open(contents, 1);
  await eventually(() => popupCount(pid), shown, 'normal popup never became visible');
  await capturePopup(pid, 'popup-first.png', firstWidth);
  await contents.executeJavaScript('window.removeSelect()');
  await eventually(() => popupCount(pid), closed, 'normal popup did not close');
  await contents.executeJavaScript("document.body.style.backgroundColor = 'rgb(171, 45, 67)'");
  await expectBackground(contents, [67, 45, 171, 255]);

  const reopenedWidth = await open(contents, 2);
  await eventually(() => popupCount(pid), shown, 'popup did not reopen');
  await capturePopup(pid, 'popup-reopened.png', reopenedWidth);
  window.destroy();
  await eventually(() => popupCount(pid), closed, 'owner teardown left a native popup behind');
  await createWindow();
}).then(() => finish(), finish);
