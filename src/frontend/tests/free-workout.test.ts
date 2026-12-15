import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { openDB } from 'idb'
import { createClient, newId } from '../src/core/client'
import type { CloudRecord, Mutation, Session } from '../src/core/types'
import type { Workout } from '../src/features/records/types'
import { completeSet, currentTraining, isLegacyEmptyFreeWorkout, startSet, suggestedSet } from '../src/features/training/workout'
import { AccountStore } from '../src/storage/account-store'

const session: Session = { userId: 'one', token: 'local-one', phone: '+8619800000001' }
const second: Session = { userId: 'two', token: 'local-two', phone: '+8619800000002' }
const shell: Workout = {
  title: '自由训练', status: 'inProgress', date: '2026-12-01', lastActionDate: '2026-12-02',
  startedAt: '2026-12-01T18:23:45.000Z', exercises: [],
}
const exercise = { id: 'squat', name: '深蹲', targetSets: 3, restSeconds: 90, actualSets: [] }
const configured = { ...shell, exercises: [exercise] }
const activeSet = { exerciseId: exercise.id, startedAt: shell.startedAt!, weightKg: 15, reps: 8 }
const resting: Workout = {
  ...shell,
  exercises: [{ ...exercise, actualSets: [{ date: shell.date, weightKg: 15, reps: 8 }] }],
  rest: { exerciseId: exercise.id, startedAt: shell.startedAt!, targetSeconds: 90 },
}

function record(id: string, data: object, version = 1): CloudRecord {
  return { id, data, version, kind: 'workout', deleted: false }
}

function edit(id: string, data: object, baseVersion = 0): Mutation {
  return { id, data, baseVersion, operationId: newId(), kind: 'workout', deleted: false }
}

test('自由及加练动作首组预填配置值，下一组沿用实练，旧记录沿用默认值', () => {
  const added = { ...exercise, name: '杠铃深蹲', catalogId: '0122', targetWeightKg: 32.5, targetReps: 7, restSeconds: 45 }
  const now = new Date(shell.startedAt!)
  assert.deepEqual(suggestedSet(exercise), { weightKg: 0, reps: 10 })
  const started = startSet({ ...shell, exercises: [added] }, added, now)
  assert.deepEqual(started.activeSet, {
    exerciseId: added.id, startedAt: new Date(now.getTime() + 3_000).toISOString(), weightKg: 32.5, reps: 7, intervalStartedAt: null,
  })
  const recorded = completeSet(started, 30, 8, new Date(now.getTime() + 20_000))
  assert.equal(recorded.exercises[0].catalogId, '0122')
  assert.equal(recorded.rest?.targetSeconds, 45)
  assert.deepEqual(suggestedSet(recorded.exercises[0]), { weightKg: 30, reps: 8 })
})

test('仅识别旧自由训练入口保存的空结构，保留动作配置、组次、计时及未知字段', () => {
  assert.equal(isLegacyEmptyFreeWorkout(shell), true)
  for (const data of [
    configured,
    resting,
    { ...shell, activeSet },
    { ...shell, rest: resting.rest },
    { ...shell, planId: 'plan', planCursor: 0 },
    { ...shell, status: 'complete' },
    { ...shell, pausedUntil: '2026-12-03' },
    { ...shell, title: '自定义训练' },
    { ...shell, exerciseDraft: { name: '深蹲' } },
    { ...shell, startedAt: 'unknown' },
  ]) assert.equal(isLegacyEmptyFreeWorkout(data), false)
})

test('离线打开按账号过滤旧空记录，空修改无法覆盖实练或进入同步队列', async (t) => {
  const name = newId()
  const store = new AccountStore(name)
  const client = createClient({ store, online: () => false, background: false })
  t.after(() => client.dispose())
  await store.setSession(undefined, session)
  await store.merge(session, [record('old-cloud', shell), record('recovered-timer', resting)])
  const raw = await openDB(name)
  t.after(() => raw.close())
  await raw.put('records', { userId: session.userId, kind: 'workout', id: 'offline-empty', draft: edit('offline-empty', shell) })
  await raw.put('records', { userId: session.userId, kind: 'workout', id: 'frozen-empty', outgoing: edit('frozen-empty', shell) })
  await raw.put('records', {
    userId: session.userId, kind: 'workout', id: 'recovered-timer', remote: record('recovered-timer', resting),
    draft: edit('recovered-timer', shell), conflicted: true,
  })
  await store.save(session, [{ kind: 'workout', id: 'offline-config', data: configured }])
  await client.initialize()

  assert.equal(client.get('workout', 'old-cloud'), undefined)
  assert.equal(client.get('workout', 'offline-empty'), undefined)
  assert.equal(client.get('workout', 'frozen-empty'), undefined)
  assert.deepEqual(client.get('workout', 'recovered-timer')?.data, resting)
  assert.equal(client.state.conflicts.length, 0)
  assert.equal(client.state.pending, 1)
  assert.equal(currentTraining(client.list<Workout>('workout'), Date.parse(shell.startedAt!) + 30_000)?.id, 'recovered-timer')
  assert.deepEqual((await store.claim(session)).mutations.map(({ id }) => id), ['offline-config'])
  assert.deepEqual((await raw.get('records', [session.userId, 'workout', 'old-cloud'])).remote, record('old-cloud', shell))

  await store.setSession(session, second)
  await store.save(second, [{ kind: 'workout', id: 'old-cloud', data: configured }])
  const reopened = createClient({ store: new AccountStore(name), online: () => false, background: false })
  t.after(() => reopened.dispose())
  await reopened.initialize()
  assert.deepEqual(reopened.list<Workout>('workout').map(({ id, data }) => [id, data]), [['old-cloud', configured]])
})

test('冻结的旧空修改之后若已有真实草稿，只上传真实草稿并尊重服务器实练版本', async (t) => {
  const name = newId()
  const store = new AccountStore(name)
  t.after(() => store.close())
  await store.setSession(undefined, session)
  const raw = await openDB(name)
  t.after(() => raw.close())
  const servers = [undefined, record('already-empty', shell, 2), record('server-has-content', resting, 3)]
  const ids = ['never-sent', 'already-empty', 'server-has-content']
  for (const [index, id] of ids.entries()) {
    await raw.put('records', {
      userId: session.userId, kind: 'workout', id, remote: servers[index],
      outgoing: edit(id, shell), draft: edit(id, configured),
    })
  }
  assert.equal((await store.view(session)).pending, 3)
  const outgoing = new Map((await store.claim(session)).mutations.map((row) => [row.id, row]))
  assert.equal(outgoing.size, 3)
  assert.equal(outgoing.get('never-sent')?.baseVersion, 0)
  assert.equal(outgoing.get('already-empty')?.baseVersion, 2)
  assert.equal(outgoing.get('server-has-content')?.baseVersion, 0)
  for (const item of outgoing.values()) assert.deepEqual(item.data, configured)
  await store.acknowledge(session, ids.map((id, index) => ({
    operationId: outgoing.get(id)!.operationId,
    status: index === 2 ? 'conflict' : 'applied',
    record: index === 2 ? servers[index]! : record(id, configured, outgoing.get(id)!.baseVersion + 1),
  })))
  const conflict = (await store.view(session)).conflicts[0]
  assert.equal(conflict.id, 'server-has-content')
  assert.deepEqual(conflict.local.data, configured)
  assert.deepEqual(conflict.remote.data, resting)
})
