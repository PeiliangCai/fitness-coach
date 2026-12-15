import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { notifications } from '../src/core/notifications'
import { trainingReminderDeviceStatus, trainingReminderPreviewMessage } from '../src/features/account/trainingReminderFeedback'
import type { AndroidRestReminderStatus } from '../src/platform/android-rest-reminder'

const androidVibrateMode: AndroidRestReminderStatus = {
  channelSettings: true, channelEnabled: false, soundEnabled: false, vibrationEnabled: false,
  hasVibrator: true, deviceMode: 'vibrate', mediaMuted: false,
}

test('Android 与 iOS 通知使用同一支有限、渐强的训练铃声', () => {
  const wave = readFileSync(new URL('../android/app/src/main/res/raw/training_timer_alarm.wav', import.meta.url))
  assert.equal(wave.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wave.toString('ascii', 36, 40), 'data')
  const byteRate = wave.readUInt32LE(28)
  assert.equal(wave.readUInt32LE(40) / byteRate, 8)
  const peak = (second: number) => {
    let result = 0
    for (let sample = 44 + Math.round(second * byteRate / 2) * 2; sample < 44 + Math.round((second + .22) * byteRate / 2) * 2; sample += 2) {
      result = Math.max(result, Math.abs(wave.readInt16LE(sample)))
    }
    return result
  }
  const peaks = Array.from({ length: 5 }, (_, index) => peak(index * 1.58))
  assert.ok(peaks.every((level, index) => level > (peaks[index - 1] ?? 0)))
  const project = readFileSync(new URL('../ios/App/App.xcodeproj/project.pbxproj', import.meta.url), 'utf8')
  assert.match(project, /training_timer_alarm\.wav in Resources/)
  assert.match(project, /path = \.\.\/\.\.\/android\/app\/src\/main\/res\/raw\/training_timer_alarm\.wav/)
})

test('震动模式可播放应用内提示音，试听文案如实说明系统振动请求', () => {
  assert.equal(trainingReminderDeviceStatus(androidVibrateMode), '')
  const heard = trainingReminderPreviewMessage({ sound: true, vibration: true }, androidVibrateMode)
  assert.match(heard, /已启动提示音/)
  assert.match(heard, /向系统请求震动/)
  assert.doesNotMatch(heard, /切回铃声|训练计时通知类别/)

  const muted = trainingReminderPreviewMessage({ sound: false, vibration: true }, { ...androidVibrateMode, mediaMuted: true })
  assert.match(muted, /向系统请求震动/)
  assert.match(muted, /媒体音量/)
  assert.doesNotMatch(muted, /通知音量/)

  const alarmMuted = trainingReminderPreviewMessage({ sound: false, vibration: true }, {
    ...androidVibrateMode, volumeKind: 'alarm', volumeMuted: true,
  })
  assert.match(alarmMuted, /闹钟音量/)
  assert.doesNotMatch(alarmMuted, /媒体音量|通知音量/)
})

test('试听分别说明设备抑制、缺少马达和旧版未发起振动', () => {
  const noPlayback = { sound: false, vibration: false }
  for (const [deviceMode, message] of [['dnd', /勿扰模式/], ['silent', /静音模式/]] as const) {
    const blocked = trainingReminderPreviewMessage(noPlayback, { ...androidVibrateMode, deviceMode, mediaMuted: true })
    assert.match(blocked, message)
    assert.doesNotMatch(blocked, /媒体音量/)
  }
  const noMotor = trainingReminderPreviewMessage({ sound: true, vibration: false }, { ...androidVibrateMode, hasVibrator: false })
  assert.match(noMotor, /未检测到震动马达/)

  const legacy = trainingReminderPreviewMessage(noPlayback, { ...androidVibrateMode, mediaMuted: undefined })
  assert.match(legacy, /训练计时通知类别/)
  assert.match(legacy, /声音与振动/)
  assert.doesNotMatch(legacy, /切回铃声/)
})

test('试听复用前台提示，保留当前休息、实际完成去重和权限设置', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 })
  const tones: number[] = []
  const disconnections: number[] = []
  const stopTimes: number[] = []
  const vibrations: (number | number[])[] = []
  const preferences: boolean[] = []
  const quiet = () => {}
  class AudioFixture {
    state = 'suspended'
    currentTime = 0
    destination = {}
    async resume() { this.state = 'running' }
    createOscillator() {
      const frequency = { value: 0 }
      return { frequency, connect: (gain: object) => gain, start() { tones.push(frequency.value) },
        stop: (time: number) => stopTimes.push(time), disconnect: () => disconnections.push(frequency.value) }
    }
    createGain() { return { gain: { setValueAtTime: quiet, exponentialRampToValueAtTime: quiet }, connect: quiet } }
  }

  const surfaces = {
    window: { AudioContext: AudioFixture },
    document: { visibilityState: 'visible' },
    navigator: { vibrate: (milliseconds: number | number[]) => { vibrations.push(milliseconds); return true } },
  }
  const originals = Object.keys(surfaces).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(surfaces)) Object.defineProperty(globalThis, name, { configurable: true, value })

  try {
    const owner = 'preview-qa'
    await notifications.bindAccount({ owner, preferences: { rest: true }, save: async (_, enabled) => { preferences.push(enabled) } })
    const target = { workoutId: 'first-workout', dueAt: new Date(4_000).toISOString() }
    const set = { workoutId: 'first-workout', stamp: 'first-set', name: '深蹲' }
    await notifications.trackRest(owner, target)
    assert.deepEqual(tones, [])
    assert.deepEqual(await notifications.previewTrainingAlert(), { sound: true, vibration: true })
    assert.deepEqual(notifications.state.restTarget, target)
    assert.deepEqual(tones, [980])
    const preview = notifications.state.activeAlert!
    assert.equal(preview.kind, 'preview')
    assert.deepEqual(preferences, [])
    assert.equal(notifications.state.action, null)
    assert.equal(notifications.state.requestingPermission, false)

    await notifications.signalSetCompletion(owner, set)
    const setAlarm = notifications.state.activeAlert!
    assert.equal(setAlarm.kind, 'set')
    await notifications.stopTrainingAlert(preview.id)
    assert.deepEqual(notifications.state.activeAlert, setAlarm)
    await notifications.signalSetCompletion(owner, set)
    assert.deepEqual(await notifications.previewTrainingAlert(), { sound: true, vibration: true })
    t.mock.timers.tick(3_000)
    assert.deepEqual(tones, [980, 980, 980, 780], '两次试听、一次真实组次提示和一次原有休息到点')
    assert.deepEqual(stopTimes, [8, 8, 8, 8])
    assert.equal(vibrations.filter(Array.isArray).length, 4)
    assert.deepEqual(disconnections, [980, 980, 980])
    const restAlarm = notifications.state.activeAlert!
    assert.equal(restAlarm.kind, 'rest')
    await notifications.stopTrainingAlert(restAlarm.id)
    assert.equal(notifications.state.activeAlert, null)
    assert.deepEqual(notifications.state.restTarget, target, '停止只收声，保留已保存的训练计时目标')
    await notifications.signalSetCompletion(owner, set)
    assert.equal(tones.length, 4)

    await notifications.setRestEnabled(false)
    assert.deepEqual(await notifications.previewTrainingAlert(), { sound: false, vibration: false })
    assert.deepEqual(preferences, [false])
    assert.equal(tones.length, 4)
    assert.equal(vibrations.filter((item) => item === 0).length, 4)
    assert.deepEqual(disconnections, [980, 980, 980, 780])
  } finally {
    await notifications.bindAccount(null)
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})
