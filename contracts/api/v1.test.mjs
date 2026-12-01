import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import test from 'node:test'

const exercise = {
  id: 'bench', name: '杠铃卧推', sets: 3, repsMin: 8, repsMax: 10,
  weightKg: 42.5, restSeconds: 120, progression: '各组均达到次数上限后再增加重量',
}
const template = {
  name: '增肌三日安排',
  days: [
    { title: '胸部训练', type: 'train', exercises: [exercise] },
    { title: '休息', type: 'rest', exercises: [] },
    { title: '背部训练', type: 'train', exercises: [{ ...exercise, id: 'row', name: '哑铃划船' }] },
  ],
}

function testEndpoint() {
  assert.ok(process.env.FITNESS_CONTRACT_URL, '请设置隔离实例的 FITNESS_CONTRACT_URL')
  const url = new URL(process.env.FITNESS_CONTRACT_URL)
  assert.ok(['127.0.0.1', '[::1]'].includes(url.hostname), '只允许环回 IP 地址')
  assert.equal(url.protocol, 'http:')
  assert.equal(url.pathname, '/')
  assert.ok(!(url.username || url.password || url.search || url.hash))
  return (path) => new URL(`/api/v1${path}`, url)
}

function mutation(kind, id, data, baseVersion = 0) {
  return { operationId: randomUUID(), kind, id, data, baseVersion, deleted: data === null }
}

function assertRanges(ranges) {
  for (const name of ['kcal', 'protein', 'carbs', 'fat']) {
    const interval = ranges[name]
    assert.ok(Array.isArray(interval) && interval.length === 2 && interval.every(Number.isFinite), name)
    assert.ok(interval[0] >= 0 && interval[0] <= interval[1], name)
  }
}

function assertCoachDraft(output) {
  assert.ok(output.plan.name && output.plan.days.some(({ type }) => type === 'train'))
  assert.equal(typeof output.rationale, 'string')
  assert.ok(output.evidence.length > 0 && output.evidence.every((item) => typeof item === 'string'))
}

