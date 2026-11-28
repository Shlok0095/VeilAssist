// Real-mouse check of the selective-screenshot cropper (Ctrl+Shift+H) on Windows.
//
// It shows the app's real cropper window, then uses real operating-system mouse input (a drag) and asks Windows which
// window owns the point. A sentinel window sits underneath: if the click lands on it, the cropper is click-through.
// This is the bug that made the area impossible to select (the cropper called setOpacity()).
//
// It MOVES THE MOUSE, so it only runs when asked:
//   set VEILASSIST_E2E_MOUSE=1
//   node node_modules/electron/cli.js scripts/e2e-cropper-os-click.cjs        (with ELECTRON_RUN_AS_NODE unset)
const { execFile } = require('child_process')
const path = require('path')

if (process.platform !== 'win32') {
  console.log('SKIPPED: Windows only (it uses Windows hit-testing and mouse input).')
  process.exit(0)
}
if (!process.versions.electron) {
  console.log('SKIPPED: run it with Electron: node node_modules/electron/cli.js scripts/e2e-cropper-os-click.cjs')
  process.exit(0)
}
if (process.env.VEILASSIST_E2E_MOUSE !== '1') {
  console.log('SKIPPED: this test moves the mouse. Set VEILASSIST_E2E_MOUSE=1 to run it.')
  process.exit(0)
}

const { app, screen, BrowserWindow } = require('electron')
const ROOT = path.join(__dirname, '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function ps(script) {
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000 }, (e, out) => resolve(e ? '' : String(out).trim())))
}
const NATIVE = `Add-Type @"
using System; using System.Runtime.InteropServices;
public class M { [StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int e);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f); }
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
  const { CropperWindowHelper } = require(path.join(ROOT, 'lib', 'cropperWindowHelper.cjs'))

  const sentinel = new BrowserWindow({ x: 100, y: 100, width: 700, height: 500, frame: false, show: false })
  await sentinel.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="background:rgb(51,51,85);margin:0"><script>window.__down=0;addEventListener("mousedown",()=>window.__down++)</script></body>'))
  sentinel.show()
  await sleep(400)

  for (const protect of [false, true]) {
    const helper = new CropperWindowHelper()
    helper.preload()
    await sleep(1500)
    helper.setContentProtection(protect)
    const pending = helper.showCropper(10000)
    await sleep(700)
    const win = helper.cropperWindow
    const hwnd = String(win.getNativeWindowHandle().readBigUInt64LE(0))
    const px = (v) => Math.round(v * scale)
    const owner = await ps(`${NATIVE}$p = New-Object M+P; $p.X = ${px(250)}; $p.Y = ${px(220)}; ([M]::GetAncestor([M]::WindowFromPoint($p), 2)).ToInt64()`)
    check(`content protection ${protect ? 'on' : 'off'}: Windows says the cropper owns the point where the drag starts`, owner === hwnd, `owner ${owner}, cropper ${hwnd}`)
    await ps(`${NATIVE}[M]::SetCursorPos(${px(250)}, ${px(220)}); Start-Sleep -Milliseconds 120; [M]::mouse_event(2,0,0,0,0); Start-Sleep -Milliseconds 120; for ($i=1; $i -le 8; $i++) { [M]::SetCursorPos([int](${px(250)} + (${px(650)}-${px(250)})*$i/8), [int](${px(220)} + (${px(460)}-${px(220)})*$i/8)); Start-Sleep -Milliseconds 40 }; [M]::mouse_event(4,0,0,0,0)`)
    const result = await Promise.race([pending, sleep(3000).then(() => null)])
    check(`content protection ${protect ? 'on' : 'off'}: the drag produces a selection`, !!(result && result.width > 100 && result.height > 100), JSON.stringify(result))
    helper.dispose()
    await sleep(300)
  }
  const fell = await sentinel.webContents.executeJavaScript('window.__down')
  check('no click fell through to the window underneath', fell === 0, `sentinel saw ${fell}`)
  sentinel.destroy()
  console.log(failed ? `\n${failed} failed` : '\nall passed')
  app.exit(failed ? 1 : 0)
})
