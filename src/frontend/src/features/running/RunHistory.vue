<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from 'vue'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { displayDate } from '../records/localDate'
import type { RecordEnvelope } from '../../core/types'
import RunRoute from './RunRoute.vue'
import RunSplits from './RunSplits.vue'
import { formatRunDistance, runTime, runPace, timeLabel, type Route, type RunSummary } from './runRecords'

const props = defineProps<{
  records: RecordEnvelope<RunSummary>[]
  route: (id: string) => Promise<Route>
  remove: (id: string) => Promise<boolean>
  visible: boolean
  busy: boolean
}>()
const heading = useId()
const mode = ref<'list' | 'detail' | 'delete'>('list')
const open = ref(false)
const sheet = ref<InstanceType<typeof BottomSheet>>()
const historyButton = ref<HTMLButtonElement>()
const removeButton = ref<HTMLButtonElement>()
const trigger = ref<HTMLElement>()
const selectedId = ref('')
const selected = computed(() => props.records.find(r => r.id === selectedId.value)?.data)
const segments = shallowRef<Route>([])
const loading = ref(false)
const failed = ref(false)
const error = ref('')
const sheetTitle = computed(() => mode.value === 'delete' ? '删除跑步记录？' : mode.value === 'detail' ? '跑步详情' : '跑步记录')
const selectedDistance = computed(() => formatRunDistance(selected.value?.distanceM ?? 0))
const entries = computed(() => props.records.map(({ id, data }) => ({ id, data, distance: formatRunDistance(data.distanceM) })))

let listReturn: { id: string; top: number } | undefined
let detailScroll = 0
let routeRequest = 0

function recordButtonId(id: string) {
  return heading + '-record-' + id
}

function clearDetail() {
  routeRequest++
  segments.value = []
  selectedId.value = ''
  loading.value = false
  failed.value = false
  detailScroll = 0
  error.value = ''
}

function close() {
  open.value = false
  listReturn = undefined
  clearDetail()
}

watch(() => props.visible, shown => { if (!shown) close() })
watch(selected, entry => { if (!entry && mode.value !== 'list') close() })

function history() {
  trigger.value = historyButton.value
  mode.value = 'list'
  open.value = true
}

async function detail(id: string, anchor?: HTMLElement) {
  if (!open.value) {
    trigger.value = anchor ?? historyButton.value
    listReturn = undefined
  } else if (mode.value === 'list') {
    listReturn = { id, top: sheet.value?.contentScrollTop() ?? 0 }
  }
  const request = ++routeRequest
  selectedId.value = id
  mode.value = 'detail'
  open.value = true
  segments.value = []
  failed.value = false
  loading.value = true
  error.value = ''
  await nextTick()
  if (!open.value || request !== routeRequest) return
  sheet.value?.focusContent()
  try {
    const path = await props.route(id)
    if (request === routeRequest) segments.value = path
  } catch {
    if (request === routeRequest) failed.value = true
  } finally {
    if (request === routeRequest) loading.value = false
  }
}

async function backToList() {
  const restore = listReturn
  listReturn = undefined
  mode.value = 'list'
  clearDetail()
  await nextTick()
  if (!open.value || mode.value !== 'list') return
  const button = restore ? document.getElementById(recordButtonId(restore.id)) ?? undefined : undefined
  sheet.value?.focusContent(restore?.top, button)
}

async function askDelete() {
  detailScroll = sheet.value?.contentScrollTop() ?? 0
  mode.value = 'delete'
  await nextTick()
  if (open.value && mode.value === 'delete') sheet.value?.focusContent()
}

async function keepRecord() {
  mode.value = 'detail'
  error.value = ''
  await nextTick()
  if (open.value && mode.value === 'detail') sheet.value?.focusContent(detailScroll, removeButton.value)
}

async function deleteRecord() {
  const id = selectedId.value
  if (!id || props.busy) return
  const request = routeRequest
  try {
    if (await props.remove(id) && request === routeRequest) close()
  } catch {
    if (request === routeRequest) error.value = '删除未完成，请再试一次。'
  }
}

defineExpose({ detail })
</script>

