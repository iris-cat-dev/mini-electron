# Development and shared runtime behavior

[Documentation index](README.md) · [Project overview](../README.md)

> Run commands from the repository root unless a section explicitly changes directory.

Platform prerequisites and API coverage: [Windows](WINDOWS.md) · [macOS](MACOS.md). Graphics support: [WebGL and WebGPU](GRAPHICS.md).

## Shared Electron example

Python 3.11 or newer is required on macOS (`hashlib.file_digest` verifies Dawn dependencies); Windows requires Python 3.12 or newer.
From the repository root, on either supported OS:

```sh
python build.py --electron --interactive
```

`examples/electron/main.js` exercises readiness, window bounds/registry/title,
`loadFile()`, and `webContents.getURL()`. Without `--interactive`, `--electron`
runs a short native-window smoke check and exits. Use `--jobs N` to control build
parallelism and `--out PATH` to change the output directory.

To run another compatible application:

```sh
python build.py --electron --interactive --electron-main /path/to/main.js
```

On Windows the script's containing directory is packaged as `resources/app`,
with `package.json.main` set to the chosen filename. The macOS main-process host
uses Node module loading, accepts an application directory or main script, and
discovers packaged `Contents/Resources/app.asar` or `app`. Its
`ELECTRON_RUN_AS_NODE` route registers ASAR support before entering Node.

### Node build configuration and heap boundary

Node and Blink share this repository's V8 build. The shared Node bootstrap
replaces the vendored `config.gypi` pointer-compression, 31-bit-SMI and sandbox
values with flags from the compiled native `config` binding before deeply
freezing `process.config`. This applies to normal application startup,
`ELECTRON_RUN_AS_NODE=1`, and Workers. It corrects metadata; it does not change
V8 build flags or increase the available heap.

The current compressed-pointer build uses 4-byte tagged slots and a 4 GiB
addressable compressed heap cage. This is not a 4 GiB total-process/RSS limit:
native allocations and external buffers have different accounting, and usable
JavaScript heap space can be smaller. `--max-old-space-size` adjusts a GC budget;
it does **not** bypass or enlarge the compressed cage. An independent
noncompressed Node engine remains an explicit architecture decision, not part
of this metadata correction.

Windows and macOS builds refresh canonical Node bootstrap and CommonJS loader
scripts into the vendored js2c resource through
`build/mini_electron/node_sources.py` before native compilation. Do not fix only
the embedded `config.gypi` JSON or edit generated script bytes without changing
the canonical script.

After rebuilding, run the native-layout regression in both entry modes:

```sh
# Windows (Git Bash)
./out/windows-x64/mini-electron.exe --app=test/node-build-config-smoke.js
ELECTRON_RUN_AS_NODE=1 ./out/windows-x64/mini-electron.exe test/node-build-config-smoke.js
# macOS
out/mac-arm64/mini-electron --app=test/node-build-config-smoke.js
ELECTRON_RUN_AS_NODE=1 out/mac-arm64/mini-electron test/node-build-config-smoke.js
```

The smoke measures actual tagged backing-store widths and integer/SMI
boundaries from native heap snapshots, checks deep freezing, and compares the
main thread, Workers and a Node-only child. It writes snapshots synchronously
into uniquely owned temporary directories and removes them after parsing.
Worker inspection has a 30-second deadline; the Node-only child has a
60-second deadline. It does not use user profiles, replace installed runtimes,
assert source text, or allocate multi-GiB heaps. A local Windows x64 Release
build passed this smoke in application and Node-only modes, including Workers:
tagged slots measured 4 bytes and compression/31-bit-SMI/sandbox flags reported
`1/1/0`. macOS has not been built or exercised for this change.

### Windows Node async context

The checked-in Windows V8 snapshot was generated without JavaScript context-hook
builtins even though native headers enable them. Source builds route context
init/before/after hooks through V8's existing runtime callbacks; resolve hooks
remain at fulfillment/rejection, not additionally at thenable assimilation.
This preserves per-context/per-isolate routing without a global current run or
changing the Node ABI, reported Node version, or default ALS implementation.

