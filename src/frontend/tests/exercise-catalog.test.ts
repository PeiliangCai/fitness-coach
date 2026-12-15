import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { catalogExerciseNameKey, filterExercises, findCatalogExercise, parseExerciseCatalog, suggestCatalogExercises } from '../src/features/plans/exerciseCatalog'
import { exerciseTrainingArea } from '../src/features/training/trainingAreas'
import { summarizeTrainingWeek } from '../src/features/training/weekActivity'

const samples = parseExerciseCatalog(await readFile(new URL('../src/features/plans/exercise-catalog.tsv', import.meta.url), 'utf8'))

test('动作编号和别名唯一，已有图库与原创示意均可以离线打开', async () => {
  assert.equal(new Set(samples.map(({ id }) => id)).size, samples.length)
  assert.deepEqual(new Set(samples.map(({ area }) => area)), new Set(['胸', '肩', '背', '腿', '臀', '手臂', '核心']))
  const names = new Set<string>()
  const assetNames = new Set<string>()
  for (const exercise of samples) {
    assert.ok(exercise.name.trim() && exercise.equipment.trim())
    for (const name of [exercise.name, ...exercise.aliases]) {
      const key = catalogExerciseNameKey(name)
      assert.ok(key && !names.has(key), `重复动作名或别名 ${name}`)
      names.add(key)
    }
    if (exercise.trainingArea) assert.deepEqual([exercise.area, exercise.trainingArea], ['核心', '腹'])
    if (!exercise.images) {
      assert.match(exercise.id, /^local-[a-z]+(?:-[a-z]+)*$/)
      continue
    }
    const original = exercise.id.startsWith('local-')
    if (original) assert.equal(exercise.poseLabels?.length, exercise.images.length, exercise.name)
    else {
      assert.match(exercise.id, /^\d{4}$/)
      assert.equal(exercise.images.length, 2)
    }
    for (const [index, image] of exercise.images.entries()) {
      if (original) assert.match(image, /^\/images\/exercises\/original\/[a-z0-9-]+\.webp$/)
      else assert.equal(image, `/images/exercises/${exercise.id}-${index === 0 ? 'a' : 'b'}.webp`)
      const data = await readFile(new URL('../public' + image, import.meta.url))
      assert.equal(data.toString('ascii', 8, 12), 'WEBP')
      assetNames.add(image.slice('/images/exercises/'.length))
    }
  }
  const root = new URL('../public/images/exercises/', import.meta.url)
  const resources = await readdir(root, { recursive: true, withFileTypes: true })
  assert.deepEqual(new Set(resources.filter((entry) => entry.isFile()).map((entry) =>
    entry.parentPath.endsWith('original') ? 'original/' + entry.name : entry.name)), assetNames)
})

test('按部位并结合动作名、器械、半角或全角关键字筛选', () => {
  assert.deepEqual(filterExercises(samples, '胸', '上斜 哑铃 卧推').map(({ name }) => name), ['上斜哑铃卧推'])
  assert.deepEqual(filterExercises(samples, '', '低位滑轮 臀').map(({ name }) => name), ['绳索后踢腿'])
  assert.deepEqual(filterExercises(samples, '背', 'Ｖ把').map(({ name }) => name), ['V 把高位下拉'])
  assert.deepEqual(filterExercises(samples, '胸', '伏地挺身').map(({ name }) => name), ['俯卧撑'])
  assert.deepEqual(filterExercises(samples, '腹', '龙门架卷腹').map(({ name }) => name), ['坐姿绳索卷腹', '跪姿绳索卷腹'])
  assert.ok(filterExercises(samples, '核心', '腹部').some(({ name }) => name === '悬垂举膝'))
  assert.deepEqual(filterExercises(samples, '腿', '坐姿 器械 推举'), [])
  assert.equal(filterExercises(samples, '腿', 'Ｒ．Ｄ．Ｌ．')[0]?.name, '罗马尼亚硬拉')
  assert.equal(filterExercises(samples, '肩', '蝴蝶机反向飞鸟')[0]?.name, '反向蝴蝶机飞鸟')
  assert.deepEqual(filterExercises(samples, '肩', '哑铃组合推举').map(({ name }) => name), ['站姿哑铃阿诺德推举'])
  assert.equal(filterExercises(samples, '', ' \t ').length, samples.length)
})

