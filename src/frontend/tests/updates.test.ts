import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { openDB } from 'idb'
import { computed, effectScope, ref, type Ref } from 'vue'
import { createClient, newId } from '../src/core/client'
import type { RecordEnvelope, Session } from '../src/core/types'
import { pageRestartNoticeMs, usePageRestart, type PageRestartBlock } from '../src/features/account/pageRestart'
import { createUpdateReminder } from '../src/features/account/updateReminder'
import type { Workout } from '../src/features/records/types'
import { currentTraining, restTimer } from '../src/features/training/workout'
import {
  createAppUpdates, nativeUpdateOffer, stagedWebVersion, webUpdateOffer,
  type ApplyResult, type FitnessUpdatesBridge, type UpdateStatus,
} from '../src/platform/updates'
import { AccountStore } from '../src/storage/account-store'

const current: UpdateStatus = { enabled: true, nativeVersion: 7, nativeLabel: '0.2.0', webVersion: 1, state: 'idle' }
const staged: UpdateStatus = { ...current, activationSupported: true, state: 'staged', stagedWebVersion: 2 }
const session: Session = { userId: 'user', phone: '+8613800000000', token: 'offline-session' }
const completed: Workout = { status: 'complete', date: '2026-12-02', exercises: [], title: '训练' }
const record = (data: Workout): RecordEnvelope<Workout> => ({ kind: 'workout', id: 'training', version: 1, deleted: false, data })

function bridge(overrides: Partial<FitnessUpdatesBridge> = {}): FitnessUpdatesBridge {
  return {
    ready: async () => current,
    status: async () => current,
    check: async () => current,
    openInstall: async () => assert.fail('安装只能由用户操作'),
    ...overrides,
  }
}

test('旧版离线数据库升级后保留账号、训练和待同步修改，更新握手不需要联网', async (t) => {
  const name = newId()
  const old = await openDB(name, 1, { upgrade(db) {
    db.createObjectStore('meta')
    db.createObjectStore('revocations')
    db.createObjectStore('records', { keyPath: ['userId', 'kind', 'id'] }).createIndex('account', 'userId')
  } })
  await old.put('meta', session, 'session')
  await old.put('records', {
    userId: session.userId,
    kind: 'workout',
    id: 'training',
    draft: { operationId: 'offline-edit', kind: 'workout', id: 'training', data: completed, deleted: false, baseVersion: 0 },
  })
  old.close()

  const client = createClient({ store: new AccountStore(name), background: false, online: () => false })
  t.after(() => client.dispose())
  await client.initialize()
  assert.equal(client.state.online, false)
  assert.deepEqual(client.state.session, session)
  assert.equal(client.state.pending, 1)
  assert.deepEqual(client.get('workout', 'training')?.data, completed)

  const calls: unknown[] = []
  const updates = createAppUpdates(bridge({
    ready: async (options) => { calls.push(options); return current },
    check: async (options) => { calls.push(options); return { ...current, state: 'offline' } },
  }))
  await updates.ready(Boolean(currentTraining(client.list<Workout>('workout'), Date.now())))
  await updates.check()
  assert.deepEqual(calls, [{ trainingActive: false }, { allowMetered: false }])
  assert.equal(updates.status.value?.state, 'offline')
})

test('历史、请假、计划和空训练不算组内训练或组间倒计时', () => {
  const now = new Date(2026, 11, 2, 18, 0, 0)
  const startedAt = new Date(now.getTime() - 30_000).toISOString()
  const inProgress = { ...completed, status: 'inProgress' } as const
  const exercise = { id: 'squat', name: '深蹲', actualSets: [{ date: completed.date, weightKg: 20, reps: 10 }] }
  const rest = { exerciseId: 'squat', startedAt, targetSeconds: 60 }
  const activeSet = { exerciseId: 'squat', startedAt, weightKg: 20, reps: 10 }
  for (const workout of [
    completed,
    inProgress,
    { ...inProgress, planId: 'plan', lastActionDate: completed.date, exercises: [{ ...exercise, actualSets: [] }] },
    { ...inProgress, pausedUntil: '2026-12-03', exercises: [exercise], rest },
    { ...completed, exercises: [exercise], rest },
    { ...completed, exercises: [exercise], activeSet },
    { ...inProgress, exercises: [exercise], rest: { ...rest, startedAt: new Date(now.getTime() - 3_600_000).toISOString() } },
    { ...inProgress, exercises: [exercise], activeSet: { ...activeSet, startedAt: '2024-01-01T00:00:00Z' } },
    { exercises: [], date: completed.date, title: '历史' } as unknown as Workout,
  ]) assert.equal(currentTraining([record(workout)], now.getTime()), undefined)

  const empty = { ...record(inProgress), id: 'empty' }
  assert.equal(currentTraining([empty, record({ ...inProgress, exercises: [exercise], rest })], now.getTime())?.activity, 'rest')
  assert.equal(currentTraining([empty, record({ ...inProgress, exercises: [exercise], activeSet })], now.getTime())?.activity, 'set')
})

