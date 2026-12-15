<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import SportMusic from '../music/SportMusic.vue'
import { displayDate } from '../records/localDate'
import RunHistory from './RunHistory.vue'
import RunLandscape from './RunLandscape.vue'
import RunRoute from './RunRoute.vue'
import RunSplits from './RunSplits.vue'
import { formatRunDistance, runPace, runTime, signalReady } from './runRecords'
import { useRun } from './useRun'

const props = defineProps<{ today: string; visible: boolean; foreground: boolean }>()
const emit = defineEmits<{ active: [value: boolean] }>()
const { available, ready, status, session, metrics, busy, problem, countdown, records,
  start, stopCountdown, perform, save, discard, remove, route, retry } = useRun(() => props.visible, () => props.foreground)

const history = ref<InstanceType<typeof RunHistory>>()
const primaryButton = ref<HTMLButtonElement>()
const controls = ref<HTMLElement>()
const anchor = ref<HTMLElement>()
const sheet = ref<'finish' | 'discard'>()
const heading = useId()

const awaitingStart = computed(() => status.value === 'idle' || status.value === 'locating')
const moving = computed(() => status.value === 'running' || status.value === 'paused')
const title = computed(() => ({
  idle: '户外跑步', locating: '户外跑步', running: '跑步中', paused: '已暂停', finished: '跑步待保存',
})[status.value])
const elapsed = computed(() => session.value?.elapsedMs ?? 0)
const good = computed(() => signalReady(session.value))
const valid = computed(() => metrics.value.distanceM > 0 && metrics.value.splits.length > 0 && elapsed.value > 0)
const distance = computed(() => awaitingStart.value ? { amount: '0.00', unit: '公里' } : formatRunDistance(metrics.value.distanceM))
const month = computed(() => records.value.filter(({ data }) => data.date.slice(0, 7) === props.today.slice(0, 7)))
const monthDistance = computed(() => formatRunDistance(month.value.reduce((sum, { data }) => sum + data.distanceM, 0)))
const latest = computed(() => records.value[0])
const latestDate = computed(() => {
  if (!latest.value) return ''
  const date = latest.value.data.date
  return (date.slice(0, 4) === props.today.slice(0, 4) ? '' : date.slice(0, 4) + '年') + displayDate(date)
})
const latestDistance = computed(() => formatRunDistance(latest.value?.data.distanceM ?? 0))

const currentPace = computed(() => status.value === 'running' && good.value
  ? formatPace(metrics.value.recentPaceMs) : undefined)
const averagePace = computed(() => elapsed.value >= 8_000 && metrics.value.distanceM >= 20
  ? formatPace(elapsed.value, metrics.value.distanceM) : undefined)
const currentPaceStatus = computed(() => {
  if (status.value === 'paused') return '已暂停'
  if (status.value === 'finished') return '已结束'
  if (status.value === 'running' && !good.value) return '信号弱'
  return '待采样'
})
const signal = computed(() => {
  if (status.value === 'idle') return 'GPS 待定位'
  if (status.value === 'paused') return 'GPS 已暂停'
  if (status.value === 'finished') return '记录待保存'
  if (good.value) return 'GPS 约 ±' + Math.ceil(session.value!.accuracy!) + ' 米'
  return status.value === 'locating' ? 'GPS 正在定位' : 'GPS 信号弱'
})
const hint = computed(() => {
  if (!available) return '请在修身录手机版中使用定位，安卓需要 1.17 或更新版本。'
  if (!ready.value) return '正在读取本机记录…'
  if (status.value === 'idle') return '请在室外开阔处准备，定位稳定后再起跑。'
  if (status.value === 'locating') {
    if (countdown.value) return '倒数结束后开始记录。'
    return good.value ? '定位已就绪，点击开始后倒数 3 秒。' : '请在开阔处等待定位稳定。'
  }
  if (status.value === 'running') return good.value ? '锁屏后继续记录，距离和配速为定位估算。' : '定位信号弱，计时继续。信号中断的路段会跳过。'
  if (status.value === 'paused') {
    if (session.value?.interrupted) return '上次跑步意外中断，已恢复到暂停状态。'
    return valid.value ? '计时已暂停，继续跑步时会重新定位。' : '还没有测到有效距离，可以继续跑步。'
  }
  return valid.value ? '本次跑步已结束，请保存记录。' : '本次跑步没有测到有效距离。'
})

