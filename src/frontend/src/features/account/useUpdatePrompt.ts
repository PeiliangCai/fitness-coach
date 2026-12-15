import { App } from '@capacitor/app'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { Network } from '@capacitor/network'
import { computed, onMounted, onUnmounted, provide, ref, watch, type Ref } from 'vue'
import type { TrainingActivity } from '../training/workout'
import { pageThemeReadyEvent } from '../../launch/start'
import {
  appUpdates, nativeUpdateOffer, stagedWebVersion, updatePageControls, webDownloadInProgress, webUpdateOffer,
  type ApplyResult, type InstallResult, type NativeUpdateOffer, type UpdateBlock, type UpdateOffer,
} from '../../platform/updates'
import { usePageRestart } from './pageRestart'
import { createUpdateReminder } from './updateReminder'

const checkInterval = 15 * 60_000
const interactionPause = 500
const editingSelector = 'input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable]:not([contenteditable="false"])'
const typingSelector = 'input:not([readonly]):not(:disabled), textarea:not([readonly]):not(:disabled), [contenteditable]:not([contenteditable="false"])'

export function useUpdatePrompt(
  workBlock: Readonly<Ref<UpdateBlock | undefined>>,
  trainingActivity: Readonly<Ref<TrainingActivity | undefined>>,
  rememberTraining: (release: UpdateOffer) => (() => void) | undefined,
) {
  const status = appUpdates.status
  const startupPending = ref(appUpdates.supported)
  const mode = ref<'manual' | 'automatic'>()
  const centered = ref(false)
  const returnFocus = ref<HTMLElement>()
  const prompted = ref<UpdateOffer>()
  const offers = computed(() => {
    const available: UpdateOffer[] = []
    const native = nativeUpdateOffer(status.value)
    const web = webUpdateOffer(status.value)
    if (native) available.push(native)
    if (web) available.push(web)
    return available
  })
  const reminder = createUpdateReminder(() => window.localStorage)
  const dismissed = new Set<string>()
  const foreground = ref(false)
  const windowFocused = ref(true)
  const launchVisible = ref(true)
  const typing = ref(false)
  const startingInstall = ref(false)
  const installerTakingFocus = computed(() => {
    const state = status.value?.installState
    return state === 'permission' || state === 'confirming' || (state === 'downloading' && !status.value?.apkDownloadSupported)
  })
  const restartVersion = computed(() => stagedWebVersion(status.value))
  const restartForeground = computed(() => !startupPending.value && foreground.value && windowFocused.value && !launchVisible.value)
  const restartBlock = computed(() => workBlock.value ?? (typing.value ? 'typing' as const
    : startingInstall.value || installerTakingFocus.value ? 'busy' as const : undefined))
  const restart = usePageRestart({ version: restartVersion, foreground: restartForeground, block: restartBlock, apply: restartPage })
  const restartProblem = computed<UpdateOffer | undefined>(() => {
    const version = restartVersion.value
    if (restart.failed.value && version !== undefined) return { kind: 'web', key: 'restart:' + version, version, staged: true }
  })
  const offerHeading = computed(() => {
    if (status.value?.state === 'verifying') return '正在校验页面更新'
    if (status.value?.installState === 'downloading') return '正在下载安装包'
    if (status.value?.state === 'downloading') return '正在下载页面更新'
    if (restartProblem.value) return '页面更新未能重开'
    const offer = offers.value.find((release) => prompted.value && offerKey(release) === offerKey(prompted.value)) ?? offers.value[0]
    if (offer?.kind === 'native') return '发现应用更新'
    if (offer) return '发现页面更新'
  })
  const title = computed(() => offerHeading.value ?? '版本与更新')
  const locked = computed(() => startupPending.value || appUpdates.switching.value || restart.showing.value)
  const listeners: PluginListenerHandle[] = []
  let observer: MutationObserver | undefined
  let promptTimer: ReturnType<typeof setTimeout> | undefined
  let checkTimer: ReturnType<typeof setInterval> | undefined
  let nativeActive = true
  let scanning = false
  let checkOnReconnect = false
  let unmounted = false
  let lastInteraction = -Infinity
  let lastCheck = -Infinity
  let composing: HTMLElement | undefined
  let installRecovery: { version: number; forget: () => void } | undefined

  provide(updatePageControls, { blocked: workBlock, trainingActivity, restartFailed: restart.failed, retryRestart: restart.retry, install })

  watch([mode, offerHeading], ([panel, heading]) => {
    if (!panel) centered.value = false
    else if (panel === 'automatic' || heading) centered.value = true
  }, { flush: 'sync' })

  function updateProtection() {
    const blocked = Boolean(workBlock.value || (!mode.value && (startingInstall.value || installerTakingFocus.value)))
    return appUpdates.reportProtection(blocked, Boolean(trainingActivity.value))
  }

  watch([workBlock, trainingActivity, mode, startingInstall, installerTakingFocus], () => { void updateProtection() }, { flush: 'sync' })

  watch([status, locked, mode, foreground, windowFocused, workBlock, restartProblem], schedulePrompt, { flush: 'post' })

  watch([() => status.value?.availableNativeVersion, () => status.value?.installState], ([version, phase]) => {
    if (!installRecovery || version !== installRecovery.version || (status.value?.nativeVersion ?? 0) >= installRecovery.version) return
    if (phase === 'canceled' || phase === 'blocked' || phase === 'error' || phase === 'unavailable') {
      installRecovery.forget()
      installRecovery = undefined
    }
  }, { flush: 'sync' })

  watch([() => status.value?.state, () => status.value?.installState, foreground], ([phase, installing, active], _previous, cleanup) => {
    if (!active || (phase !== 'checking' && !webDownloadInProgress(phase) && installing !== 'permission'
      && installing !== 'confirming' && installing !== 'downloading')) return
    const poll = setInterval(() => { if (isForeground()) void appUpdates.refresh() }, 1_000)
    cleanup(() => clearInterval(poll))
  })

  function isForeground() {
    return nativeActive && document.visibilityState === 'visible'
  }

  function switchingBlock(panel: HTMLElement): UpdateBlock | undefined {
    if (workBlock.value) return workBlock.value
    const dialog = panel.closest('dialog')
    if (unmounted || !isForeground() || !dialog?.open || !mode.value) return 'busy'
    if (document.querySelectorAll('dialog[open]').length > 1) return 'busy'
  }

  function openManually(opener: HTMLElement) {
    if (locked.value || mode.value || document.querySelector('dialog[open]')) return
    returnFocus.value = opener
    prompted.value = undefined
    mode.value = 'manual'
    void appUpdates.refresh()
  }

  function offerKey(release: UpdateOffer) {
    return release.kind + ':' + release.key
  }

  function close(postpone = false) {
    if (!mode.value || appUpdates.switching.value) return
    const releases = restartProblem.value ? [...offers.value, restartProblem.value] : offers.value
    for (const release of releases) {
      if (postpone) reminder.postpone(release)
      else dismissed.add(offerKey(release))
    }
    mode.value = undefined
  }

  function schedulePrompt() {
    clearTimeout(promptTimer)
    if (unmounted || !isForeground() || !windowFocused.value || locked.value || mode.value || launchVisible.value) return
    if (restartVersion.value !== undefined && !restartProblem.value) return
    const installing = status.value?.installState
    if (installing === 'permission' || installing === 'confirming') return

    const releases = restartProblem.value ? [restartProblem.value] : offers.value
    const next = releases.find((release) => !reminder.isPostponed(release) && !dismissed.has(offerKey(release)))
    const canOpen = !workBlock.value && !document.querySelector('dialog[open]')
      && !document.activeElement?.closest(editingSelector) && !document.documentElement.hasAttribute('data-soft-keyboard')
    const wait = Math.ceil(interactionPause - (performance.now() - lastInteraction))
    if (next && canOpen && wait <= 0) {
      returnFocus.value = undefined
      prompted.value = next
      mode.value = 'automatic'
      return
    }

    const delayed = releases.map((release) => reminder.remaining(release)).filter((delay) => delay > 0)
    if (next && canOpen && wait > 0) delayed.push(wait)
    if (delayed.length) promptTimer = setTimeout(schedulePrompt, Math.min(...delayed))
  }

  async function install(panel: HTMLElement, release: NativeUpdateOffer): Promise<InstallResult> {
    if (locked.value) return 'busy'
    if (startingInstall.value || installerTakingFocus.value) return 'installing'
    const blocked = switchingBlock(panel)
    if (blocked) return blocked
    startingInstall.value = true
    try {
      await updateProtection()
      const blocked = switchingBlock(panel)
      if (blocked) return blocked
      const forget = status.value?.nativeInstallSupported ? rememberTraining(release) : undefined
      const recovery = forget && release.version !== undefined ? { version: release.version, forget } : undefined
      if (recovery) installRecovery = recovery
      const result = await appUpdates.openInstall(release, Boolean(trainingActivity.value))
      if (result !== 'started') {
        forget?.()
        if (installRecovery === recovery) installRecovery = undefined
      }
      if (result === 'browser') close()
      return result
    } finally {
      startingInstall.value = false
    }
  }

  async function restartPage(version: number, stillReady: () => boolean): Promise<ApplyResult> {
    let forget: (() => void) | undefined
    const canApply = () => !unmounted && isForeground() && stillReady()
    const result = await appUpdates.apply(false, async () => {
      if (!canApply()) return 'busy'
      await updateProtection()
      if (!canApply()) return 'busy'
      forget = rememberTraining({ kind: 'web', version, key: String(version), staged: true })
    }, Boolean(trainingActivity.value), { version, canApply })
    if (result !== 'restarting') {
      forget?.()
      if (isForeground()) void appUpdates.refresh()
    }
    return result
  }

  async function scanUpdate(refresh: boolean, force = false) {
    if (!status.value || startupPending.value || !isForeground() || scanning) return
    scanning = true
    try {
      if (refresh) await appUpdates.refresh()
      if (isForeground() && (force || performance.now() - lastCheck >= checkInterval)) {
        lastCheck = performance.now()
        await appUpdates.check()
      }
    } finally {
      scanning = false
      if (checkOnReconnect) {
        checkOnReconnect = false
        void scanUpdate(true, true)
      }
    }
  }

  async function finishStartup(trialToken?: string) {
    const initial = await appUpdates.ready(Boolean(workBlock.value || trainingActivity.value), trialToken)
    if (initial?.restarting || (trialToken !== undefined && !initial)) return
    if (initial?.enabled) {
      await Promise.all([trackListener(appUpdates.onUpdateStatus()), trackListener(appUpdates.onInstallStatus()), updateProtection()])
    }
    startupPending.value = false
    if (initial?.enabled && trialToken === undefined) void scanUpdate(true)
  }

  function updateFocus() {
    foreground.value = isForeground()
    schedulePrompt()
  }

  function onForeground() {
    dismissed.clear()
    windowFocused.value = true
    updateFocus()
    void scanUpdate(true)
  }

  function onVisibility() {
    if (document.visibilityState === 'visible') onForeground()
    else updateFocus()
  }

  function updateDocumentState() {
    const launch = document.getElementById('brand-launch')
    launchVisible.value = Boolean(launch && getComputedStyle(launch).visibility === 'visible')
    const field = document.activeElement?.closest<HTMLElement>(typingSelector)
    typing.value = Boolean(field && (composing === field || document.documentElement.hasAttribute('data-soft-keyboard')))
    schedulePrompt()
  }

  function onFieldFocus() {
    queueMicrotask(updateDocumentState)
  }

  function onLaunchAnimation(event: AnimationEvent) {
    if (event.target instanceof HTMLElement && event.target.id === 'brand-launch') updateDocumentState()
  }

  function onCompositionStart(event: CompositionEvent) {
    if (!(event.target instanceof HTMLElement)) return
    composing = event.target.closest<HTMLElement>(typingSelector) ?? undefined
    updateDocumentState()
  }

  function onCompositionEnd() {
    composing = undefined
    onFieldFocus()
  }

  function onWindowFocus() {
    windowFocused.value = true
  }

  function onWindowBlur() {
    windowFocused.value = false
  }

  function onOnline() {
    if (!isForeground()) {
      lastCheck = -Infinity
      return
    }
    if (scanning) checkOnReconnect = true
    else void scanUpdate(true, true)
  }

  function markInteraction() {
    lastInteraction = performance.now()
    schedulePrompt()
  }

  async function trackListener(listener: Promise<PluginListenerHandle | undefined>) {
    const handle = await listener
    if (!handle) return
    if (unmounted) void handle.remove()
    else listeners.push(handle)
  }

  onMounted(() => {
    if (!appUpdates.supported) return
    foreground.value = isForeground()
    updateDocumentState()
    window.addEventListener('pointerdown', markInteraction, true)
    window.addEventListener('keydown', markInteraction, true)
    window.addEventListener(pageThemeReadyEvent, updateDocumentState)
    window.addEventListener('focus', onWindowFocus)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('online', onOnline)
    document.addEventListener('focusin', onFieldFocus)
    document.addEventListener('focusout', onFieldFocus)
    document.addEventListener('compositionstart', onCompositionStart)
    document.addEventListener('compositionend', onCompositionEnd)
    document.addEventListener('animationend', onLaunchAnimation)
    document.addEventListener('visibilitychange', onVisibility)
    observer = new MutationObserver(updateDocumentState)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-soft-keyboard'] })
    checkTimer = setInterval(() => { void scanUpdate(false) }, checkInterval)
    void trackListener(appUpdates.onForeground(onForeground))
    if (Capacitor.isPluginAvailable('App')) {
      void trackListener(App.addListener('appStateChange', ({ isActive }) => {
        if (nativeActive === isActive) return
        nativeActive = isActive
        if (isActive) onForeground()
        else updateFocus()
      }).catch(() => undefined))
    }
    if (Capacitor.isPluginAvailable('Network')) {
      void trackListener(Network.addListener('networkStatusChange', ({ connected }) => { if (connected) onOnline() }).catch(() => undefined))
    }
  })

  onUnmounted(() => {
    unmounted = true
    clearTimeout(promptTimer)
    clearInterval(checkTimer)
    observer?.disconnect()
    for (const listener of listeners) void listener.remove()
    window.removeEventListener('pointerdown', markInteraction, true)
    window.removeEventListener('keydown', markInteraction, true)
    window.removeEventListener(pageThemeReadyEvent, updateDocumentState)
    window.removeEventListener('focus', onWindowFocus)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('online', onOnline)
    document.removeEventListener('focusin', onFieldFocus)
    document.removeEventListener('focusout', onFieldFocus)
    document.removeEventListener('compositionstart', onCompositionStart)
    document.removeEventListener('compositionend', onCompositionEnd)
    document.removeEventListener('animationend', onLaunchAnimation)
    document.removeEventListener('visibilitychange', onVisibility)
  })

  return { status, locked, startupPending, mode, centered, title, returnFocus, finishStartup, openManually, close, restart }
}
