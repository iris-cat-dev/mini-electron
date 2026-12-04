'use strict';

// Run from the checkout on the interactive Windows desktop:
// node test/windows-touch-interaction-smoke.js --runtime out/windows-x64/runtime-dist/electron.exe
// The driver gives this window a disposable identity before native startup. Use
// real fingers for steps 1–3, then the mouse for step 4. It never actuates input.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const prefix = 'WINDOWS_TOUCH_INTERACTION ';
const identityPrefix = 'mini-windows-touch-';
const timeoutMs = 240_000;
const steps = ['touch scroll', 'single touch activation', 'touch-action:none drag', 'mouse selection'];
const failures = [null, 'a single tap generated multiple trusted clicks',
  'button click did not follow a matching trusted touch press and release'];

function isolatedPaths(root) {
  const home = path.join(root, 'profile');
  const appData = path.join(home, 'AppData', 'Roaming');
  const localAppData = path.join(home, 'AppData', 'Local');
  return {
    appDir: path.join(root, 'app'), home, appData, localAppData,
    temp: path.join(localAppData, 'Temp'), userData: path.join(appData, path.basename(root)),
  };
}

async function drive() {
  const [flag, filename, ...extra] = process.argv.slice(2);
  assert.equal(process.platform, 'win32', 'Windows is required');
  assert.ok(flag === '--runtime' && filename && extra.length === 0,
    'Usage: node test/windows-touch-interaction-smoke.js --runtime <built electron.exe>');
  const executable = fs.realpathSync(filename);
  assert.ok(path.basename(executable).toLowerCase() === 'electron.exe' && fs.statSync(executable).isFile(),
    '--runtime must be the standalone build output electron.exe');
  const resources = path.join(path.dirname(executable), 'resources');
  assert.ok(!fs.existsSync(path.join(resources, 'app.asar')) &&
    !fs.existsSync(path.join(resources, 'app', 'package.json')),
    'Use the standalone candidate runtime, not a packaged application');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), identityPrefix));
  let exitCode;
  try {
    const paths = isolatedPaths(root);
    for (const directory of [paths.appDir, paths.userData, paths.temp]) {
      fs.mkdirSync(directory, { recursive: true });
    }
    fs.writeFileSync(path.join(paths.appDir, 'package.json'), JSON.stringify({
      name: path.basename(root), version: '1.0.0', main: __filename,
    }));
    // A default Session, if requested, must never scan the runtime's legacy profiles.
    fs.writeFileSync(path.join(paths.userData, '.mini-electron-profile-migrated'), 'isolated smoke\n');
    const homeRoot = path.parse(paths.home).root;
    const env = { ...process.env, MINI_TOUCH_SMOKE_ROOT: root,
      HOME: paths.home, USERPROFILE: paths.home, HOMEDRIVE: homeRoot.slice(0, -1),
      HOMEPATH: paths.home.slice(homeRoot.length - 1), APPDATA: paths.appData,
      LOCALAPPDATA: paths.localAppData, TEMP: paths.temp, TMP: paths.temp };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    exitCode = await new Promise((resolve, reject) => {
      const child = spawn(executable, [`--app=${paths.appDir}`], { cwd: root, env,
        windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let evidenceError, completed = false;
      readline.createInterface({ input: child.stdout }).on('line', line => {
        if (line.startsWith(prefix)) {
          try {
            const result = JSON.parse(line.slice(prefix.length));
            completed = result?.phase === steps.length && result.failure === 0;
          } catch (error) {
            evidenceError = error;
          }
        }
        console.log(line);
      });
      child.stderr.pipe(process.stderr, { end: false });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (signal || code === null) reject(new Error(`Native fixture terminated: ${signal || 'no exit code'}`));
        else if (evidenceError) reject(new Error('Malformed native gesture evidence', { cause: evidenceError }));
        else if (code === 0 && !completed) reject(new Error('Native fixture exited without completed gesture evidence'));
        else resolve(code);
      });
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  if (exitCode === 0) console.log('PASS: trusted touch scroll, one tap activation, touch-action:none drag, and mouse selection');
  process.exitCode = exitCode;
}

function observe(reportPrefix) {
  const scrollBox = document.getElementById('pan');
  const tapButton = document.getElementById('tap');
  const dragViewport = document.getElementById('drag-viewport');
  const dragPad = document.getElementById('drag');
  const knob = document.getElementById('knob');
  const sample = document.getElementById('sample');
  const status = document.getElementById('status');
  const cards = [...document.querySelectorAll('section')];
  const scroll = { downs: 0, cancels: 0, wheels: 0, delta: 0 };
  const tap = { downs: 0, ups: 0, clicks: 0, matched: 0 };
  const drag = { downs: 0, moves: 0, ups: 0, cancels: 0, travel: 0, scrollDelta: 0 };
  const mouse = { downs: 0, moves: 0, ups: 0, selectedLength: 0 };
  let phase = 0, failure = 0;
  let pan, tapId, releasedTapId, stroke, mouseId;
  const primaryPress = (event, type) => event.isTrusted && event.isPrimary &&
    event.pointerType === type && event.button === 0 && event.buttons === 1;
  const matches = (event, id, type) => event.isTrusted && event.pointerType === type && event.pointerId === id;
  const released = event => event.button === 0 && event.buttons === 0;
  const report = () => console.log(reportPrefix + JSON.stringify({ phase, failure, scroll, tap, drag, mouse }));
  function showPhase() {
    cards.forEach((card, index) => {
      card.dataset.state = index < phase ? 'done' : index === phase ? 'active' : 'waiting';
    });
    status.textContent = failure ? '验证失败，窗口即将退出。' : phase === cards.length
      ? '四项通过，窗口即将退出。' : '当前：' + cards[phase].querySelector('h2').textContent;
    report();
  }
  function advance() { ++phase; showPhase(); }

  // The browser owns scrolling: no scrollTop writes and no canceled defaults.
  function checkPan() {
    if (phase !== 0 || !pan) return;
    scroll.delta = Math.max(0, Math.round(scrollBox.scrollTop - pan.top));
    if (pan.canceled && !pan.wheel && pan.changed && scroll.delta >= 24) advance();
    else report();
  }
  scrollBox.addEventListener('pointerdown', event => {
    if (phase !== 0 || !primaryPress(event, 'touch')) return;
    pan = { id: event.pointerId, top: scrollBox.scrollTop, canceled: false, wheel: false, changed: false };
    ++scroll.downs;
    scroll.delta = 0;
    report();
  });
  scrollBox.addEventListener('wheel', event => {
    if (phase !== 0 || !event.isTrusted) return;
    if (pan) pan.wheel = true;
    ++scroll.wheels;
    report();
  }, { passive: true });
  scrollBox.addEventListener('pointercancel', event => {
    if (phase !== 0 || !pan || !matches(event, pan.id, 'touch')) return;
    pan.canceled = true;
    ++scroll.cancels;
    checkPan();
  });
  scrollBox.addEventListener('pointerup', event => {
    if (phase === 0 && pan && matches(event, pan.id, 'touch')) pan = undefined;
  });
  scrollBox.addEventListener('scroll', event => {
    if (phase !== 0 || !pan || !event.isTrusted) return;
    pan.changed = true;
    checkPan();
  });

  tapButton.addEventListener('pointerdown', event => {
    if (phase !== 1 || !event.isTrusted || tap.clicks) return;
    releasedTapId = undefined;
    tapId = undefined;
    if (!primaryPress(event, 'touch')) return;
    tapId = event.pointerId;
    ++tap.downs;
    report();
  });
  tapButton.addEventListener('pointerup', event => {
    if (phase !== 1 || !matches(event, tapId, 'touch') || !released(event)) return;
    releasedTapId = event.pointerId;
    ++tap.ups;
    report();
  });
  tapButton.addEventListener('pointercancel', event => {
    if (matches(event, tapId, 'touch')) tapId = releasedTapId = undefined;
  });
  tapButton.addEventListener('click', event => {
    if (phase < 1 || failure || !event.isTrusted) return;
    ++tap.clicks;
    if (tap.clicks !== 1) failure = 1;
    else if (releasedTapId === undefined || !matches(event, releasedTapId, 'touch')) failure = 2;
    if (failure) { showPhase(); return; }
    tap.matched = 1;
    report();
    // Keep this button mounted, so a delayed compatibility click still fails.
    setTimeout(() => { if (!failure && phase === 1) advance(); }, 400);
  });

  // Give the browser a real horizontal scroller that could otherwise claim this drag.
  dragPad.addEventListener('pointerdown', event => {
    if (phase !== 2 || !primaryPress(event, 'touch')) return;
    stroke = { id: event.pointerId, x: event.clientX, left: dragViewport.scrollLeft, moves: 0, travel: 0 };
    ++drag.downs;
    knob.style.transform = '';
    report();
  });
  dragPad.addEventListener('pointermove', event => {
    if (phase !== 2 || !stroke || !matches(event, stroke.id, 'touch') || event.buttons !== 1) return;
    const dx = event.clientX - stroke.x;
    knob.style.transform = 'translateX(' + dx + 'px)';
    stroke.travel = Math.max(stroke.travel, Math.round(-dx));
    drag.travel = stroke.travel;
    ++drag.moves;
    if (++stroke.moves === 1) report();
  });
  dragPad.addEventListener('pointercancel', event => {
    if (phase !== 2 || !stroke || !matches(event, stroke.id, 'touch')) return;
    stroke = undefined;
    ++drag.cancels;
    report();
  });
  dragPad.addEventListener('pointerup', event => {
    if (phase !== 2 || !stroke || !matches(event, stroke.id, 'touch') || !released(event)) return;
    drag.scrollDelta = Math.abs(dragViewport.scrollLeft - stroke.left);
    const passed = stroke.moves > 0 && stroke.travel >= 40 && drag.scrollDelta === 0;
    stroke = undefined;
    ++drag.ups;
    if (passed) advance();
    else report();
  });

  sample.addEventListener('pointerdown', event => {
    if (phase !== 3 || !primaryPress(event, 'mouse')) return;
    mouseId = event.pointerId;
    mouse.moves = 0;
    mouse.selectedLength = 0;
    ++mouse.downs;
    report();
  });
  document.addEventListener('pointermove', event => {
    if (phase === 3 && matches(event, mouseId, 'mouse') && event.buttons === 1 && ++mouse.moves === 1) report();
  });
  document.addEventListener('pointerup', event => {
    if (phase !== 3 || !matches(event, mouseId, 'mouse') || !released(event)) return;
    mouseId = undefined;
    const releases = ++mouse.ups;
    const presses = mouse.downs;
    requestAnimationFrame(() => {
      if (phase !== 3 || releases !== mouse.ups || presses !== mouse.downs) return;
      const selection = getSelection();
      const textNode = sample.firstChild;
      // Read only numeric offsets of the fixed fixture node, never selection text.
      mouse.selectedLength = selection.anchorNode === textNode && selection.focusNode === textNode
        ? Math.abs(selection.anchorOffset - selection.focusOffset) : 0;
      if (mouse.moves > 0 && mouse.selectedLength >= 5) advance();
      else report();
    });
  });
  showPhase();
}

function fixture() {
  const stripes = Array.from({ length: 15 }, (_, index) => '<div>' + (index + 1) + ' / 15</div>').join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <title>Windows 触摸验证</title><style>
    *{box-sizing:border-box}body{margin:0;padding:16px;color:#19293b;background:#f4f7fa;font:15px system-ui,sans-serif;user-select:none}
    h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:0 0 4px}p{margin:0 0 6px}
    #status{font-weight:700;color:#175872;margin-bottom:9px}
    section{margin-bottom:7px;padding:7px 10px;border:2px solid #d7e0e8;border-radius:8px;background:white}
    section[data-state=active]{border-color:#18789b}section[data-state=done] h2{color:#226344}
    section[data-state=done] h2::after{content:' · 通过'}section[data-state=waiting] h2::after{content:' · 等待'}
    #pan{height:clamp(90px,18vh,124px);overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;border-radius:6px}
    #pan div{padding:8px 12px;background:#d0efdf;font-weight:650}#pan div:nth-child(even){background:#e5f7ed}
    button{font:inherit;padding:8px 15px;min-height:44px;border:1px solid #175872;border-radius:6px;background:#e0f0f7;color:#102c39}
    #drag-viewport{overflow-x:auto;scrollbar-width:none;overscroll-behavior:contain;border-radius:6px}
    #drag{width:calc(100% + 120px);display:flex;align-items:center;height:47px;padding-left:clamp(105px,30vw,210px);background:#dfecfd;touch-action:none}
    #knob{width:46px;height:28px;border-radius:6px;background:#236aa9;pointer-events:none}
    #sample{display:inline-block;line-height:32px;font:21px system-ui,sans-serif;user-select:text;cursor:text}
    #sample::selection{color:#fff;background:#2167bd}
  </style><body>
  <h1>Windows 触摸验证</h1><p id="status" aria-live="polite"></p>
  <section><h2>1. 手指滑动</h2><p>在绿色列表中从下向上滑动，再抬起。不要用鼠标滚轮。</p><div id="pan">${stripes}</div></section>
  <section><h2>2. 手指轻点</h2><p>只轻点一次按钮，等状态更新。</p><button id="tap" type="button">轻点这里</button></section>
  <section><h2>3. 手指拖动</h2><p>按住蓝色滑块，向左拖至少两个滑块宽度，再抬起。</p><div id="drag-viewport"><div id="drag"><div id="knob"></div></div></div></section>
  <section><h2>4. 鼠标左键拖选</h2><p>用鼠标在下方文字内拖选至少五个字，再松开左键。</p><span id="sample">拖选这段示例文字，检查鼠标依然可以自由选字。</span></section>
  <script>(${observe.toString()})(${JSON.stringify(prefix)});</script>`;
}

async function nativeFixture() {
  const { app, BrowserWindow } = require('electron');
  const root = process.env.MINI_TOUCH_SMOKE_ROOT;
  let snapshot, finished = false;
  const watchdog = setTimeout(() => finish('no qualifying gesture before the four-minute deadline'), timeoutMs);
  function finish(reason) {
    if (finished) return;
    finished = true;
    clearTimeout(watchdog);
    const waitingFor = steps[snapshot?.phase] || 'fixture startup or shutdown';
    if (reason) fs.writeSync(2, `FAIL: Windows touch interaction (${waitingFor}): ${reason}\n`);
    fs.writeSync(1, prefix + JSON.stringify(snapshot ?? null) + '\n');
    setImmediate(() => app.exit(reason ? 1 : 0));
  }
  app.on('window-all-closed', () => {});
  try {
    assert.ok(root && path.basename(root).startsWith(identityPrefix), 'launch the Node driver first');
    const paths = isolatedPaths(root);
    assert.equal(app.getName(), path.basename(root), 'native app identity was not isolated before startup');
    assert.equal(path.relative(paths.appDir, app.getAppPath()), '', 'unexpected native app entry');
    assert.equal(path.relative(paths.userData, app.getPath('userData')), '', 'native profile escaped the disposable root');
    app.setAppUserModelId(path.basename(root));
    await app.whenReady();
    if (finished) return;
    const window = new BrowserWindow({
      title: 'Windows 触摸验证', width: 700, height: 630, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
        partition: 'manual-touch-smoke', backgroundThrottling: false },
    });
    const contents = window.webContents;
    window.once('closed', () => finish('window closed before completion'));
    contents.once('render-process-gone', (_event, details) => finish(`renderer exited (${details.reason})`));
    contents.on('will-navigate', event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('console-message', (_event, _level, message) => {
      if (finished || !message.startsWith(prefix)) return;
      const previousPhase = snapshot?.phase;
      snapshot = JSON.parse(message.slice(prefix.length));
      if (snapshot.failure) finish(failures[snapshot.failure]);
      else if (snapshot.phase === steps.length) finish();
      else if (snapshot.phase !== previousPhase) {
        fs.writeSync(1, `Waiting for step ${snapshot.phase + 1}: ${steps[snapshot.phase]}\n`);
      }
    });
    await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(fixture()));
    if (!finished) window.showInactive();
  } catch (error) {
    finish(error.message);
  }
}

(process.type === 'browser' ? nativeFixture() : drive()).catch(error => {
  console.error(`FAIL: Windows touch interaction: ${error.message}`);
  process.exitCode = 1;
});