test('组内训练和刚到点的组间休息在跨午夜后按原经过时间识别', () => {
  const now = new Date(2026, 11, 3, 0, 1)
  const startedAt = new Date(2026, 11, 2, 23, 59).toISOString()
  const workout: Workout = {
    ...completed, status: 'inProgress', lastActionDate: '2026-12-02',
    exercises: [{ id: 'squat', name: '深蹲', actualSets: [{ date: completed.date, weightKg: 20, reps: 10 }] }],
  }
  const set = { ...workout, activeSet: { exerciseId: 'squat', startedAt, weightKg: 20, reps: 10 } }
  const rest = { ...workout, rest: { exerciseId: 'squat', startedAt, targetSeconds: 90 } }
  assert.equal(currentTraining([record(set)], now.getTime())?.activity, 'set')
  assert.equal(currentTraining([record(rest)], now.getTime())?.activity, 'elapsedRest')
  assert.deepEqual(restTimer(rest, now), { elapsed: 120, seconds: 30, overtime: true })
  const waiting = now.getTime() + 20 * 60_000
  assert.equal(currentTraining([record(rest)], waiting), undefined)
  assert.equal(currentTraining([record(rest)], waiting, 'training')?.activity, 'elapsedRest')
  assert.equal(currentTraining([record(rest)], waiting + 24 * 60 * 60_000, 'training'), undefined)
})

test('手动应用后离线重新打开，使用原时间恢复锻炼和待同步组次', async (t) => {
  const name = newId()
  const store = new AccountStore(name)
  assert.equal(await store.setSession(undefined, session), true)
  const now = new Date(2026, 11, 2, 18, 0, 0)
  const workout: Workout = {
    ...completed, status: 'inProgress', lastActionDate: completed.date,
    exercises: [{ id: 'squat', name: '深蹲', actualSets: [{ date: completed.date, weightKg: 20, reps: 10 }] }],
    rest: { exerciseId: 'squat', startedAt: now.toISOString(), targetSeconds: 60 },
  }
  const options = { background: false, online: () => false }
  const base = createClient({ store, ...options })
  await base.initialize()
  const saving = base.save('workout', 'training', workout)
  assert.equal(base.state.writing, true)
  await saving
  assert.equal(base.state.writing, false)
  const updates = createAppUpdates(bridge({
    ready: async () => ({ ...staged, webDownloadSupported: true }),
    apply: async (options) => {
      assert.deepEqual(options, { webVersion: 2, trainingActive: true, allowTraining: true, blocked: false, automatic: false })
      return { ...staged, restarting: true }
    },
  }))
  await updates.ready(true)
  assert.equal(await updates.apply(true, async () => undefined, true), 'busy')
  assert.equal(await updates.apply(false, async () => undefined, true), 'restarting')
  await base.dispose()

  const reopened = createClient({ store: new AccountStore(name), ...options })
  t.after(() => reopened.dispose())
  await reopened.initialize()
  assert.equal(reopened.state.pending, 1)
  assert.deepEqual(reopened.state.session, session)
  const restored = reopened.get<Workout>('workout', 'training')?.data
  assert.deepEqual(restored, workout)
  assert.deepEqual(restTimer(restored!, new Date(now.getTime() + 35_000)), { elapsed: 35, seconds: 25, overtime: false })
})

test('准备切换时旧页面不会开放更新，试运行的新页面须带启动令牌单独确认', async () => {
  const calls: unknown[] = []
  const waiting = createAppUpdates(bridge({
    ready: async (options) => { calls.push(options); return { ...current, restarting: true } },
    check: async () => assert.fail('切换中的旧页面不得检查更新'),
  }))
  assert.equal((await waiting.ready(false))?.restarting, true)
  assert.equal((await waiting.ready(false))?.restarting, true)
  assert.equal(waiting.status.value, undefined)
  await waiting.check()

  const trial = createAppUpdates(bridge({
    ready: async (options) => { calls.push(options); return { ...current, webVersion: 2 } },
  }))
  await trial.ready(false, 'fixture-trial-token')
  assert.deepEqual(calls, [{ trainingActive: false }, { trainingActive: false, trialToken: 'fixture-trial-token' }])
  assert.equal(trial.status.value?.webVersion, 2)
})

test('平台无更新桥或原生禁用更新时不加载更新状态或执行后台检查', async () => {
  const unsupported = createAppUpdates()
  const disabled = createAppUpdates(bridge({
    ready: async () => ({ ...current, enabled: false }),
    check: async () => assert.fail('禁用构建不应检查更新'),
    status: async () => assert.fail('禁用构建不应轮询'),
  }))
  for (const updates of [unsupported, disabled]) {
    await updates.ready(false)
    await updates.check()
    await updates.refresh()
    assert.equal(updates.status.value, undefined)
    assert.equal(await updates.openInstall(), 'unavailable')
  }
})

test('计量网络需显式确认，已暂存的网页不会在下载会话请求安装', async () => {
  const choices: boolean[] = []
  const updates = createAppUpdates(bridge({
    check: async ({ allowMetered }) => {
      choices.push(allowMetered)
      return { ...current, state: allowMetered ? 'staged' : 'metered' }
    },
  }))
  await updates.ready(false)
  await updates.check(true)
  assert.deepEqual(choices, [])
  await updates.check()
  assert.equal(updates.status.value?.state, 'metered')
  assert.deepEqual(choices, [false])
  await updates.check(true)
  assert.deepEqual(choices, [false, true])
  assert.equal(updates.status.value?.state, 'staged')
  assert.equal(await updates.openInstall(), 'unavailable')
})

