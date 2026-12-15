import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import type { PermissionState } from '@capacitor/core'
import type { Session } from '../src/core/types'
import type { TrainingPreferences } from '../src/features/training/trainingPreferences'

test('系统授权由明确操作请求，拒绝与本机选择按账号隔离', async (t) => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  })
  const methods = ['addListener', 'createChannel', 'checkPermissions', 'checkExactNotificationSetting', 'getAll', 'areEnabled',
    'requestPermissions', 'changeExactNotificationSetting']
  const calls: string[] = []
  let display: PermissionState = 'prompt'
  let exact: PermissionState = 'denied'
  Object.defineProperty(globalThis, 'CapacitorCustomPlatform', {
    configurable: true,
    value: { name: 'android' },
  })
  Object.defineProperty(globalThis, 'Capacitor', {
    configurable: true,
    writable: true,
    value: {
      PluginHeaders: [{
        name: 'LocalNotifications',
        methods: methods.map((name) => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })),
      }],
      nativeCallback: () => '1',
      nativePromise: async (_name: string, method: string) => {
        calls.push(method)
        if (method === 'requestPermissions') display = 'denied'
        if (method === 'checkPermissions' || method === 'requestPermissions') return { display }
        if (method === 'checkExactNotificationSetting' || method === 'changeExactNotificationSetting') return { exact_alarm: exact }
        if (method === 'areEnabled') return { value: display === 'granted' }
        return { notifications: [] }
      },
    },
  })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'CapacitorCustomPlatform')
    Reflect.deleteProperty(globalThis, 'Capacitor')
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  const { notifications } = await import('../src/core/notifications')
  const preferences = new Map<string, TrainingPreferences>()
  const bind = (owner: string) => notifications.bindAccount({
    owner,
    preferences: preferences.get(owner) ?? {},
    async save(kind, enabled, fromIntro) {
      preferences.set(owner, { ...preferences.get(owner), [kind]: enabled, ...(fromIntro ? { introDismissed: true } : {}) })
    },
  })
  await bind('account-a')
  assert.equal(notifications.state.restChoicePending, true)
  assert.equal(notifications.state.restEnabled, false)
  notifications.prepareForTraining()
  await notifications.refresh()
  assert.equal(calls.includes('requestPermissions'), false)

  await notifications.setRestEnabled(true, true)
  assert.equal(notifications.state.permission, 'denied')
  assert.equal(notifications.state.restChoicePending, false)
  assert.equal(notifications.state.exactEnabled, false)
  assert.equal(calls.filter((method) => method === 'requestPermissions').length, 1)
  assert.equal(calls.includes('changeExactNotificationSetting'), false)
  assert.deepEqual(preferences.get('account-a'), { rest: true, introDismissed: true })

  display = 'granted'
  await notifications.refresh()
  await notifications.setExactEnabled(true)
  assert.equal(notifications.state.exactPermission, 'denied')
  assert.equal(notifications.state.exactChoicePending, false)
  assert.equal(calls.filter((method) => method === 'changeExactNotificationSetting').length, 1)
  exact = 'granted'
  await notifications.refresh()
  await bind('account-b')
  assert.equal(notifications.state.permission, 'granted')
  assert.equal(notifications.state.restChoicePending, true)
  assert.equal(notifications.state.restEnabled, false)
  assert.equal(notifications.state.exactChoicePending, true)
  assert.equal(notifications.state.exactEnabled, false)
  await notifications.setRestEnabled(false)
  assert.deepEqual(preferences.get('account-b'), { rest: false })
  assert.equal(notifications.state.restChoicePending, false)

  await bind('account-a')
  assert.equal(notifications.state.restEnabled, true)
  assert.equal(notifications.state.exactEnabled, true)
  assert.equal(notifications.state.exactPermission, 'granted')
})

test('首页选择和偏好一同持久保存，可离线重开并隔离账号', async () => {
  const { AccountStore } = await import('../src/storage/account-store')
  const id = 'training-preferences-test-' + crypto.randomUUID()
  const first: Session = { token: 'a-token', userId: 'a', phone: '+8613900000001' }
  const second: Session = { token: 'b-token', userId: 'b', phone: '+8613900000002' }
  const store = new AccountStore(id)
  await store.setSession(undefined, first)
  await Promise.all([
    store.saveTrainingPreferences(first, { rest: false, introDismissed: true }),
    store.saveTrainingPreferences(first, { daily: true }),
  ])
  await store.close()
  const restarted = new AccountStore(id)
  try {
    assert.deepEqual(await restarted.trainingPreferences(first), { rest: false, introDismissed: true, daily: true })
    assert.equal((await restarted.view(first)).pending, 0)
    await restarted.setSession(first, second)
    assert.deepEqual(await restarted.trainingPreferences(second), {})
    await assert.rejects(restarted.saveTrainingPreferences(first, { rest: true }), /账号已变更/)
    await restarted.setSession(second, first)
    assert.equal((await restarted.trainingPreferences(first)).rest, false)
  } finally {
    await restarted.close()
  }
})