watch(status, state => {
  emit('active', state === 'running' || state === 'paused' || state === 'finished')
}, { immediate: true })
watch(status, async () => {
  if (!props.visible) return
  const restoreFocus = document.activeElement?.matches(':focus-visible')
    && controls.value?.contains(document.activeElement)
  await nextTick()
  if (!props.visible || document.querySelector('.bottom-sheet[open]')) return
  const button = primaryButton.value ?? controls.value?.querySelector('button')
  if (!button) return
  const { top, bottom } = button.getBoundingClientRect()
  const headerBottom = document.querySelector('.topbar-feedback')?.getBoundingClientRect().bottom ?? 0
  const navigationTop = document.querySelector('.bottom-nav')?.getBoundingClientRect().top ?? window.innerHeight
  if (top < headerBottom || bottom > Math.min(window.innerHeight, navigationTop)) {
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  if (restoreFocus) button.focus({ preventScroll: true })
})
watch(() => props.visible, visible => { if (!visible) sheet.value = undefined })

function formatPace(duration?: number, meters?: number) {
  const pace = runPace(duration, meters)
  return pace === runPace() ? undefined : pace
}

function confirm(action: 'finish' | 'discard', event: MouseEvent) {
  anchor.value = event.currentTarget as HTMLElement
  sheet.value = action
}

async function finish() {
  sheet.value = undefined
  if (status.value === 'paused' && !await perform('finish')) return
  const id = await save()
  await nextTick()
  if (id && props.visible) void history.value?.detail(id, primaryButton.value)
}
</script>

<template>
  <section class="page run-page" aria-label="户外跑步" :data-run-state="status"
    :data-feedback-activity="status === 'idle' ? 'idle' : 'run_recording'">
    <header class="run-header">
      <h1 aria-live="polite">{{ title }}</h1>
      <SportMusic v-if="moving" />
      <div v-show="!moving">
        <RunHistory ref="history" :records="records" :visible="visible" :busy="busy" :remove="remove" :route="route" />
      </div>
    </header>

    <section class="dashboard" aria-label="跑步数据" :class="{ 'dashboard--tracking': !awaitingStart }">
      <div class="signal">
        <span :class="{ good: good && (status === 'running' || status === 'locating') }">
          <svg width="17" height="16" viewBox="0 0 17 16" aria-hidden="true" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <path d="M2 13V11m4 2V8m4 5V5m4 8V2" />
          </svg>{{ signal }}
        </span>
        <span><AppIcon name="lock" />轨迹仅存本机</span>
      </div>
      <div class="distance" :class="{ countdown }">
        <div v-if="countdown" role="status"><strong>{{ countdown }}</strong><span>准备起跑</span></div>
        <div v-else><strong>{{ distance.amount }}</strong><span>{{ distance.unit }}</span></div>
      </div>
      <RunLandscape v-if="awaitingStart" :locating="status === 'locating' && !good" :starting="!!countdown" />
      <dl v-else class="stats">
        <div>
          <dt>运动时长</dt>
          <dd class="reading">{{ runTime(elapsed) }}</dd>
        </div>
        <div>
          <dt>当前配速 <small>分/公里</small></dt>
          <dd :class="currentPace ? 'reading' : 'reading-status'">{{ currentPace ?? currentPaceStatus }}</dd>
        </div>
        <div>
          <dt>平均配速 <small>分/公里</small></dt>
          <dd :class="averagePace ? 'reading' : 'reading-status'">{{ averagePace ?? '待采样' }}</dd>
        </div>
      </dl>
    </section>

    <div ref="controls" class="controls" tabindex="-1">
      <div class="run-actions" :class="{ paired: status === 'locating' || (status === 'paused' && valid) }">
        <button v-if="!ready" type="button" class="button secondary" :disabled="busy || !problem" @click="retry">重新读取</button>
        <button v-else-if="status === 'idle'" ref="primaryButton" type="button" class="button primary" :disabled="busy || !available"
          @click="perform('prepare')"><AppIcon name="running" />{{ busy ? '正在准备…' : '准备跑步' }}</button>
        <template v-else-if="status === 'locating'">
          <button v-if="countdown" type="button" class="button secondary" @click="stopCountdown">取消倒计时</button>
          <button v-else type="button" class="button secondary" :disabled="busy" @click="perform('clear')">取消</button>
          <button ref="primaryButton" type="button" class="button primary" :disabled="busy || !good || !!countdown"
            @click="start">{{ countdown ? '即将起跑' : good ? '开始跑步' : '等待定位…' }}</button>
        </template>
        <button v-else-if="status === 'running'" ref="primaryButton" type="button" class="button primary" :disabled="busy"
          @click="perform('pause')">
          <svg width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M5 3v12m8-12v12" /></svg>暂停跑步
        </button>
        <template v-else-if="status === 'paused'">
          <button ref="primaryButton" type="button" class="button primary" :disabled="busy" @click="perform('resume')">继续跑步</button>
          <button v-if="valid" type="button" class="button secondary" :disabled="busy" aria-haspopup="dialog"
            @click="confirm('finish', $event)">结束跑步</button>
        </template>
        <button v-else-if="valid" ref="primaryButton" type="button" class="button primary" :disabled="busy" aria-haspopup="dialog"
          @click="confirm('finish', $event)">保存记录</button>
      </div>
      <p v-if="problem" role="alert" class="error-text">{{ problem }}</p>
      <p v-else class="section-subtitle">{{ hint }}</p>
    </div>

    <template v-if="!awaitingStart">
      <section class="card route-panel" aria-label="跑步路线">
        <h2>跑步路线</h2>
        <RunRoute v-if="metrics.segments.length" :segments="metrics.segments" :live="moving" />
        <div v-else class="no-route">
          <AppIcon name="running" />
          {{ status === 'finished' ? '本次没有记录到路线' : '移动后显示路线' }}
        </div>
        <p v-if="metrics.gaps" class="section-subtitle">定位中断 {{ metrics.gaps }} 次，已跳过缺失路段。</p>
      </section>
      <section v-if="metrics.splits.length" class="card splits-panel">
        <RunSplits :splits="metrics.splits" />
      </section>
    </template>

    <section v-if="status === 'idle' && ready" class="card month" aria-label="本月跑步">
      <div class="month-summary">
        <h2>本月跑步</h2>
        <p v-if="month.length" class="month-totals">
          <span><strong>{{ monthDistance.amount }}</strong> {{ monthDistance.unit }}</span>
          <span><strong>{{ month.length }}</strong> 次</span>
        </p>
        <p v-else class="section-subtitle">本月还没有跑步记录。保存后，这里会汇总里程和次数。</p>
      </div>
      <button v-if="latest" type="button" class="button ghost latest-run" aria-haspopup="dialog"
        @click="history?.detail(latest.id, $event.currentTarget as HTMLElement)">
        <span>最近一次 <small>{{ latestDate }} · {{ latestDistance.amount }} {{ latestDistance.unit }}</small></span>
        <AppIcon name="chevron-right" />
      </button>
    </section>

    <div v-if="status === 'paused' || status === 'finished'" class="discard">
      <button type="button" class="button danger" :disabled="busy" aria-haspopup="dialog"
        @click="confirm('discard', $event)">放弃本次记录</button>
    </div>

    <BottomSheet :open="!!sheet" :title="sheet === 'discard' ? '放弃本次记录？' : '结束并保存跑步？'"
      :heading-id="heading" :return-focus="anchor" @close="sheet = undefined">
      <p>{{ distance.amount }} {{ distance.unit }} · {{ runTime(elapsed) }}</p>
      <p class="section-subtitle">{{ sheet === 'discard' ? '本次路线和数据会被清除，无法恢复。' : '路线只保存在这台手机。距离、用时和分段配速会随账号同步。' }}</p>
      <button v-if="sheet === 'discard'" type="button" class="button danger" :disabled="busy" @click="sheet = undefined; discard()">确认放弃</button>
      <button v-else type="button" class="button primary" :disabled="busy" @click="finish">结束并保存</button>
      <button type="button" class="button secondary" @click="sheet = undefined">取消</button>
    </BottomSheet>
  </section>
</template>

<style scoped>
.run-page {
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}

.run-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0 var(--space-8);
  min-block-size: var(--touch-target);
}
.run-header h1 { font-size: clamp(1.35rem, 5.7vw, 1.65rem); }
.run-header :deep(.listen) { min-inline-size: var(--touch-target); }