test('有已核验的 APK 更新时，打开安装页仍需要用户操作', async () => {
  let opened = 0
  const updates = createAppUpdates(bridge({
    check: async () => ({ ...current, state: 'native', availableNativeLabel: '0.3.0' }),
    openInstall: async () => { opened += 1 },
  }))
  await updates.ready(false)
  await updates.check()
  assert.equal(opened, 0)
  assert.equal(updates.status.value?.availableNativeLabel, '0.3.0')
  assert.equal(await updates.openInstall(), 'browser')
  assert.equal(opened, 1)
})

test('迟到的状态刷新不会覆盖较新的下载结果', async () => {
  let sendStatus!: (status: UpdateStatus) => void
  const updates = createAppUpdates(bridge({
    status: () => new Promise((resolve) => { sendStatus = resolve }),
    check: async () => ({ ...current, state: 'staged' }),
  }))
  await updates.ready(false)
  const refresh = updates.refresh()
  await updates.check()
  sendStatus(current)
  await refresh
  assert.equal(updates.status.value?.state, 'staged')
})

test('已有页面收到前台事件后显示新暂存的页面，并等待明确应用', async () => {
  let foreground!: () => void
  let nativeStatus: UpdateStatus = { ...current, activationSupported: true }
  let readyCount = 0
  let removed = false
  const applications: unknown[] = []
  const updates = createAppUpdates(bridge({
    ready: async () => { readyCount += 1; return nativeStatus },
    status: async () => nativeStatus,
    addListener: async (event, listener) => {
      assert.equal(event, 'foreground')
      foreground = () => listener(nativeStatus)
      return { remove: async () => { removed = true } }
    },
    apply: async (options) => {
      applications.push(options)
      return { ...nativeStatus, restarting: true }
    },
  }))
  await updates.ready(false)
  const listener = await updates.onForeground(async () => {
    await updates.refresh()
  })

  nativeStatus = staged
  assert.deepEqual(applications, [])
  await foreground()
  assert.equal(readyCount, 1)
  assert.equal(webUpdateOffer(updates.status.value)?.version, 2)
  assert.deepEqual(applications, [])
  assert.equal(await updates.apply(false, async () => undefined), 'restarting')
  assert.deepEqual(applications, [{ webVersion: 2, trainingActive: false, blocked: false, automatic: false }])
  assert.equal(updates.switching.value, true)
  await listener?.remove()
  assert.equal(removed, true)
})

test('显式应用复核写入状态和未保存编辑，并拒绝重复触发', async () => {
  const applications: unknown[] = []
  const updates = createAppUpdates(bridge({
    ready: async () => staged,
    apply: async (options) => {
      applications.push(options)
      return { ...staged, restarting: true }
    },
  }))

  await updates.ready(false)
  assert.equal(await updates.apply(false, async () => 'busy'), 'busy')
  assert.equal(await updates.apply(false, async () => 'draft'), 'draft')
  assert.equal(updates.switching.value, false)
  assert.deepEqual(applications, [])

  const applying = updates.apply(false, async () => undefined)
  assert.equal(updates.switching.value, true)
  assert.equal(await updates.apply(false, async () => undefined), 'busy')
  assert.equal(await applying, 'restarting')
  assert.deepEqual(applications, [{ webVersion: 2, trainingActive: false, blocked: false, automatic: false }])
})

test('原生窗口状态变化时放回页面控制，回退后不能再次应用坏版本', async () => {
  const failed: UpdateStatus = { ...current, activationSupported: true, failedWebVersion: 2 }
  let nativeStatus = staged
  let attempts = 0
  const updates = createAppUpdates(bridge({
    ready: async () => staged,
    status: async () => nativeStatus,
    apply: async () => { attempts += 1; return { ...staged, applyBlock: 'busy' } },
  }))
  await updates.ready(false)
  assert.equal(await updates.apply(true, async () => undefined), 'busy')
  assert.equal(updates.switching.value, false)
  assert.equal(updates.status.value?.stagedWebVersion, 2)

  nativeStatus = failed
  await updates.refresh()
  assert.equal(updates.status.value?.failedWebVersion, 2)
  assert.equal(await updates.apply(false, async () => undefined), 'unavailable')
  assert.equal(attempts, 1)
})

test('旧桥不尝试新的应用指令，支持直接打开已经核验的新版安装页', async () => {
  let opened = 0
  const updates = createAppUpdates(bridge({
    ready: async () => ({ ...current, state: 'staged' }),
    check: async () => ({ ...current, state: 'native', availableNativeLabel: '1.2' }),
    openInstall: async () => { opened += 1 },
  }))
  await updates.ready(false)
  assert.equal(await updates.apply(false, async () => assert.fail('旧桥无需准备切换')), 'unavailable')
  assert.equal(await updates.openInstall(), 'unavailable')
  await updates.check()
  assert.equal(updates.status.value?.availableNativeLabel, '1.2')
  assert.equal(await updates.openInstall(), 'browser')
  assert.equal(opened, 1)
})

