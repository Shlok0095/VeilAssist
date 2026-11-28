// Copyright (c) 2026 VeilAssist. All rights reserved.
// Windows-only, in-process window probe for lightweight meeting detection.
//
// WHY: the detector used to spawn `powershell.exe` + a C# compile (Add-Type) every 2.5 s while the overlay was visible
// (and a second PowerShell scan whenever the foreground window was not a meeting). Measured on a real run: ~15 points of
// total system CPU, forever, for answers that Win32 can give in well under a millisecond. This module reads the same
// facts (foreground window title / owning process, visible top-level windows) through `koffi`, which the app already
// uses for hotkeys, in-process. It is a faithful port of the two scripts it replaces, rule for rule:
//   - foreground:  PS_FOREGROUND            in lib/meetingForegroundWindows.js
//   - visible scan: lib/meetingScanMeet.ps1 (SaVisibleMeetingScan.Scan)
// The classification of what a title means stays where it was (classifyForegroundMeeting). Every function here returns
// `undefined` when the probe is unavailable, and the caller then uses the original PowerShell path unchanged.

const TEAMS_CORE = new Set(['ms-teams', 'teams', 'msteams'])
const BROWSERS = new Set([
  'chrome', 'chrome_proxy', 'msedge', 'msedge_proxy', 'brave', 'opera', 'vivaldi', 'firefox', 'waterfox', 'zen', 'arc',
])
const MAX_PARENT_STEPS = 18
const TITLE_CHARS = 640

// ---------------------------------------------------------------------------------------------------------------
// Pure rules (ported from the scripts; unit-tested without Win32)
// ---------------------------------------------------------------------------------------------------------------

/** `Path.GetFileNameWithoutExtension(name).ToLower()` */
function exeStem(fileName) {
  const s = String(fileName || '')
  const dot = s.lastIndexOf('.')
  return (dot > 0 ? s.slice(0, dot) : s).toLowerCase()
}

/**
 * Foreground path (PS_FOREGROUND): walk the parent chain from the window's process.
 * A Teams process wins immediately; otherwise the first browser seen on the way up is used.
 * @param {number} pid
 * @param {Map<number, { name: string, ppid: number }>} snap
 */
function resolveForegroundProcessName(pid, snap) {
  let p = ''
  let browserHit = ''
  if (pid) {
    let cur = pid
    let steps = 0
    while (cur > 0 && steps++ < MAX_PARENT_STEPS) {
      const wp = snap.get(cur)
      if (!wp) break
      const exe = exeStem(wp.name)
      if (TEAMS_CORE.has(exe)) {
        p = exe
        break
      }
      if (BROWSERS.has(exe) && !browserHit) browserHit = exe
      const pp = wp.ppid
      if (pp <= 0 || pp === cur) break
      cur = pp
    }
    if (!p && browserHit) p = browserHit
  }
  return p
}

/**
 * Scan path (SaVisibleMeetingScan.ResolveExeFromPid): same walk, but a Teams process returns at once, and afterwards the
 * window's own process is checked first (Teams / browser / WebView2), then the first browser found up the chain.
 */
function resolveScanProcessName(pidInit, snap) {
  let pid = pidInit
  if (pid <= 0) return ''
  let browserCandidate = ''
  for (let step = 0; step < MAX_PARENT_STEPS && pid > 0; step++) {
    const row = snap.get(pid)
    if (!row) break
    const low = exeStem(row.name)
    if (!low) break
    if (TEAMS_CORE.has(low)) return low
    if (BROWSERS.has(low) && !browserCandidate) browserCandidate = low
    pid = row.ppid
  }
  const own = snap.get(pidInit)
  if (own) {
    const n = exeStem(own.name)
    if (TEAMS_CORE.has(n) || BROWSERS.has(n) || n === 'msedgewebview2') return n
  }
  return browserCandidate
}

const RX_CODE = /\b[a-z]{3}-[a-z]{4}-[a-z]{3}\b/i
const RX_MEET_LEAD = /^meet\s*[-–—]/i
const RX_CODE_ONLY = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i
const RX_TEAMS_URL = /\bteams\.(microsoft|live)\.com\b/i

function isBlank(s) {
  return s == null || String(s).trim() === ''
}