.dashboard {
  overflow: hidden;
  color: #fffaf1;
  background: radial-gradient(ellipse at 72% 66%, #33534b, transparent 69%), #162a26;
  border-radius: 1.5rem;
  box-shadow: 0 10px 20px #0f241920;
}
.signal {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: var(--space-4) var(--space-8);
  padding: var(--space-12) var(--space-16) var(--space-8);
  font-size: .8125rem;
  font-weight: 550;
  line-height: 1.35;
  color: #d5dfd6;
}
.signal span { display: inline-flex; align-items: center; gap: var(--space-4); }
.signal .good { color: #a9ebc0; }
.signal .app-icon { width: 1rem; height: 1rem; }
.distance {
  text-align: center;
  color: #dbdfd4;
  font-size: .9375rem;
  line-height: 1.35;
}
.distance > div { display: grid; gap: var(--space-4); }
.distance strong, .reading, .month-totals strong {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.distance strong {
  font-size: clamp(4rem, 22vw, 6.5rem);
  color: #fffbf1;
  line-height: 1;
  overflow-wrap: anywhere;
}
.distance.countdown strong { color: #ff9d66; }
.dashboard--tracking .distance { padding-block: var(--space-4) var(--space-12); }
.hills { max-height: clamp(5rem, 35vw, 10rem); }

.stats {
  display: grid;
  grid-template-columns: 1.12fr 1fr 1fr;
  gap: var(--space-4);
  margin: 0;
  padding: var(--space-12) var(--space-8) var(--space-16);
  background: #10231f;
  text-align: center;
}
.stats > div { display: grid; min-width: 0; grid-template-rows: 1fr auto; }
.stats > div + div { border-inline-start: 1px solid #ffffff1f; }
.stats dt { color: #c7d5cb; font-size: .8125rem; line-height: 1.3; }
.stats small { display: block; font-size: .75rem; }
.stats dd {
  display: grid;
  place-items: center;
  min-block-size: 1.45rem;
  margin-top: var(--space-4);
  line-height: 1.1;
}
.reading { font-size: clamp(1.125rem, 6.3vw, 1.75rem); }
.reading-status { color: #d7e1d8; font-size: .8125rem; }

.controls { display: grid; gap: var(--space-8); text-align: center; }
.run-actions { display: grid; gap: var(--space-8); }
.run-actions:empty { display: none; }
.run-actions.paired { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.run-actions .button {
  min-block-size: max(48px, 3.5rem);
  padding-inline: var(--space-8);
  border-radius: 1.1rem;
  font-size: 1rem;
}
.run-actions .button.secondary { border-color: var(--line-subtle); }

.route-panel, .splits-panel { min-inline-size: 0; }
.route-panel { gap: var(--space-12); }
.route-panel :deep(.run-route) { max-inline-size: 32rem; margin-inline: auto; }
.no-route {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: var(--space-8);
  min-height: 6rem;
  border-radius: .875rem;
  background: var(--surface-tint);
  color: var(--muted);
  font-size: .875rem;
}
.no-route .app-icon { width: 1.625rem; height: 1.625rem; }
.discard {
  border-block-start: 1px solid var(--line);
  padding-block-start: var(--space-12);
  text-align: center;
}

.month { gap: var(--space-12); }
.month-summary { display: grid; gap: var(--space-8); }
.month-totals {
  display: flex;
  flex-wrap: wrap;
  column-gap: var(--space-24);
  color: var(--muted);
  font-size: .875rem;
}
.month-totals strong { color: var(--ink); font-size: 1.5rem; line-height: 1; }
.latest-run {
  justify-content: space-between;
  padding-inline: var(--space-12);
  background: var(--surface-tint);
  text-align: start;
}
.latest-run small { display: block; color: var(--muted); font-weight: 500; }
.latest-run .app-icon { inline-size: 1rem; }

@media (max-height: 680px) {
  .run-page { gap: var(--space-8); }
  .signal { padding-block: var(--space-8) var(--space-4); }
  .distance strong { font-size: clamp(3rem, 17vw, 4.6rem); }
  .dashboard--tracking .distance { padding-block-end: var(--space-8); }
  .stats { padding-block: var(--space-8); }
  .run-actions .button { min-block-size: max(48px, 2.75rem); }
}
@media (max-height: 600px) {
  .run-page { gap: 8px; }
  .run-header, .run-header :deep(.button), .run-header :deep(.listen) { min-block-size: 48px; }
  .signal { gap: 4px 6px; padding: 8px 12px 4px; }
  .distance strong { font-size: clamp(2.4rem, 15vw, 3.75rem); }
  .distance > div { gap: 2px; }
  .dashboard--tracking .distance { padding-block: 0 8px; }
  .hills { max-height: clamp(4rem, 17vh, 6.25rem); }
  .stats { padding-block: 6px; }
  .stats dt { line-height: 1.25; }
  .stats dd { min-block-size: 1.25rem; margin-top: 2px; }
}
@media (orientation: landscape) and (min-width: 560px) and (max-height: 510px) {
  .run-page { grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); align-items: start; }
  .run-header, .run-page > .card, .discard { grid-column: 1 / -1; }
  .run-header { min-block-size: max(48px, 2.5rem); }
  .distance strong { font-size: 3rem; }
  .run-actions.paired { grid-template-columns: 1fr; }
}
@media (orientation: landscape) and (min-width: 560px) and (max-height: 420px) {
  .distance > div { display: flex; align-items: baseline; justify-content: center; gap: var(--space-8); }
  .dashboard--tracking .distance { padding-block-end: var(--space-4); }
  .stats small { display: inline-block; }
}
</style>
