import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { inject, onScopeDispose, provide, shallowReactive, shallowReadonly, shallowRef, type InjectionKey, type Ref } from 'vue'
import type { TrainingActivity } from '../features/training/workout'

type DownloadPhase = 'downloading' | 'verifying'
type DownloadSource = 'mirror' | 'origin'
export type UpdatePhase = 'idle' | 'checking' | 'available' | DownloadPhase | 'staged' | 'metered' | 'offline' | 'error' | 'native'
export type UpdateBlock = 'draft' | 'busy'
export type ApplyResult = UpdateBlock | 'restarting' | 'changed' | 'unavailable' | 'error'
export type InstallState = 'downloading' | 'downloaded' | 'metered' | 'permission' | 'confirming' | 'canceled' | 'error' | 'blocked' | 'unavailable'
export type InstallResult = UpdateBlock | 'browser' | 'started' | 'downloaded' | 'installed' | 'installing' | 'changed' | 'blocked' | 'unavailable' | 'error'
type InstallRequest = 'accepted' | 'busy' | 'changed' | 'installed' | 'blocked' | 'unavailable'
type InstallResponse = UpdateStatus & { installRequest?: InstallRequest }

export function nativeInstallInProgress(state?: InstallState): boolean {
  return state === 'downloading' || state === 'permission' || state === 'confirming'
}

export function webDownloadInProgress(state?: UpdatePhase): state is DownloadPhase {
  return state === 'downloading' || state === 'verifying'
}

export interface UpdateStatus {
  enabled: boolean
  nativeVersion: number
  nativeLabel: string
  webVersion: number
  state: UpdatePhase
  availableNativeLabel?: string
  availableNativeVersion?: number
  availableWebVersion?: number
  webDownloadSupported?: boolean
  webDownloadedBytes?: number
  webTotalBytes?: number
  webProgress?: number
  webDownloadSource?: DownloadSource
  apkDownloadSupported?: boolean
  apkDownloaded?: boolean
  nativeInstallSupported?: boolean
  installState?: InstallState
  installProgress?: number
  installDownloadedBytes?: number
  installTotalBytes?: number
  installDownloadSource?: DownloadSource
  installVerifying?: boolean
  activationSupported?: boolean
  stagedWebVersion?: number
  failedWebVersion?: number
  applyBlock?: 'training' | 'busy' | 'changed'
  updateRevision?: number
  restarting?: boolean
}

export interface FitnessUpdatesBridge {
  ready(options: { trainingActive: boolean; trialToken?: string }): Promise<UpdateStatus>
  status(): Promise<UpdateStatus>
  check(options: { allowMetered: boolean }): Promise<UpdateStatus>
  downloadWeb?(options: { webVersion: number; allowMetered: boolean }): Promise<UpdateStatus>
  prepareInstall?(options: { nativeVersion: number; allowMetered: boolean }): Promise<InstallResponse>
  openInstall(options?: { nativeVersion: number; trainingActive: boolean; blocked: boolean; allowTraining?: boolean }): Promise<InstallResponse | void>
  cancelInstall?(options: { nativeVersion: number }): Promise<UpdateStatus | void>
  apply?(options: { webVersion: number; trainingActive: boolean; blocked: boolean; automatic: boolean; allowTraining?: boolean }): Promise<UpdateStatus>
  reportProtection?(options: { blocked: boolean; trainingActive?: boolean }): Promise<unknown>
  addListener?(event: 'foreground' | 'installStatus' | 'updateStatus', listener: (status: UpdateStatus) => void): Promise<PluginListenerHandle>
}

export interface NativeUpdateOffer {
  kind: 'native'
  key: string
  version?: number
  label: string
}

export interface WebUpdateOffer {
  kind: 'web'
  key: string
  version?: number
  staged: boolean
}

export type UpdateOffer = NativeUpdateOffer | WebUpdateOffer

export function nativeUpdateOffer(status?: UpdateStatus): NativeUpdateOffer | undefined {
  if (!status?.enabled) return
  const version = status.availableNativeVersion
  const label = status.availableNativeLabel?.trim()
  if (version !== undefined) {
    if (!Number.isSafeInteger(version) || version <= status.nativeVersion) return
    return { kind: 'native', key: String(version), version, label: label || String(version) }
  }
  if (label && label !== status.nativeLabel?.trim()) return { kind: 'native', key: label, label }
}

