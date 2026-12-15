<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import { isTopSheet, registerSheet } from './sheetStack'
import { dismissSoftKeyboard } from './softKeyboard'

const props = defineProps<{
  open: boolean
  title: string
  headingId: string
  returnFocus?: HTMLElement
  centered?: boolean
  fillHeight?: boolean
  status?: string
}>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const content = ref<HTMLDivElement>()
const heading = ref<HTMLHeadingElement>()
const fallback = ref(false)
let previousFocus: HTMLElement | undefined
let unregister: (() => void) | undefined

function updateViewport() {
  const sheet = dialog.value
  const viewport = window.visualViewport
  if (!sheet || !viewport) return
  if (Math.abs(viewport.scale - 1) > .05 || viewport.height === 0) {
    sheet.style.removeProperty('--sheet-visible-height')
    sheet.style.removeProperty('--sheet-top-inset')
    sheet.style.removeProperty('--sheet-bottom-inset')
    return
  }
  const bottom = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
  sheet.style.setProperty('--sheet-visible-height', viewport.height + 'px')
  sheet.style.setProperty('--sheet-top-inset', Math.max(0, viewport.offsetTop) + 'px')
  sheet.style.setProperty('--sheet-bottom-inset', bottom + 'px')
}

function controls(sheet: HTMLElement) {
  return Array.from(sheet.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex]'))
    .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length)
}

function requestClose() {
  if (!props.status && dialog.value && isTopSheet(dialog.value)) emit('close')
}

function handleCancel(event: Event) {
  if (!dialog.value || !isTopSheet(dialog.value)) return
  if (!event.isTrusted && dismissSoftKeyboard()) return
  requestClose()
}

function handleKey(event: KeyboardEvent) {
  if (!dialog.value || !isTopSheet(dialog.value) || event.defaultPrevented || event.isComposing) return
  if (fallback.value && event.key === 'Escape') {
    event.preventDefault()
    requestClose()
  }
  if (event.key === 'Tab') {
    if (props.status) {
      event.preventDefault()
      return
    }
    const items = controls(dialog.value)
    const first = items[0]
    const last = items[items.length - 1]
    const focused = document.activeElement
    if (event.shiftKey && (focused === first || focused === heading.value)) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && focused === last) {
      event.preventDefault()
      first?.focus()
    }
  }
}

function containFallbackFocus(event: FocusEvent) {
  const sheet = dialog.value
  if (sheet && isTopSheet(sheet) && event.target instanceof Node && !sheet.contains(event.target)) {
    heading.value?.focus({ preventScroll: true })
  }
}

function contentScrollTop() {
  return content.value?.scrollTop ?? 0
}

function focusContent(top = 0, target: HTMLElement | undefined = heading.value) {
  if (content.value) content.value.scrollTop = top
  if (dialog.value && (props.centered || props.status)) dialog.value.scrollTop = top
  if (!target?.isConnected) target = heading.value
  target?.focus({ preventScroll: true })
}

defineExpose({ contentScrollTop, focusContent })

function closeSheet(sheet: HTMLDialogElement) {
  const restoreFocus = isTopSheet(sheet)
  window.visualViewport?.removeEventListener('resize', updateViewport)
  window.visualViewport?.removeEventListener('scroll', updateViewport)
  document.removeEventListener('focusin', containFallbackFocus)
  unregister?.()
  unregister = undefined
  if (fallback.value) {
    sheet.removeAttribute('open')
  } else {
    sheet.close()
  }
  fallback.value = false
  if (!restoreFocus) return
  const target = props.returnFocus ?? previousFocus
  if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true })
}

watch([() => props.open, dialog], ([open, sheet]) => {
  if (!sheet) return
  const showing = sheet.hasAttribute('open')
  if (open && !showing) {
    previousFocus = props.returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined)
    unregister = registerSheet(sheet)
    updateViewport()
    window.visualViewport?.addEventListener('resize', updateViewport)
    window.visualViewport?.addEventListener('scroll', updateViewport)
    fallback.value = typeof sheet.showModal !== 'function'
    if (fallback.value) {
      sheet.setAttribute('open', '')
      document.addEventListener('focusin', containFallbackFocus)
    } else {
      sheet.showModal()
    }
    focusContent()
  } else if (!open && showing) {
    closeSheet(sheet)
  }
}, { flush: 'post' })

watch([() => props.centered, () => props.title], ([centered], [wasCentered]) => {
  const sheet = dialog.value
  if (centered && sheet?.open && isTopSheet(sheet) && (!wasCentered || !sheet.contains(document.activeElement))) focusContent()
}, { flush: 'post' })

