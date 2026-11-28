// Copyright (c) 2026 VeilAssist. All rights reserved.
/**
 * The meeting detector used to spawn PowerShell (+ a C# compile, + WMI per window) on a timer; it now reads the same
 * facts in-process (lib/win32WindowProbe.js). This pins:
 *   - the rules ported from meetingScanMeet.ps1 (Teams outranks Meet, process resolution, title rules),
 *   - the wiring (native first, PowerShell only as the fallback, no foreground script),
 *   - a live smoke check on the real desktop (Windows only).
 *
 *   node --test scripts/test-win32-window-probe.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const probe = require(path.join(root, 'lib', 'win32WindowProbe.js'))
const fgSrc = fs.readFileSync(path.join(root, 'lib', 'meetingForegroundWindows.js'), 'utf8')

const snap = (rows) => new Map(rows.map(([pid, name, ppid]) => [pid, { name, ppid }]))

test('exeStem matches Path.GetFileNameWithoutExtension(...).ToLower()', () => {
  assert.equal(probe.exeStem('Chrome.EXE'), 'chrome')
  assert.equal(probe.exeStem('ms-teams.exe'), 'ms-teams')
  assert.equal(probe.exeStem('weird.name.exe'), 'weird.name')
  assert.equal(probe.exeStem('noext'), 'noext')
  assert.equal(probe.exeStem(''), '')
})

test('scan: parent walk returns Teams core immediately', () => {
  const s = snap([
    [10, 'ms-teams.exe', 5],
    [11, 'msedgewebview2.exe', 10],
  ])
  // pid 11 -> parent 10 is ms-teams: the C# loop returns it before the own-process check
  assert.equal(probe.resolveScanProcessName(11, s), 'ms-teams')
})

test('scan: own process wins over a browser candidate found higher up (WebView2 / browser / Teams only)', () => {
  const s = snap([
    [50, 'chrome.exe', 0],
    [51, 'msedgewebview2.exe', 50],
  ])
  assert.equal(probe.resolveScanProcessName(51, s), 'msedgewebview2')
  const t = snap([
    [60, 'explorer.exe', 0],
    [61, 'notepad.exe', 60],
  ])
  assert.equal(probe.resolveScanProcessName(61, t), '', 'an ordinary app resolves to no process')
  const u = snap([
    [70, 'chrome.exe', 0],
    [71, 'helper.exe', 70],
  ])
  assert.equal(probe.resolveScanProcessName(71, u), 'chrome', 'the browser above is the candidate')
})

test('scan: missing process, pid 0 and cycles never hang or throw', () => {
  assert.equal(probe.resolveScanProcessName(0, new Map()), '')
  assert.equal(probe.resolveScanProcessName(999, new Map()), '')
  const loop = snap([
    [1, 'a.exe', 2],
    [2, 'b.exe', 1],
  ])
  assert.equal(probe.resolveScanProcessName(1, loop), '')
  assert.equal(probe.resolveForegroundProcessName(1, loop), '')
})

test('foreground resolution (the opt-in path) keeps the original rules: Teams wins, else first browser, stops at a self-parent', () => {
  const s = snap([
    [100, 'chrome.exe', 99],
    [99, 'explorer.exe', 0],
    [200, 'ms-teams.exe', 5],
    [300, 'app.exe', 300],
  ])
  assert.equal(probe.resolveForegroundProcessName(100, s), 'chrome')
  assert.equal(probe.resolveForegroundProcessName(200, s), 'ms-teams')
  assert.equal(probe.resolveForegroundProcessName(300, s), '')
  assert.equal(probe.resolveForegroundProcessName(0, s), '')
})

test('Meet title rules (SaVisibleMeetingScan.LooksLikeMeet)', () => {
  const yes = [
    ['abc-defg-hij | Google Meet', 'chrome'],
    ['Meet - abc-defg-hij', 'msedge'],
    ['Meet – Weekly', 'chrome'],
    ['meet.google.com/abc-defg-hij - Google Chrome', 'chrome'],
    ['abc-defg-hij', 'chrome'],
    ['Project sync - Google Meet', 'chrome'],
    ['Google Meet - In call', 'chrome_proxy'],
    ['In call - Standup', 'msedge_proxy'],
  ]
  for (const [t, p] of yes) assert.equal(probe.looksLikeMeet(t, p), true, `${t} / ${p}`)
  const no = [
    ['Random doc - Google Docs', 'chrome'],
    ['', 'chrome'],
    ['   ', 'chrome'],
    ['In call - Standup', 'chrome'], // only the installed-PWA proxies treat "In call" as Meet
    ['Meetings overview', 'chrome'],
  ]
  for (const [t, p] of no) assert.equal(probe.looksLikeMeet(t, p), false, `${t} / ${p}`)
})

test('Teams rules (TeamsTitleHint / IsTeamsWindow)', () => {
  assert.equal(probe.isTeamsWindow('Weekly sync | Microsoft Teams', 'msedge'), true)
  assert.equal(probe.isTeamsWindow('Microsoft Teams | Chat', 'chrome'), true)
  assert.equal(probe.isTeamsWindow('x - teams.microsoft.com', 'firefox'), true)
  assert.equal(probe.isTeamsWindow('Microsoft Teams', 'msedgewebview2'), true)
  assert.equal(probe.isTeamsWindow('Anything at all', 'ms-teams'), true, 'the Teams desktop process needs only a title')
  assert.equal(probe.isTeamsWindow('', 'ms-teams'), false)
  assert.equal(probe.isTeamsWindow('Microsoft Teams', 'notepad'), false, 'a title alone is not enough outside browsers / WebView2')
  assert.equal(probe.isTeamsWindow('', ''), false)
})

test('pickMeetingWindow: Teams outranks Meet, Z order decides among equals, non-browsers are ignored', () => {
  const s = snap([
    [1, 'chrome.exe', 0],
    [2, 'msedge.exe', 0],
    [3, 'notepad.exe', 0],
    [4, 'ms-teams.exe', 0],
  ])
  const meet = { title: 'abc-defg-hij | Google Meet', pid: 1 }
  const teams = { title: 'Weekly | Microsoft Teams', pid: 2 }
  const notepadMeet = { title: 'Google Meet notes', pid: 3 }
  assert.deepEqual(probe.pickMeetingWindow([meet, teams], s), { title: 'Weekly | Microsoft Teams', processName: 'msedge' }, 'Teams below Meet in Z order still wins')
  assert.deepEqual(probe.pickMeetingWindow([meet], s), { title: 'abc-defg-hij | Google Meet', processName: 'chrome' })
  // An ordinary app resolves to '' (like the original ResolveExeFromPid), and a strong Meet title with an unresolved process is
  // accepted on purpose (managed machines where the pid cannot be resolved), so this window still counts: parity, not a bug.
  assert.deepEqual(probe.pickMeetingWindow([notepadMeet], s), { title: 'Google Meet notes', processName: '' })
  assert.deepEqual(probe.pickMeetingWindow([{ title: 'Anything', pid: 4 }], s), { title: 'Anything', processName: 'ms-teams' })
  assert.equal(probe.pickMeetingWindow([], s), null)
  // unresolved process + a strong Meet title still counts (managed machines where the pid cannot be resolved)
  assert.deepEqual(probe.pickMeetingWindow([{ title: 'abc-defg-hij | Google Meet', pid: 9999 }], s), { title: 'abc-defg-hij | Google Meet', processName: '' })
  const first = { title: 'aaa-bbbb-ccc | Google Meet', pid: 1 }
  const second = { title: 'ddd-eeee-fff | Google Meet', pid: 2 }
  assert.equal(probe.pickMeetingWindow([first, second], s).title, first.title, 'the first (topmost) Meet window wins')
})

test('wiring: the scan goes native first; PowerShell is only the fallback; no foreground script remains', () => {
  assert.match(fgSrc, /require\('\.\/win32WindowProbe'\)/)
  assert.match(fgSrc, /win32WindowProbe\.scanVisibleMeetingWindowNative\(\)/)
  assert.match(fgSrc, /if \(native !== undefined\) \{[\s\S]*?setImmediate\(\(\) => cb\(null, native\)\)/, 'a result (even null) is used; only undefined falls back')
  assert.match(fgSrc, /meetingScanMeet\.ps1/, 'the PowerShell scan stays as the fallback')
  assert.doesNotMatch(fgSrc, /PS_FOREGROUND/, 'the foreground script never compiled and is gone')
  assert.doesNotMatch(fgSrc, /-TypeDefinition|DllImport/, 'no inline C# remains in the detector')
})

test('decision pinned: foreground classification stays off (it would change which meetings toast); flip it deliberately', () => {
  assert.match(fgSrc, /const FOREGROUND_CLASSIFICATION = false/)
  const { getForegroundWindowInfo, MEETING_POLL_MS } = require(path.join(root, 'lib', 'meetingForegroundWindows.js'))
  assert.equal(MEETING_POLL_MS, 2500, 'the poll cadence is unchanged')
  return new Promise((resolve) => {
    getForegroundWindowInfo((err, info) => {
      assert.equal(err, null)
      assert.deepEqual(info, { title: '', processName: '' }, 'same observable behaviour as before: no foreground information')
      resolve()
    })
  })
})

test('live: on Windows the native scan answers in-process, fast, and with a well-formed result', { skip: process.platform !== 'win32' }, () => {
  const t0 = process.hrtime.bigint()
  const r = probe.scanVisibleMeetingWindowNative()
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  assert.notEqual(r, undefined, 'koffi probe is available (otherwise the 25 s PowerShell scan would run every poll)')
  if (r !== null) {
    assert.equal(typeof r.title, 'string')
    assert.equal(typeof r.processName, 'string')
    assert.equal(r.processName, r.processName.toLowerCase())
  }
  assert.ok(ms < 500, `first (cold) call took ${ms.toFixed(1)} ms`)
  const t1 = process.hrtime.bigint()
  for (let i = 0; i < 5; i++) probe.scanVisibleMeetingWindowNative()
  const warm = Number(process.hrtime.bigint() - t1) / 1e6 / 5
  assert.ok(warm < 100, `warm scan took ${warm.toFixed(1)} ms (the PowerShell path took 20-30 s)`)
  const fg = probe.getForegroundWindowInfoNative()
  assert.ok(fg && typeof fg.title === 'string' && typeof fg.processName === 'string', 'the opt-in foreground reader also works')
})
