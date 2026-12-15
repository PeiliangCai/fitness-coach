<script setup lang="ts">
import { computed, inject, ref, useId, watch } from 'vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import {
  appUpdates, nativeInstallInProgress, nativeUpdateOffer, stagedWebVersion, updatePageControls, webUpdateOffer,
  type InstallResult, type UpdateBlock, type UpdatePhase,
} from '../../platform/updates'
import { pageRestartMessages, type PageRestartBlock } from './pageRestart'

const emit = defineEmits<{ later: [] }>()
defineProps<{ showLicenses?: boolean; restartWait?: PageRestartBlock | 'error' }>()
const status = appUpdates.status
const pageDownload = appUpdates.webDownload
const apkTransfer = appUpdates.apkDownload
const controls = inject(updatePageControls)
const panel = ref<HTMLElement>()
const licenseTrigger = ref<HTMLButtonElement>()
const licenseOpen = ref(false)
const openingInstaller = ref(false)
const installResult = ref<InstallResult>()
const nativeOffer = computed(() => nativeUpdateOffer(status.value))
const webOffer = computed(() => webUpdateOffer(status.value))
const readyWebVersion = computed(() => stagedWebVersion(status.value))
const otherWebOffer = computed(() => readyWebVersion.value === undefined || !webOffer.value?.staged ? webOffer.value : undefined)
const direct = computed(() => status.value?.nativeInstallSupported === true)
const separateApkDownload = computed(() => status.value?.apkDownloadSupported === true)
const installState = computed(() => direct.value ? status.value?.installState : undefined)
const apkDownloaded = computed(() => status.value?.apkDownloaded === true || installState.value === 'downloaded')
const downloadApk = computed(() => separateApkDownload.value && !apkDownloaded.value)
const installerBusy = computed(() => openingInstaller.value || nativeInstallInProgress(installState.value))
const checking = computed(() => status.value?.state === 'checking')
const sameNativeLabel = computed(() => nativeOffer.value?.version !== undefined && nativeOffer.value.label === status.value?.nativeLabel)
const currentBlock = computed(() => controls?.blocked.value)
const trainingActivity = computed(() => controls?.trainingActivity.value)
const restartFailed = computed(() => controls?.restartFailed.value)
const downloadSizeId = useId()
const apkSizeId = useId()
const downloadSizeFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let unit = 0
  while (bytes >= 1_000 && unit < units.length - 1) {
    bytes /= 1_000
    unit += 1
  }
  return `${downloadSizeFormat.format(bytes)} ${units[unit]}`
}

function transferSize(downloadedBytes?: number, totalBytes?: number) {
  if (downloadedBytes === undefined) return totalBytes === undefined ? undefined : `共 ${formatBytes(totalBytes)}`
  if (totalBytes === undefined) return `已下载 ${formatBytes(downloadedBytes)}`
  return `${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)}`
}

function transferConnection(transfer: typeof pageDownload.value) {
  if (transfer?.phase !== 'downloading') return
  const source = transfer.source === 'mirror' ? '加速线路下载' : transfer.source === 'origin' ? '从服务电脑下载' : undefined
  const rate = transfer.bytesPerSecond === undefined ? undefined : `${formatBytes(transfer.bytesPerSecond)}/秒`
  return [source, rate].filter(Boolean).join(' · ')
}

const downloadSize = computed(() => transferSize(pageDownload.value?.downloadedBytes, pageDownload.value?.totalBytes))
const downloadConnection = computed(() => transferConnection(pageDownload.value))
const apkSize = computed(() => transferSize(apkTransfer.value?.downloadedBytes, apkTransfer.value?.totalBytes))
const apkConnection = computed(() => transferConnection(apkTransfer.value))
const savedApkSize = computed(() => {
  if (apkDownloaded.value || apkTransfer.value) return
  const { installDownloadedBytes: received, installTotalBytes: total } = status.value ?? {}
  if (received === undefined || total === undefined || !Number.isSafeInteger(received) || !Number.isSafeInteger(total)
    || received <= 0 || received > total) return
  return transferSize(received, total)
})