test('动作示意按目录编号、旧记录的全名或明确别名匹配，避开名称相近的变式', () => {
  assert.equal(findCatalogExercise(samples, '旧名称', '0055')?.id, '0055')
  assert.equal(findCatalogExercise(samples, '杠铃　卧推')?.id, '0042')
  assert.equal(findCatalogExercise(samples, '卧推')?.id, '0042')
  assert.equal(findCatalogExercise(samples, '掌上压')?.id, '0077')
  assert.equal(findCatalogExercise(samples, 'Ｖ把下拉', '未知编号')?.id, '0096')
  assert.equal(findCatalogExercise(samples, 'Ｒ．Ｄ．Ｌ．')?.id, '0118')
  assert.equal(findCatalogExercise(samples, 'Ｔ－杠划船')?.id, '0029')
  assert.equal(findCatalogExercise(samples, 'Pull-ups')?.id, '0087')
  assert.equal(findCatalogExercise(samples, '上斜哑铃卧推')?.id, '0080')
  assert.equal(findCatalogExercise(samples, '腿推')?.id, '0127')
  assert.equal(findCatalogExercise(samples, '直臂下压')?.id, '0092')
  assert.equal(findCatalogExercise(samples, '直杆下压')?.id, '0205')
  assert.equal(findCatalogExercise(samples, 'V 杆下压')?.id, '0207')
  assert.equal(findCatalogExercise(samples, '反握杠铃划船')?.id, '0026')
  assert.equal(findCatalogExercise(samples, '俯身杠铃划船')?.id, 'local-barbell-row')
  assert.equal(findCatalogExercise(samples, '上斜哑铃交替弯举')?.id, '0214')
  assert.equal(findCatalogExercise(samples, '哑铃上斜弯举')?.id, 'local-incline-dumbbell-curl')
  assert.equal(findCatalogExercise(samples, '哑铃高脚杯深蹲')?.id, 'local-goblet-squat')
  const comboPress = findCatalogExercise(samples, '哑铃组合推举')
  assert.equal(comboPress?.name, '站姿哑铃阿诺德推举')
  assert.equal(comboPress?.images, undefined)
  assert.equal(findCatalogExercise(samples, '坐姿阿诺德推举')?.id, 'local-arnold-press')
  assert.equal(findCatalogExercise(samples, '站姿哑铃推举')?.id, 'local-standing-dumbbell-press')
  for (const custom of ['坐姿划船', '龙门架卷腹', '哑铃深蹲推举', '自定杠铃卧推练习', '划船机有氧', ' ']) {
    assert.equal(findCatalogExercise(samples, custom), undefined)
  }
  assert.equal(exerciseTrainingArea(samples, '坐姿划船'), '背')
  assert.equal(exerciseTrainingArea(samples, '龙门架卷腹'), '腹')
  assert.equal(exerciseTrainingArea(samples, '划船机有氧'), undefined)
})