test('弹窗只提示已验证的新版本，旧桥缺少目标编号时仍支持可信状态', () => {
  assert.equal(nativeUpdateOffer({ ...current, state: 'native' }), undefined)
  assert.equal(nativeUpdateOffer({ ...current, availableNativeLabel: current.nativeLabel }), undefined)
  assert.equal(nativeUpdateOffer({ ...current, availableNativeVersion: 7, availableNativeLabel: '1.3' }), undefined)
  assert.equal(nativeUpdateOffer({ ...current, availableNativeVersion: 6, availableNativeLabel: '1.3' }), undefined)
  assert.equal(nativeUpdateOffer({ ...current, availableNativeVersion: 8, availableNativeLabel: current.nativeLabel })?.version, 8)
  assert.equal(nativeUpdateOffer({ ...current, availableNativeLabel: '1.3' })?.label, '1.3')

  assert.equal(webUpdateOffer({ ...current, availableWebVersion: 1 }), undefined)
  assert.equal(webUpdateOffer({ ...staged, failedWebVersion: 2 }), undefined)
  assert.equal(webUpdateOffer({ ...current, state: 'staged' })?.staged, true)
  assert.equal(webUpdateOffer({ ...current, state: 'metered' })?.staged, false)
  const metered = webUpdateOffer({ ...current, state: 'metered', availableWebVersion: 2 })
  assert.equal(metered?.key, webUpdateOffer(staged)?.key)
  assert.equal(webUpdateOffer({ ...current, state: 'downloading', availableWebVersion: 2 })?.version, 2)
  assert.equal(webUpdateOffer({ ...staged, state: 'checking', availableWebVersion: 3 })?.version, 3)
})

test('暂缓按发布版本持久保存，新版本立即可提示，过期可再提示', () => {
  const contents = new Map<string, string>()
  const storage = () => ({ getItem: (key: string) => contents.get(key) ?? null, setItem: (key: string, value: string) => { contents.set(key, value) } })
  const first = createUpdateReminder(storage)
  const second = createUpdateReminder(storage)
  const status = { ...current, availableNativeVersion: 8, availableNativeLabel: '1.3' }
  const native = nativeUpdateOffer(status)!
  const newerNative = nativeUpdateOffer({ ...status, availableNativeVersion: 9, availableNativeLabel: '1.4' })!
  const web = webUpdateOffer(staged)!
  first.postpone(native, 10)
  assert.equal(first.isPostponed(native, 100), true)
  assert.equal(second.isPostponed(native, 100), true)
  assert.equal(second.isPostponed(newerNative, 100), false)
  assert.equal(second.isPostponed(web, 100), false)
  assert.equal(second.isPostponed(native, 7 * 60 * 60_000), false)

  const memory = createUpdateReminder(() => { throw new Error('Storage unavailable') })
  memory.postpone(web, 10)
  assert.equal(memory.isPostponed(web, 100), true)
})

test('页面检查异步完成后更新检查结果，失败和已是最新可区分', async () => {
  let observed: UpdateStatus = { ...current, state: 'downloading' }
  let checked: UpdateStatus = observed
  const updates = createAppUpdates(bridge({ check: async () => checked, status: async () => observed }))
  await updates.ready(false)
  assert.equal(updates.hasChecked.value, false)
  await updates.check()
  assert.equal(updates.hasChecked.value, false)
  observed = current
  await updates.refresh()
  assert.equal(updates.hasChecked.value, true)

  checked = { ...current, state: 'error' }
  await updates.check()
  assert.equal(updates.hasChecked.value, false)
  assert.equal(updates.status.value?.state, 'error')
})

test('原生清单通知在下载完成前公开新版，迟到响应不会覆盖已暂存状态', async () => {
  const base: UpdateStatus = { ...current, activationSupported: true, webDownloadSupported: true, updateRevision: 1 }
  const offered: UpdateStatus = { ...base, state: 'available', availableWebVersion: 2, updateRevision: 2 }
  let discover!: (status: UpdateStatus) => void
  let finishCheck!: (status: UpdateStatus) => void
  const updates = createAppUpdates(bridge({
    ready: async () => base,
    check: () => new Promise((resolve) => { finishCheck = resolve }),
    addListener: async (event, listener) => {
      assert.equal(event, 'updateStatus')
      discover = listener
      return { remove: async () => undefined }
    },
  }))
  await updates.ready(false)
  await updates.onUpdateStatus()
  const checking = updates.check()
  discover(offered)
  assert.deepEqual(webUpdateOffer(updates.status.value), { kind: 'web', key: '2', version: 2, staged: false })
  discover({ ...offered, state: 'downloading', updateRevision: 3 })
  assert.equal(webUpdateOffer(updates.status.value)?.key, '2')
  discover({ ...base, state: 'staged', stagedWebVersion: 2, updateRevision: 4 })
  finishCheck(offered)
  await checking
  assert.equal(webUpdateOffer(updates.status.value)?.staged, true)
})