onBeforeUnmount(() => {
  if (dialog.value?.hasAttribute('open')) closeSheet(dialog.value)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="fallback" class="sheet-backdrop" :style="{ '--sheet-layer': dialog?.style.getPropertyValue('--sheet-layer') }"
      aria-hidden="true" @click="requestClose"></div>
    <dialog ref="dialog" class="bottom-sheet"
      :class="{ 'sheet-fallback': fallback, 'sheet-centered': centered || status, 'sheet-fill': fillHeight && !centered && !status, 'sheet-status': status, 'sheet-has-footer': $slots.footer && !status }"
      role="dialog" aria-modal="true"
      :aria-labelledby="headingId" :aria-describedby="status ? headingId + '-message' : undefined"
      @cancel.prevent="handleCancel" @click.self="requestClose" @keydown="handleKey">
      <div class="sheet-header">
        <AppIcon v-if="status" name="sync" />
        <h2 :id="headingId" ref="heading" tabindex="-1" autofocus>{{ title }}</h2>
        <button v-if="!status" type="button" class="button ghost sheet-close" aria-label="关闭面板" @click="requestClose">
          <AppIcon name="close" />
        </button>
      </div>
      <p v-if="status" :id="headingId + '-message'" class="sheet-content">{{ status }}</p>
      <div v-else ref="content" class="sheet-content">
        <slot />
      </div>
      <div v-if="$slots.footer && !status" class="sheet-footer">
        <slot name="footer" />
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.bottom-sheet.sheet-fill {
  block-size: min(calc(var(--sheet-available-height) * .86), calc(var(--sheet-available-height) - var(--safe-top) - var(--space-8)));
}
.sheet-fill .sheet-content { flex: 1 1 auto; }
.sheet-has-footer .sheet-content { padding-block-end: var(--space-12); }
.sheet-footer {
  flex: none;
  padding-block: var(--space-8) max(var(--space-8), var(--safe-bottom));
  padding-inline: max(var(--shell-gutter), calc(var(--safe-left) + var(--space-8)))
    max(var(--shell-gutter), calc(var(--safe-right) + var(--space-8)));
  border-block-start: 1px solid var(--line-subtle);
}
.bottom-sheet.sheet-centered {
  --dialog-top: max(var(--space-12), var(--safe-top));
  --dialog-right: max(var(--space-12), var(--safe-right));
  --dialog-bottom: max(var(--space-12), var(--safe-bottom));
  --dialog-left: max(var(--space-12), var(--safe-left));
  --dialog-gutter: clamp(var(--space-12), 5vw, var(--space-24));
  inset: calc(var(--sheet-top-inset, 0px) + var(--dialog-top)) var(--dialog-right)
    calc(var(--sheet-bottom-inset, 0px) + var(--dialog-bottom)) var(--dialog-left);
  inline-size: min(calc(100% - var(--dialog-left) - var(--dialog-right)), var(--dialog-width, 29rem));
  block-size: fit-content;
  max-block-size: max(0px, calc(var(--sheet-available-height) - var(--dialog-top) - var(--dialog-bottom)));
  margin: auto;
  border-radius: var(--radius);
  overflow: auto;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
  scroll-padding-block: var(--space-8);
  touch-action: pan-y pinch-zoom;
  box-shadow: var(--shadow);
}
.sheet-centered .sheet-header, .sheet-centered .sheet-content { padding-inline: var(--dialog-gutter); }
.sheet-centered .sheet-header { flex-wrap: wrap; }
.sheet-centered .sheet-header h2 { flex: 1 1 7.5rem; min-inline-size: 0; text-wrap: balance; }
.sheet-centered .sheet-close { margin-inline-start: auto; }
.sheet-centered .sheet-content { flex: none; padding-block: var(--space-12) var(--dialog-gutter); overflow: visible; }
.sheet-status { --dialog-width: 24rem; }
.sheet-status .sheet-header {
  justify-content: flex-start;
  gap: var(--space-12);
  padding-block: var(--dialog-gutter) var(--space-8);
  border-block-end: 0;
}
.sheet-status .app-icon { flex: none; color: var(--accent-dark); }
.sheet-status .sheet-content { padding-block-start: 0; color: var(--muted); }
@media (prefers-reduced-motion: no-preference) {
  .bottom-sheet.sheet-centered[open] { animation: dialog-enter 150ms ease-out; }
}
@keyframes dialog-enter {
  from { opacity: 0; }
  to { opacity: 1; }
}
</style>