/** SaVisibleMeetingScan.LooksLikeMeet */
function looksLikeMeet(t, proc) {
  if (isBlank(t)) return false
  const s = String(t)
  const trim = s.trim()
  const p = String(proc || '').toLowerCase().replace(/\.exe/g, '')
  if (/meet\.google/i.test(s)) return true
  if (/\bgoogle meet\b/i.test(s)) return true
  if (RX_MEET_LEAD.test(trim)) return true
  if (/\|\s*Google Meet\s*$/i.test(trim)) return true
  if (/\s[-–—|]\s*Google Meet\s*$/i.test(trim)) return true
  if (RX_CODE.test(s) && /\bmeet\b/i.test(s)) return true
  if (RX_CODE_ONLY.test(trim)) return true
  if (p === 'chrome_proxy' || p === 'msedge_proxy') {
    if (/^google meet(\s*[-–—|]|$)/i.test(trim)) return true
    if (/^in call\b/i.test(trim)) return true
  }
  return false
}

/** SaVisibleMeetingScan.TeamsTitleHint */
function teamsTitleHint(t) {
  if (isBlank(t)) return false
  const s = String(t)
  if (/microsoft teams/i.test(s)) return true
  if (RX_TEAMS_URL.test(s)) return true
  if (/\|\s*Microsoft Teams\b/i.test(s)) return true
  if (/^Microsoft Teams\s*\|/i.test(s)) return true
  return false
}

/** SaVisibleMeetingScan.IsTeamsWindow */
function isTeamsWindow(title, proc) {
  if (isBlank(title) && isBlank(proc)) return false
  const p = String(proc || '').toLowerCase()
  const th = teamsTitleHint(title)
  if (TEAMS_CORE.has(p) && !isBlank(title)) return true
  if (p === 'msedgewebview2' && th) return true
  if (BROWSERS.has(p) && th) return true
  return false
}

/**
 * SaVisibleMeetingScan.Scan: first Teams window wins, else the first Meet window. Windows are in Z order (top first).
 * @param {{ title: string, pid: number }[]} windows visible windows that have a title
 * @param {Map<number, { name: string, ppid: number }>} snap
 * @returns {{ title: string, processName: string } | null}
 */
function pickMeetingWindow(windows, snap) {
  let teams = null
  let meet = null
  const procCache = new Map()
  for (const w of windows) {
    let proc = procCache.get(w.pid)
    if (proc === undefined) {
      proc = resolveScanProcessName(w.pid, snap)
      procCache.set(w.pid, proc)
    }
    if (!teams && isTeamsWindow(w.title, proc)) teams = { title: w.title, processName: proc }
    // Some managed Windows setups fail PID->process resolution for visible windows: a strong Meet title still counts.
    if (!meet && looksLikeMeet(w.title, proc) && (BROWSERS.has(proc) || proc === '' || proc === 'msedgewebview2')) {
      meet = { title: w.title, processName: proc }
    }
    if (teams) break // Teams outranks Meet, and the first Teams window is final
  }
  const hit = teams || meet
  return hit ? { title: hit.title.trim(), processName: hit.processName.trim().toLowerCase() } : null
}

// ---------------------------------------------------------------------------------------------------------------
// Win32 (koffi)
// ---------------------------------------------------------------------------------------------------------------

let win = null // { snapshot(), foreground(), visibleWindows() }
let disabled = process.platform !== 'win32'
let failures = 0
const MAX_FAILURES = 3