<template>
  <button ref="historyButton" type="button" class="button ghost history" aria-haspopup="dialog" @click="history">
    <AppIcon name="clock" />记录
  </button>
  <BottomSheet ref="sheet" :open="open" :title="sheetTitle" :heading-id="heading" :return-focus="trigger" @close="close">
    <div class="history-body" data-feedback-activity="run_history">
      <template v-if="mode === 'list'">
        <p v-if="!records.length" class="section-subtitle">跑完第一程后，里程、用时和分段配速会保存在这里。</p>
        <ul v-else class="record-list" role="list">
          <li v-for="{ id, data, distance } in entries" :key="id">
            <button :id="recordButtonId(id)" type="button" class="record" @click="detail(id)">
              <span class="record-info">
                <span class="record-date">
                  <time :datetime="data.date">{{ data.date.slice(0, 4) }}年{{ displayDate(data.date) }}</time>
                  <span>{{ timeLabel(data.startedAt) }}</span>
                </span>
                <small class="record-meta">
                  <span>{{ runTime(data.durationMs) }}</span>
                  <span>{{ runPace(data.durationMs, data.distanceM) }}/公里</span>
                </small>
              </span>
              <span class="record-distance"><strong>{{ distance.amount }}</strong> {{ distance.unit }}</span>
              <AppIcon name="chevron-right" />
            </button>
          </li>
        </ul>
      </template>
      <template v-else-if="selected && mode === 'detail'">
        <div class="detail-heading">
          <button type="button" class="button ghost history" @click="backToList">
            <AppIcon name="chevron-left" />全部记录
          </button>
          <div class="detail-date section-subtitle">
            <time :datetime="selected.date">{{ selected.date.slice(0, 4) }}年{{ displayDate(selected.date) }}</time>
            <span>{{ timeLabel(selected.startedAt) }}–{{ timeLabel(selected.endedAt) }}</span>
          </div>
        </div>
        <div class="result">
          <dl class="result-stats">
            <div>
              <dt>距离</dt>
              <dd>{{ selectedDistance.amount }} <span class="metric-unit">{{ selectedDistance.unit }}</span></dd>
            </div>
            <div><dt>跑步用时</dt><dd>{{ runTime(selected.durationMs) }}</dd></div>
            <div><dt>平均配速</dt><dd>{{ runPace(selected.durationMs, selected.distanceM) }}</dd></div>
          </dl>
          <div v-if="segments.length" class="route"><RunRoute :segments="segments" :live="false" /></div>
          <p v-else class="route-status" role="status">
            {{ loading ? '读取本机路线…' : failed ? '本机路线暂时无法读取' : '本机没有这次路线，详细轨迹仅保存在记录跑步的手机。' }}
          </p>
        </div>
        <p v-if="selected.gaps" class="section-subtitle">途中有 {{ selected.gaps }} 段定位中断，信号缺失的路段未计入里程。</p>
        <RunSplits :splits="selected.splits" />
        <div class="detail-actions">
          <button ref="removeButton" type="button" class="button danger remove" :disabled="busy" @click="askDelete">删除这次跑步</button>
        </div>
      </template>
      <template v-else-if="selected">
        <p>将移除 {{ displayDate(selected.date) }} 的 {{ selectedDistance.amount }} {{ selectedDistance.unit }}跑步数据和本机对应路线，联网后同步删除记录。</p>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <div class="actions delete-actions">
          <button type="button" class="button secondary" :disabled="busy" @click="keepRecord">保留</button>
          <button type="button" class="button danger confirm-delete" :disabled="busy" @click="deleteRecord">确认删除</button>
        </div>
      </template>
    </div>
  </BottomSheet>
</template>

<style scoped>
.history { padding-inline: var(--space-8); gap: var(--space-4); }
.history .app-icon, .record .app-icon { inline-size: 1.05rem; block-size: 1.05rem; }
.history-body { display: grid; gap: var(--space-16); min-inline-size: 0; }
.record-list { display: grid; gap: var(--space-8); list-style: none; margin: 0; padding: 0; }
.record {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: var(--space-8);
  align-items: center;
  inline-size: 100%;
  min-block-size: var(--touch-target);
  padding: var(--space-12);
  border: 1px solid var(--line-subtle);
  border-radius: .75rem;
  text-align: start;
  background: var(--page);
  color: var(--ink);
}
.record:active { background: var(--teal-pressed); }
.record .app-icon { color: var(--muted); }
.record-info { display: grid; gap: var(--space-4); min-inline-size: 0; }
.record-date, .record-meta, .detail-date {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-8);
  font-variant-numeric: tabular-nums;
}
.record-date { font-size: .875rem; font-weight: 650; }
.record-date time { white-space: nowrap; }
.record-meta { color: var(--muted); font-size: .8125rem; }
.record-meta span { white-space: nowrap; }
.record-distance {
  display: flex;
  align-items: baseline;
  gap: var(--space-4);
  color: var(--teal);
  font-size: .75rem;
  font-weight: 650;
  white-space: nowrap;
  text-align: end;
}
.record-distance strong {
  font: 600 1.5rem/1 var(--font-numeric);
  font-variant-numeric: tabular-nums;
}
.detail-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  column-gap: var(--space-8);
}
.detail-heading .history { margin-inline-start: calc(-1 * var(--space-8)); }
.result {
  display: grid;
  gap: var(--space-12);
  padding: var(--space-12);
  border: 1px solid #38514a;
  border-radius: var(--radius);
  background: linear-gradient(165deg, #1c342e, #142622 68%);
  color: #f3f7ef;
}
.result-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4);
  text-align: center;
  align-items: center;
}
.result-stats > div + div { border-inline-start: 1px solid #c1d6ce30; }
.route-status, .result-stats dt { font-size: .8125rem; color: #c1d6ce; }
.result-stats dd {
  margin-block-start: var(--space-4);
  font: 600 clamp(1.15rem, 6vw, 1.5rem)/1.15 var(--font-numeric);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.metric-unit { color: #c1d6ce; font: 600 .7rem/1.1 var(--font-body); white-space: nowrap; }
.route { inline-size: min(100%, 26rem); margin-inline: auto; }
.route-status { padding: var(--space-12); border-radius: .625rem; background: #10231f; }
.detail-actions {
  display: flex;
  justify-content: flex-end;
  border-block-start: 1px solid var(--line-subtle);
  padding-block-start: var(--space-4);
}
.remove:enabled:active { background: var(--surface-tint); }
.actions.delete-actions { justify-content: flex-end; }
.button.confirm-delete {
  border-color: color-mix(in srgb, var(--danger) 40%, var(--white));
  background: color-mix(in srgb, var(--danger) 12%, var(--white));
}
@media (max-width: 22rem) {
  .record { padding-inline: var(--space-8); }
  .record-date { display: grid; }
  .record-distance { display: grid; justify-items: end; gap: 2px; }
}
</style>
