<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  title: string
  headingId: string
  returnFocus?: HTMLElement
}>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const fallback = ref(false)
let previousFocus: HTMLElement | undefined
let previousOverflow: string | undefined

function unlock() {
  if (previousOverflow === undefined) return
  document.documentElement.style.overflow = previousOverflow
  previousOverflow = undefined
}

function controls(sheet: HTMLElement) {
  return Array.from(sheet.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]'))
    .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length)
}

function handleKey(event: KeyboardEvent) {
  if (!fallback.value || !dialog.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
  if (event.key === 'Tab') {
    const items = controls(dialog.value)
    const first = items[0]
    const last = items[items.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }
}

function closeSheet(sheet: HTMLDialogElement) {
  if (fallback.value) sheet.removeAttribute('open')
  else sheet.close()
  fallback.value = false
  unlock()
}

watch([() => props.open, dialog], ([open, sheet]) => {
  if (!sheet) return
  const showing = sheet.hasAttribute('open')
  if (open && !showing) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    previousOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    fallback.value = typeof sheet.showModal !== 'function'
    if (fallback.value) {
      sheet.setAttribute('open', '')
      controls(sheet)[0]?.focus({ preventScroll: true })
    } else {
      sheet.showModal()
    }
  } else if (!open && showing) {
    closeSheet(sheet)
    const target = props.returnFocus ?? previousFocus
    if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true })
  }
}, { flush: 'post' })

onBeforeUnmount(() => {
  if (dialog.value?.hasAttribute('open')) closeSheet(dialog.value)
})
</script>

<template>
  <div v-if="fallback" class="sheet-backdrop" aria-hidden="true" @click="emit('close')"></div>
  <dialog ref="dialog" class="bottom-sheet" :class="{ 'sheet-fallback': fallback }" role="dialog" aria-modal="true"
    :aria-labelledby="headingId" @cancel.prevent="emit('close')" @click.self="emit('close')" @keydown="handleKey">
    <div class="sheet-content">
      <div class="sheet-header">
        <h2 :id="headingId">{{ title }}</h2>
        <button type="button" class="button ghost sheet-close" aria-label="关闭面板"
          @click="emit('close')">×</button>
      </div>
      <slot />
    </div>
  </dialog>
</template>
