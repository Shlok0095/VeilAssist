// Real-input check of the selective-screenshot selector (Ctrl+Shift+H) on Windows: the cursor over it and Escape.
//
//   - The OS cursor over the selector is the plain arrow (Natively: cursor-default), never a cross or a custom shape.
//   - A real Escape key press (keybd_event, so it goes through the same RegisterHotKey path as a user's key) closes the
//     selector by itself, with the real lib/hotkeys layer live and the overlay's own Escape (hide overlay) armed. The
//     overlay must NOT hide, and its Escape must be back afterwards.
//   - Nothing took keyboard focus (the foreground window is unchanged).
//
// It MOVES THE MOUSE and sends a key, so it only runs when asked:
//   set VEILASSIST_E2E_MOUSE=1
//   node node_modules/electron/cli.js scripts/e2e-cropper-escape-cursor.cjs        (with ELECTRON_RUN_AS_NODE unset)
const { execFile } = require('child_process')
const path = require('path')

if (process.platform !== 'win32') {
  console.log('SKIPPED: Windows only.')
  process.exit(0)
}
if (!process.versions.electron) {
  console.log('SKIPPED: run it with Electron: node node_modules/electron/cli.js scripts/e2e-cropper-escape-cursor.cjs')
  process.exit(0)
}
if (process.env.VEILASSIST_E2E_MOUSE !== '1') {
  console.log('SKIPPED: this test moves the mouse and presses Escape. Set VEILASSIST_E2E_MOUSE=1 to run it.')
  process.exit(0)
}

