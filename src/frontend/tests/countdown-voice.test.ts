import assert from 'node:assert/strict'
import test from 'node:test'
import { createCountdownVoice } from '../src/features/training/countdownVoice'

test('准备和定时动作各自有连续的中文倒数，短动作仅在实际开始后播报', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 })
  const heard: number[] = []
  const schedule = createCountdownVoice((seconds) => heard.push(seconds), () => {})
  const windows = [
    { id: 'prep', endsAt: 4_000 },
    { id: 'action', beginsAt: 4_000, endsAt: 6_000 },
  ]
  schedule(windows)
  t.mock.timers.tick(0)
  assert.deepEqual(heard, [3])
  for (let index = 0; index < 4; index++) {
    schedule(windows.map((entry) => ({ ...entry })))
    t.mock.timers.tick(1_000)
  }
  assert.deepEqual(heard, [3, 2, 1, 2, 1])
})

test('提前结束、暂停或离开会撤销播报，返回时不聚集播放漏过的数字', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 })
  const heard: number[] = []
  let mayPlay: (() => boolean) | undefined
  const schedule = createCountdownVoice((seconds, current) => {
    heard.push(seconds)
    mayPlay = current
  }, () => {})
  const rest = { id: 'rest', endsAt: 10_000 }
  schedule([rest])
  t.mock.timers.tick(6_000)
  assert.deepEqual(heard, [3])
  assert.equal(mayPlay?.(), true)
  schedule([])
  assert.equal(mayPlay?.(), false, '旧录音异步解码完成时已经不允许播放')
  t.mock.timers.tick(1_300)
  schedule([rest])
  t.mock.timers.tick(700)
  assert.deepEqual(heard, [3, 1])
  schedule([])
  t.mock.timers.tick(10_000)
  schedule([rest])
  assert.deepEqual(heard, [3, 1])
})