export function webUpdateOffer(status?: UpdateStatus): WebUpdateOffer | undefined {
  if (!status?.enabled) return
  const staged = status.stagedWebVersion
  const available = status.availableWebVersion
  if (isNewWebVersion(status, available) && (!isNewWebVersion(status, staged) || available > staged)) {
    return { kind: 'web', key: String(available), version: available, staged: false }
  }
  if (isNewWebVersion(status, staged)) return { kind: 'web', key: String(staged), version: staged, staged: true }
  if (staged === undefined && status.state === 'staged' && !status.activationSupported) {
    return { kind: 'web', key: `legacy:${status.webVersion}`, staged: true }
  }
  if (available === undefined && (status.state === 'metered' || webDownloadInProgress(status.state))) {
    return { kind: 'web', key: `legacy:${status.webVersion}`, staged: false }
  }
}

export function stagedWebVersion(status?: UpdateStatus): number | undefined {
  return status?.enabled && status.activationSupported && isNewWebVersion(status, status.stagedWebVersion)
    ? status.stagedWebVersion : undefined
}

function isNewWebVersion(status: UpdateStatus, version?: number): version is number {
  return version !== undefined && Number.isSafeInteger(version) && version > status.webVersion && version !== status.failedWebVersion
}

type ViewGuard = () => UpdateBlock | undefined
const registerViewGuard: InjectionKey<(guard: ViewGuard) => () => void> = Symbol('registerViewGuard')

export interface UpdatePageControls {
  readonly blocked: Readonly<Ref<UpdateBlock | undefined>>
  readonly trainingActivity: Readonly<Ref<TrainingActivity | undefined>>
  readonly restartFailed: Readonly<Ref<boolean>>
  retryRestart(): void
  install(panel: HTMLElement, offer: NativeUpdateOffer): Promise<InstallResult>
}

export const updatePageControls: InjectionKey<UpdatePageControls> = Symbol('updatePageControls')

export function provideUpdateGuards(): ViewGuard {
  const guards = shallowReactive(new Set<ViewGuard>())
  provide(registerViewGuard, (guard) => {
    guards.add(guard)
    return () => { guards.delete(guard) }
  })
  return () => {
    let busy = false
    for (const guard of guards) {
      const reason = guard()
      if (reason === 'draft') return reason
      if (reason === 'busy') busy = true
    }
    return busy ? 'busy' : undefined
  }
}

export function useUpdateGuard(guard: ViewGuard) {
  const unregister = inject(registerViewGuard, undefined)?.(guard)
  if (unregister) onScopeDispose(unregister)
}

interface DownloadStatus {
  phase: DownloadPhase
  version?: number
  downloadedBytes?: number
  totalBytes?: number
  percent?: number
  source?: DownloadSource
  bytesPerSecond?: number
}

const downloadRateWindowMs = 4_000

function describeDownload(transfer: DownloadStatus): DownloadStatus {
  const { downloadedBytes: received, totalBytes: total, percent: reported, source: route } = transfer
  const totalBytes = total !== undefined && Number.isSafeInteger(total) && total > 0 ? total : undefined
  const downloadedBytes = received !== undefined && Number.isSafeInteger(received) && received >= 0
    && (totalBytes === undefined || received <= totalBytes) ? received : undefined
  const reportedPercent = reported !== undefined && Number.isFinite(reported) && reported >= 0 && reported <= 100
    ? Math.floor(reported) : undefined
  const percent = downloadedBytes !== undefined && totalBytes !== undefined
    ? Math.floor(downloadedBytes * 100 / totalBytes) : reportedPercent
  const source = route === 'origin' || route === 'mirror' ? route : undefined
  return { ...transfer, downloadedBytes, totalBytes, percent, source }
}

function webTransfer(status: UpdateStatus): DownloadStatus | undefined {
  if (!status.enabled || !webDownloadInProgress(status.state)) return
  return describeDownload({ phase: status.state, version: status.availableWebVersion, downloadedBytes: status.webDownloadedBytes,
    totalBytes: status.webTotalBytes, percent: status.webProgress, source: status.webDownloadSource })
}