test('页面包和 APK 使用独立的进度，回前台读取最新页面字节和校验状态', async () => {
  const base: UpdateStatus = { ...current, activationSupported: true, webDownloadSupported: true,
    nativeInstallSupported: true, apkDownloadSupported: true, availableNativeVersion: 8,
    availableWebVersion: 2, state: 'available', updateRevision: 1 }
  const listeners = new Map<string, (status: UpdateStatus) => void>()
  let snapshot = base
  let time = 0
  const updates = createAppUpdates(bridge({
    ready: async () => base,
    status: async () => snapshot,
    check: async () => { throw new Error('查询状态失败') },
    downloadWeb: async () => {
      snapshot = { ...snapshot, state: 'downloading', webDownloadedBytes: 0, webTotalBytes: 2_000_000, updateRevision: 2 }
      return snapshot
    },
    addListener: async (event, listener) => {
      listeners.set(event, listener)
      return { remove: async () => undefined }
    },
  }), () => time)
  await updates.ready(false)
  await updates.onUpdateStatus()
  await updates.onInstallStatus()
  await updates.onForeground(() => { void updates.refresh() })
  await updates.downloadWeb(webUpdateOffer(base)!)
  assert.equal(updates.webDownload.value?.percent, 0)
  const publish = (event: string, next: Partial<UpdateStatus>) => {
    snapshot = { ...snapshot, ...next }
    listeners.get(event)?.(snapshot)
  }

  publish('updateStatus', { webDownloadedBytes: 200_000, webDownloadSource: 'mirror', updateRevision: 3 })
  time += 1_250
  publish('updateStatus', { webDownloadedBytes: 450_000, webProgress: 22, updateRevision: 4 })
  publish('installStatus', { installState: 'downloading', installProgress: 71 })
  assert.equal(updates.webDownload.value?.percent, 22)
  assert.equal(updates.webDownload.value?.bytesPerSecond, 200_000)
  assert.equal(updates.status.value?.installProgress, 71)
  await updates.check()
  assert.equal(updates.webDownload.value?.downloadedBytes, 450_000)

  time += 5_000
  snapshot = { ...snapshot, webDownloadedBytes: 1_000_000, webProgress: 50, installProgress: 84, updateRevision: 5 }
  listeners.get('foreground')?.(snapshot)
  await updates.refresh()
  assert.equal(updates.webDownload.value?.percent, 50)
  assert.equal(updates.webDownload.value?.bytesPerSecond, undefined)
  assert.equal(updates.status.value?.installProgress, 84)

  const oldDownload = snapshot
  publish('updateStatus', { state: 'verifying', webDownloadedBytes: 2_000_000, webProgress: 100, updateRevision: 6 })
  listeners.get('updateStatus')?.(oldDownload)
  assert.equal(updates.webDownload.value?.phase, 'verifying')
  assert.equal(updates.webDownload.value?.percent, 100)
  assert.equal(updates.hasChecked.value, false)
  publish('updateStatus', { state: 'staged', stagedWebVersion: 2, updateRevision: 7 })
  assert.equal(updates.webDownload.value, undefined)
  assert.equal(stagedWebVersion(updates.status.value), 2)
  assert.equal(updates.status.value?.installProgress, 84)
})

test('页面包速率按当前下载源和短时字节变化估算', async () => {
  let time = 0
  let snapshot: UpdateStatus = { ...current, state: 'downloading', availableWebVersion: 2,
    webDownloadedBytes: 100_000, webTotalBytes: 1_000_000, webDownloadSource: 'mirror' }
  const updates = createAppUpdates(bridge({ ready: async () => snapshot, status: async () => snapshot }), () => time)
  await updates.ready(false)
  const sample = async (elapsed: number, received: number, source = snapshot.webDownloadSource) => {
    time += elapsed
    snapshot = { ...snapshot, webDownloadedBytes: received, webDownloadSource: source }
    await updates.refresh()
    return updates.webDownload.value?.bytesPerSecond
  }
  assert.equal(await sample(500, 120_000), undefined)
  assert.equal(await sample(500, 150_000), 50_000)
  assert.equal(await sample(1_000, 300_000, 'origin'), undefined)
  assert.equal(await sample(1_000, 310_000), 10_000)
  assert.equal(await sample(250, 325_000), 20_000)
  assert.equal(await sample(250, 320_000), undefined)
  assert.equal(await sample(1_000, 380_000), 60_000)
  assert.equal(await sample(4_000, 380_000), undefined)
})

