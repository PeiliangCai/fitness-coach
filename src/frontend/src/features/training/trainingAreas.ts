import { catalogExerciseNameKey, findCatalogExercise, type CatalogExercise } from '../plans/exerciseCatalog'

const areaNames = new Map([
  ['胸', '胸'], ['胸部', '胸'], ['胸肌', '胸'],
  ['肩', '肩'], ['肩部', '肩'], ['肩膀', '肩'], ['三角肌', '肩'],
  ['背', '背'], ['背部', '背'], ['背肌', '背'], ['背阔肌', '背'],
  ['腿', '腿'], ['腿部', '腿'], ['腿肌', '腿'],
  ['臀', '臀'], ['臀部', '臀'], ['臀肌', '臀'],
  ['手臂', '手臂'], ['手臂部', '手臂'], ['臂', '手臂'], ['臂部', '手臂'], ['上臂', '手臂'],
  ['二头', '手臂'], ['三头', '手臂'], ['肱二头肌', '手臂'], ['肱三头肌', '手臂'],
  ['腹', '腹'], ['腹部', '腹'], ['腹肌', '腹'], ['腹直肌', '腹'],
  ['核心', '核心'], ['核心肌群', '核心'],
])
const areaName = `(?:${[...areaNames.keys()].sort((a, b) => b.length - a.length).join('|')})`
const areaTitle = new RegExp(`^${areaName}(?:\\s*(?:[+,、/·&和与及加]\\s*)?${areaName})*$`)
const areaParts = new RegExp(areaName, 'g')

// 使用常见类别名补充部位识别。具体动作仍由目录名称和别名决定。
const commonExerciseAreas = new Map<string, string>([
  ['平板卧推', '胸'], ['上斜卧推', '胸'], ['下斜卧推', '胸'], ['夹胸', '胸'],
  ['前平举', '肩'], ['推举', '肩'], ['推肩', '肩'], ['肩推', '肩'], ['肩上推举', '肩'],
  ['哑铃推举', '肩'], ['哑铃推肩', '肩'], ['哑铃肩推', '肩'], ['Dumbbell Shoulder Press', '肩'],
  ['阿诺德推举', '肩'], ['哑铃阿诺德推举', '肩'], ['阿诺德推肩', '肩'], ['阿诺德肩推', '肩'], ['Arnold Press', '肩'],
  ['反向飞鸟', '肩'], ['绳索反向飞鸟', '肩'], ['俯身绳索反向飞鸟', '肩'],
  ['划船', '背'], ['坐姿划船', '背'], ['哑铃划船', '背'], ['胸托划船', '背'],
  ['俯身哑铃划船', '背'], ['哑铃俯身划船', '背'], ['高位下拉', '背'], ['Lat Pulldown', '背'],
  ['深蹲', '腿'], ['硬拉', '腿'], ['提踵', '腿'], ['站姿提踵', '腿'], ['坐姿提踵', '腿'], ['腿弯举', '腿'],
  ['臀推', '臀'], ['髋推', '臀'], ['Hip Thrust', '臀'], ['髋外展', '臀'],
  ['二头弯举', '手臂'], ['弯举', '手臂'], ['三头下压', '手臂'], ['过顶臂屈伸', '手臂'],
  ['腹轮', '腹'], ['健腹轮', '腹'], ['绳索卷腹', '腹'], ['龙门架卷腹', '腹'], ['Cable Crunch', '腹'],
].map(([name, area]) => [catalogExerciseNameKey(name), area]))

export function uniqueTrainingAreas(areas: readonly (string | undefined)[]) {
  return [...new Set(areas.filter((area): area is string => Boolean(area)))]
}

export function declaredTrainingAreas(title: string) {
  const label = title.normalize('NFKC').trim().replace(/^练\s*/, '').replace(/\s*(?:训练日|训练|日)$/, '')
  if (!areaTitle.test(label)) return []
  return uniqueTrainingAreas(label.match(areaParts)?.map((part) => areaNames.get(part)) ?? [])
}

export function formatTrainingAreas(areas: readonly string[]) {
  return areas.join(' + ')
}

export function displayTrainingDayTitle(title: string) {
  return formatTrainingAreas(declaredTrainingAreas(title)) || title
}

export function exerciseTrainingArea(catalog: readonly CatalogExercise[], name: string, catalogId?: string) {
  const exercise = findCatalogExercise(catalog, name, catalogId)
  return exercise?.trainingArea ?? exercise?.area ?? commonExerciseAreas.get(catalogExerciseNameKey(name))
}
