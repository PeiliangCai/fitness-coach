<script setup lang="ts">
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { client, newId } from '../../core/client'
import { feedbackContext, type FeedbackPage, type FeedbackReport } from '../../core/feedback'
import { useUpdateGuard, type UpdateStatus } from '../../platform/updates'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { activeSheet } from '../../ui/sheetStack'
import { feedbackActivityAt, feedbackActivityLabels, feedbackPageLabels } from './feedbackPresentation'
import { useFeedbackOutbox } from './useFeedbackOutbox'

const props = defineProps<{
  anchor?: HTMLElement
  page: FeedbackPage
  content?: HTMLElement
  locked?: boolean
  version?: UpdateStatus
}>()

const headingId = 'manual-feedback-heading'
const maxDescription = 1_000
const account = computed(() => client.state.session?.userId)
const draft = ref<FeedbackReport>()
const open = ref(false)
const step = ref<'edit' | 'preview' | 'delivery'>('edit')
const saving = ref(false)
const saveError = ref(false)
const returnFocus = shallowRef<HTMLElement>()
const originHeader = shallowRef<HTMLElement>()
const sheetEntry = shallowRef<HTMLElement>()
const previewHeading = ref<HTMLElement>()
const deliveryHeading = ref<HTMLElement>()
const descriptionField = ref<HTMLTextAreaElement>()
const nativeVersion = ref<string>()
const { reports, sending, failed, delivered, queued, flush } = useFeedbackOutbox(account)

const sheetHeader = computed(() => {
  const sheet = activeSheet.value
  if (sheet?.getAttribute('aria-labelledby') === headingId) return originHeader.value
  return sheet?.querySelector<HTMLElement>('.sheet-header') ?? undefined
})
const descriptionLength = computed(() => Array.from(draft.value?.description.trim() ?? '').length)
const validDescription = computed(() => descriptionLength.value > 0 && descriptionLength.value <= maxDescription)
const deliveryText = computed(() => {
  if (delivered.value && delivered.value === draft.value?.reportId) return '反馈已发送。'
  if (!client.state.online) return '反馈已保存在本机，联网后会自动发送。'
  if (client.state.serviceStatus === 'unavailable') return '反馈已保存在本机，服务恢复后会自动发送。'
  if (sending.value) return '正在发送反馈…'
  if (failed.value) return '暂未发送成功。反馈已保存在本机，可以重试。'
  return '反馈已保存在本机，等待发送。'
})

useUpdateGuard(() => {
  if (saving.value || (open.value && step.value === 'delivery')) return 'busy'
  if (step.value !== 'delivery' && (open.value || descriptionLength.value)) return 'draft'
})

onMounted(() => {
  const entry = document.createElement('div')
  entry.className = 'sheet-feedback-entry'
  sheetEntry.value = entry
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('App')) {
    void App.getInfo().then(({ version }) => { nativeVersion.value = version }).catch(() => undefined)
  }
})

watch([sheetHeader, sheetEntry], ([header, entry]) => {
  if (!entry) return
  if (header) {
    // Put the feedback button before Close in both reading order and keyboard order.
    header.insertBefore(entry, header.querySelector('.sheet-close'))
  } else {
    entry.remove()
  }
}, { flush: 'sync' })

onBeforeUnmount(() => sheetEntry.value?.remove())

watch(account, () => {
  open.value = false
  draft.value = undefined
  step.value = 'edit'
  saveError.value = false
}, { flush: 'sync' })

function openFeedback(event: MouseEvent) {
  if (props.locked || open.value) return
  returnFocus.value = event.currentTarget as HTMLElement
  originHeader.value = sheetHeader.value
  if (!draft.value) {
    const surface = activeSheet.value ?? props.content
    const activity = feedbackActivityAt(surface) ?? (surface !== props.content ? feedbackActivityAt(props.content) : undefined)
    draft.value = {
      reportId: newId(),
      description: '',
      context: feedbackContext({
        page: props.page,
        activity: props.page === 'login' ? 'login' : activity,
        appVersion: props.version?.enabled ? props.version.nativeLabel : nativeVersion.value,
        pageVersion: props.version?.enabled ? props.version.webVersion : import.meta.env.VITE_FEEDBACK_PAGE_VERSION,
        online: client.state.online,
        errorReferences: client.feedbackReferences(account.value),
      }),
    }
  }
  open.value = true
}