test('APK 重试从保存的字节起步，来源变化重置速率并独立显示校验', async () => {
  let time = 0
  let snapshot: UpdateStatus = { ...current, state: 'downloading', availableWebVersion: 2,
    webDownloadedBytes: 100_000, webTotalBytes: 1_000_000, webDownloadSource: 'mirror',
    nativeInstallSupported: true, apkDownloadSupported: true, availableNativeVersion: 8,
    installState: 'error', installDownloadedBytes: 410_000, installTotalBytes: 1_000_000 }
  const updates = createAppUpdates(bridge({
    ready: async () => snapshot,
    status: async () => snapshot,
    prepareInstall: async () => {
      snapshot = { ...snapshot, installState: 'downloading' }
      return { ...snapshot, installRequest: 'accepted' }
    },
  }), () => time)
  const apkProgress = () => updates.apkDownload.value
  await updates.ready(false)
  assert.equal(updates.status.value?.installDownloadedBytes, 410_000)
  assert.equal(apkProgress(), undefined)
  assert.equal(await updates.prepareInstall(nativeUpdateOffer(snapshot)!), 'started')
  assert.equal(apkProgress()?.percent, 41)
  assert.equal(apkProgress()?.bytesPerSecond, undefined)

  const receive = async (changes: Partial<UpdateStatus>) => {
    time += 1_000
    snapshot = { ...snapshot, ...changes }
    await updates.refresh()
  }
  await receive({ installDownloadedBytes: 450_000, installDownloadSource: 'mirror', webDownloadedBytes: 150_000 })
  await receive({ installDownloadedBytes: 500_000, webDownloadedBytes: 200_000 })
  assert.equal(apkProgress()?.bytesPerSecond, 50_000)
  assert.equal(updates.webDownload.value?.percent, 20)
  await receive({ installDownloadedBytes: 570_000, installDownloadSource: 'origin' })
  assert.equal(apkProgress()?.percent, 57)
  assert.equal(apkProgress()?.bytesPerSecond, undefined)
  await receive({ installDownloadedBytes: 1_000_000, installVerifying: true })
  assert.equal(apkProgress()?.phase, 'verifying')
  assert.equal(apkProgress()?.percent, 100)
  assert.equal(apkProgress()?.bytesPerSecond, undefined)
  await receive({ installState: 'downloaded', apkDownloaded: true })
  assert.equal(apkProgress(), undefined)
  assert.equal(updates.status.value?.apkDownloaded, true)
})

test('缺少页面字节的旧桥保持不定进度，不使用 APK 百分比', async () => {
  const legacy: UpdateStatus = { ...current, state: 'downloading', installState: 'downloading', installProgress: 95 }
  const updates = createAppUpdates(bridge({ ready: async () => legacy }))
  await updates.ready(false)
  assert.equal(webUpdateOffer(updates.status.value)?.key, 'legacy:1')
  assert.equal(updates.webDownload.value?.phase, 'downloading')
  assert.equal(updates.webDownload.value?.percent, undefined)
  assert.equal(updates.webDownload.value?.totalBytes, undefined)
  assert.equal(updates.webDownload.value?.bytesPerSecond, undefined)
  assert.equal(updates.status.value?.installProgress, 95)
})

test('显式下载各自使用已核验的候选，APK 下载不启动系统安装', async () => {
  const base: UpdateStatus = { ...current, state: 'metered', activationSupported: true, webDownloadSupported: true,
    availableWebVersion: 2, availableNativeVersion: 8, apkDownloadSupported: true, nativeInstallSupported: true }
  const calls: unknown[] = []
  const updates = createAppUpdates(bridge({
    ready: async () => base,
    check: async () => assert.fail('已发现的候选不需要再次检查'),
    downloadWeb: async (options) => { calls.push(options); return { ...base, state: 'downloading' } },
    prepareInstall: async (options) => {
      calls.push(options)
      return { ...base, installState: options.allowMetered ? 'downloaded' : 'metered', installRequest: 'accepted' }
    },
    openInstall: async (options) => { calls.push(options); return { ...base, installRequest: 'accepted', installState: 'confirming' } },
  }))
  await updates.ready(true)
  const release = nativeUpdateOffer(base)!
  await updates.downloadWeb(webUpdateOffer(base)!, true)
  assert.equal(await updates.prepareInstall(release), 'started')
  assert.equal(await updates.prepareInstall(release), 'started')
  assert.equal(updates.status.value?.installState, 'downloaded')
  assert.deepEqual(calls, [{ webVersion: 2, allowMetered: true },
    { nativeVersion: 8, allowMetered: false }, { nativeVersion: 8, allowMetered: true }])
  assert.equal(await updates.openInstall(release, true), 'started')
  assert.deepEqual(calls[3], { nativeVersion: 8, trainingActive: true, allowTraining: true, blocked: false })
})