function apkTransfer(status: UpdateStatus): DownloadStatus | undefined {
  if (!status.enabled || !status.nativeInstallSupported || status.installState !== 'downloading') return
  return describeDownload({ phase: status.installVerifying ? 'verifying' : 'downloading', version: status.availableNativeVersion,
    downloadedBytes: status.installDownloadedBytes, totalBytes: status.installTotalBytes,
    percent: status.installProgress, source: status.installDownloadSource })
}

function measureDownloadRate(now: () => number) {
  let downloadSamples: { time: number; bytes: number }[] = []
  let sampledTransfer: { key: string; received: number } | undefined

  return (transfer: DownloadStatus | undefined): number | undefined => {
    const received = transfer?.downloadedBytes
    if (transfer?.phase !== 'downloading' || received === undefined || !transfer.source) {
      downloadSamples = []
      sampledTransfer = undefined
      return
    }
    const key = `${transfer.version}:${transfer.source}:${transfer.totalBytes}`
    const time = now()
    if (!sampledTransfer || sampledTransfer.key !== key || received < sampledTransfer.received) downloadSamples = []
    sampledTransfer = { key, received }
    downloadSamples = downloadSamples.filter((sample) => time - sample.time <= downloadRateWindowMs)
    const first = downloadSamples[0]
    const latest = downloadSamples.at(-1)
    if (!latest || time - latest.time >= 500) downloadSamples.push({ time, bytes: received })
    if (!first || time - first.time < 1_000 || received <= first.bytes) return
    return (received - first.bytes) * 1_000 / (time - first.time)
  }
}