const blockedLabels: Record<UpdateBlock, string> = {
  draft: '请先保存或取消当前编辑，再安装应用更新。',
  busy: '当前操作完成后即可安装应用更新。',
}
const labels: Partial<Record<UpdatePhase, string>> = {
  checking: '正在检查更新…',
  metered: '当前为计量网络，可等 Wi-Fi 或使用流量下载。',
  offline: '当前离线，暂时无法检查新版本。',
  error: '页面更新暂时无法取得，请稍后重试。',
}
const updateCheckMessage = computed(() => {
  const phase = status.value?.state
  if (!phase || (phase === 'error' && nativeOffer.value)) return
  if (webOffer.value && !(webOffer.value.staged && phase === 'checking')) return
  return labels[phase]
})
const installMessages = {
  permission: '请在 Android 设置中允许本应用安装更新，然后返回继续。',
  downloaded: '安装包已下载。安装时请在 Android 系统界面确认。',
  metered: '当前为计量网络，下载安装包将使用流量。',
  confirming: '请在 Android 安装界面确认安装。安装完成后重新打开应用。',
  canceled: '安装已取消。可以继续安装已下载的更新。',
  blocked: '当前操作完成后即可安装更新。',
  error: '更新未能完成，请重试。',
  unavailable: '暂时无法打开 Android 安装，请稍后重试。',
}
const installMessage = computed(() => {
  const phase = installState.value
  if (!phase || phase === 'downloading') return
  if (phase === 'error' && savedApkSize.value) return '下载中断，可继续下载。'
  if (phase === 'canceled' && !apkDownloaded.value) return '下载已暂停。'
  return installMessages[phase]
})

const installerLabel = computed(() => {
  if (openingInstaller.value) return downloadApk.value ? '正在准备下载…' : '正在打开…'
  if (!direct.value) return '在浏览器下载 APK'
  if (installState.value === 'permission') return '等待系统授权…'
  if (installState.value === 'downloading') return '正在下载安装包…'
  if (installState.value === 'confirming') return '等待系统确认…'
  if (downloadApk.value) {
    if (installState.value === 'metered') return '使用流量下载'
    if (savedApkSize.value) return '继续下载'
    if (installState.value === 'error') return '重试下载'
    return '下载安装包'
  }
  if (installState.value === 'canceled' || installState.value === 'blocked') return '继续安装'
  if (installState.value === 'error' || installState.value === 'unavailable' || installResult.value === 'error') return '重试安装'
  return separateApkDownload.value ? '立即安装' : '下载并安装'
})

watch(() => nativeOffer.value?.key, () => {
  if (!openingInstaller.value) installResult.value = undefined
})

async function openInstaller() {
  if (!panel.value || !controls || !nativeOffer.value) return
  openingInstaller.value = true
  try {
    installResult.value = downloadApk.value
      ? await appUpdates.prepareInstall(nativeOffer.value)
      : await controls.install(panel.value, nativeOffer.value)
  } finally {
    openingInstaller.value = false
  }
}

function downloadPage() {
  if (webOffer.value) void appUpdates.downloadWeb(webOffer.value, status.value?.state === 'metered')
}

function recheck() {
  installResult.value = undefined
  void appUpdates.check()
}
</script>

