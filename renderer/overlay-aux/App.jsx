// Copyright (c) 2026 VeilAssist. All rights reserved.
// Unauthorized copying or distribution is prohibited.
//
// The overlay's two small windows, one page. `?role=pill` is the notch; `?role=toggle` is the width button.
// Neither owns any state: the answer panel's page reports what it shows, main relays it here
// (`overlay-aux:state`), and a press goes back the same way (`overlay-ui-action`). Windows 10/11 runs a modal move
// loop for `-webkit-app-region: drag` that would freeze the other two windows, so the notch reports pointer movement
// instead and the main process moves all three (lib/overlayAux.cjs).

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createIpcShim } from '../shared/ipcShim'
import { applyUiAccentTheme, normalizeUiAccentId } from '../shared/uiAccentThemes'
import StatusBar from '../overlay/components/StatusBar'
import WidthToggle from '../overlay/components/WidthToggle'

const ipc = createIpcShim()

const INITIAL_STATE = { sessionOn: false, panelOpen: false, wide: false, toggleVisible: false }

function useAuxState() {
  const [state, setState] = useState(INITIAL_STATE)
  useEffect(() => {
    if (!ipc) return undefined
    let alive = true
    Promise.resolve(ipc.invoke('overlay-aux:get-state')).then((s) => {
      if (alive && s) setState((prev) => ({ ...prev, ...s }))
    })
    const off = ipc.on('overlay-aux:state', (_, s) => {
      if (s) setState((prev) => ({ ...prev, ...s }))
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])
  return state
}

function useAccent() {
  useEffect(() => {
    if (!ipc) return undefined
    applyUiAccentTheme(document.documentElement, 'im')
    const off = ipc.on('ui-accent-update', (_, id) => applyUiAccentTheme(document.documentElement, normalizeUiAccentId(id)))
    return () => off?.()
  }, [])
}

/** Pointer movement of the notch's empty area, as screen-coordinate deltas, one message per frame. */
function useGroupDrag() {
  const dragRef = useRef(null)
  const frameRef = useRef(0)

  const flush = useCallback(() => {
    frameRef.current = 0
    const d = dragRef.current
    if (!d || !d.pending) return
    ipc?.send('overlay-aux:drag', { phase: 'move', dx: d.pending.dx, dy: d.pending.dy })
    d.pending = null
  }, [])

  const onPointerDown = useCallback((e) => {
    if (e.button !== 0) return
    // Buttons keep their clicks; only the notch itself drags.
    if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea')) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = { x: e.screenX, y: e.screenY, pending: null }
    ipc?.send('overlay-aux:drag', { phase: 'start' })
  }, [])

  const onPointerMove = useCallback(
    (e) => {
      const d = dragRef.current
      if (!d) return
      d.pending = { dx: e.screenX - d.x, dy: e.screenY - d.y }
      if (!frameRef.current) frameRef.current = requestAnimationFrame(flush)
    },
    [flush],
  )

  const finish = useCallback(
    (e) => {
      const d = dragRef.current
      if (!d) return
      if (frameRef.current) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = 0
      }
      if (e) d.pending = { dx: e.screenX - d.x, dy: e.screenY - d.y }
      flush()
      dragRef.current = null
      ipc?.send('overlay-aux:drag', { phase: 'end' })
      try {
        e?.currentTarget?.releasePointerCapture?.(e.pointerId)
      } catch (_) {}
    },
    [flush],
  )

  return { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish }
}

function PillRole() {
  const state = useAuxState()
  const shellRef = useRef(null)
  const drag = useGroupDrag()

  // The notch hugs its contents; tell main how big it really is so the window matches.
  useLayoutEffect(() => {
    const el = shellRef.current
    if (!el || !ipc) return undefined
    let last = ''
    const report = () => {
      const r = el.getBoundingClientRect()
      const width = Math.ceil(r.width)
      const height = Math.ceil(r.height)
      const key = `${width}x${height}`
      if (!width || !height || key === last) return
      last = key
      ipc.send('overlay-aux:pill-size', { width, height })
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  return (
    <div
      ref={shellRef}
      className="crystal-pill crystal-notch-shell crystal-aux-surface overflow-hidden"
      style={{ position: 'absolute', left: 0, top: 0, width: 'max-content', maxWidth: 'none', cursor: 'move' }}
      {...drag}
    >
      <StatusBar
        managedDrag
        sessionOn={state.sessionOn}
        panelOpen={state.panelOpen}
        onTogglePanel={() => ipc?.send('overlay-ui-action', { type: 'toggle-panel' })}
        onToggleSession={() => ipc?.send('ui-toggle-session')}
        onOpenSettings={() => ipc?.send('open-settings', { tab: 'overlay' })}
        onQuit={() => ipc?.send('app-quit')}
      />
    </div>
  )
}

function ToggleRole() {
  const state = useAuxState()
  return (
    <WidthToggle
      wide={state.wide}
      onToggle={() => ipc?.send('overlay-ui-action', { type: 'toggle-width' })}
      // The window is the button plus a margin for the hover scale; main makes it click-through while it is hidden.
      style={{ left: 4, top: 4, opacity: state.toggleVisible ? undefined : 0, pointerEvents: state.toggleVisible ? undefined : 'none' }}
    />
  )
}

export default function App() {
  useAccent()
  const role = new URLSearchParams(window.location.search).get('role')
  return role === 'toggle' ? <ToggleRole /> : <PillRole />
}