function closeFeedback() {
  if (saving.value) return
  open.value = false
  if (!descriptionLength.value || step.value === 'delivery') draft.value = undefined
  step.value = 'edit'
  saveError.value = false
}

function discard() {
  draft.value = undefined
  closeFeedback()
}

async function preview() {
  if (!account.value || !validDescription.value) return
  step.value = 'preview'
  saveError.value = false
  await nextTick()
  previewHeading.value?.focus({ preventScroll: true })
}

async function editDescription() {
  step.value = 'edit'
  await nextTick()
  descriptionField.value?.focus({ preventScroll: true })
}

async function submit() {
  const owner = account.value
  const source = draft.value
  if (!owner || !source || !validDescription.value || saving.value || step.value !== 'preview') return
  const report = {
    reportId: source.reportId,
    description: source.description.trim(),
    context: { ...source.context, errorReferences: [...source.context.errorReferences] },
  }
  saving.value = true
  saveError.value = false
  try {
    await client.queueFeedback(owner, report)
    if (account.value !== owner || draft.value !== source) return
    step.value = 'delivery'
    void queued(report, owner)
    await nextTick()
    deliveryHeading.value?.focus({ preventScroll: true })
  } catch {
    if (draft.value === source) saveError.value = true
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Teleport :to="(sheetHeader && sheetEntry) || anchor || 'body'">
    <button v-if="!locked" type="button" class="feedback-entry"
      :class="{ 'feedback-entry-in-sheet': sheetHeader, 'feedback-entry-login': !sheetHeader && !anchor }"
      aria-haspopup="dialog" @click="openFeedback">
      <span><AppIcon name="file-plus" />反馈</span>
    </button>
  </Teleport>

  <BottomSheet :open="open" title="内测反馈" :heading-id="headingId" :return-focus="returnFocus" @close="closeFeedback">
    <template v-if="open && draft">
      <p v-if="!account" class="information">登录后可以发送反馈。</p>
      <form v-else-if="step === 'edit'" class="feedback-form" @submit.prevent="preview">
        <label class="field" for="feedback-description">遇到了什么问题？
          <textarea id="feedback-description" ref="descriptionField" v-model="draft.description" rows="4" maxlength="2000"
            aria-describedby="feedback-length" />
        </label>
        <p id="feedback-length" :class="descriptionLength > maxDescription ? 'error-text' : 'section-subtitle'">
          {{ descriptionLength }} / {{ maxDescription }} 字
        </p>
        <div class="actions">
          <button type="submit" class="button primary" :disabled="!validDescription">预览反馈</button>
          <button v-if="descriptionLength" type="button" class="button ghost" @click="discard">放弃反馈</button>
        </div>
      </form>
      <form v-else-if="step === 'preview'" class="feedback-form" @submit.prevent="submit">
        <h3 ref="previewHeading" tabindex="-1">发送前预览</h3>
        <p class="section-subtitle">发送后，以下内容会提交到电脑上的内测服务。</p>
        <dl class="feedback-preview">
          <div class="feedback-preview-description"><dt>问题描述</dt><dd>{{ draft.description.trim() }}</dd></div>
          <div><dt>页面</dt><dd>{{ feedbackPageLabels[draft.context.page] }}</dd></div>
          <div><dt>当时操作</dt><dd>{{ feedbackActivityLabels[draft.context.activity] }}</dd></div>
          <div><dt>应用版本</dt><dd>{{ draft.context.appVersion ?? '未知' }}</dd></div>
          <div><dt>页面版本</dt><dd>{{ draft.context.pageVersion ?? '未知' }}</dd></div>
          <div><dt>当时联网状态</dt><dd>{{ draft.context.online ? '在线' : '离线' }}</dd></div>
          <div><dt>近期匿名排查号</dt><dd>{{ draft.context.errorReferences.join('、') || '无' }}</dd></div>
        </dl>
        <p v-if="!client.state.online" class="information">点击发送后会先保存在本机，联网后自动发送。</p>
        <p v-else-if="client.state.serviceStatus === 'unavailable'" class="information">点击发送后会先保存在本机，服务恢复后自动发送。</p>
        <p v-if="saveError" role="alert" class="error-text">暂时无法保存在本机。已保留填写内容，请重试。</p>
        <div class="actions">
          <button type="submit" class="button primary" :disabled="saving">{{ saving ? '正在保存…' : '发送反馈' }}</button>
          <button type="button" class="button secondary" :disabled="saving" @click="editDescription">修改描述</button>
        </div>
      </form>
      <div v-else class="feedback-form">
        <h3 ref="deliveryHeading" tabindex="-1">发送状态</h3>
        <p role="status">{{ deliveryText }}</p>
        <details class="feedback-receipt">
          <summary>报告编号</summary>
          <code dir="ltr">{{ draft.reportId }}</code>
        </details>
        <button type="button" class="button secondary" @click="closeFeedback">关闭</button>
      </div>

      <div v-if="account && reports.length" class="feedback-outbox">
        <p class="section-subtitle" role="status">本机有 {{ reports.length }} 条待发送反馈。</p>
        <button v-if="failed && client.state.online && client.state.serviceStatus === 'available'" type="button" class="button ghost" :disabled="sending"
          @click="flush">重试发送</button>
      </div>
    </template>
  </BottomSheet>
</template>

<style scoped>
.feedback-entry {
  display: inline-grid;
  place-items: center;
  flex: none;
  min-inline-size: 48px;
  min-block-size: 48px;
  padding: 0;
  border: 0;
  border-radius: .75rem;
  background: transparent;
  color: var(--ink);
  font-size: .8125rem;
  font-weight: 750;
  white-space: nowrap;
}
.feedback-entry span {
  display: inline-flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-4) var(--space-8);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: var(--white);
  box-shadow: 0 2px 8px #211e1b14;
}
.feedback-entry:active span { background: var(--accent-soft); }
.feedback-entry .app-icon { color: var(--accent-dark); inline-size: 1rem; block-size: 1rem; }
.feedback-entry-login {
  position: fixed;
  z-index: 3;
  inset-block-start: calc(var(--safe-top) + var(--space-8));
  inset-inline-end: max(calc(var(--safe-right) + var(--space-8)), calc((100% - var(--shell-width)) / 2 + var(--space-16)));
}
:global(.bottom-sheet .sheet-header:has(> .sheet-feedback-entry > .feedback-entry-in-sheet)) {
  flex-wrap: nowrap;
  align-items: flex-start;
}
:global(.bottom-sheet .sheet-header:has(> .sheet-feedback-entry > .feedback-entry-in-sheet) > h2) {
  flex: 1 1 0;
  min-inline-size: 0;
  align-self: center;
}
:global(.bottom-sheet .sheet-header:has(> .sheet-feedback-entry > .feedback-entry-in-sheet) > .sheet-close) {
  margin-inline-start: 0;
}
:global(.sheet-feedback-entry) { flex: none; }
.feedback-entry-in-sheet {
  min-inline-size: var(--touch-target);
  min-block-size: var(--touch-target);
  color: var(--muted);
  font-weight: 650;
}
.feedback-entry-in-sheet span {
  padding: 0 var(--space-4);
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.feedback-entry-in-sheet .app-icon { color: currentColor; }
.feedback-entry-in-sheet:active { background: var(--surface-tint); }
.feedback-entry-in-sheet:active span { background: transparent; }
.feedback-form { display: grid; min-inline-size: 0; gap: var(--space-12); }
.feedback-form .actions { margin: 0; }
.feedback-form textarea { resize: vertical; }
.feedback-preview { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr)); gap: var(--space-12); margin: 0; }
.feedback-preview div { min-inline-size: 0; padding: var(--space-8); border-radius: .5rem; background: var(--surface-tint); }
.feedback-preview dt { color: var(--muted); font-size: .8125rem; }
.feedback-preview dd { margin: 0; color: var(--ink); font-weight: 650; overflow-wrap: anywhere; }
.feedback-preview .feedback-preview-description { grid-column: 1 / -1; }
.feedback-preview-description dd { white-space: pre-wrap; }
.feedback-receipt summary {
  min-block-size: max(48px, var(--touch-target));
  padding-block: var(--space-12);
  color: var(--muted);
  cursor: pointer;
}
.feedback-receipt code {
  display: block;
  margin-block-end: var(--space-8);
  color: var(--ink);
  overflow-wrap: anywhere;
  -webkit-user-select: all;
  user-select: all;
}
.feedback-outbox { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--space-8); }
</style>
