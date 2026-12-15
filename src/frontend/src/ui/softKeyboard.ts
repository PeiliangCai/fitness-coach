interface Viewport {
  width: number
  height: number
  visibleHeight: number
  visibleBottom: number
  screenWidth: number
  screenHeight: number
}

interface KeyboardViewport {
  open: boolean
  bottomInset: number
  navigationOffset: number
}

function sameSize(a: number, b: number) {
  return Math.abs(a - b) <= 2
}

function rotatedHeight(previous: Viewport, current: Viewport) {
  const systemChrome = previous.screenHeight - previous.height
  const rotated = !sameSize(previous.screenWidth, current.screenWidth)
    && sameSize(previous.screenWidth, current.screenHeight) && sameSize(previous.screenHeight, current.screenWidth)
  if (!rotated || !sameSize(previous.width, previous.screenWidth) || !sameSize(current.width, current.screenWidth)
    || systemChrome < 0 || systemChrome > 64) return current.height
  return Math.max(current.height, current.screenHeight - systemChrome)
}

export function createKeyboardViewportTracker() {
  let atRest: Viewport | undefined
  let open = false

  return (viewport: Viewport, editing: boolean, expectingLayoutResize: boolean): KeyboardViewport => {
    if (!atRest) atRest = viewport
    const surfaceChanged = !sameSize(viewport.width, atRest.width)
      || !sameSize(viewport.screenWidth, atRest.screenWidth) || !sameSize(viewport.screenHeight, atRest.screenHeight)
    if (surfaceChanged) {
      const ordinaryVisualInset = Math.max(0, atRest.height - atRest.visibleHeight)
      const height = open ? rotatedHeight(atRest, viewport) : viewport.height
      atRest = { ...viewport, height, visibleHeight: height - ordinaryVisualInset }
    }

    const wasOpen = open
    // Native resize removes space from the layout, while other browsers only resize the visual viewport.
    const layoutLoss = open || expectingLayoutResize ? Math.max(0, atRest.height - viewport.height) : 0
    const visualLoss = Math.max(0, viewport.height - viewport.visibleHeight - (atRest.height - atRest.visibleHeight))
    const threshold = Math.max(44, Math.min(96, atRest.height * .16))
    open = (editing || wasOpen) && layoutLoss + visualLoss >= (wasOpen ? 24 : threshold)

    // Keep the rail at its previous screen position while the keyboard starts moving into view.
    const navigationOffset = !open && editing && expectingLayoutResize ? Math.round(layoutLoss) : 0
    if (!open && (wasOpen || !expectingLayoutResize || viewport.height > atRest.height
      || (layoutLoss < 2 && viewport.visibleHeight > atRest.visibleHeight))) atRest = viewport

    return {
      open,
      bottomInset: open ? Math.max(0, Math.round(viewport.height - viewport.visibleBottom)) : 0,
      navigationOffset,
    }
  }
}

const textInputTypes = new Set(['text', 'search', 'tel', 'url', 'email', 'password', 'number'])

function acceptsSoftKeyboard(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || target.matches(':disabled') || target.closest('[inputmode="none" i]')) return false
  if (target instanceof HTMLTextAreaElement) return !target.readOnly
  if (target instanceof HTMLInputElement) return !target.readOnly && textInputTypes.has(target.type)
  return target.isContentEditable
}

export function dismissSoftKeyboard() {
  if (!document.documentElement.hasAttribute('data-soft-keyboard')) return false
  const field = document.activeElement
  if (field instanceof HTMLElement && acceptsSoftKeyboard(field)) field.blur()
  return true
}

export function observeSoftKeyboard() {
  const root = document.documentElement
  const viewport = window.visualViewport
  const track = createKeyboardViewportTracker()
  const mobile = /Android|iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  let intentTimer: ReturnType<typeof setTimeout> | undefined
  let state: KeyboardViewport | undefined

  function update() {
    const width = root.clientWidth || window.innerWidth
    const height = root.clientHeight || window.innerHeight
    if (height <= 0 || (viewport && viewport.height <= 0)) return

    const visibleHeight = viewport?.height ?? height
    const { width: displayWidth, height: displayHeight } = window.screen
    // Some iOS versions report the screen dimensions in portrait even after rotation.
    const swap = mobile && sameSize(width, displayHeight) && !sameSize(width, displayWidth)
    const next = track({
      width,
      height,
      visibleHeight: visibleHeight * (viewport?.scale ?? 1),
      visibleBottom: visibleHeight + (viewport?.offsetTop ?? 0),
      screenWidth: swap ? displayHeight : displayWidth,
      screenHeight: swap ? displayWidth : displayHeight,
    }, acceptsSoftKeyboard(document.activeElement), intentTimer !== undefined)

    if (next.open !== state?.open) root.toggleAttribute('data-soft-keyboard', next.open)
    if (next.open !== state?.open || next.bottomInset !== state?.bottomInset) {
      if (next.open) root.style.setProperty('--soft-keyboard-inset', next.bottomInset + 'px')
      else root.style.removeProperty('--soft-keyboard-inset')
    }
    if (next.navigationOffset !== state?.navigationOffset) {
      if (next.navigationOffset) root.style.setProperty('--navigation-viewport-offset', next.navigationOffset + 'px')
      else root.style.removeProperty('--navigation-viewport-offset')
    }
    if (!next.open && state?.open) clearIntent()
    state = next
  }

  function clearIntent() {
    if (intentTimer !== undefined) clearTimeout(intentTimer)
    intentTimer = undefined
  }

  function inputIntent(event: Event) {
    // With a hardware keyboard, focusing a field leaves both viewports at their resting sizes.
    if (mobile && acceptsSoftKeyboard(event.target)) {
      clearIntent()
      intentTimer = setTimeout(() => {
        intentTimer = undefined
        update()
      }, 1200)
    }
    update()
  }

  document.addEventListener('pointerdown', inputIntent, true)
  document.addEventListener('focusin', inputIntent)
  window.addEventListener('resize', update)
  viewport?.addEventListener('resize', update)
  viewport?.addEventListener('scroll', update)
  update()

  return () => {
    clearIntent()
    document.removeEventListener('pointerdown', inputIntent, true)
    document.removeEventListener('focusin', inputIntent)
    window.removeEventListener('resize', update)
    viewport?.removeEventListener('resize', update)
    viewport?.removeEventListener('scroll', update)
    root.removeAttribute('data-soft-keyboard')
    root.style.removeProperty('--soft-keyboard-inset')
    root.style.removeProperty('--navigation-viewport-offset')
  }
}