test('支持直装的桥按明确版本安装并报告系统确认和取消', async () => {
  let installStatus!: (status: UpdateStatus) => void
  const initial: UpdateStatus = { ...current, nativeInstallSupported: true, availableNativeVersion: 8, availableNativeLabel: '1.3' }
  const calls: unknown[] = []
  const updates = createAppUpdates(bridge({
    ready: async () => initial,
    openInstall: async (options) => { calls.push(options); return { ...initial, installState: 'permission', installRequest: 'accepted' } },
    cancelInstall: async (options) => { calls.push(options) },
    addListener: async (event, listener) => {
      assert.equal(event, 'installStatus')
      installStatus = listener
      return { remove: async () => undefined }
    },
  }))
  await updates.ready(false)
  await updates.onInstallStatus()
  const release = nativeUpdateOffer(initial)!
  assert.equal(await updates.openInstall({ ...release, key: '9' }), 'changed')
  assert.equal(await updates.openInstall(release), 'started')
  assert.equal(updates.status.value?.installState, 'permission')
  assert.equal(Object.hasOwn(updates.status.value!, 'installRequest'), false)
  assert.deepEqual(calls, [{ nativeVersion: 8, trainingActive: false, blocked: false }])
  assert.equal(await updates.openInstall(release), 'installing')
  assert.equal(calls.length, 1)
  installStatus({ ...initial, installState: 'downloading', installProgress: 72 })
  assert.equal(updates.status.value?.installProgress, 72)
  await updates.cancelInstall(release)
  assert.deepEqual(calls[1], { nativeVersion: 8 })
  installStatus({ ...initial, installState: 'confirming' })
  assert.equal(updates.status.value?.nativeVersion, 7)
  installStatus({ ...initial, installState: 'canceled' })
  assert.equal(nativeUpdateOffer(updates.status.value)?.version, 8)
  installStatus({ ...initial, nativeVersion: 8, nativeLabel: '1.3' })
  assert.equal(nativeUpdateOffer(updates.status.value), undefined)
})

test('候选变化、已装版本和原生繁忙均不会当作直装已启动', async () => {
  const installed = { ...current, nativeInstallSupported: true }
  const offered = { ...installed, availableNativeVersion: 8, availableNativeLabel: '1.3' }
  const release = nativeUpdateOffer(offered)!
  type Response = Awaited<ReturnType<FitnessUpdatesBridge['openInstall']>>
  const cases: [Response, string][] = [
    [installed, 'changed'],
    [{ ...offered, availableNativeVersion: 9, installRequest: 'changed' }, 'changed'],
    [{ ...offered, installRequest: 'busy' }, 'installing'],
    [{ ...offered, installRequest: 'installed' }, 'changed'],
    [{ ...installed, nativeVersion: 8, nativeLabel: '1.3', installRequest: 'installed' }, 'installed'],
    [{ ...offered, installState: 'downloading' }, 'started'],
    [offered, 'unavailable'],
  ]
  for (const [response, expected] of cases) {
    const updates = createAppUpdates(bridge({ ready: async () => offered, openInstall: async () => response }))
    await updates.ready(false)
    assert.equal(await updates.openInstall(release), expected)
  }
})

test('安装桥迟到的启动响应服从更新后的系统实装版本', async () => {
  const offered: UpdateStatus = { ...current, nativeInstallSupported: true, availableNativeVersion: 8 }
  let send!: (status: UpdateStatus & { installRequest: 'accepted' }) => void
  let installStatus!: (status: UpdateStatus) => void
  const updates = createAppUpdates(bridge({
    ready: async () => offered,
    openInstall: () => new Promise((resolve) => { send = resolve }),
    addListener: async (_event, listener) => {
      installStatus = listener
      return { remove: async () => undefined }
    },
  }))
  await updates.ready(false)
  await updates.onInstallStatus()
  const result = updates.openInstall(nativeUpdateOffer(offered))
  installStatus({ ...offered, nativeVersion: 8, nativeLabel: '1.3' })
  send({ ...offered, installState: 'permission', installRequest: 'accepted' })
  assert.equal(await result, 'installed')
  assert.equal(updates.status.value?.nativeVersion, 8)
  assert.equal(updates.status.value?.installState, undefined)
})

test('状态刷新读到实装版本后，旧的安装响应不会恢复过期候选', async () => {
  const offered: UpdateStatus = { ...current, nativeInstallSupported: true, availableNativeVersion: 8 }
  let send!: (status: UpdateStatus) => void
  const updates = createAppUpdates(bridge({
    ready: async () => offered,
    status: async () => ({ ...offered, nativeVersion: 8, nativeLabel: '1.3' }),
    openInstall: () => new Promise((resolve) => { send = resolve }),
  }))
  await updates.ready(false)
  const result = updates.openInstall(nativeUpdateOffer(offered))
  await updates.refresh()
  send({ ...offered, installState: 'downloading' })
  assert.equal(await result, 'installed')
  assert.equal(updates.status.value?.nativeVersion, 8)
  assert.equal(nativeUpdateOffer(updates.status.value), undefined)
})

test('迟到的检查结果不会回退更新安装进度', async () => {
  let completeCheck!: (status: UpdateStatus) => void
  let installStatus!: (status: UpdateStatus) => void
  const initial: UpdateStatus = { ...staged, nativeInstallSupported: true, availableNativeVersion: 8 }
  const updates = createAppUpdates(bridge({
    ready: async () => initial,
    check: () => new Promise((resolve) => { completeCheck = resolve }),
    addListener: async (_event, listener) => {
      installStatus = listener
      return { remove: async () => undefined }
    },
  }))
  await updates.ready(false)
  await updates.onInstallStatus()
  const checking = updates.check()
  installStatus({ ...initial, installState: 'downloading', installProgress: 40 })
  completeCheck({ ...initial, installState: 'permission', stagedWebVersion: 3 })
  await checking
  assert.equal(updates.status.value?.installProgress, 40)
  assert.equal(updates.status.value?.installState, 'downloading')
  assert.equal(updates.status.value?.stagedWebVersion, 3)
})

