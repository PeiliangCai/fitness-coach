import assert from 'node:assert/strict'
import test from 'node:test'
import { createKeyboardViewportTracker } from '../src/ui/softKeyboard'

function viewport(width: number, height: number, visibleHeight = height, offsetTop = 0, scale = 1) {
  return {
    width, height, visibleHeight: visibleHeight * scale, visibleBottom: visibleHeight + offsetTop,
    screenWidth: width > 500 ? 922 : 412, screenHeight: width > 500 ? 412 : 922,
  }
}

test('Android 布局缩小时底部导航保持原位，软键盘展开后隐藏，收起时保留输入焦点', () => {
  const track = createKeyboardViewportTracker()
  assert.equal(track(viewport(412, 898), false, false).open, false)
  assert.equal(track(viewport(412, 898), true, true).open, false)
  assert.deepEqual(track(viewport(412, 858), true, true), { open: false, bottomInset: 0, navigationOffset: 40 })
  assert.deepEqual(track(viewport(412, 552), true, true), { open: true, bottomInset: 0, navigationOffset: 0 })
  assert.equal(track(viewport(412, 552), false, false).open, true)
  assert.equal(track(viewport(412, 610), true, false).open, true)
  assert.deepEqual(track(viewport(412, 898), true, false), { open: false, bottomInset: 0, navigationOffset: 0 })
  assert.equal(track(viewport(412, 640), true, true).open, true)
})

test('可见视口单独缩小或与布局同时缩小时，按可见区域底边计算教练输入区的位置', () => {
  const track = createKeyboardViewportTracker()
  track(viewport(412, 920), false, false)
  assert.deepEqual(track(viewport(412, 920, 560), true, false), { open: true, bottomInset: 360, navigationOffset: 0 })
  assert.deepEqual(track(viewport(412, 820, 560, 180), true, false), { open: true, bottomInset: 80, navigationOffset: 0 })
  assert.deepEqual(track(viewport(412, 820, 560, 260), true, false), { open: true, bottomInset: 0, navigationOffset: 0 })
  assert.equal(track(viewport(412, 920), true, false).open, false)
})

test('硬键盘聚焦、窗口调整和捏合缩放保留主导航', () => {
  const track = createKeyboardViewportTracker()
  track(viewport(412, 900), false, false)
  assert.equal(track(viewport(412, 900), true, true).open, false)
  assert.equal(track(viewport(412, 900, 450, 280, 2), true, true).open, false)
  assert.deepEqual(track(viewport(412, 610), true, false), { open: false, bottomInset: 0, navigationOffset: 0 })
  assert.equal(track(viewport(350, 520), true, true).open, false)
  assert.equal(track(viewport(350, 520, 498), true, false).open, false)
})

test('全屏旋转保留已展开的软键盘状态，横屏和短分屏按自己的高度恢复', () => {
  const track = createKeyboardViewportTracker()
  track(viewport(412, 898), false, false)
  assert.equal(track(viewport(412, 560), true, true).open, true)
  assert.equal(track(viewport(922, 180), true, false).open, true)
  assert.equal(track(viewport(922, 388), true, false).open, false)
  assert.equal(track(viewport(922, 174), true, true).open, true)
  assert.equal(track(viewport(922, 388), true, false).open, false)

  const split = createKeyboardViewportTracker()
  split(viewport(412, 295), false, false)
  assert.equal(split(viewport(412, 231), true, true).open, true)
  assert.equal(split(viewport(412, 295), true, false).open, false)
})