const { app, screen, BrowserWindow, globalShortcut } = require('electron')
const ROOT = path.join(__dirname, '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function ps(script) {
  return new Promise((resolve) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 }, (e, out) => resolve(e ? '' : String(out).trim())),
  )
}
const NATIVE = `Add-Type @"
using System; using System.Runtime.InteropServices;
public class M {
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct CI { public int cbSize; public int flags; public IntPtr hCursor; public P pt; }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorInfo(ref CI ci);
  [DllImport("user32.dll")] public static extern IntPtr LoadCursor(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, int flags, int extra);
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int e);
  public static string Shape() { CI ci = new CI(); ci.cbSize = System.Runtime.InteropServices.Marshal.SizeOf(typeof(CI)); GetCursorInfo(ref ci);
    long c = ci.hCursor.ToInt64();
    if (c == LoadCursor(IntPtr.Zero, 32512).ToInt64()) return "arrow";
    if (c == LoadCursor(IntPtr.Zero, 32515).ToInt64()) return "cross";
    if (c == LoadCursor(IntPtr.Zero, 32513).ToInt64()) return "ibeam";
    if (c == LoadCursor(IntPtr.Zero, 32514).ToInt64()) return "wait";
    return "other:" + c; }
  public static void Esc() { keybd_event(0x1B, 0, 0, 0); System.Threading.Thread.Sleep(40); keybd_event(0x1B, 0, 2, 0); }
}
"@
`

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  let failed = 0
  const check = (name, ok, detail = '') => {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`)
    if (!ok) failed += 1
  }
  const scale = screen.getPrimaryDisplay().scaleFactor
  const px = (v) => Math.round(v * scale)

  const hotkeys = require(path.join(ROOT, 'lib', 'hotkeys.js'))
  const { CropperWindowHelper } = require(path.join(ROOT, 'lib', 'cropperWindowHelper.cjs'))

  // The overlay's own Escape (hide overlay) is armed exactly like main arms it while the overlay is on screen.
  let overlayHides = 0
  hotkeys.register('hideOverlay', () => {
    overlayHides += 1
  })
  hotkeys.registerAll()
  hotkeys.setOverlayActive(true)
  check('setup: the overlay claims Escape while it is on screen', globalShortcut.isRegistered('Escape'))

  const helper = new CropperWindowHelper()
  helper.preload()
  await sleep(1500)

  const fgBefore = await ps(`${NATIVE}[M]::GetForegroundWindow().ToInt64()`)
  const pending = helper.showCropper(15000)
  await sleep(800)

  await ps(`${NATIVE}[M]::SetCursorPos(${px(300)}, ${px(300)}); Start-Sleep -Milliseconds 80; [M]::SetCursorPos(${px(320)}, ${px(310)})`)
  await sleep(250)
  const shape = await ps(`${NATIVE}[M]::Shape()`)
  check('cursor over the selector is the plain arrow', shape === 'arrow', `shape ${shape}`)
  const fgDuring = await ps(`${NATIVE}[M]::GetForegroundWindow().ToInt64()`)
  check('the selector did not take keyboard focus', fgDuring === fgBefore, `before ${fgBefore}, during ${fgDuring}`)

  // A drag in progress: the cursor is still the arrow, and a thin sliver (one side tiny) clears the selection and keeps
  // the selector up instead of capturing the whole screen.
  await ps(`${NATIVE}[M]::SetCursorPos(${px(300)}, ${px(300)}); Start-Sleep -Milliseconds 100; [M]::mouse_event(2,0,0,0,0); Start-Sleep -Milliseconds 100; for ($i=1; $i -le 6; $i++) { [M]::SetCursorPos(${px(300)} + ${px(40)}*$i, ${px(300)} + 1); Start-Sleep -Milliseconds 40 }`)
  const dragShape = await ps(`${NATIVE}[M]::Shape()`)
  check('cursor during a drag is still the plain arrow', dragShape === 'arrow', `shape ${dragShape}`)
  await ps(`${NATIVE}[M]::mouse_event(4,0,0,0,0)`)
  const sliver = await Promise.race([pending.then((v) => ({ v })), sleep(900).then(() => 'still-open')])
  check('a thin sliver clears the selection and the selector stays up (it does not capture the screen)', sliver === 'still-open', JSON.stringify(sliver))

  // Escape in the middle of a second drag cancels it.
  await ps(`${NATIVE}[M]::SetCursorPos(${px(300)}, ${px(300)}); Start-Sleep -Milliseconds 100; [M]::mouse_event(2,0,0,0,0); Start-Sleep -Milliseconds 100; for ($i=1; $i -le 4; $i++) { [M]::SetCursorPos(${px(300)} + ${px(50)}*$i, ${px(300)} + ${px(40)}*$i); Start-Sleep -Milliseconds 40 }`)
  await ps(`${NATIVE}[M]::Esc()`)
  const result = await Promise.race([pending.then((v) => ({ v })), sleep(2500).then(() => 'timeout')])
  await ps(`${NATIVE}[M]::mouse_event(4,0,0,0,0)`)
  check('a real Escape closes the selector by itself, even in the middle of a drag', result !== 'timeout' && result.v === null, JSON.stringify(result))
  check('the selector window is hidden afterwards', !helper.cropperWindow || !helper.cropperWindow.isVisible())
  check('Escape did not also hide the overlay', overlayHides === 0, `${overlayHides} hide(s)`)
  await sleep(300)
  check('afterwards Escape belongs to the overlay again', globalShortcut.isRegistered('Escape'))

  await ps(`${NATIVE}[M]::Esc()`)
  await sleep(500)
  check('the overlay Escape works after the selector closed', overlayHides === 1, `${overlayHides} hide(s)`)

  // A second round proves nothing stayed behind (no stuck lock, no stuck shortcut).
  const second = helper.showCropper(15000)
  await sleep(700)
  await ps(`${NATIVE}[M]::Esc()`)
  const r2 = await Promise.race([second.then((v) => ({ v })), sleep(2500).then(() => 'timeout')])
  check('a second selector opens and closes with Escape too', r2 !== 'timeout' && r2.v === null, JSON.stringify(r2))

  helper.dispose()
  hotkeys.unregisterAll()
  console.log(failed ? `\n${failed} failed` : '\nall passed')
  app.exit(failed ? 1 : 0)
})
