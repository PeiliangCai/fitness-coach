import assert from 'node:assert/strict'
import test from 'node:test'
import { FitnessApi } from '../src/core/api'
import type { CoursePlan, PlanTemplate } from '../src/core/types'
import { courseActionCount, courseStepTarget, parseCoursePlan } from '../src/features/plans/coursePlan'
import { parsePlanTemplate } from '../src/features/plans/template'

const course: CoursePlan = { sections: [
  { id: 'intro', title: '开场', steps: [{ id: 'r1', kind: 'rest', seconds: 12 }] },
  { id: 'main', title: '主体', steps: [
    { id: 'e1', kind: 'reps', name: '外部原名·抬臂', side: 'left', reps: 14, weightKg: null },
    { id: 'e2', kind: 'duration', name: '深蹲停留', seconds: 60, weightKg: 0 },
    { id: 'e3', kind: 'open', name: '外部原名·动态伸展' },
    { id: 'r2', kind: 'rest', seconds: 10 },
  ] },
] }
const template: PlanTemplate = {
  name: '循环训练', repeatCount: 2, days: [
    { title: '跟练训练日', type: 'train', exercises: [], course },
    { title: '休息日', type: 'rest', exercises: [] },
    { title: '传统训练', type: 'train', exercises: [{
      id: 'e1', name: '卧推', sets: 3, repsMin: 8, repsMax: 12, weightKg: 40, restSeconds: 90, progression: '',
    }] },
  ],
}

test('混合计划保留动作原名、分段顺序、前后休息和两种未知重量', () => {
  const parsed = parsePlanTemplate(JSON.parse(JSON.stringify(template)))
  assert.deepEqual(parsed, template)
  const parsedCourse = parsed?.days[0]?.course
  assert.ok(parsedCourse)
  assert.equal(courseActionCount(parsedCourse), 3)
  assert.deepEqual(parsedCourse.sections.flatMap(({ steps }) => steps.map(courseStepTarget)), [
    '12 秒', '14 次', '60 秒', '自由完成', '10 秒',
  ])
  assert.equal(parsePlanTemplate({ name: '训练日', days: [{ title: '训练', type: 'train', exercises: [] }] }), undefined)
})

test('拒绝空课程、重复标识和与步骤类型不对应的目标', () => {
  const actions = course.sections[1]!.steps
  for (const steps of [
    [{ id: 'only-rest', kind: 'rest', seconds: 10 }],
    [{ ...actions[0], id: 'r1' }],
    [{ ...actions[0], reps: 0 }],
    [{ ...actions[0], reps: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...actions[0], seconds: 10 }],
    [{ ...actions[1], seconds: 1.5 }],
    [{ ...actions[2], reps: null }],
    [{ ...actions[2], catalogId: null }],
    [{ ...actions[2], side: null }],
    [{ ...actions[2], weightKg: -1 }],
    [{ ...actions[2], name: ' ' }],
  ]) {
    assert.equal(parseCoursePlan({ sections: [course.sections[0], { id: 'main', title: '主体', steps }] }), undefined)
  }
  assert.equal(parseCoursePlan({ sections: [course.sections[1], course.sections[1]] }), undefined)
  for (const invalid of [
    { ...template.days[0], course: null },
    { ...template.days[0], type: 'rest' },
    { ...template.days[0], exercises: template.days[2]!.exercises },
  ]) assert.equal(parsePlanTemplate({ ...template, days: [invalid] }), undefined)
})

test('分享预览发送跟练能力并在网络解码后保留完整课程内容', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => {
    assert.equal(url, 'https://fitness.example/api/v1/shares/SAMPLE')
    assert.equal(new Headers(options.headers).get('X-Fitness-Plan-Features'), 'course-v1')
    return Promise.resolve(Response.json({ template }))
  })
  const api = new FitnessApi('https://fitness.example/api/v1')
  const scope = {
    session: { token: 'test-token', userId: 'test-user', phone: '+8613800000000' },
    signal: new AbortController().signal,
  }
  assert.deepEqual(await api.previewShare(scope, 'SAMPLE'), template)
  assert.equal(fetch.mock.callCount(), 1)
})
