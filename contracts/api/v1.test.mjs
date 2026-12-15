import assert from 'node:assert/strict'
import { randomBytes, randomInt, randomUUID } from 'node:crypto'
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

  async function request(path, { body, token, headers, status = 200 } = {}) {
    const response = await fetch(endpoint(path), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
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

  await t.test('显式注册、登录和短信重试', async () => {
    const phone = `+86197${testSuffix}`

    async function credentials(phone, intent) {
      const challenge = await request('/auth/sms', { body: { phone, intent } })
      assert.deepEqual(Object.keys(challenge).sort(), ['devCode', 'expiresIn', 'requestId'])
      assert.match(challenge.devCode, /^\d{6}$/)
      return { phone, intent, requestId: challenge.requestId, code: challenge.devCode }
    }

    const unknown = await credentials(phone, 'login')
    assert.equal((await request('/auth/verify', { body: unknown, status: 409 })).code, 'ACCOUNT_NOT_REGISTERED')
    const registration = await credentials(phone, 'register')
    const wrongIntent = { ...registration, intent: 'login' }
    assert.equal((await request('/auth/verify', { body: wrongIntent, status: 400 })).code, 'INVALID_SMS_CODE')
    const proof = { ...registration, retryKey: randomBytes(32).toString('hex') }
    const session = await request('/auth/verify', { body: proof })
    assert.deepEqual(await request('/auth/verify', { body: proof }), session)
    assert.equal(session.phone, phone)
    assert.notEqual(session.userId, owner.userId)
    assert.deepEqual(await request('/wallet', { token: session.token }), { giftCny: 10, paidCny: 0, autoPaidMeals: false })

    await request('/auth/logout', { token: session.token, body: {} })
    assert.equal((await request('/auth/verify', { body: proof, status: 400 })).code, 'INVALID_SMS_CODE')
    const returning = await request('/auth/verify', { body: await credentials(phone, 'login') })
    assert.equal(returning.userId, session.userId)
    assert.notEqual(returning.token, session.token)
    const existing = await credentials(owner.phone, 'register')
    assert.equal((await request('/auth/verify', { body: existing, status: 409 })).code, 'ACCOUNT_ALREADY_REGISTERED')
  })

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

  await t.test('循环训练计划保存一次模板并可按原间隔分享三轮', async () => {
    const loop = { ...plan, repeatCount: 3, cursor: 4, cycleStartCursor: 2, retainedDay: plan.days[0] }
    await sync(owner, mutation('plan', 'repeated-plan', loop))
    const record = (await read(owner)).records.find(({ id }) => id === 'repeated-plan')
    assert.deepEqual(record.data, loop)
    const { code } = await request('/shares', { token: owner.token, body: { planId: 'repeated-plan' } })
    const preview = await request(`/shares/${code}`, { token: guest.token })
    assert.deepEqual(preview, { template: { ...template, repeatCount: 3 } })
    await sync(owner, mutation('plan', 'repeated-plan', { ...loop, repeatCount: 13 }, record.version))
    await request('/shares', { token: owner.token, body: { planId: 'repeated-plan' }, status: 422 })
  })

  await t.test('分享跟练的分段、原名和未知目标，接收者用新计划标识保存', async () => {
    const course = { sections: [
      { id: 'intro', title: '开场', steps: [{ id: 'start-rest', kind: 'rest', seconds: 15 }] },
      { id: 'main', title: '主体', steps: [
        { id: 'one', kind: 'reps', name: '外部原名·左侧摸踝', side: 'left', reps: 12, weightKg: null },
        { id: 'two', kind: 'duration', name: '平板支撑', catalogId: 'plank', seconds: 45, weightKg: 0 },
        { id: 'three', kind: 'open', name: '外部原名·走动恢复' },
        { id: 'end-rest', kind: 'rest', seconds: 20 },
      ] },
    ] }
    const courseDay = { title: '全身跟练', type: 'train', exercises: [], course }
    const courseTemplate = { name: '混合训练计划', days: [...template.days, courseDay], repeatCount: 2 }
    const coursePlan = {
      ...courseTemplate, startDate: date, scheduledDate: date, cursor: 0, active: true,
      days: [...template.days, { ...courseDay, course: { sections: course.sections.map((section) => ({
        ...section, privateNote: '个人分段注记', steps: section.steps.map((step) => ({ ...step, privateNote: '个人备注' })),
      })) } }],
    }
    const originalId = 'course-plan-owner'
    const copyId = 'course-plan-copy'
    const original = (await sync(owner, mutation('plan', originalId, coursePlan))).results[0]
    assert.equal(original.status, 'applied')
    assert.deepEqual(original.record.data, coursePlan)
    const { code } = await request('/shares', { token: owner.token, body: { planId: originalId } })
    const path = `/shares/${code.toLowerCase()}`
    await request(path, { status: 401 })
    const legacy = await request(path, { token: guest.token, status: 409 })
    assert.equal(legacy.code, 'COURSE_CLIENT_REQUIRED')
    assert.match(legacy.message, /更新/)
    const options = { token: guest.token, headers: { 'X-Fitness-Plan-Features': 'course-v1' } }
    const preview = await request(path, options)
    assert.deepEqual(preview, { template: courseTemplate })

    const copyDate = '2026-11-29'
    const copy = { ...preview.template, startDate: copyDate, scheduledDate: copyDate, cursor: 0, active: true }
    const saved = (await sync(guest, mutation('plan', copyId, copy))).results[0]
    assert.equal(saved.status, 'applied')
    assert.equal(saved.record.id, copyId)
    assert.deepEqual((await read(guest)).records.find(({ id }) => id === copyId).data, copy)
    assert.deepEqual((await read(owner)).records.find(({ id }) => id === originalId).data, coursePlan)
    assert.ok(!(await read(guest)).records.some(({ id }) => id === originalId))
    assert.ok(!(await read(owner)).records.some(({ id }) => id === copyId))

    const invalidDay = { ...courseDay, exercises: [exercise] }
    await sync(owner, mutation('plan', originalId, { ...courseTemplate, days: [invalidDay] }, original.record.version))
    const cannotShare = await request('/shares', { token: owner.token, body: { planId: originalId }, status: 422 })
    assert.equal(cannotShare.code, 'INVALID_PLAN_TEMPLATE')
    assert.deepEqual(await request(path, options), preview)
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
    const beforeIntake = await wallet()
    const unpreparedPlan = { taskId: randomUUID(), kind: 'plan', tier: 'basic', input: coachInput }
    const directChat = { taskId: randomUUID(), kind: 'chat', tier: 'basic', input: { message: '给我制定一周增肌训练计划' } }
    assert.equal((await runAi(owner, unpreparedPlan, 422)).code, 'TRAINING_ABILITY_REQUIRED')
    assert.equal((await runAi(owner, directChat, 422)).code, 'TRAINING_ABILITY_REQUIRED')
    const lookup = { ...unpreparedPlan, lookupOnly: true, input: { ...coachInput, strength: '杠铃卧推 42.5 公斤' } }
    assert.equal((await runAi(owner, lookup, 404)).code, 'AI_TASK_NOT_FOUND')
    const topicQuestion = await runAi(owner, {
      ...directChat, taskId: randomUUID(), input: { message: '帮我做个计划' },
    })
    assert.equal(topicQuestion.costCny, 0)
    assert.deepEqual(topicQuestion.output.options, ['制定训练计划', '制定营养目标'])
    assert.deepEqual(await wallet(), beforeIntake)
    const requestPlan = {
      ...unpreparedPlan,
      taskId: randomUUID(),
      input: { ...coachInput, trainingAbility: { level: 'beginner' } },
    }
    const planResult = await runAi(owner, requestPlan)
    assertCoachDraft(planResult.output)
    assert.deepEqual(await runAi(owner, { ...requestPlan, lookupOnly: true }), planResult)
    const nutrition = await runAi(owner, { ...requestPlan, taskId: randomUUID(), kind: 'nutrition', input: { goal: '增肌', mealHabits: '三餐' } })
    assertRanges(nutrition.output.ranges)
    assert.ok(nutrition.output.explanation)
    assert.deepEqual((await read(owner)).records.find(({ id }) => id === 'plan').data, plan)

    const priorToPremium = await wallet()
    const quota = await runAi(owner, { ...requestPlan, taskId: randomUUID(), tier: 'premium' }, 402)
    assert.equal(quota.code, 'INSUFFICIENT_FUNDS')
    assert.deepEqual(await wallet(), priorToPremium)
  })

  await t.test('分享课表可在教练中调整循环，独立草案可重试并保留课程', async () => {
    const sharedTemplate = {
      ...template, repeatCount: 6, days: [...template.days, {
        title: '热身跟练', type: 'train', exercises: [], course: { sections: [{
          id: 'intro', title: '开场', steps: [
            { id: 'open', name: '原地慢走', kind: 'open' },
            { id: 'hold', name: '左侧提踵保持', kind: 'duration', side: 'left', seconds: 30, weightKg: null },
            { id: 'rest', kind: 'rest', seconds: 20 },
          ],
        }] },
      }],
    }
    const original = { ...sharedTemplate, startDate: date, scheduledDate: date, cursor: 0, active: true }
    await sync(owner, mutation('plan', 'revision-source', original))
    const { code } = await request('/shares', { token: owner.token, body: { planId: 'revision-source' } })
    const { template: sourceTemplate } = await request(`/shares/${code}`, {
      token: guest.token, headers: { 'X-Fitness-Plan-Features': 'course-v1' },
    })
    const ai = { taskId: randomUUID(), kind: 'plan', tier: 'basic', input: { sourceTemplate, feedback: '循环改成 3 轮' } }
    const first = await runAi(guest, ai)
    assert.deepEqual(first.output.plan, { ...sharedTemplate, repeatCount: 3 })
    assert.ok(first.costCny > 0)
    assert.deepEqual(await runAi(guest, { ...ai, lookupOnly: true }), first)
    assert.deepEqual(await runAi(guest, ai), first)
    const repeatedInput = { ...ai, input: { ...ai.input, feedback: '循环改成 4 轮' } }
    assert.equal((await runAi(guest, repeatedInput, 409)).code, 'AI_TASK_MISMATCH')
    assert.deepEqual((await read(owner)).records.find(({ id }) => id === 'revision-source').data, original)
    assert.ok(!(await read(guest)).records.some(({ id }) => id === 'revision-source'))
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

  await t.test('跑步只上传摘要，按账号隔离，旧客户端不会收到新类型', async () => {
    const summary = {
      date: '2026-12-12', startedAt: 1797033600000, endedAt: 1797034030000, durationMs: 410000,
      distanceM: 1125, gaps: 1, splits: [{ meters: 1000, durationMs: 360000 }, { meters: 125, durationMs: 50000 }],
    }
    const run = randomUUID()
    await request('/sync', { token: owner.token, status: 422, body: {
      mutations: [mutation('run', run, { ...summary, points: [[0, 0]] })],
    } })
    await sync(owner, mutation('run', run, summary))
    const runs = async (user) => {
      const data = await request('/records?includeRuns=true', { token: user.token })
      assert.equal(data.runSync, true)
      return data.records.filter(row => row.kind === 'run' && !row.deleted)
    }
    assert.deepEqual((await runs(owner)).map(row => row.data), [summary])
    assert.deepEqual(await runs(guest), [])
    assert.ok(!(await read(owner)).records.some(row => row.kind === 'run'))
    await sync(owner, mutation('run', run, null, 1))
    assert.deepEqual(await runs(owner), [])
  })

  await t.test('隔离环境的充值渠道返回明确状态', async () => {
    assert.deepEqual(await request('/wallet/products', { token: owner.token }), { products: [] })
    const apple = await request('/wallet/purchases', { token: owner.token, body: { platform: 'ios', signedTransaction: 'local-example' }, status: 503 })
    assert.equal(apple.code, 'PURCHASE_NOT_CONFIGURED')
    const wechat = await request('/wallet/wechat/orders', { token: owner.token, body: { productId: 'local-example', requestId: randomUUID() }, status: 503 })
    assert.equal(wechat.code, 'PURCHASE_NOT_CONFIGURED')
  })
})
