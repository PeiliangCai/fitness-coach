import assert from 'node:assert/strict'
import test from 'node:test'
import type { TrainingPreferences } from '../src/features/training/trainingPreferences'
import type { ActiveTrainingAlert } from '../src/platform/rest-alert'

test('Android 训练计时默认开启，组完成和到点提醒使用同一个原生调度器', async (t) => {
  const values = new Map([['fitness-coach.notification-device-default.rest', 'off']])
  const calls: { plugin: string; method: string; options: Record<string, unknown> }[] = []
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  })
  const oldNotice = { id: 12, extra: { app: 'fitness-coach', kind: 'rest', owner: 'first', key: 'workout', stamp: 'old' } }
  let oldNotifications = [oldNotice]
  let displayPermission = 'denied'
  let previewResult: { sound: boolean; vibration: boolean; status?: object; alert?: ActiveTrainingAlert } = { sound: true, vibration: true }
  let ringing: ActiveTrainingAlert | null = null
  let onAlert: ((payload: { alert: ActiveTrainingAlert | null }) => void) | undefined
  const pluginHeader = (name: string, methods: string[]) => ({
    name, methods: methods.map((method) => ({ name: method, rtype: method === 'addListener' ? 'callback' : 'promise' })),
  })
  Object.defineProperty(globalThis, 'CapacitorCustomPlatform', { configurable: true, value: { name: 'android' } })
  Object.defineProperty(globalThis, 'Capacitor', {
    configurable: true, writable: true, value: {
      PluginHeaders: [pluginHeader('LocalNotifications', ['createChannel', 'addListener', 'checkPermissions',
        'checkExactNotificationSetting', 'areEnabled', 'getAll', 'cancel', 'removeDeliveredNotificationsById', 'schedule', 'requestPermissions']),
      pluginHeader('FitnessRestReminder', ['sync', 'completeSet', 'preview', 'getStatus', 'openSettings', 'getAlert', 'stopAlert', 'acknowledgeWorkout', 'addListener'])],
      nativeCallback: (plugin: string, _method: string, options: { eventName: string }, callback: typeof onAlert) => {
        if (plugin === 'FitnessRestReminder' && options.eventName === 'alertChanged') onAlert = callback
        return '1'
      },
      nativePromise: async (plugin: string, method: string, options: Record<string, unknown>) => {
        calls.push({ plugin, method, options })
        if (method === 'checkPermissions') return { display: displayPermission }
        if (method === 'checkExactNotificationSetting') return { exact_alarm: 'denied' }
        if (method === 'areEnabled') return { value: true }
        if (method === 'getAll') return { notifications: options.state === 'SCHEDULED' ? oldNotifications : [] }
        if (method === 'cancel') oldNotifications = []
        if (method === 'getStatus') return { channelEnabled: true, soundEnabled: true, vibrationEnabled: true, deviceMode: 'normal' }
        if (method === 'getAlert') return { alert: ringing }
        if (method === 'stopAlert') {
          if (ringing?.id !== options.id) return { stopped: false }
          ringing = null
          onAlert?.({ alert: ringing })
          return { stopped: true }
        }
        if (method === 'acknowledgeWorkout') {
          ringing = null
          onAlert?.({ alert: ringing })
        }
        if (method === 'preview') return previewResult
      },
    },
  })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'CapacitorCustomPlatform')
    Reflect.deleteProperty(globalThis, 'Capacitor')
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })

  const { notifications } = await import('../src/core/notifications')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'hidden' } })
  const bind = (owner: string, preferences: TrainingPreferences = {}) => notifications.bindAccount({
    owner, preferences, save: async () => {},
  })
  const latestSync = () => calls.filter(({ plugin, method }) => plugin === 'FitnessRestReminder' && method === 'sync').at(-1)?.options
  await bind('first')
  assert.equal(notifications.state.restEnabled, true)
  assert.equal(notifications.state.permission, 'denied')
  assert.equal(notifications.state.exactPermission, 'denied')
  assert.equal(notifications.state.restStatus?.soundEnabled, true)
  assert.equal(calls.some(({ method }) => method === 'requestPermissions'), false)
  assert.deepEqual(calls.find(({ method }) => method === 'cancel')?.options, { notifications: [{ id: 12 }] })

  const dueAt = new Date(Date.now() + 15_000)
  const rest = { workoutId: 'workout', dueAt: dueAt.toISOString() }
  await notifications.trackRest('first', rest)
  assert.deepEqual(latestSync(), {
    fresh: true, settleElapsed: true, target: { owner: 'first', workoutId: 'workout', stamp: `workout|${rest.dueAt}`, dueAt: dueAt.getTime(), exact: false },
  })
  await notifications.confirmRest('first', { ...rest })
  assert.equal(calls.filter(({ method }) => method === 'sync').length, 2)
  assert.equal(calls.some(({ method }) => method === 'schedule'), false)
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible' } })
  const beforePreview = calls.length
  assert.deepEqual(await notifications.previewTrainingAlert(), { sound: true, vibration: true })
  assert.deepEqual(notifications.state.restTarget, rest)
  assert.deepEqual(calls.slice(beforePreview).map(({ plugin, method }) => [plugin, method]), [['FitnessRestReminder', 'preview']])
  assert.deepEqual(Object.keys(calls.at(-1)?.options ?? {}), [])

  const currentDevice = {
    channelEnabled: false, soundEnabled: false, vibrationEnabled: false, deviceMode: 'vibrate', volumeKind: 'alarm', volumeMuted: true, hasVibrator: true,
  }
  const preview: ActiveTrainingAlert = { id: 'preview-token', kind: 'preview', endsAt: Date.now() + 8000 }
  ringing = preview
  previewResult = { sound: false, vibration: true, status: currentDevice, alert: preview }
  assert.deepEqual(await notifications.previewTrainingAlert(), { sound: false, vibration: true })
  assert.deepEqual(notifications.state.restStatus, currentDevice, '试听按点击时的闹钟音量和手机模式给出反馈')
  assert.deepEqual(notifications.state.activeAlert, preview)
  assert.deepEqual(notifications.state.restTarget, rest)
  await notifications.stopTrainingAlert(preview.id)
  assert.equal(notifications.state.activeAlert, null)
  assert.deepEqual(notifications.state.restTarget, rest)
  const finished = { workoutId: 'workout', stamp: 'workout-set-0', name: '深蹲' }
  await notifications.signalSetCompletion('first', finished)
  await notifications.signalSetCompletion('first', finished)
  assert.deepEqual(calls.filter(({ method }) => method === 'completeSet').map(({ options }) => options), [{ ...finished, owner: 'first' }])
  ringing = { id: 'set-token', kind: 'set', endsAt: Date.now() + 8_000 }
  onAlert?.({ alert: ringing })
  await notifications.stopTrainingAlert(preview.id)
  assert.deepEqual(notifications.state.activeAlert, ringing)
  notifications.acknowledgeTrainingAlert(rest.workoutId)
  await Promise.resolve()
  assert.deepEqual(calls.at(-1)?.options, { owner: 'first', workoutId: 'workout' })
  assert.equal(notifications.state.activeAlert, null)
  assert.deepEqual(notifications.state.restTarget, rest)

  await bind('second', { rest: false })
  assert.equal(notifications.state.restEnabled, false)
  assert.deepEqual(await notifications.previewTrainingAlert(), { sound: false, vibration: false })
  assert.equal(calls.filter(({ method }) => method === 'preview').length, 2)
  assert.deepEqual(latestSync(), { fresh: false, target: null, clearAlert: true })
  await notifications.trackRest('second', rest)
  assert.deepEqual(latestSync(), { fresh: true, target: null, clearAlert: true })
  await notifications.signalSetCompletion('second', finished)
  assert.equal(calls.filter(({ method }) => method === 'completeSet').length, 1)
  await notifications.setRestEnabled(true)
  assert.equal(notifications.state.restEnabled, true)
  assert.deepEqual(latestSync(), {
    fresh: false, settleElapsed: true, target: { owner: 'second', workoutId: 'workout', stamp: `workout|${rest.dueAt}`, dueAt: dueAt.getTime(), exact: false },
  })
  await notifications.confirmRest('second', null)
  assert.deepEqual(latestSync(), { fresh: false, settleElapsed: true, target: null })
  assert.equal(values.has('fitness-coach.rest-target.second'), false)
  await notifications.openAndroidNotificationSettings(true)
  assert.deepEqual(calls.at(-1)?.options, { channel: true })

  displayPermission = 'granted'
  await notifications.refresh()
  const duration = {
    workoutId: 'course', dueAt: new Date(Date.now() + 20_000).toISOString(),
    course: { kind: 'duration' as const, name: '髋部保持 · 左侧' },
  }
  await notifications.trackRest('second', duration)
  assert.deepEqual(latestSync(), {
    fresh: true, settleElapsed: true, target: {
      owner: 'second', workoutId: 'course', stamp: `course|${duration.dueAt}`,
      dueAt: Date.parse(duration.dueAt), exact: false, action: '髋部保持 · 左侧',
    },
  })
  assert.equal(calls.some(({ method }) => method === 'schedule'), false)
  assert.equal(calls.filter(({ method }) => method === 'completeSet').length, 1)
  assert.deepEqual(JSON.parse(values.get('fitness-coach.rest-target.second')!), duration)

  const courseRest = {
    workoutId: 'course', dueAt: new Date(Date.now() + 45_000).toISOString(), course: { kind: 'rest' as const },
  }
  await notifications.trackRest('second', courseRest)
  assert.deepEqual(latestSync(), {
    fresh: true, settleElapsed: true, target: {
      owner: 'second', workoutId: 'course', stamp: `course|${courseRest.dueAt}`,
      dueAt: Date.parse(courseRest.dueAt), exact: false,
    },
  })
  assert.equal(notifications.cancelRestEarly('first', courseRest), false)
  assert.equal(notifications.cancelRestEarly('second', { ...courseRest, workoutId: 'other' }), false)
  assert.equal(notifications.cancelRestEarly('second', courseRest), true)
  await notifications.confirmRest('second', null)
  assert.deepEqual(latestSync(), { fresh: false, target: null })
  assert.equal(values.has('fitness-coach.rest-target.second'), false)
  assert.equal(calls.at(-1)?.method, 'acknowledgeWorkout')
})