Windows distribution staging runs `test/node-async-context-smoke.js` against its
actual executable before publishing metadata with `asyncContextPropagation: 1`.
The smoke checks overlapping/nested scopes, foreign Promise realms, microtasks,
timers, bound callbacks, rejection, Workers, default/frame-based ALS, and
single ordered Promise-hook callbacks. Never label an older binary by hand.

```sh
ELECTRON_RUN_AS_NODE=1 out/windows-x64/runtime-dist/electron.exe test/node-async-context-smoke.js
```

Desktop must select this rebuilt distribution explicitly until it is released;
a runtime version number alone does not establish the required semantics.
See [verification](VERIFICATION.md#windows-async-context-source-repair-2026-11-04).

### Broker storage persistence

`localStorage` mutations update the browser's authoritative in-memory state
synchronously. Persistent sessions transfer ordered deltas to a dedicated blocking-I/O
sequence, coalesced over 50 ms; JSON serialization and atomic file replacement do not
run in the Blink request/reply critical path. Repeated same-value sets, missing-key
removals and empty clears enqueue no disk work. The `BrokerStorage.json` format is
unchanged; session storage and nonpersistent partitions remain memory-only.

Accepted mutations remain queued/dirty when scheduling or disk I/O fails. Errors
are written to stderr; `session.flushStorageData()` is an explicit synchronous
barrier that throws if persistence still fails, and a later barrier retries dirty
data. `clearStorageData()` uses the same ordered writer and rejects a failed
persistence barrier; a requested clear is not rolled back by that disk failure.
Normal host shutdown drains retained sessions after final JavaScript exit listeners
and before the thread pool stops. Failed final persistence changes a successful
exit status to nonzero. Abrupt termination or power loss can still lose recent
coalesced mutations; a successful Web Storage call is not a physical-disk commit.

Windows distribution staging runs the real isolated regression before emitting
`features.asyncStoragePersistence: 1`:

```sh
node test/broker-storage-persistence-smoke.js --runtime out/windows-x64/mini-electron.exe --output-dir out/verification/issue-139-storage
```

The regression checks immediate reads, no-op file churn, existing-format loading,
origin/partition isolation, quota rejection, clear ordering, failure recovery and
quit/exit durability across separate processes. Select the rebuilt distribution
explicitly in OMP Desktop until a qualifying native release is available.
The shared macOS shutdown path has the same source-level drain, but Windows
qualification does not establish a macOS build or runtime result.

### SQLite full-text capability

The Windows and macOS source configurations enable SQLite FTS5 in the bundled
amalgamation. Mnemopi requires FTS5 for its tables even in explicit
`noEmbeddings: true` / `llmMode: none` mode; a native `node:sqlite` binding and a
SQLite version string alone do not establish support. The observed Windows
`0.1.34` distribution lacks FTS5 (`CREATE VIRTUAL TABLE ... USING fts5` fails
with `no such module: fts5`). The normally rebuilt and packaged Windows
`0.1.35` runtime passed these FTS5 checks; changing SDK settings cannot add a
compiled-out SQLite module to an older runtime.

The extended `test/node-sqlite-smoke.js` covers phrase matching, BM25,
update/delete index maintenance, durable read-only reopen, and Worker queries
using isolated databases. The rebuilt Windows development runtime passed these
checks in `ELECTRON_RUN_AS_NODE=1` mode. The real Desktop core SDK also passed
explicit keyword/manual retain/recall, failed reconfiguration, and persistent
reopen without outbound fetch calls.

The application-entry SQLite failure observed in both official Windows
`0.1.34` and the rebuilt FTS5 development runtime is a CommonJS hook-resolution
bug, not an FTS5 or `--app` invocation failure. The default resolver strips
`node:sqlite` to `sqlite`, then incorrectly uses that scheme-only builtin's bare
name as its hook URL. Its legitimate builtin `null` source is consequently
rejected as a non-`node:` module. The source repair preserves the requested
`node:` URL; it neither fabricates source nor bypasses hooks, and unprefixed
`require('sqlite')` remains an ordinary package lookup rather than a builtin.
The existing SQLite smoke now checks this boundary through pass-through hooks
in both entry modes, with explicit application lifecycle completion.

The `0.1.35` normal build includes this resolver in the existing js2c refresh
path. Its final ZIP's extracted executable passed all fifteen runtime scenarios,
including the forwarding-hook and FTS5 smoke in both Node and application entry
modes, plus the freshly staged Desktop core SDK `18.14.0` Eval artifact probe.
The new SQLite/js2c repair remains unbuilt and unexercised on macOS. Existing
`0.1.34` release artifacts have not been replaced or relabeled as FTS5-capable.
The verified Windows assets are published as
[v0.1.35](https://github.com/iris-cat-dev/mini-electron/releases/tag/v0.1.35),
with a separate matching full-PDB archive. Only the Windows channel was
advanced. See the
[diagnosis and final evidence record](VERIFICATION.md#windows-runtime-0135-2026-11-05).

### IndexedDB transaction lifetime

The embedded in-memory IndexedDB removes completed and aborted transactions
from their database's transaction list on the next database task. This ports
[fake-indexeddb's finished-transaction fix](https://github.com/dumbmatter/fakeIndexedDB/pull/171).
Removal is deferred because upgrade and abort observers still inspect the
transaction during terminal event dispatch. Event listeners and rollback data
are not cleared prematurely to hide the retained database root.

This fixes repeated writes to one key retaining all historical values through
transaction listeners and rollback closures. It does not add a native or
disk-persistent IndexedDB backend, or change the V8/Job memory budgets.

After rebuilding, exercise the actual runtime:

```sh
out/windows-x64/runtime-dist/electron.exe --app=test/indexeddb-transaction-lifetime-smoke.js
out/windows-x64/runtime-dist/electron.exe --single-process --app=test/indexeddb-transaction-lifetime-smoke.js
```

The isolated regression covers large same-key overwrites, explicit and
request-error abort rollback, cancellation before start, queued/reentrant
writes, explicit commit, upgrade abort/commit event ordering, and delete/reopen.
It checks that settled workloads leave no database-rooted finished transactions.
See [the Windows verification record](VERIFICATION.md#indexeddb-transaction-lifetime-repair-2026-10-27)
for the local artifact and a real post-GC heap graph. Rebuilding this checkout
does not replace an already installed Desktop runtime.


### Windows Notification lifecycle (issue #8)

Source builds fix the VERSION_4 callback/temporary-tray leak reported in
[issue #8](https://github.com/iris-cat-dev/mini-electron/issues/8).
Notification IDs come from `HIWORD(lParam)` and events from `LOWORD(lParam)`;
`wParam` is not an ID in this protocol. IDs stay within the 16-bit range and
allocation skips active IDs on wraparound.

The balloon host registers a valid `NIF_ICON` icon with `NIS_HIDDEN`, negotiates
VERSION_4, then submits the balloon. A rejected version or balloon submission
deletes the temporary icon and emits `failed`, rather than assuming negotiation
succeeded. Custom balloon icons use `NIIF_LARGE_ICON` and the system icon
dimensions, including DPI; any resized handle is released after submission.
Timeout/hide delete the temporary icon and emit `close`; click deletes it and
emits `click` followed by `close`. Explicit `close()` also deletes the icon.
Notification cleanup does not alter the application's independent `Tray`.
See the [Microsoft notification contract](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/ns-shellapi-notifyicondataw).

Run against a freshly rebuilt executable, not the installed 0.1.18 runtime:

```sh
./out/windows-x64/mini-electron.exe --app=test/windows-notification-smoke.js
./out/windows-x64/mini-electron.exe --single-process --app=test/windows-notification-smoke.js
# Optional: requires actual Shell delivery and natural expiration.
./out/windows-x64/mini-electron.exe --app=test/windows-notification-smoke.js --natural-timeout
```

The regression compiles a C# helper with the system .NET Framework compiler.
It verifies the host's PID before posting synthetic VERSION_4 callbacks and
uses zero-flag `NIM_MODIFY` to probe registration without changing icon fields.
`Shell_NotifyIconGetRect` alone cannot distinguish a hidden icon from a deleted
one. It checks multiple notifications, undefined/misleading `wParam`, unknown
and duplicate callbacks, re-show/reentrant close listeners, and resident Tray
preservation.

Local Windows 10 x64 build 19045 verification passed both process modes using a
targeted rebuild of `notification.cc` linked with retained runtime objects and
libraries. Active temporary icons had no tray position; terminal callbacks left
all tested notification IDs unregistered while the resident Tray stayed
registered. This is native Shell API evidence, not an expanded-overflow pixel
inspection. An optional natural-expiration run did not receive a real Shell
timeout within 120 seconds; no notification banner was observed. Synthetic
timeout/click verification is not proof of natural delivery or a physical user
click. Windows 11, the original packaged OMP Desktop, a full-tree rebuild, and
a published Windows runtime were not verified for this change.


### safeStorage

Source builds replace the fixed-key XOR backend reported in
[issue #6](https://github.com/iris-cat-dev/mini-electron/issues/6).

- **Windows:** uses `CryptProtectData` / `CryptUnprotectData` with current-user
  DPAPI protection and no UI prompts. `isEncryptionAvailable()` returns false
  before app readiness, and only returns true after a successful OS-backed
  encrypt/decrypt probe. Each operation still throws if DPAPI subsequently fails.
  This protects against other users, not other applications running as that user.
- **Other platforms:** no secure backend is implemented; availability is false
  and both encryption and decryption throw. There is no plaintext or fixed-key
  fallback. `setUsePlainTextEncryption()` does not enable one.
- Ciphertext is a native authenticated DPAPI blob, without a `v10`/`v11` wrapper
  or application-managed key file. It is not Electron's profile-key ciphertext
  format. Legacy fixed-key XOR output is rejected rather than silently migrated;
  applications must obtain and securely store replacement values.
- Strings use UTF-8 with explicit lengths, including Unicode and embedded NULs.
  Encrypting an empty string produces a DPAPI blob. Decrypting an empty Buffer
  returns `''` when encryption is available; non-Buffer arguments and malformed
  or authentication-failing ciphertext throw.

After rebuilding on Windows, run the application-mode regression (requires
Windows PowerShell for independent .NET DPAPI interoperability checks):

```sh
out/windows-x64/mini-electron.exe --app=test/safe-storage-smoke.js
```

Windows native verification on 2026-10-23 passed the actual application-mode
regression against the current DPAPI implementation, including independent
`.NET ProtectedData` exchange in both directions, ASCII/Unicode/empty/embedded-NUL
values, malformed and legacy-XOR ciphertext rejection, and persisted decryption
after a process restart with another application profile. Only synthetic values
were used. Cross-user decryption and Windows 11 were not exercised.
This was a targeted Windows x64 Release compile/link with retained native
libraries, not a new published Windows runtime; existing release assets are not
updated by a source checkout.

### Preload module scope

The shared Windows/macOS preload runner gives each session and window preload
its own function scope. Electron APIs are obtained with `require('electron')`;
the wrapper does not inject an `electron` parameter. This fixes
[issue #5](https://github.com/iris-cat-dev/mini-electron/issues/5), where
`electron-log@5.4.4`'s top-level `let electron` collided with that parameter.
Syntax and runtime failures still emit `webContents`' `preload-error` with the
source filename and do not prevent later preloads from running.

After rebuilding, run the native regression on either platform:

```sh
out/mac-arm64/mini-electron test/preload-scope-smoke.js
./out/windows-x64/runtime-dist/electron.exe test/preload-scope-smoke.js
```

The regression covers `let`/`const`/`var` Electron imports, independent session,
window, and page bindings, IPC, navigation/reload, and intentional preload
failures with context isolation enabled and disabled. A targeted macOS native
build also ran unmodified `electron-log@5.4.4` with
`log.initialize({ spyRendererConsole: true })`: two windows and three document
loads each delivered all six renderer logs to the main logger without a
`preload-error`. This was a targeted compile/link against retained native build
artifacts, not a successful full-tree rebuild. The full-build attempt stopped in
Blink's `storage_controller.cc` on an incomplete `InspectorDOMStorageAgent` type.
The existing IPC frame smoke passed; an additional single-process smoke on the
targeted executable failed because renderer and host PIDs differed. These checks
do not establish single-process compatibility or Windows packaged-app acceptance.

Windows native verification on 2026-10-23 also found and repaired the separate
DevTools-free console path: Windows now installs a stateless native V8 console
delegate for `log`/`info`/`warn`/`error`/`debug`, forwards the actual severity and
source location, and publishes `app`'s `web-contents-created` event so logging
libraries can subscribe before page output. It does not enable Inspector or CDP.
Creation listeners that destroy contents or throw abort owner construction safely
and preserve the original exception. Root-display resize is now ACK-driven and
asynchronous, avoiding a Blink wait for a future frame during hidden-window load.

The targeted native executable passed:
- `test/preload-scope-smoke.js` in default and `--single-process` modes.
- `test/console-message-smoke.js` in both modes: 72 exactly-once messages per run,
  standard levels, document URLs/lines, main/iframe, hidden-window resize,
  concurrent windows, navigation/reload, and native argument formatting.
- `test/web-contents-created-smoke.js` in both modes: destroy/throw reentrancy,
  owner cleanup, and subsequent real BrowserWindow/BrowserView operation.
- `test/electron-log-smoke.js` with unmodified npm `electron-log@5.4.4` and the exact
  `log.initialize({ spyRendererConsole: true })` initialization in both modes:
  four windows and 12 document loads per run, context isolation on/off, all 24
  explicit IPC and console-spy logs received, no unexpected preload errors.
- `test/ipc-frame-smoke.js` and `test/safe-storage-smoke.js`.

The electron-log consumer regression requires that package through normal Node
module resolution. From the repository root in a Bash-compatible shell, using a
**rebuilt** Windows executable:

```sh
npm install --no-save --prefix out/verification/issue5-deps electron-log@5.4.4
NODE_PATH=./out/verification/issue5-deps/node_modules ./out/windows-x64/runtime-dist/electron.exe --app=test/electron-log-smoke.js
NODE_PATH=./out/verification/issue5-deps/node_modules ./out/windows-x64/runtime-dist/electron.exe --single-process --app=test/electron-log-smoke.js
```

Verification limits: 13 current native translation units were rebuilt and linked
with retained V8/Blink/Node libraries; this is not a full-tree rebuild or a
published Windows release. The full local build stopped at pinned ANGLE checkout
preparation. A separate `windows-resize-presentation-smoke.js` single-process
stress still reports transient white backing samples during native sizing; that
failure was observed before and after the asynchronous resize change and is not
claimed fixed. The original packaged OMP Desktop was not run. Local commands,
exit codes, package integrity and binary hashes are under
`out/verification/issue5-current-main/`.

After rebuilding, run the native regressions above, then validate the real OMP
Desktop package with its normal logging initialization and unmodified preload.
Keep preload execution and `preload-error` reporting enabled. Old Windows
`0.1.17`/`0.1.18` download artifacts do not acquire these source fixes.

### macOS lifecycle and diagnostics regressions

Runtime `0.1.29` also installs the DevTools-free console delegate on macOS and
captures source locations from the actual owning V8 isolate without Inspector.
Native creation events preserve destroy/throw reentrancy. Metal completion only
unlocks a registry lookup when `getPtrLocked()` returned a live owner; missing
IDs have already been unlocked by that lookup. Lock assertions remain enabled.
Renderer creation failures throw rather than leaving PID-zero contents loading.
Private POSIX shared-memory validation uses the actual Darwin page size.

```sh
ninja -C out/mac-arm64 -j 8 mini_electron_navigation_lifetime_smoke \
  mini_electron_renderer_memory_pressure_smoke
out/mac-arm64/mini_electron_navigation_lifetime_smoke
out/mac-arm64/mini_electron_renderer_memory_pressure_smoke
out/mac-arm64/mini-electron test/console-message-smoke.js
out/mac-arm64/mini-electron --single-process test/console-message-smoke.js
out/mac-arm64/mini-electron test/web-contents-created-smoke.js
out/mac-arm64/mini-electron --single-process test/web-contents-created-smoke.js
out/mac-arm64/mini-electron test/mac-renderer-fd-remap-smoke.js
out/mac-arm64/mini-electron test/mac-pre-oom-snapshot-smoke.js
```

Run snapshot cases in fresh, isolated processes with sufficient real free-page
headroom; parallel workloads can correctly trigger a refusal. The same snapshot
script accepts `--disabled`, `--invalid`, `--storage-budget`, `--file-refusal`, and
`--early-close`; it verifies a real constructor node/retaining edge, once-only
results, actual OS exits, and cancellation cleanup, not profiler mocks.
See [macOS policy and privacy](MACOS.md#renderer-memory-pressure-and-local-pre-oom-diagnostics)
and [the packaged-runtime record](VERIFICATION.md#macos-runtime-0129-2026-10-30).

## Windows popup widget lifetime

Native HTML select menus must finish closing their Blink widget before releasing
`WidgetHost`, the browser-side endpoint used to obtain a drawing surface. Closing
a popup asks Blink to shut down first; native-window destruction uses the same
handoff. Once closing begins, pending size updates no longer target the popup
widget. A queued drawing request for a detached delegate is discarded. A live
request whose host has disconnected reports failure once and stops retrying that
endpoint; attaching a replacement delegate enables drawing requests again.
On Windows, a published software frame invalidates its damaged popup area so the
native window paints from the completed bitmap, even if it did not exist when
the compositor was created.

`test/windows-popup-frame-sink-smoke.js` checks ordinary menu use against a
rebuilt runtime. It sends trusted input only to the fixture's `WebContents` and
uses a read-only Win32 probe to count that renderer's native popup windows.

| Scenario | Observable result |
| --- | --- |
| Create the main window | Captured pixels match the requested blue background. |
| Open and dismiss a select menu | One visible native popup appears, then no popup window remains. |
| Change the background after dismissal | Captured pixels match the new red background. |
| Reopen the menu and destroy its owner | The popup closes; a replacement window paints correctly. |

Run the fixture in both the default sandboxed process mode and
`--single-process`, with `--disable-gpu` for the software-rendering check.
Prepare the following isolation before starting either process:

- **Distribution**: Copy the complete rebuilt runtime to a uniquely owned directory.
  Stage the fixture as `resources/app/main.js` with a unique package name before
  startup; never stage it into an installed application.
- **Profile**: Give the child isolated `USERPROFILE`, `HOME`, `APPDATA`,
  `LOCALAPPDATA`, `TEMP` and `TMP` directories. Pass only required system and
  fixture environment variables, not credentials or proxy settings.
- **Desktop**: Set `MINI_POPUP_SMOKE_DESKTOP` to the actual owned desktop name.
  The fixture accepts `OMPVerification_` followed by 32 lowercase hexadecimal
  characters. It accepts `Default` only on an isolated GitHub-hosted Windows
  runner, and checks the actual desktop before creating its window.
- **Evidence**: Set `MINI_POPUP_SMOKE_OUTPUT` to an absolute owned output directory.
  The fixture saves each main-window PNG before checking its pixels.
  On an isolated GitHub-hosted runner's `Default` desktop it also captures the
  fixture popup's option area on first open and reopen after detecting
  painted option text. Inspect those PNGs for both readable options.
  Screen capture is disabled on private desktops to avoid reading another desktop.

This normal-use smoke is not a stress reproducer. Its software-rendered captures
do not qualify physical input, GPU presentation, macOS, or full Desktop startup.
The LayerTreeView unit regressions separately cover detached callbacks,
host-disconnected terminal state, and replacement-delegate recovery.

## Trusted single-process UI mode

Source builds support an opt-in mode for packaged or otherwise trusted UI.
The application host and all WebContents run in one OS process, with one shared
Blink rendering thread and separate page JavaScript contexts. The default remains
one sandboxed renderer process per WebContents.

```sh
out/windows-x64/mini-electron.exe --single-process --app=/path/to/main.js
```

An application can select the same mode before creating its first BrowserWindow,
BrowserView, webview, or other WebContents:

```js
const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('single-process');

app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 480, height: 320 });
  window.loadFile('index.html');
});
```

The choice is process-wide and fixed when the first WebContents is constructed.
It is not a per-window `webPreferences` setting; `sandbox: false` alone does not
select it, and `sandbox: true` cannot isolate a window in single-process mode.
`webContents.getProcessId()` returns the host PID and preload `process.sandboxed`
is `false`. Context isolation and the existing preload `electron` API remain
available; this mode does not enable unrestricted Node `require()` inside pages
or preload scripts.

Commands, events and renderer replies retain the normal asynchronous client
interface but move through in-process task delivery rather than serialized
renderer command pipes. Windows GPU/capture and guest mappings take owned local
references synchronously. Closing one view does not shut down the shared engine;
the engine, compositor and Blink isolates stop before Node's V8 platform is
disposed at application exit.

There is no renderer OS sandbox or crash isolation in this mode. A native page
crash terminates the application, and a long-running script can block every page
on the shared Blink thread. Explicit `child_process`, utility-process and Node
Worker operations keep their normal semantics. This reduces renderer-process
startup and fixed per-process overhead; it does not remove Blink/V8 from the
binary, and no memory-saving percentage is promised.

Windows runtime regressions:

```sh
out/windows-x64/stage/mini-electron.exe --single-process --app=test/single-process-smoke.js
MINI_SINGLE_PROCESS_API=1 out/windows-x64/stage/mini-electron.exe --app=test/single-process-smoke.js
MINI_SINGLE_PROCESS_EXPECT_DEFAULT=1 out/windows-x64/stage/mini-electron.exe --app=test/single-process-smoke.js
```

The smoke checks real process IDs, preload isolation, JavaScript dialogs,
bidirectional IPC, same-origin storage in distinct session partitions, rendered
pixels, cancellation of pending work, surviving-window behavior, and reopening
after all windows close. It passed with CLI/API selection, GPU and software
rendering, and the unchanged default process model on Windows.

Additional single-process checks passed `execute-javascript-smoke.js`,
`ipc-frame-smoke.js`, `windows-companion-smoke.js` (real desktop pixels, alpha,
focus and taskbar transitions), and `webgl-smoke.js` (including Dedicated Worker
OffscreenCanvas). The full GPU compositor/VSync smoke did not pass: this session
selects a timer clock in both process modes, rather than hardware DXGI/DWM VSync.
The previously recorded `websocket-smoke.js` text/binary failure is fixed in the
current Windows source build: the bundled curl decoder now preserves FIN and
the original message type across continuation and interleaved control frames.
The actual text/binary, ping/pong and close smoke passes in both process modes.
The macOS source path is integrated but has not been built or run for this change.

## Cross-origin images

The session broker distinguishes embedding an image from reading its contents.
A bodyless `GET` with image resource type, image destination and `no-cors` mode
can display a cross-origin image without `Access-Control-Allow-Origin`. The
broker checks Cross-Origin-Resource-Policy and marks the result opaque for Blink.
An intervening cross-origin redirect taints the canvas even if the final URL is
same-origin. Use `crossorigin="anonymous"` with server CORS approval for pixel
access. This exception does not apply to JavaScript `fetch()` or XHR.

Private-network authorization and DNS pinning still apply at each hop. A
transparent proxy that synthesizes reserved addresses (e.g. `198.18.0.0/15`)
can still trigger a private-network preflight from an application scheme.
Use real-address DNS for public hosts rather than treating the reserved range
as public or disabling `webSecurity`.

Run `out/windows-x64/mini-electron.exe --app=test/cross-origin-image-smoke.js`
with and without `--single-process`. The fixture uses two loopback origins, an
application protocol and an opaque document; it requires no external service.

## Windows HTTPS/WSS certificate trust

Source builds initialize native Session HTTPS and WSS broker connections through
one TLS configuration: certificate-chain verification (`CURLOPT_SSL_VERIFYPEER=1`)
and hostname verification (`CURLOPT_SSL_VERIFYHOST=2`) stay enabled. On Windows,
`CURLSSLOPT_NATIVE_CA` imports the Windows ROOT certificate store into the
OpenSSL-compatible TLS backend. Failure to configure a handle rejects its creation;
failure to validate a certificate rejects the connection.

The Windows `0.1.37` broker left both CAfile and CApath unset without enabling
native roots. The bundled curl `8.5.0-DEV` / BoringSSL therefore rejected valid
public certificates with curl error `60`, while WSS surfaced abnormal close `1006`.
Node's bundled roots are a separate trust source; successful Node or Chrome
connections do not establish that the native broker has loaded any CA roots.

Windows runtime `0.1.41` includes this fix; older immutable release archives are
not replaced. See the [original Windows TLS qualification](VERIFICATION.md#windows-native-httpswss-ca-trust-2026-11-12)
for before/after behavior, invalid-certificate rejection and the Fake-IP DNS
authorization boundary, and the [release qualification](VERIFICATION.md#windows-runtime-0141-2026-11-13)
for the final runtime/PDB pair. No macOS runtime verification is implied.

## WebSocket receive backpressure

Received payload credit stays outstanding through native assembly, browser tasks,
IPC, renderer tasks and Blink delivery. It returns only after native payload
destruction and consumption, or explicit cancellation. An unread WebSocketStream
holds credit until its reader resumes; paused documents do not shift unbounded
payloads into another task or MessageEvent queue.

Each WebContents has an 8 MiB ordinary receive window and a 68 MiB hard aggregate
credit ceiling. One fragmented message may borrow the oversize reserve so the
existing 60 MiB individual-message limit can complete. Every message costs at
least 4 KiB of credit, including empty messages. These are payload-accounting
limits, not a promise that process commit equals the credited byte count.
Separate windows have independent budgets even when they share a Session.
Document replacement, iframe detachment, cancellation and disposal retire the
owning document's reservations without releasing another renderer's credit.

Run the actual native-runtime smokes in the default process mode, and the two
lifecycle smokes again with `--single-process`:

```sh
out/windows-x64/stage/mini-electron.exe --app=test/websocket-smoke.js
out/windows-x64/stage/mini-electron.exe --app=test/websocket-backpressure-smoke.js
out/windows-x64/stage/mini-electron.exe --app=test/websocket-receive-lifecycle-smoke.js
out/windows-x64/stage/mini-electron.exe --app=test/websocket-frame-retirement-smoke.js
```

Windows verification covers blocked-producer progress/resumption, exact-60-MiB
fragmentation with an empty final continuation, empty messages, aggregate sockets,
unread stream cancellation, repeated navigation and iframe removal. Shared macOS
sources changed, but this repair has not been built or exercised on macOS.
