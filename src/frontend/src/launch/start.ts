import { Capacitor, registerPlugin, SystemBars, SystemBarType, SystemBarsStyle } from '@capacitor/core'
import { drawLaunchMark, launchMarkSize } from './relief'

const motionMs = 780
const durationMs = 940
const fadeFromMs = 835
const nativeLaunch = registerPlugin<{ presentWebFrame(): Promise<{ animate: boolean }> }>('BrandLaunch')

async function presentWebFrame(waitForPaint = false): Promise<boolean> {
  if (!Capacitor.isPluginAvailable('BrandLaunch')) return true
  if (waitForPaint && Capacitor.getPlatform() === 'ios') {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    })
  }
  try {
    return (await nativeLaunch.presentWebFrame()).animate
  } catch {
    return false
  }
}

function restoreNavigationStyle() {
  if (Capacitor.getPlatform() === 'android') {
    void SystemBars.setStyle({ bar: SystemBarType.NavigationBar, style: SystemBarsStyle.Light }).catch(() => {})
  }
}

export function startBrandLaunch(): void {
  const surface = document.getElementById('brand-launch')
  if (!surface) return

  const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (!Capacitor.isNativePlatform() || preference.matches || document.hidden) {
    surface.remove()
    void presentWebFrame()
    restoreNavigationStyle()
    return
  }

  const canvas = document.createElement('canvas')
  const density = Math.min(window.devicePixelRatio || 1, 2.5)
  canvas.width = canvas.height = Math.ceil(launchMarkSize * density)
  const context = canvas.getContext('2d')
  if (!context) {
    surface.remove()
    void presentWebFrame()
    restoreNavigationStyle()
    return
  }

  let frame = 0
  let watchdog = 0
  let finished = false

  function finish() {
    if (finished) return
    finished = true
    cancelAnimationFrame(frame)
    window.clearTimeout(watchdog)
    document.removeEventListener('pointerdown', finish, true)
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('visibilitychange', onVisibility)
    preference.removeEventListener('change', onPreference)
    window.removeEventListener('pagehide', finish)
    canvas.removeEventListener('contextlost', finish)
    surface?.remove()
    restoreNavigationStyle()
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape' || event.key === 'Tab') finish()
  }

  function onVisibility() {
    if (document.hidden) finish()
  }

  function onPreference(event: MediaQueryListEvent) {
    if (event.matches) finish()
  }

  document.addEventListener('pointerdown', finish, true)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('visibilitychange', onVisibility)
  preference.addEventListener('change', onPreference)
  window.addEventListener('pagehide', finish, { once: true })
  canvas.addEventListener('contextlost', finish, { once: true })

  // Prepare the first canvas frame before releasing the matching native surface.
  try {
    drawLaunchMark(context, 0)
    surface.replaceChildren(canvas)
  } catch {
    finish()
    void presentWebFrame()
    return
  }

  watchdog = window.setTimeout(finish, 850)
  void presentWebFrame(true).then((animate) => {
    if (finished) return
    if (!animate) {
      finish()
      return
    }

    window.clearTimeout(watchdog)
    watchdog = window.setTimeout(finish, 1_080)
    surface.dataset.moving = ''
    let started: number | undefined
    const next = (now: number) => {
      started ??= now
      const elapsed = now - started
      if (elapsed >= durationMs) {
        finish()
        return
      }
      try {
        drawLaunchMark(context, Math.min(1, elapsed / motionMs))
        if (elapsed > fadeFromMs) surface.style.opacity = String((durationMs - elapsed) / (durationMs - fadeFromMs))
      } catch {
        finish()
        return
      }
      frame = requestAnimationFrame(next)
    }
    frame = requestAnimationFrame(next)
  })
}
