// Harness for scripts/e2e-overlay-height-engine.cjs: the REAL useOverlayHeightEngine hook on a DOM shaped like the overlay
// (stack > notch + panel > header + viewport box > scroller > content, then the composer). The window is resized through
// the same kind of IPC the overlay uses, so the test can watch the window and the panel move frame by frame.
import React, { useCallback, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useOverlayHeightEngine } from '../../renderer/overlay/useOverlayHeightEngine.js'
import { clearStreamPreview, setStreamPreviewText } from '../../renderer/overlay/streamPreviewStore.js'

const bridge = window.harnessBridge

function Harness() {
  const [blocks, setBlocks] = useState([{ id: 'hint', h: 150 }])
  const [isThinking, setIsThinking] = useState(false)
  const [active, setActive] = useState(true)
  const panelResizingRef = useRef(false)
  const stackRef = useRef(null)
  const viewportRef = useRef(null)
  const scrollRef = useRef(null)
  const windowBoundsRef = useRef(null)
  const pinnedHeightRef = useRef(null)
  const pinIsCeilingRef = useRef(false)

  const reportWindowHeight = useCallback(async (h) => {
    const applied = await bridge.resize(h)
    windowBoundsRef.current = applied
  }, [])

  const engine = useOverlayHeightEngine({
    active,
    isThinking,
    panelResizingRef,
    stackRef,
    viewportRef,
    scrollRef,
    reportWindowHeight,
    windowBoundsRef,
    pinnedHeightRef,
    pinIsCeilingRef,
    refitKey: blocks.length,
  })

  window.__h = {
    setBlocks,
    setIsThinking,
    setActive,
    engine,
    pinnedHeightRef,
    pinIsCeilingRef,
    setStreamPreviewText,
    clearStreamPreview,
    panelResizingRef,
    nodes: () => ({ stack: stackRef.current, box: viewportRef.current, scroll: scrollRef.current }),
  }

  return (
    <div style={{ height: '100%', width: '100%', display: 'flex', flexDirection: 'column' }}>
      <div ref={stackRef} style={{ flex: '0 0 auto', width: '100%' }}>
        <div style={{ height: 42, background: '#335' }} />
        {active ? (
          <div style={{ marginTop: 10, border: '1px solid #668', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ height: 44, flexShrink: 0, background: '#224' }} />
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <div ref={viewportRef} data-viewport-box="" style={{ position: 'relative', flexShrink: 0, overflow: 'hidden' }}>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <div ref={scrollRef} style={{ overflowY: 'auto', overflowX: 'hidden', maxHeight: 560 }}>
                    {blocks.map((b) => (
                      <div key={b.id} style={{ height: b.h, boxSizing: 'border-box', background: '#446', borderBottom: '1px solid #99b' }} />
                    ))}
                  </div>
                </div>
              </div>
              <div style={{ height: 110, flexShrink: 0, background: '#242' }} />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<Harness />)
