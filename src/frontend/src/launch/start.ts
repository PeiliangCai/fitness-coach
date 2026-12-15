import { Capacitor, registerPlugin } from '@capacitor/core'
import './motion.css'

const handoffBudgetMs = 1_800
const transitionWatchdogMs = 950
export const brandLaunchFinishedEvent = 'fitness:brand-launch-finished'
export const pageThemeReadyEvent = 'fitness:page-theme-ready'
const nativeLaunch = registerPlugin<{
  presentWebFrame(): Promise<{ animate: boolean }>
  applyPageTheme(): Promise<void>
}>('BrandLaunch')

async function presentWebFrame(waitForPaint = false): Promise<boolean> {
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

async function showPageTheme(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    if (Capacitor.isPluginAvailable('BrandLaunch')) await nativeLaunch.applyPageTheme()
  } catch {
    // The web page can supply its system bar styles if the native launch bridge is unavailable.
  }
  window.dispatchEvent(new Event(pageThemeReadyEvent))
}

export function startBrandLaunch(): void {
  const surface = document.getElementById('brand-launch')
  if (!surface) return

  const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
  let watchdog: number | undefined
  let finished = false

  function finish() {
    if (finished) return
    finished = true
    window.clearTimeout(watchdog)
    document.removeEventListener('pointerdown', finish, true)
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('visibilitychange', onVisibility)
    preference.removeEventListener('change', onPreference)
    window.removeEventListener('pagehide', finish)
    surface?.removeEventListener('animationend', onAnimationEnd)
    surface?.remove()
    window.dispatchEvent(new Event(brandLaunchFinishedEvent))
    void showPageTheme()
  }

  function onAnimationEnd(event: AnimationEvent) {
    if (event.target === surface) finish()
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

  const native = Capacitor.isNativePlatform()
  const nativeHandoff = native && Capacitor.isPluginAvailable('BrandLaunch')
  if ((native && !nativeHandoff) || preference.matches || document.hidden) {
    finish()
    if (nativeHandoff) void presentWebFrame(!document.hidden)
    return
  }

  document.addEventListener('pointerdown', finish, true)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('visibilitychange', onVisibility)
  preference.addEventListener('change', onPreference)
  window.addEventListener('pagehide', finish, { once: true })
  surface.addEventListener('animationend', onAnimationEnd)

  const startMotion = (animate: boolean) => {
    if (finished) return
    if (!animate || document.hidden || preference.matches) {
      finish()
      return
    }
    window.clearTimeout(watchdog)
    watchdog = window.setTimeout(finish, transitionWatchdogMs)
    surface.dataset.moving = ''
  }

  if (nativeHandoff) {
    watchdog = window.setTimeout(finish, handoffBudgetMs)
    void presentWebFrame(true).then(startMotion)
  } else {
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    startMotion(navigation?.type !== 'back_forward')
  }
}
