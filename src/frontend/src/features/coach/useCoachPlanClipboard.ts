import { Capacitor, registerPlugin } from '@capacitor/core'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { client } from '../../core/client'
import { identifyPlanShare, type PlanClipboardResult } from './planShareCode'

interface PlanClipboardPlugin {
  readPlanCode(options: { userInitiated: boolean }): Promise<PlanClipboardResult>
}

const plugin = 'FitnessPlanClipboard'
const clipboard = registerPlugin<PlanClipboardPlugin>(plugin)
const hasNativeClipboard = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable(plugin)

async function readPlanClipboard(userInitiated: boolean): Promise<PlanClipboardResult> {
  try {
    if (hasNativeClipboard()) return await clipboard.readPlanCode({ userInitiated })
    if (!navigator.clipboard?.readText) return userInitiated ? { blocked: true } : {}
    if (!userInitiated) {
      // Safari and older WebViews do not expose a readable granted permission here.
      const permission = await navigator.permissions?.query({ name: 'clipboard-read' as PermissionName })
      if (permission?.state === 'denied') return { blocked: true }
      if (permission?.state !== 'granted') return {}
    }
    return { ...identifyPlanShare(await navigator.clipboard.readText()), checked: true }
  } catch {
    return userInitiated ? { blocked: true } : {}
  }
}

export function useCoachPlanClipboard(userId: string, visible: () => boolean, canRead: () => boolean) {
  const enabled = ref(false)
  const supported = ref(false)
  const detected = ref<string>()
  const key = client.storageKey('fitness-coach.plan-code-detection.v1.' + userId)
  const seen = new Set<string>()
  let checking = false
  let active = true

  function setEnabled(value: boolean) {
    enabled.value = value
    if (!value) detected.value = undefined
    try {
      if (value) localStorage.setItem(key, 'on')
      else localStorage.removeItem(key)
    } catch {
      // Detection remains configurable during this session.
    }
  }

  function dismiss() {
    detected.value = undefined
  }

  const canCheck = () => visible() && canRead()

  async function check() {
    if (!canCheck() || checking || !enabled.value || document.visibilityState !== 'visible' || !document.hasFocus()) return
    checking = true
    try {
      const result = await readPlanClipboard(false)
      if (!active || !enabled.value) return
      if (result.blocked) setEnabled(false)
      else if (result.code && canCheck() && !seen.has(result.code)) {
        detected.value = result.code
        seen.add(result.code)
      } else if (result.checked && result.code !== detected.value) {
        dismiss()
      }
    } finally {
      checking = false
    }
  }

  async function paste(options: { enable?: boolean } = {}): Promise<PlanClipboardResult> {
    const result = await readPlanClipboard(true)
    if (!active) return result
    if (result.code) {
      seen.add(result.code)
      dismiss()
    }
    if (result.blocked && enabled.value) setEnabled(false)
    else if (options.enable && !result.blocked) setEnabled(true)
    return result
  }

  onMounted(() => {
    supported.value = hasNativeClipboard() || Boolean(navigator.clipboard?.readText)
    try {
      enabled.value = supported.value && localStorage.getItem(key) === 'on'
    } catch {
      // Manual input is available when storage is blocked.
    }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    void check()
  })
  watch(visible, (allowed) => { if (allowed) void check() })
  onBeforeUnmount(() => {
    active = false
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('focus', check)
  })

  return { enabled, supported, detected, setEnabled, dismiss, paste }
}