<template>
  <div v-if="status" ref="panel" class="stack" data-feedback-activity="updates" :aria-busy="appUpdates.switching.value">
    <dl class="version-list">
      <div>
        <dt>当前应用版本</dt>
        <dd><bdi>{{ status.nativeLabel || status.nativeVersion }}</bdi><span v-if="sameNativeLabel">（构建 {{ status.nativeVersion }}）</span></dd>
      </div>
      <div v-if="nativeOffer" class="version-offered">
        <dt>可安装的应用版本</dt>
        <dd><bdi>{{ nativeOffer.label }}</bdi><span v-if="sameNativeLabel">（构建 {{ nativeOffer.version }}）</span></dd>
      </div>
      <div><dt>当前页面版本</dt><dd>{{ status.webVersion }}</dd></div>
      <div v-if="readyWebVersion !== undefined" class="version-offered">
        <dt>已就绪的页面版本</dt><dd>{{ readyWebVersion }}</dd>
      </div>
      <div v-if="otherWebOffer?.version" class="version-offered">
        <dt>可更新的页面版本</dt><dd>{{ otherWebOffer.version }}</dd>
      </div>
    </dl>

    <p v-if="(nativeOffer || webOffer) && trainingActivity === 'rest'" class="training-update" role="status">
      组间计时正在运行。现在更新后，回到训练会按原时间继续计时。
    </p>
    <p v-else-if="(nativeOffer || webOffer) && trainingActivity === 'elapsedRest'" class="training-update" role="status">
      组间休息已到点。更新后回到训练，仍按原时间计算已用间歇。
    </p>
    <p v-else-if="(nativeOffer || webOffer) && trainingActivity === 'set'" class="training-update" role="status">
      当前一组正在训练。更新后可继续这一组，已保存的训练记录会保留。
    </p>
    <p v-if="nativeOffer && currentBlock" class="section-subtitle" role="status">{{ blockedLabels[currentBlock] }}</p>

    <template v-if="nativeOffer || installState || installResult">
      <div v-if="apkTransfer" class="update-download">
        <div class="download-summary">
          <p role="status">{{ apkTransfer.phase === 'verifying' ? '安装包已下载，正在校验' : '安装包下载中' }}</p>
          <span v-if="apkTransfer.percent !== undefined" aria-hidden="true">{{ apkTransfer.percent }}%</span>
        </div>
        <progress :value.attr="apkTransfer.percent" max="100" aria-label="安装包下载进度"
          :aria-describedby="apkSize ? apkSizeId : undefined" />
        <div v-if="apkSize || apkConnection" class="download-details section-subtitle">
          <span v-if="apkSize" :id="apkSizeId">{{ apkSize }}</span>
          <span v-if="apkConnection">{{ apkConnection }}</span>
        </div>
      </div>
      <p v-else-if="installMessage" :class="installState === 'error' && !savedApkSize ? 'error-text' : 'section-subtitle'" role="status">
        {{ installMessage }}
      </p>
      <p v-else-if="nativeOffer && direct && !savedApkSize" class="section-subtitle">
        {{ apkDownloaded ? installMessages.downloaded : separateApkDownload ? '安装包可在后台下载。准备好后，你可以选择何时安装。' : '下载和校验完成后，由 Android 显示安装确认。' }}
      </p>
      <p v-else-if="nativeOffer && !direct" class="section-subtitle">在浏览器下载后，到「文件管理 → 下载」打开 APK，按 Android 提示安装。</p>
      <p v-if="savedApkSize" class="section-subtitle" role="status">已保存 {{ savedApkSize }}</p>
      <p v-if="installResult === 'installed'" class="success-text" role="status">Android 已安装上方显示的应用版本。</p>
      <p v-else-if="installResult === 'changed'" class="section-subtitle" role="status">可用的应用版本已变化，请查看当前版本。</p>
      <p v-else-if="installResult === 'blocked' && installState !== 'blocked'" class="section-subtitle" role="status">{{ installMessages.blocked }}</p>
      <p v-else-if="installResult === 'unavailable' && installState !== 'unavailable'" class="section-subtitle" role="status">{{ installMessages.unavailable }}</p>
      <p v-else-if="installResult === 'error' && installState !== 'error'" class="error-text" role="alert">
        {{ direct ? '更新未能启动，请稍后重试。' : '无法打开下载页，请稍后重试。' }}
      </p>
    </template>

    <button v-if="nativeOffer" type="button" class="button primary"
      :disabled="!controls || (!downloadApk && !!currentBlock) || installerBusy || appUpdates.switching.value"
      @click="openInstaller">{{ installerLabel }}</button>

    <div v-if="readyWebVersion !== undefined" class="stack" :class="{ 'separate-update': nativeOffer }">
      <p v-if="restartWait" class="section-subtitle" role="status">{{ pageRestartMessages[restartWait] }}</p>
      <button v-if="restartFailed" type="button" class="button" :class="nativeOffer ? 'secondary' : 'primary'"
        :disabled="appUpdates.switching.value" @click="controls?.retryRestart()">重试页面更新</button>
      <p v-else-if="!restartWait" class="section-subtitle">页面更新已下载并校验，应用会自动重新打开。</p>
    </div>

    <div v-if="otherWebOffer || pageDownload" class="stack" :class="{ 'separate-update': nativeOffer || readyWebVersion !== undefined }">
      <div v-if="pageDownload" class="update-download">
        <div class="download-summary">
          <p role="status">{{ pageDownload.phase === 'verifying' ? '页面包已下载，正在校验' : '页面包下载中' }}</p>
          <span v-if="pageDownload.percent !== undefined" aria-hidden="true">{{ pageDownload.percent }}%</span>
        </div>
        <progress :value.attr="pageDownload.percent" max="100" aria-label="页面包下载进度"
          :aria-describedby="downloadSize ? downloadSizeId : undefined" />
        <div v-if="downloadSize || downloadConnection" class="download-details section-subtitle">
          <span v-if="downloadSize" :id="downloadSizeId">{{ downloadSize }}</span>
          <span v-if="downloadConnection">{{ downloadConnection }}</span>
        </div>
        <p v-if="pageDownload.phase === 'verifying' && status.activationSupported" class="section-subtitle">
          校验通过后，应用会自动重新打开。
        </p>
        <p v-else-if="pageDownload.percent === undefined && !downloadSize" class="section-subtitle">可以返回继续使用。</p>
      </div>
      <template v-else-if="otherWebOffer?.staged">
        <p role="status">页面更新已下载。</p>
        <p class="section-subtitle">准备好后，完全退出应用并重新打开，即可使用新的页面版本。</p>
      </template>
      <template v-else>
        <p v-if="labels[status.state]" class="section-subtitle" role="status">{{ labels[status.state] }}</p>
        <button type="button" class="button" :class="nativeOffer ? 'secondary' : 'primary'"
          :disabled="checking || appUpdates.switching.value" @click="downloadPage">{{ status.state === 'metered' ? '使用流量下载' : '下载页面更新' }}</button>
      </template>
    </div>

    <p v-if="status.failedWebVersion" class="section-subtitle" role="status">
      页面版本 {{ status.failedWebVersion }} 未能启动。当前使用页面版本 {{ status.webVersion }}。
    </p>
    <p v-if="updateCheckMessage" class="section-subtitle" role="status">
      {{ updateCheckMessage }}
    </p>
    <p v-else-if="!nativeOffer && !webOffer && !pageDownload && !installState && !installResult" class="section-subtitle" role="status">
      {{ status.state === 'native' ? '暂时无法确认可用的应用版本，请重新检查。' :
        appUpdates.hasChecked.value && !status.failedWebVersion ? '已是最新版本。' : '请检查是否有可用更新。' }}
    </p>
    <div class="actions update-actions">
      <button type="button" class="button secondary" :disabled="checking || appUpdates.switching.value"
        @click="recheck">检查更新</button>
      <button v-if="nativeOffer || otherWebOffer || pageDownload || restartFailed" type="button" class="button ghost" :disabled="appUpdates.switching.value"
        @click="emit('later')">稍后</button>
    </div>
  </div>
  <button v-if="showLicenses" ref="licenseTrigger" type="button" class="button ghost license-trigger"
    aria-haspopup="dialog" @click="licenseOpen = true">素材许可</button>
  <BottomSheet v-if="showLicenses" :open="licenseOpen" title="素材许可" heading-id="asset-license-heading"
    :return-focus="licenseTrigger" @close="licenseOpen = false">
    <p class="image-attribution">
      部分动作示意图来自 <a href="https://github.com/everkinetic/data/tree/446bb9a3d0c3beb6b84f7c9d77dfc8af707a2ab6"
        target="_blank" rel="noopener noreferrer">Everkinetic（Greg Priday）</a>，采用
      <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>。
      图片已缩放并转为 WebP。
    </p>
    <p class="image-attribution">
      倒计时语音使用 Piper「超文」离线合成，音轨已剪裁、调速并统一音量。底座采用第 92 号读者 Cori Samuel 的录音，收录于
      <a href="https://www.openslr.org/109/" target="_blank" rel="noopener noreferrer">Hi-Fi TTS 数据集</a>（Evelina Bakhturina、Vitaly Lavrukhin、Boris Ginsburg、Yang Zhang），许可为
      <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>。
    </p>
  </BottomSheet>