function restartFixture(t: TestContext, version: Readonly<Ref<number | undefined>>,
  apply: (version: number, stillReady: () => boolean) => Promise<ApplyResult>, afterPaint = async () => {}) {
  const scope = effectScope()
  t.after(() => scope.stop())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const foreground = ref(false)
  const block = ref<PageRestartBlock>()
  const restart = scope.run(() => usePageRestart({ version, foreground, block, apply, afterPaint }))!
  const advance = async (millis = pageRestartNoticeMs) => {
    await Promise.resolve()
    t.mock.timers.tick(millis)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  return { restart, foreground, block, advance }
}

test('启动时已校验的版本在当前界面展示提示，绘制后等待完整时长并自动重开一次', async (t) => {
  const applications: unknown[] = []
  const downloaded = { ...staged, webDownloadSupported: true, state: 'offline' as const, availableWebVersion: 3 }
  const updates = createAppUpdates(bridge({
    ready: async () => downloaded,
    status: async () => ({ ...downloaded }),
    apply: async (options) => {
      applications.push(options)
      return { ...downloaded, restarting: true }
    },
  }))
  let finishPaint!: () => void
  const painted = new Promise<void>((resolve) => { finishPaint = resolve })
  const { restart, foreground, advance } = restartFixture(t, computed(() => stagedWebVersion(updates.status.value)),
    (version, canApply) => updates.apply(false, async () => undefined, true, { version, canApply }), () => painted)

  await updates.ready(true)
  await advance()
  assert.equal(restart.showing.value, false)
  foreground.value = true
  assert.equal(restart.showing.value, true)
  await advance(10 * pageRestartNoticeMs)
  assert.deepEqual(applications, [])

  finishPaint()
  await advance(pageRestartNoticeMs - 1)
  assert.deepEqual(applications, [])
  await updates.refresh()
  await advance(1)
  assert.deepEqual(applications, [{ webVersion: 2, trainingActive: true, allowTraining: true, blocked: false, automatic: false }])

  foreground.value = false
  foreground.value = true
  await advance()
  assert.equal(applications.length, 1)
})

test('已就绪通知服从真正未保存的输入和正在完成的操作，结束后在当前界面继续', async (t) => {
  const version = ref<number>()
  const applications: number[] = []
  const { restart, foreground, block, advance } = restartFixture(t, version, async (expected) => {
    applications.push(expected)
    return 'restarting'
  })
  foreground.value = true
  block.value = 'typing'
  version.value = 2
  await advance()
  assert.equal(restart.waitReason.value, 'typing')
  block.value = 'draft'
  await advance()
  assert.equal(restart.waitReason.value, 'draft')
  block.value = 'busy'
  await advance()
  assert.equal(restart.waitReason.value, 'busy')
  assert.deepEqual(applications, [])
  block.value = undefined
  assert.equal(restart.showing.value, true)
  await advance()
  assert.deepEqual(applications, [2])
})

test('退到后台取消当前提示和在途准备，再回前台时重新展示完整提示', async (t) => {
  let finishProtection!: () => void
  const protection = new Promise<void>((resolve) => { finishProtection = resolve })
  const applications: number[] = []
  const updates = createAppUpdates(bridge({
    ready: async () => staged,
    apply: async ({ webVersion }) => {
      applications.push(webVersion)
      return { ...staged, restarting: true }
    },
  }))
  const { restart, foreground, advance } = restartFixture(t, computed(() => stagedWebVersion(updates.status.value)),
    (version, canApply) => updates.apply(false, () => protection.then(() => undefined), false, { version, canApply }))
  await updates.ready(false)

  foreground.value = true
  await advance(pageRestartNoticeMs - 1)
  foreground.value = false
  await advance()
  assert.equal(restart.showing.value, false)
  assert.deepEqual(applications, [])

  foreground.value = true
  await advance()
  assert.equal(updates.switching.value, true)
  foreground.value = false
  foreground.value = true
  finishProtection()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(applications, [])
  await advance(pageRestartNoticeMs - 1)
  assert.deepEqual(applications, [])
  await advance(1)
  assert.deepEqual(applications, [2])
})

test('当前提示对应最新校验版本，拒绝的版本不会被相同状态和前台事件反复应用', async (t) => {
  const applications: number[] = []
  const version = ref<number>(2)
  const { restart, foreground, advance } = restartFixture(t, version, async (expected) => {
    applications.push(expected)
    if (applications.length === 1) throw new Error('应用启动失败')
    return 'restarting'
  })
  foreground.value = true
  await advance(pageRestartNoticeMs - 1)
  version.value = 3
  await advance(1)
  assert.deepEqual(applications, [])
  await advance(pageRestartNoticeMs - 1)
  assert.deepEqual(applications, [3])
  assert.equal(restart.waitReason.value, 'error')

  foreground.value = false
  foreground.value = true
  await advance(10 * pageRestartNoticeMs)
  assert.equal(restart.failed.value, true)
  assert.deepEqual(applications, [3])
  restart.retry()
  assert.equal(restart.showing.value, true)
  await advance()
  assert.deepEqual(applications, [3, 3])
})