const courseVariants = [
  ['左侧哑铃箭步蹲', 'local-dumbbell-lunge-left', '哑铃', '腿', /左脚在前.*屈双膝下沉.*起身/],
  ['左侧哑铃箭步蹲保持', 'local-dumbbell-lunge-hold-left', '哑铃', '腿', /左脚在前.*保持姿势/],
  ['右侧哑铃箭步蹲', 'local-dumbbell-lunge-right', '哑铃', '腿', /右脚在前.*屈双膝下沉.*起身/],
  ['右侧哑铃箭步蹲保持', 'local-dumbbell-lunge-hold-right', '哑铃', '腿', /右脚在前.*保持姿势/],
  ['站姿哑铃提踵', 'local-standing-dumbbell-calf-raise', '哑铃', '腿', /各持哑铃.*双侧脚跟/],
  ['左侧单脚提踵', 'local-single-leg-calf-raise-left', '徒手', '腿', /左脚支撑.*抬起左脚跟/],
  ['右侧单脚提踵', 'local-single-leg-calf-raise-right', '徒手', '腿', /右脚支撑.*抬起右脚跟/],
  ['脉冲深蹲', 'local-pulse-squat', '徒手', '腿', /低位小幅.*上下移动/],
  ['左侧大腿前侧拉伸', 'local-quad-stretch-left', '徒手', '腿', /屈左膝.*左大腿前侧/],
  ['右侧大腿前侧拉伸', 'local-quad-stretch-right', '徒手', '腿', /屈右膝.*右大腿前侧/],
  ['俯身左腿后侧拉伸', 'local-hinged-hamstring-stretch-left', '徒手', '腿', /左脚向前.*从髋部向前倾.*左大腿后侧/],
  ['俯身右腿后侧拉伸', 'local-hinged-hamstring-stretch-right', '徒手', '腿', /右脚向前.*从髋部向前倾.*右大腿后侧/],
  ['扶墙左侧臀部拉伸', 'local-wall-glute-stretch-left', '墙面', '臀', /墙扶稳.*左脚踝.*左臀/],
  ['扶墙右侧臀部拉伸', 'local-wall-glute-stretch-right', '墙面', '臀', /墙扶稳.*右脚踝.*右臀/],
  ['弓步左小腿后侧拉伸', 'local-lunge-calf-stretch-left', '徒手', '腿', /左脚向后迈.*左小腿/],
  ['弓步右小腿后侧拉伸', 'local-lunge-calf-stretch-right', '徒手', '腿', /右脚向后迈.*右小腿/],
] as const

test('课程动作名精确匹配各自的器械、侧别、动作形式和离线要点', () => {
  for (const [name, id, equipment, area, cue] of courseVariants) {
    const exercise = findCatalogExercise(samples, name)
    assert.ok(exercise, name)
    assert.deepEqual([exercise.id, exercise.name, exercise.equipment, exercise.area], [id, name, equipment, area])
    assert.match(exercise.cues ?? '', cue, name)
    assert.ok(exercise.images?.length, name)
    assert.equal(exercise.images?.length, name.includes('保持') || name.includes('拉伸') ? 1 : 2)
    assert.equal(filterExercises(samples, area, name)[0]?.id, id)
  }

  assert.equal(findCatalogExercise(samples, '哑铃箭步蹲保持（左侧）')?.id, 'local-dumbbell-lunge-hold-left')
  assert.equal(findCatalogExercise(samples, 'RIGHT　SINGLE-LEG CALF RAISE')?.id, 'local-single-leg-calf-raise-right')
  assert.equal(findCatalogExercise(samples, '左侧股四头肌拉伸')?.id, 'local-quad-stretch-left')
  assert.equal(findCatalogExercise(samples, '哑铃前弓步')?.images?.[0], '/images/exercises/0115-a.webp')
  assert.equal(findCatalogExercise(samples, '站姿器械提踵')?.images?.[0], '/images/exercises/0282-a.webp')
})

test('缺少侧别、姿势或不支持的器械变式需要手动确认，搜索没有自动绑定', () => {
  const ambiguous = [
    ['哑铃弓步蹲', ['左侧哑铃箭步蹲', '右侧哑铃箭步蹲']],
    ['哑铃箭步蹲保持', ['左侧哑铃箭步蹲保持', '右侧哑铃箭步蹲保持']],
    ['哑铃提踵', ['站姿哑铃提踵']],
    ['单脚提踵', ['左侧单脚提踵', '右侧单脚提踵']],
    ['俯身腘绳肌拉伸', ['俯身左腿后侧拉伸', '俯身右腿后侧拉伸']],
    ['扶墙臀部拉伸', ['扶墙左侧臀部拉伸', '扶墙右侧臀部拉伸']],
  ] as const
  for (const [name, candidates] of ambiguous) {
    assert.equal(findCatalogExercise(samples, name), undefined, name)
    assert.deepEqual(suggestCatalogExercises(samples, name).map((exercise) => exercise.name), candidates)
  }
  assert.deepEqual(suggestCatalogExercises(samples, '左侧哑铃箭步蹲保持'), [])
  assert.deepEqual(suggestCatalogExercises(samples, '我自己编的动作'), [])

  for (const name of ['左侧杠铃箭步蹲', '右侧哑铃单脚提踵', '右侧哑铃箭步蹲脉冲', '左腿后侧拉伸', '坐姿哑铃提踵']) {
    assert.equal(findCatalogExercise(samples, name), undefined, name)
  }

  const selected = suggestCatalogExercises(samples, '哑铃箭步蹲保持')[1]
  assert.ok(selected)
  assert.equal(findCatalogExercise(samples, '哑铃箭步蹲保持', selected.id), selected)
  assert.deepEqual(filterExercises(samples, '臀', '扶墙 左 臀部 拉伸').map(({ name }) => name), ['扶墙左侧臀部拉伸'])
})

