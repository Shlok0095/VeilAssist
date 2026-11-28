// Selective screenshot cropper UI (canvas dim + clear selection).
;(() => {
  const api = window.cropperAPI
  const canvas = document.getElementById('canvas')
  const hud = document.getElementById('hud')
  const MIN = 5

  let startPos = null
  let currentPos = null
  let hudPosition = null
  let armedAt = 0

  function isArmed() {
    return Date.now() - armedAt >= 40
  }

  function paint() {
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    const cssW = window.innerWidth
    const cssH = window.innerHeight
    canvas.width = Math.max(1, Math.round(cssW * dpr))
    canvas.height = Math.max(1, Math.round(cssH * dpr))
    canvas.style.width = `${cssW}px`
    canvas.style.height = `${cssH}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cssW, cssH)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)'
    ctx.fillRect(0, 0, cssW, cssH)

    if (startPos && currentPos) {
      const x = Math.min(startPos.x, currentPos.x)
      const y = Math.min(startPos.y, currentPos.y)
      const w = Math.abs(currentPos.x - startPos.x)
      const h = Math.abs(currentPos.y - startPos.y)
      ctx.clearRect(x, y, w, h)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)'
      ctx.lineWidth = 1.5
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1))

      const corner = 14
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      const cornerPath = (x1, y1, x2, y2, x3, y3) => {
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.lineTo(x3, y3)
        ctx.stroke()
      }
      cornerPath(x, y + corner, x, y, x + corner, y)
      cornerPath(x + w - corner, y, x + w, y, x + w, y + corner)
      cornerPath(x + w, y + h - corner, x + w, y + h, x + w - corner, y + h)
      cornerPath(x + corner, y + h, x, y + h, x, y + h - corner)
    }
  }

  function placeHud() {
    if (!hud) return
    if (startPos || !hudPosition) {
      hud.hidden = true
      return
    }
    hud.hidden = false
    const half = Math.max(90, hud.offsetWidth / 2 || 90)
    hud.style.left = `${Math.round(hudPosition.x - half)}px`
    hud.style.top = `${Math.round(hudPosition.y)}px`
  }

  function commit() {
    if (!startPos || !currentPos) return
    const x = Math.min(startPos.x, currentPos.x)
    const y = Math.min(startPos.y, currentPos.y)
    const width = Math.abs(currentPos.x - startPos.x)
    const height = Math.abs(currentPos.y - startPos.y)
    startPos = null
    currentPos = null
    api?.drag?.(false)
    placeHud()
    paint()
    if (width > MIN && height > MIN) {
      api?.confirmed?.({ x, y, width, height })
    } else if (width <= MIN && height <= MIN) {
      // Natively: a click with no drag captures the whole screen.
      api?.confirmed?.({ fullScreen: true })
    }
    // A thin sliver (one side tiny, the other long) is neither: the selection is cleared and the selector stays up.
  }

  function reset(data) {
    armedAt = Date.now()
    startPos = null
    currentPos = null
    // Main sends the hint position in this window's own coordinates (Natively hudPositionFor).
    if (data?.hudPosition) {
      hudPosition = { x: data.hudPosition.x, y: data.hudPosition.y }
    } else {
      hudPosition = { x: Math.round(window.innerWidth / 2), y: 32 }
    }
    placeHud()
    paint()
  }

  window.addEventListener('mousedown', (e) => {
    if (!isArmed()) return
    e.preventDefault()
    api?.drag?.(true)
    startPos = { x: e.clientX, y: e.clientY }
    currentPos = { x: e.clientX, y: e.clientY }
    placeHud()
    paint()
  })
  window.addEventListener('mousemove', (e) => {
    if (!startPos) return
    currentPos = { x: e.clientX, y: e.clientY }
    paint()
  })
  window.addEventListener('mouseup', () => commit())
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      api?.cancelled?.()
      api?.drag?.(false)
      startPos = null
      currentPos = null
      placeHud()
      paint()
    }
  })
  window.addEventListener('resize', () => paint())

  api?.onReset?.(reset)
  reset(null)
})()