export function createAppUpdates(bridge?: FitnessUpdatesBridge, now = () => performance.now()) {
  const status = shallowRef<UpdateStatus>()
  const webDownload = shallowRef<DownloadStatus>()
  const apkDownload = shallowRef<DownloadStatus>()
  const webDownloadRate = measureDownloadRate(now)
  const apkDownloadRate = measureDownloadRate(now)
  const switching = shallowRef(false)
  const hasChecked = shallowRef(false)
  let readiness: Promise<UpdateStatus | undefined> | undefined
  let checking: Promise<void> | undefined
  let awaitingCheck = false
  let refreshing: Promise<void> | undefined
  let installing = false
  let installRevision = 0
  let discoveryEvents = 0

  function publish(next: UpdateStatus) {
    const current = status.value
    if (next.enabled && current && (
      next.nativeVersion < current.nativeVersion
      || (next.nativeVersion === current.nativeVersion && next.webVersion < current.webVersion)
      || (next.updateRevision !== undefined && current.updateRevision !== undefined && next.updateRevision < current.updateRevision)
    )) return
    const web = webTransfer(next)
    const apk = apkTransfer(next)
    const webRate = webDownloadRate(web)
    const apkRate = apkDownloadRate(apk)
    webDownload.value = web && { ...web, bytesPerSecond: webRate }
    apkDownload.value = apk && { ...apk, bytesPerSecond: apkRate }
    status.value = next.enabled ? next : undefined
  }

  function ready(trainingActive: boolean, trialToken?: string): Promise<UpdateStatus | undefined> {
    if (!bridge) return Promise.resolve(undefined)
    readiness ??= bridge.ready(trialToken === undefined ? { trainingActive } : { trainingActive, trialToken })
      .then((next) => {
        if (!next.restarting) publish(next)
        return next
      }, () => undefined)
    return readiness
  }

  function reportError() {
    hasChecked.value = false
    if (status.value) publish({ ...status.value, state: 'error' })
  }

  function observeCheck(next: UpdateStatus) {
    awaitingCheck = next.state === 'checking' || webDownloadInProgress(next.state)
    hasChecked.value = next.enabled && !awaitingCheck && next.state !== 'offline' && next.state !== 'error'
  }

  function requestWebUpdate(request: () => Promise<UpdateStatus>, phase: 'checking' | 'downloading'): Promise<void> {
    if (checking) return checking
    const current = status.value
    if (!current || switching.value) return Promise.resolve()
    const beforeInstall = installRevision
    const beforeUpdate = discoveryEvents
    hasChecked.value = false
    const pending = webDownloadInProgress(current.state) ? undefined : {
      ...current, state: phase, webDownloadedBytes: undefined, webTotalBytes: undefined, webProgress: undefined, webDownloadSource: undefined,
    }
    if (pending) publish(pending)
    checking = request().then((next) => {
      if (switching.value || (beforeUpdate !== discoveryEvents && next.updateRevision === undefined)) return
      const observed = status.value
      if (observed && beforeInstall !== installRevision && next.nativeVersion === observed.nativeVersion &&
        next.availableNativeVersion === observed.availableNativeVersion) {
        publishWeb({ ...next, installState: observed.installState, installProgress: observed.installProgress,
          installDownloadedBytes: observed.installDownloadedBytes, installTotalBytes: observed.installTotalBytes,
          installDownloadSource: observed.installDownloadSource, installVerifying: observed.installVerifying,
          apkDownloaded: observed.apkDownloaded })
      } else {
        publishWeb(next)
      }
    }, () => {
      if (!switching.value && beforeUpdate === discoveryEvents
        && (status.value === pending || !webDownloadInProgress(status.value?.state))) reportError()
    }).finally(() => { checking = undefined })
    return checking
  }

  function check(allowMetered = false): Promise<void> {
    if (!bridge || (allowMetered && status.value?.state !== 'metered')) return Promise.resolve()
    return requestWebUpdate(() => bridge.check({ allowMetered }), 'checking')
  }

  function downloadWeb(offer: WebUpdateOffer, allowMetered = false): Promise<void> {
    const current = status.value
    const available = webUpdateOffer(current)
    if (!current || webDownloadInProgress(current.state) || !available || available.staged || available.key !== offer.key) return Promise.resolve()
    const download = bridge?.downloadWeb
    if (current.webDownloadSupported && download && offer.version !== undefined) {
      const version = offer.version
      return requestWebUpdate(() => download({ webVersion: version, allowMetered }), 'downloading')
    }
    return check(allowMetered)
  }

  function refresh(): Promise<void> {
    if (refreshing) return refreshing
    if (!bridge || !status.value || switching.value) return Promise.resolve()
    const previous = status.value
    refreshing = bridge.status().then((next) => {
      if (!switching.value && status.value === previous) {
        publishWeb(next, awaitingCheck && !checking)
      }
    }, () => {
      if (!checking && !switching.value && status.value === previous && !webDownloadInProgress(previous.state)) reportError()
    }).finally(() => { refreshing = undefined })
    return refreshing
  }

  async function requestInstall(expected: NativeUpdateOffer | undefined, downloadOnly: boolean, trainingActive: boolean): Promise<InstallResult> {
    if (switching.value) return 'busy'
    if (installing || nativeInstallInProgress(status.value?.installState)) return 'installing'
    const current = status.value
    if (!bridge || !current) return 'unavailable'
    const offer = nativeUpdateOffer(current)
    const direct = current.nativeInstallSupported === true
    if (direct && expected?.version !== undefined && current.nativeVersion >= expected.version) return 'installed'
    if (expected && expected.key !== offer?.key) return 'changed'
    if (!offer) return 'unavailable'
    if (downloadOnly && (!current.apkDownloadSupported || !bridge.prepareInstall)) return 'unavailable'
    if (downloadOnly && current.installState === 'downloaded') return 'downloaded'
    const revision = installRevision
    installing = true
    try {
      if (!direct) {
        await bridge.openInstall()
        return 'browser'
      }
      if (offer.version === undefined) return 'unavailable'
      const nativeVersion = offer.version
      const next = downloadOnly
        ? await bridge.prepareInstall?.({ nativeVersion, allowMetered: current.installState === 'metered' })
        : await bridge.openInstall({ nativeVersion, blocked: false, ...(current.apkDownloadSupported
          ? { trainingActive, allowTraining: true } : { trainingActive: false }) })
      if (!next?.enabled) return 'error'
      const { installRequest, ...latest } = next
      if (revision === installRevision) publishInstall(latest)
      const observed = status.value
      if (observed && observed.nativeVersion >= offer.version) return 'installed'
      if (installRequest === 'accepted') return 'started'
      if (installRequest === 'busy') return 'installing'
      if (installRequest === 'installed') return 'changed'
      if (installRequest) return installRequest
      if (nativeUpdateOffer(observed)?.key !== offer.key) return 'changed'
      if (nativeInstallInProgress(observed?.installState)) return 'started'
      if (downloadOnly && observed?.installState === 'downloaded') return 'downloaded'
      if (observed?.installState === 'error' || observed?.installState === 'blocked') return observed.installState
      return 'unavailable'
    } catch {
      return 'error'
    } finally {
      installing = false
    }
  }

  function openInstall(expected?: NativeUpdateOffer, trainingActive = false) {
    return requestInstall(expected, false, trainingActive)
  }

  function prepareInstall(expected: NativeUpdateOffer) {
    return requestInstall(expected, true, false)
  }

  function publishInstall(next: UpdateStatus) {
    if (switching.value || !next.nativeInstallSupported) return
    installRevision += 1
    publish(next)
  }

  async function cancelInstall(offer: NativeUpdateOffer) {
    if (!status.value?.nativeInstallSupported || offer.version === undefined || !bridge?.cancelInstall) return
    const revision = installRevision
    const next = await bridge.cancelInstall({ nativeVersion: offer.version }).catch(() => undefined)
    if (next && revision === installRevision) publishInstall(next)
  }

  async function apply(automatic: boolean, prepare: () => Promise<UpdateBlock | undefined>, trainingActive = false,
    expected?: { version: number; canApply: () => boolean }): Promise<ApplyResult> {
    if (switching.value) return 'busy'
    if (automatic && trainingActive) return 'busy'
    const version = stagedWebVersion(status.value)
    if (!bridge?.apply || version === undefined) return 'unavailable'
    if (expected && version !== expected.version) return 'changed'
    switching.value = true
    let restarting = false
    try {
      const blocked = await prepare()
      if (blocked) return blocked
      if (stagedWebVersion(status.value) !== version) return 'changed'
      if (expected && !expected.canApply()) return 'busy'
      const protection = status.value?.webDownloadSupported
        ? { trainingActive, allowTraining: !automatic } : { trainingActive: false }
      const next = await bridge.apply({ webVersion: version, blocked: false, automatic, ...protection })
      restarting = Boolean(next.restarting)
      if (restarting) return 'restarting'
      publish(next)
      if (next.applyBlock === 'training') return 'busy'
      return next.applyBlock ?? 'unavailable'
    } catch {
      return 'error'
    } finally {
      if (!restarting) switching.value = false
    }
  }

  async function reportProtection(blocked: boolean, trainingActive = false) {
    if (!(status.value?.activationSupported || status.value?.nativeInstallSupported) || !bridge?.reportProtection) return
    const protection = status.value.webDownloadSupported ? { blocked, trainingActive } : { blocked }
    await bridge.reportProtection(protection).catch(() => undefined)
  }

  async function onForeground(listener: () => void) {
    return bridge?.addListener?.('foreground', listener).catch(() => undefined)
  }

  async function onInstallStatus() {
    if (!status.value?.nativeInstallSupported) return
    return bridge?.addListener?.('installStatus', publishInstall).catch(() => undefined)
  }

  function publishWeb(next: UpdateStatus, checked = true) {
    const current = status.value
    if (switching.value || (next.updateRevision !== undefined && current?.updateRevision !== undefined && next.updateRevision < current.updateRevision)) return
    if (checked) observeCheck(next)
    publish(next)
  }

  async function onUpdateStatus() {
    if (!status.value?.webDownloadSupported) return
    return bridge?.addListener?.('updateStatus', (next) => {
      discoveryEvents += 1
      publishWeb(next)
    }).catch(() => undefined)
  }

  return { supported: Boolean(bridge), status: shallowReadonly(status), webDownload: shallowReadonly(webDownload),
    apkDownload: shallowReadonly(apkDownload), switching: shallowReadonly(switching),
    hasChecked: shallowReadonly(hasChecked), ready,
    check, downloadWeb, refresh, openInstall, prepareInstall, cancelInstall, apply, reportProtection,
    onForeground, onInstallStatus, onUpdateStatus }
}

const nativeUpdates = registerPlugin<FitnessUpdatesBridge>('FitnessUpdates')

export const appUpdates = createAppUpdates(!import.meta.env?.DEV && Capacitor.isNativePlatform()
  && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('FitnessUpdates') ? nativeUpdates : undefined)