test('v1 账号、同步、分享和 AI 计费', { timeout: 60_000 }, async (t) => {
  const endpoint = testEndpoint()

  async function request(path, { body, token, status = 200 } = {}) {
    const response = await fetch(endpoint(path), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    assert.equal(response.status, status, `${path} HTTP 状态`)
    assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i)
    const result = await response.json()
    if (status >= 400) {
      assert.ok(typeof result.code === 'string' && result.code.length > 0)
      assert.ok(typeof result.message === 'string' && result.message.length > 0)
    }
    return result
  }

  async function login(phone) {
    const challenge = await request('/auth/sms', { body: { phone } })
    assert.ok(challenge.requestId && challenge.expiresIn > 0)
    assert.match(challenge.devCode, /^\d{6}$/)
    const credentials = { phone, requestId: challenge.requestId, code: challenge.devCode }
    const session = await request('/auth/verify', { body: credentials })
    assert.equal(session.phone, phone)
    assert.ok(session.token && session.userId)
    return session
  }

  const health = await request('/health')
  assert.equal(health.status, 'ok')
  assert.equal(health.testMode, true, '仅可访问隔离测试实例')
  assert.equal(health.coachMode, 'fixed')
  assert.equal((await request('/records', { status: 401 })).code, 'UNAUTHORIZED')

  const testSuffix = String(randomInt(100_000_000)).padStart(8, '0')
  const owner = await login(`+86198${testSuffix}`)
  const guest = await login(`+86199${testSuffix}`)
  assert.notEqual(owner.userId, guest.userId)
  const read = (session) => request('/records', { token: session.token })
  const sync = (session, ...mutations) => request('/sync', { token: session.token, body: { mutations } })
  const runAi = (session, body, status) => request('/ai/tasks', { token: session.token, body, status })
  const date = '2026-11-23'
  const plan = {
    ...template,
    days: template.days.map((day) => ({
      ...day,
      privateNote: '不随计划分享的说明',
      exercises: day.exercises.map((item) => ({ ...item, privateNote: '用户注记' })),
    })),
    startDate: date, scheduledDate: date, cursor: 0, active: true,
  }
  const meal = {
    date, mealType: '午餐', revision: 1, status: 'pending',
    rows: [{ food: '饮品', amount: '半瓶', note: '500 毫升装，无糖，喝了半瓶' }],
  }
  const workout = {
    date, planId: 'plan', planCursor: 0, scheduledDate: date, status: 'complete', title: '胸部训练',
    exercises: [{
      id: exercise.id, name: exercise.name, planned: exercise,
      actualSets: [
        { date, weightKg: 42.5, reps: 10, completedAt: `${date}T19:15:00+08:00` },
        { date, weightKg: 42.5, reps: 9, startedAt: `${date}T19:17:40+08:00`, actualRestSeconds: 160 },
        { date, weightKg: 42.5, reps: 8, actualRestSeconds: 120 },
      ],
    }],
  }

  await t.test('五种记录的重试、冲突、删除及换机恢复', async () => {
    const changes = [
      mutation('profile', 'main', { nickname: '隔离测试资料', heightCm: 175, goal: '增肌', aiConsent: true }),
      mutation('measurement', 'weight', { date, weightKg: 70 }),
      mutation('plan', 'plan', plan), mutation('workout', 'workout', workout), mutation('meal', 'meal', meal),
    ]
    const first = await sync(owner, ...changes)
    for (const change of changes) {
      const { kind, id, data, operationId } = change
      assert.deepEqual(first.results.find((result) => result.operationId === operationId), {
        operationId, status: 'applied', record: { kind, id, data, deleted: false, version: 1 },
      })
    }
    assert.deepEqual(await sync(owner, ...changes), first)

    const outdated = mutation('workout', 'workout', { ...workout, title: '过期写入' })
    assert.deepEqual((await sync(owner, outdated)).results[0], {
      operationId: outdated.operationId, status: 'conflict',
      record: first.results.find(({ record }) => record.kind === 'workout').record,
    })
    const removal = mutation('measurement', 'weight', null, 1)
    const tombstone = (await sync(owner, removal)).results[0].record
    assert.deepEqual(tombstone, { kind: 'measurement', id: 'weight', data: null, deleted: true, version: 2 })
    assert.deepEqual(await sync(owner, ...changes), first)
    assert.deepEqual((await read(guest)).records, [])

    const replacement = await login(owner.phone)
    assert.equal(replacement.userId, owner.userId)
    const restored = (await read(replacement)).records
    assert.equal(restored.length, changes.length)
    assert.deepEqual(restored.find(({ kind }) => kind === 'workout').data, workout)
    assert.deepEqual(restored.find(({ kind }) => kind === 'meal').data, meal)
    assert.deepEqual(restored.find(({ kind }) => kind === 'measurement'), tombstone)
    assert.equal((await request('/auth/logout', { token: replacement.token, body: {} })).ok, true)
    await request('/records', { token: replacement.token, status: 401 })
  })

  await t.test('分享只公开训练模板，接收者独立保存副本', async () => {
    await request('/shares', { token: guest.token, body: { planId: 'plan' }, status: 404 })
    const shared = await request('/shares', { token: owner.token, body: { planId: 'plan' } })
    assert.ok(shared.code)
    const preview = await request(`/shares/${encodeURIComponent(shared.code)}`, { token: guest.token })
    assert.deepEqual(preview, { template })
    const copy = { ...preview.template, name: '接收者副本', startDate: date, scheduledDate: date, cursor: 0, active: true }
    await sync(guest, mutation('plan', 'plan', copy))
    assert.deepEqual((await read(guest)).records.map(({ data }) => data), [copy])
    assert.deepEqual((await read(owner)).records.find(({ kind }) => kind === 'plan').data, plan)
  })

  await t.test('整餐估算重试只扣一笔，额度与草案归对应账号', async () => {
    const wallet = () => request('/wallet', { token: owner.token })
    const before = await wallet()
    assert.deepEqual(before, { giftCny: 10, paidCny: 0, autoPaidMeals: false })
    const updated = await request('/wallet/preferences', { token: owner.token, body: { autoPaidMeals: true } })
    assert.deepEqual(updated, { ...before, autoPaidMeals: true })
    assert.deepEqual(await wallet(), updated)

    const mealTask = {
      taskId: randomUUID(), kind: 'meal', tier: 'basic',
      input: { mealId: 'meal', revision: 1, mealType: meal.mealType, rows: meal.rows },
    }
    const estimate = await runAi(owner, mealTask)
    assertRanges(estimate.output.ranges)
    assert.ok(Array.isArray(estimate.output.questions) && Array.isArray(estimate.output.assumptions))
    assert.ok(estimate.output.questions.every(({ options }) => options.includes('不清楚')))
    assert.ok(Number.isFinite(estimate.costCny) && estimate.costCny > 0)
    assert.deepEqual(await runAi(owner, mealTask), estimate)
    assert.deepEqual(await runAi(owner, { ...mealTask, taskId: randomUUID() }), estimate)
    assert.deepEqual(await wallet(), estimate.wallet)
    assert.ok(Math.abs(estimate.wallet.giftCny + estimate.costCny - updated.giftCny) < 1e-9)
    assert.equal(estimate.wallet.paidCny, 0)

    const requestReview = { taskId: randomUUID(), kind: 'review', tier: 'basic', input: { workoutId: 'workout' } }
    assert.equal((await runAi(guest, requestReview, 403)).code, 'AI_CONSENT_REQUIRED')
    await sync(guest, mutation('profile', 'main', { aiConsent: true }))
    await runAi(guest, requestReview, 404)
    assert.deepEqual(await request('/wallet', { token: guest.token }), before)
    assertCoachDraft((await runAi(owner, requestReview)).output)
    const coachInput = { goal: '增肌', equipment: '杠铃与哑铃', availability: '每周两次，每次 45 分钟' }
    const requestPlan = { taskId: randomUUID(), kind: 'plan', tier: 'basic', input: coachInput }
    assertCoachDraft((await runAi(owner, requestPlan)).output)
    const nutrition = await runAi(owner, { ...requestPlan, taskId: randomUUID(), kind: 'nutrition', input: { goal: '增肌', mealHabits: '三餐' } })
    assertRanges(nutrition.output.ranges)
    assert.ok(nutrition.output.explanation)
    assert.deepEqual((await read(owner)).records.find(({ kind }) => kind === 'plan').data, plan)

    const priorToPremium = await wallet()
    const quota = await runAi(owner, { ...requestPlan, taskId: randomUUID(), tier: 'premium' }, 402)
    assert.equal(quota.code, 'INSUFFICIENT_FUNDS')
    assert.deepEqual(await wallet(), priorToPremium)
  })

  await t.test('未知份量可保存，并按餐一次提出澄清', async () => {
    const rows = [{ food: '熟米饭', amount: '', note: '未称重' }]
    const unsynced = {
      taskId: randomUUID(), kind: 'meal', tier: 'basic',
      input: { mealId: 'meal', revision: 2, mealType: '午餐', rows },
    }
    assert.equal((await runAi(owner, unsynced, 409)).code, 'MEAL_REVISION_NOT_SYNCED')
    await sync(owner, mutation('meal', 'meal', { ...meal, revision: 2, rows }, 1))
    const { output } = await runAi(owner, unsynced)
    assertRanges(output.ranges)
    assert.ok(output.questions.length > 0)
    const answers = Object.fromEntries(output.questions.map(({ id }) => [id, '不清楚']))
    await sync(owner, mutation('meal', 'meal', { ...meal, revision: 3, rows, answers }, 2))
    const refined = await runAi(owner, { ...unsynced, taskId: randomUUID(), input: { ...unsynced.input, revision: 3, answers } })
    assertRanges(refined.output.ranges)
    assert.deepEqual(refined.output.questions, [])
  })

  await t.test('隔离环境的充值渠道返回明确状态', async () => {
    assert.deepEqual(await request('/wallet/products', { token: owner.token }), { products: [] })
    const apple = await request('/wallet/purchases', { token: owner.token, body: { platform: 'ios', signedTransaction: 'local-example' }, status: 503 })
    assert.equal(apple.code, 'PURCHASE_NOT_CONFIGURED')
    const wechat = await request('/wallet/wechat/orders', { token: owner.token, body: { productId: 'local-example', requestId: randomUUID() }, status: 503 })
    assert.equal(wechat.code, 'PURCHASE_NOT_CONFIGURED')
  })
})