function loadWin32() {
  if (win) return win
  if (disabled) return null
  try {
    const koffi = require('koffi')
    const user32 = koffi.load('user32.dll')
    const kernel32 = koffi.load('kernel32.dll')

    const EnumProc = koffi.proto('bool __stdcall SaProbeEnumProc(intptr hWnd, intptr lParam)')
    const GetForegroundWindow = user32.func('intptr __stdcall GetForegroundWindow()')
    const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(intptr hWnd, void *lpString, int nMaxCount)')
    const GetWindowThreadProcessId = user32.func('uint __stdcall GetWindowThreadProcessId(intptr hWnd, _Out_ uint *lpdwProcessId)')
    const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr hWnd)')
    const EnumWindows = user32.func('bool __stdcall EnumWindows(SaProbeEnumProc *lpfn, intptr lParam)')

    const ProcessEntry = koffi.struct('SaProbeProcessEntry32W', {
      dwSize: 'uint32',
      cntUsage: 'uint32',
      th32ProcessID: 'uint32',
      th32DefaultHeapID: 'uintptr',
      th32ModuleID: 'uint32',
      cntThreads: 'uint32',
      th32ParentProcessID: 'uint32',
      pcPriClassBase: 'int32',
      dwFlags: 'uint32',
      szExeFile: koffi.array('char16', 260, 'String'),
    })
    const CreateToolhelp32Snapshot = kernel32.func('intptr __stdcall CreateToolhelp32Snapshot(uint32 dwFlags, uint32 th32ProcessID)')
    // The entry is read from a raw buffer (field offsets come from the struct itself): letting koffi decode a whole
    // struct for each of ~400 processes cost ~12 ms per snapshot; reading three fields costs about a tenth of that.
    const Process32FirstW = kernel32.func('bool __stdcall Process32FirstW(intptr hSnapshot, void *lppe)')
    const Process32NextW = kernel32.func('bool __stdcall Process32NextW(intptr hSnapshot, void *lppe)')
    const CloseHandle = kernel32.func('bool __stdcall CloseHandle(intptr hObject)')
    const TH32CS_SNAPPROCESS = 0x2
    const entrySize = koffi.sizeof(ProcessEntry)
    const OFF_PID = koffi.offsetof(ProcessEntry, 'th32ProcessID')
    const OFF_PPID = koffi.offsetof(ProcessEntry, 'th32ParentProcessID')
    const OFF_NAME = koffi.offsetof(ProcessEntry, 'szExeFile')
    const NAME_END = OFF_NAME + 260 * 2

    const titleOf = (hwnd) => {
      const buf = Buffer.alloc(TITLE_CHARS * 2)
      const n = GetWindowTextW(hwnd, buf, TITLE_CHARS)
      return n > 0 ? buf.toString('utf16le', 0, n * 2) : ''
    }
    const pidOf = (hwnd) => {
      const out = [0]
      GetWindowThreadProcessId(hwnd, out)
      return Number(out[0]) || 0
    }

    win = {
      snapshot() {
        const h = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if (!h || h === -1 || h === -1n) throw new Error('process snapshot failed')
        const map = new Map()
        try {
          const raw = Buffer.alloc(entrySize)
          raw.writeUInt32LE(entrySize, 0) // dwSize
          let ok = Process32FirstW(h, raw)
          while (ok) {
            let end = OFF_NAME
            while (end < NAME_END && raw.readUInt16LE(end) !== 0) end += 2
            map.set(raw.readUInt32LE(OFF_PID), {
              name: raw.toString('utf16le', OFF_NAME, end),
              ppid: raw.readUInt32LE(OFF_PPID),
            })
            ok = Process32NextW(h, raw)
          }
        } finally {
          CloseHandle(h)
        }
        return map
      },
      foreground() {
        const hwnd = GetForegroundWindow()
        if (!hwnd) return { title: '', pid: 0 }
        return { title: titleOf(hwnd), pid: pidOf(hwnd) }
      },
      visibleWindows() {
        const out = []
        const cb = koffi.register((hwnd) => {
          try {
            if (!IsWindowVisible(hwnd)) return true
            const title = titleOf(hwnd)
            if (!title) return true
            out.push({ title, pid: pidOf(hwnd) })
          } catch (_) {}
          return true
        }, koffi.pointer(EnumProc))
        try {
          EnumWindows(cb, 0)
        } finally {
          koffi.unregister(cb)
        }
        return out
      },
    }
    return win
  } catch (e) {
    disabled = true
    console.warn('[win32WindowProbe] unavailable, using PowerShell fallback:', e?.message || e)
    return null
  }
}

function guard(fn) {
  const w = loadWin32()
  if (!w) return undefined
  try {
    const r = fn(w)
    failures = 0
    return r
  } catch (e) {
    failures += 1
    if (failures >= MAX_FAILURES) {
      disabled = true
      win = null
      console.warn('[win32WindowProbe] failing repeatedly, using PowerShell fallback:', e?.message || e)
    }
    return undefined
  }
}

/**
 * Foreground window title + owning process (same shape as the PowerShell path).
 * @returns {{ title: string, processName: string } | undefined} undefined = unavailable, use the fallback
 */
function getForegroundWindowInfoNative() {
  return guard((w) => {
    const fg = w.foreground()
    const processName = fg.pid ? resolveForegroundProcessName(fg.pid, w.snapshot()) : ''
    return { title: fg.title.trim(), processName: processName.trim().toLowerCase() }
  })
}

/**
 * First visible Teams / Meet window (same shape as the PowerShell scan).
 * @returns {{ title: string, processName: string } | null | undefined} undefined = unavailable, use the fallback
 */
function scanVisibleMeetingWindowNative() {
  return guard((w) => pickMeetingWindow(w.visibleWindows(), w.snapshot()))
}

module.exports = {
  getForegroundWindowInfoNative,
  scanVisibleMeetingWindowNative,
  // exported for tests
  exeStem,
  resolveForegroundProcessName,
  resolveScanProcessName,
  looksLikeMeet,
  teamsTitleHint,
  isTeamsWindow,
  pickMeetingWindow,
}
