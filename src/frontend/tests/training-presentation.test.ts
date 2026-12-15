import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import 'fake-indexeddb/auto'
import type { CoursePlan, CourseSide } from '../src/core/types'
import { waitForConnectionRetry } from '../src/features/account/connectionRetry'
import { parseExerciseCatalog } from '../src/features/plans/exerciseCatalog'
import { courseProgramSections, courseProgramStart, visibleCourseSteps } from '../src/features/training/courseProgram'
import { courseSteps } from '../src/features/training/courseWorkout'
import { exerciseReferenceKey, workoutExerciseReference } from '../src/features/training/exerciseReference'
import { getExerciseReference, saveExerciseReference } from '../src/storage/exercise-reference-store'

const catalog = parseExerciseCatalog(await readFile(new URL('../src/features/plans/exercise-catalog.tsv', import.meta.url), 'utf8'))

test('训练清单从第一步到最后一步保留分段、休息和长动作名称', () => {
  const course: CoursePlan = { sections: [
    { id: 'warm', title: '热身', steps: [{ id: 'warm1', kind: 'open', name: '热身动作' }, { id: 'warm2', kind: 'rest', seconds: 30 }] },
    { id: 'empty', title: '空段', steps: [] },
    { id: 'train', title: '训练', steps: [{ id: 'rep1', kind: 'reps', name: '练'.repeat(300), reps: 8 }] },
    { id: 'cool', title: '拉伸', steps: [{ id: 'cool1', kind: 'open', name: '放松' }, { id: 'cool2', kind: 'open', name: '恢复' }] },
  ] }
  const program = courseSteps(course)
  const sections = courseProgramSections(program)
  assert.deepEqual(sections.map(({ sectionIndex, steps }) => [sectionIndex, steps.map(({ step }) => step.id)]),
    [[0, ['warm1', 'warm2']], [2, ['rep1']], [3, ['cool1', 'cool2']]])
  assert.deepEqual(sections.flatMap(({ steps }) => steps), program)
})

test('四项窗口在中段从当前前一步开始，首尾补满并适应短课程', () => {
  assert.equal(visibleCourseSteps, 4)
  assert.deepEqual(Array.from({ length: 12 }, (_, index) => courseProgramStart(12, index)),
    [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 8, 8])
  assert.equal(courseProgramStart(4, 3), 0)
  assert.equal(courseProgramStart(3, 2), 0)
  assert.equal(courseProgramStart(1, 0), 0)
})

const courseActions: [string, CourseSide?, number?][] = [
  ['弓步左小腿动态拉伸', 'left'], ['弓步右小腿动态拉伸', 'right'], ['膝关节热身'],
  ['蹲姿动态髋部拉伸'], ['哑铃上举保持 + 原地踏步'],
  ['哑铃高脚杯深蹲', undefined, 3], ['哑铃高脚杯深蹲保持', undefined, 3],
  ['哑铃罗马尼亚硬拉', undefined, 3], ['哑铃罗马尼亚硬拉保持', undefined, 3],
  ['左侧哑铃箭步蹲', 'left'], ['左侧哑铃箭步蹲保持', 'left'], ['右侧哑铃箭步蹲', 'right'], ['右侧哑铃箭步蹲保持', 'right'],
  ['站姿哑铃提踵'], ['左侧单脚提踵', 'left'], ['右侧单脚提踵', 'right'], ['脉冲深蹲'],
  ['左侧大腿前侧拉伸', 'left'], ['右侧大腿前侧拉伸', 'right'],
  ['俯身左腿后侧拉伸', 'left'], ['俯身右腿后侧拉伸', 'right'],
  ['扶墙左侧臀部拉伸', 'left'], ['扶墙右侧臀部拉伸', 'right'],
  ['弓步左小腿后侧拉伸', 'left'], ['弓步右小腿后侧拉伸', 'right'],
]

test('七段课程的 33 个动作步骤都匹配有图示的同一动作', () => {
  assert.equal(courseActions.reduce((total, [, , repeats]) => total + (repeats ?? 1), 0), 33)
  for (const [name, side] of courseActions) {
    const exercise = workoutExerciseReference(catalog, name, undefined, side)
    assert.ok(exercise?.images?.length, name)
    assert.ok(exercise.cues, name)
    assert.equal(exercise.poseLabels?.length, exercise.images.length, name)
  }
  assert.equal(workoutExerciseReference(catalog, '哑铃箭步蹲保持', undefined, 'left')?.images?.[0],
    '/images/exercises/original/dumbbell-lunge-left-b.webp')
  assert.equal(workoutExerciseReference(catalog, '右侧哑铃箭步蹲保持', 'local-dumbbell-lunge-hold-left', 'right')?.images?.[0],
    '/images/exercises/original/dumbbell-lunge-right-b.webp')
  assert.equal(workoutExerciseReference(catalog, '右侧单脚提踵', undefined, 'left'), undefined)
  assert.equal(workoutExerciseReference(catalog, '坐姿哑铃提踵', '0282'), undefined)
  assert.equal(workoutExerciseReference(catalog, '自创训练动作', '0077'), undefined)
  assert.equal(workoutExerciseReference(catalog, '伏地挺身')?.images?.[0], '/images/exercises/0077-a.webp')
  assert.equal(workoutExerciseReference(catalog, '跪姿俯卧撑')?.images?.[0], '/images/exercises/original/knee-push-up-a.webp')
})

test('本机动作示意按账号和侧别隔离，图片与关联可以替换和移除', async () => {
  const owner = exerciseReferenceKey('qa-account', '自定义动作', 'left')
  const otherSide = exerciseReferenceKey('qa-account', '自定义动作', 'right')
  const otherAccount = exerciseReferenceKey('other-account', '自定义动作', 'left')
  await saveExerciseReference(owner, { kind: 'catalog', id: '0077' })
  assert.deepEqual(await getExerciseReference(owner), { kind: 'catalog', id: '0077' })
  assert.equal(await getExerciseReference(otherSide), undefined)
  assert.equal(await getExerciseReference(otherAccount), undefined)
  await saveExerciseReference(owner, { kind: 'photo', photo: new Blob(['local'], { type: 'image/webp' }) })
  const reference = await getExerciseReference(owner)
  assert.equal(reference?.kind === 'photo' && await reference.photo.text(), 'local')
  await saveExerciseReference(owner)
  assert.equal(await getExerciseReference(owner), undefined)
})

test('设备同步等待可关闭，并在悬空请求后超时恢复', async () => {
  const request = new AbortController()
  let finishNetwork = () => {}
  const inFlight = new Promise<void>((resolve) => { finishNetwork = resolve })
  const opened = waitForConnectionRetry(() => inFlight, request.signal)
  request.abort()
  await assert.rejects(opened, { name: 'AbortError' })
  finishNetwork()
  await assert.rejects(waitForConnectionRetry(() => new Promise(() => {}), new AbortController().signal, 5), /可稍后重试/)
  await waitForConnectionRetry(async () => {}, new AbortController().signal)
})
