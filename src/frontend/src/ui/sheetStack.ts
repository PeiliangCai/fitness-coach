import { shallowReadonly, shallowRef } from 'vue'

interface SheetEntry {
  dialog: HTMLDialogElement
  header: HTMLElement | null
  layer: number
}

const sheets: SheetEntry[] = []
const topSheet = shallowRef<HTMLDialogElement>()
export const activeSheet = shallowReadonly(topSheet)
// Android dispatches Back as a cancel event to the dialog containing this marker.
const nativeBackMarker = 'data-fitness-update-panel'
let pageOverflow = ''

export function registerSheet(dialog: HTMLDialogElement) {
  if (!sheets.length) {
    pageOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
  }
  const previous = sheets.at(-1)
  const entry = { dialog, header: dialog.querySelector<HTMLElement>('.sheet-header'), layer: (previous?.layer ?? 0) + 1 }
  previous?.header?.removeAttribute(nativeBackMarker)
  entry.header?.setAttribute(nativeBackMarker, '')
  dialog.style.setProperty('--sheet-layer', String(entry.layer))
  sheets.push(entry)
  topSheet.value = dialog
  return () => {
    const index = sheets.indexOf(entry)
    if (index === -1) return
    entry.header?.removeAttribute(nativeBackMarker)
    sheets.splice(index, 1)
    const top = sheets.at(-1)
    top?.header?.setAttribute(nativeBackMarker, '')
    topSheet.value = top?.dialog
    if (!sheets.length) document.documentElement.style.overflow = pageOverflow
  }
}

export function isTopSheet(dialog: HTMLDialogElement) {
  return sheets.at(-1)?.dialog === dialog
}
