import assert from 'node:assert/strict'
import test from 'node:test'
import { isTopSheet, registerSheet } from '../src/ui/sheetStack'

function sheetFixture() {
  const attributes = new Set<string>()
  const header = {
    setAttribute: (name: string) => attributes.add(name),
    removeAttribute: (name: string) => attributes.delete(name),
  }
  const dialog = {
    querySelector: () => header,
    style: { setProperty: () => undefined },
  } as unknown as HTMLDialogElement
  return { dialog, attributes }
}

test('nested sheets route Android Back to the top and keep the page scroll locked', () => {
  const page = { style: { overflow: 'auto' } }
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: page } })
  const draft = sheetFixture()
  const day = sheetFixture()
  const library = sheetFixture()
  const leaveDraft = registerSheet(draft.dialog)
  const leaveDay = registerSheet(day.dialog)
  const leaveLibrary = registerSheet(library.dialog)
  const backMarker = 'data-fitness-update-panel'
  try {
    assert.equal(page.style.overflow, 'hidden')
    assert.equal(draft.attributes.has(backMarker), false)
    assert.equal(day.attributes.has(backMarker), false)
    assert.equal(library.attributes.has(backMarker), true)
    assert.equal(isTopSheet(day.dialog), false)

    leaveLibrary()
    assert.equal(library.attributes.has(backMarker), false)
    assert.equal(day.attributes.has(backMarker), true)
    assert.equal(isTopSheet(day.dialog), true)

    leaveDraft()
    assert.equal(page.style.overflow, 'hidden')
    assert.equal(day.attributes.has(backMarker), true)

    leaveDay()
    assert.equal(page.style.overflow, 'auto')
    assert.equal(day.attributes.has(backMarker), false)
  } finally {
    leaveLibrary()
    leaveDay()
    leaveDraft()
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})