test('本周训练按动作目录统计课程动作部位并保留历史原名', () => {
  const date = '2026-12-03'
  const exercises = [
    ...courseVariants.map(([name]) => ({ name })),
    { name: '扶墙左侧臀肌拉伸' },
    { name: '自定义侧伸展' },
  ]
  const week = summarizeTrainingWeek(date, [{
    id: 'history',
    data: {
      date, title: '自由训练', status: 'complete',
      exercises: exercises.map(({ name }, index) => ({
        id: 'exercise-' + index, name, actualSets: [{ date, reps: 1, weightKg: 0 }],
      })),
    },
  }], [], samples)
  const day = week.days.find((entry) => entry.date === date)
  assert.ok(day)
  assert.deepEqual(day.exercises.map(({ name }) => name), exercises.map(({ name }) => name))
  assert.deepEqual(day.exercises.map(({ area }) => area), [...courseVariants.map(([, , , area]) => area), '臀', undefined])
  assert.deepEqual(day.areas, ['腿', '臀'])
})

test('计划、旧训练与动作库选择共享部位识别，保留所记录的动作名', () => {
  const date = '2026-12-03'
  const exercises = [
    { id: 'fly', name: '蝴蝶机反向飞鸟' },
    { id: 'press', name: '哑铃组合推举' },
    { id: 'cable-raise', name: '绳索单臂侧平举' },
    { id: 'crunch', name: '龙门架卷腹' },
    { id: 'knee', name: '悬垂屈膝举腿' },
    { id: 'bug', name: '仰卧死虫式' },
    { id: 'custom', name: '我的自定义动作' },
  ]
  const selected = findCatalogExercise(samples, 'Barbell Hip Thrust')
  assert.ok(selected)
  assert.equal(selected.images, undefined)
  const week = summarizeTrainingWeek(date, [{
    id: 'history', data: {
      date, title: '自由训练', status: 'complete',
      exercises: [...exercises.map((exercise) => ({ ...exercise, actualSets: [{ date, reps: 8, weightKg: 0 }] })), {
        id: 'thrust', name: selected.name, catalogId: selected.id, actualSets: [{ date, reps: 8, weightKg: 20 }],
      }],
    },
  }], [{
    date, cursor: 0, type: 'train', title: '肩部加腹',
    exercises: exercises.map((exercise) => ({
      ...exercise, sets: 3, repsMin: 8, repsMax: 12, weightKg: 0, restSeconds: 90, progression: '',
    })),
  }], samples)
  const day = week.days.find((day) => day.date === date)
  assert.ok(day)
  assert.deepEqual(day.exercises.map(({ area }) => area), ['肩', '肩', '肩', '腹', '腹', '核心', undefined, '臀'])
  assert.deepEqual(day.exercises.map(({ name }) => name), [...exercises.map(({ name }) => name), '杠铃臀推'])
  assert.deepEqual(day.schedules[0]?.areas, ['肩', '腹', '核心'])
  assert.deepEqual(day.schedules[0]?.exercises.map(({ area }) => area), ['肩', '肩', '肩', '腹', '腹', '核心', undefined])
})