</template>

<style scoped>
.version-list { display: grid; padding: var(--space-8) var(--space-12); border-radius: var(--radius); background: var(--surface-tint); }
.version-list div { display: flex; justify-content: space-between; flex-wrap: wrap; gap: var(--space-4) var(--space-12); padding-block: var(--space-4); }
.version-list dt { color: var(--muted); }
.version-list dd { font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.version-list .version-offered dt { color: var(--ink); }
.training-update { padding: var(--space-8) var(--space-12); border-radius: .75rem; background: var(--surface-tint); }
.separate-update { padding-block-start: var(--space-12); border-block-start: 1px solid var(--line); }
.update-download {
  display: grid;
  min-inline-size: 0;
  gap: var(--space-8);
  padding: var(--space-12);
  border-radius: var(--radius);
  background: var(--surface-tint);
  font-variant-numeric: tabular-nums;
}
.download-summary, .download-details {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-8);
}
.download-summary { font-weight: 700; }
.download-summary span { color: var(--accent-dark); }
.update-download progress { inline-size: 100%; block-size: var(--space-12); accent-color: var(--accent-dark); }
@media (prefers-reduced-motion: reduce) {
  .update-download progress:indeterminate {
    appearance: none;
    border: 0;
    border-radius: var(--radius);
    background: repeating-linear-gradient(120deg, var(--line) 0 4px, var(--line-strong) 4px 6px);
  }
  .update-download progress:indeterminate::-webkit-progress-bar { background: transparent; }
  .update-download progress:indeterminate::-webkit-progress-value { display: none; }
  .update-download progress:indeterminate::-moz-progress-bar { display: none; }
}
.update-actions { justify-content: space-between; }
.license-trigger { justify-self: start; }
.image-attribution { overflow-wrap: anywhere; }
.image-attribution a { color: var(--accent-dark); text-underline-offset: .18em; }
</style>
