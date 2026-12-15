import type { MealDetailAnswer, MealDetailKind, MealRow } from '../../core/types'

export const unknownMealDetail = '不清楚'
export const mealDetailLabels: Record<MealDetailKind, string> = {
  portion: '份量', ingredients: '配料', preparation: '做法',
}

interface MealReviewQuestion {
  rowIndex: number
  kind: MealDetailKind
  label: string
  example: string
  presets: string[]
}

const uncertain = /不清楚|不确定|不知道|记不清|没留意|没记|未记|未注明|未知|不详/
const unknownPortion = /^(?:不清楚|不确定|不知道|记不清|未知|不详|未称重?|没称重?|没量|忘了|未填|[?？-]+)(?:[。.!！])?$/
const quantity = String.raw`(?:半|\d+(?:\.\d+)?|[一二两三四五六七八九十几]+)(?:\s*[小中大平满])?\s*(?:千克|公斤|毫升|克|斤|两|升|kg|ml|g|碗|盒|袋|瓶|份|杯|片|个|只|勺|块)`
const measured = new RegExp(String.raw`^(?:(?:份量|分量|可食重量|净重|称重(?:后)?|(?:固体)?食材(?:净重|总重|重)|固体(?:总重|重)?|吃了|喝了|吃掉|喝掉|总共|一共)\s*[:：]?)?\s*(?:(?:大约|大概|约)\s*)?${quantity}(?![a-z]|装|规格)(?:\s*(?:左右|多|固体食材|食材|可食部分))?(?:\s*\((?:称重(?:后)?|不含汤|不含盒|仅固体)\))?$`, 'i')
const foodQuantity = new RegExp(String.raw`\s*(?:[（(]\s*)?(?:约\s*)?${quantity}\s*(?:左右)?[）)]?$`, 'i')
const knownIngredients = /^(?:(?:主料|配料|食材|馅料|馅|加料|配菜|配方)\s*(?:是|有|为|[:：])\s*\S|只(?:加了?|放了?|有|吃了)(?!汤|喝)\S)/
const ingredientGroups = [
  /蔬菜|青菜|叶菜|白菜|娃娃菜|生菜|菠菜|西兰花|菌菇|香菇|金针菇|木耳|^菜(?=约|占|有|[一二三四0-9])/,
  /主食|粉丝|粉条|米饭|面条|土豆|红薯|玉米|宽粉|方便面|^粉(?=约|占|有|[一二三四0-9])/,
  /牛肉|羊肉|猪肉|鸡肉|鱼丸|虾|鸡蛋|豆腐|豆皮|豆制品|肉类|肥牛|丸子|^肉(?=约|占|有|[一二三四0-9])/,
]
const cooking = /(?:^|(?:做法|烹调|用油|酱汁)(?:是|[:：])\s*|(?:加了?|用了?|放了?)\s*)(?:蒸|清蒸|煮|水煮|炖|烤|煎|炒|炸|焯|拌|(?:一点|少量|少许|很多)油|[无少]油)(?!味|道)/
const hotBroth = /(?:清汤底|骨汤底|番茄汤底|牛油锅底|红油汤底|菌菇汤底|麻辣汤底|清水汤底|(?:汤底|锅底)(?:用|是|为|[:：])?\s*(?:清汤|骨汤|番茄|红油|牛油|菌菇|麻辣|清水|白水)|无汤|没汤|干拌)/
const drankBroth = /(?:没(?:有)?喝(?:过|一口)?汤|不喝汤|汤没喝|不要汤|只吃料|(?:汤底|清汤|骨汤|红油汤)[^，。]*\((?:没喝|不喝|喝了[^()]*)\)|(?:尝|喝)(?:了)?(?:点|一点|少量|一半|[一两几]口|半碗|一碗|完了)(?:汤|$)|汤喝(?:了|完了))/

function clauses(text: string): string[] {
  return text.normalize('NFKC').split(/[，,。；;、\n]+/).map((part) => part.trim()).filter(Boolean)
}

function hasIngredients(parts: string[]): boolean {
  const explicit = parts.filter((part) => !uncertain.test(part) && !/(?:口味|风味|味道|应该是|好像|本来想|想吃)/.test(part))
  if (explicit.some((part) => knownIngredients.test(part) || /^(?:菜肉|肉菜|荤素)(?:各半|各占一半)$/.test(part))) return true
  return ingredientGroups.filter((pattern) => explicit.some((part) => pattern.test(part))).length >= 2
}

function foodName(value: string): string {
  return value.normalize('NFKC').trim().replace(foodQuantity, '').replace(/[（(][^()（）]*[）)]$/, '').trim()
}

function rowQuestions(row: MealRow, rowIndex: number): MealReviewQuestion[] {
  const name = foodName(row.food)
  const portions = clauses(row.amount)
  const notes = clauses(row.note)
  const definiteNotes = notes.filter((part) => !uncertain.test(part))
  const mixedHot = /^(?:[大中小]份)?(?:清汤|番茄|骨汤|麻辣)?(?:麻辣烫|火锅|冒菜|串串香)$/.test(name)
  const dryMixed = /^(?:麻辣拌|麻辣香锅|干锅)$/.test(name)
  const mixed = /^(?:.{0,10}(?:盖饭|炒饭|饭团|便当|面条|汤面|拌面|炒面|饺子|馄饨|三明治|汉堡|沙拉|麻辣烫))$/.test(name)
  const drink = /^(?:.{0,10}(?:豆浆|豆奶|奶茶|咖啡|果汁|酸奶|牛奶|饮料|可乐|茶饮))$/.test(name)
  const plain = /^(?:白米饭|米饭|白饭|水煮蛋|煮鸡蛋|白煮蛋|蒸红薯|苹果|香蕉|橙子|白水|饮用水|纯牛奶)$/.test(name)
  const protein = /^(?:[^，、]{0,8})?(?:鸡胸肉|鸡腿肉|鱼肉|猪肉|牛肉|豆腐|虾仁|鱼排|鸡腿|鸡翅)$/.test(name)
  const questions: MealReviewQuestion[] = []
  function add(kind: MealDetailKind, label: string, example: string, presets: string[]) {
    questions.push({ rowIndex, kind, label, example, presets })
  }

  const amountEntered = portions.some((part) => measured.test(part) ||
    (!unknownPortion.test(part) && !uncertain.test(part) && !/(?:包装|规格|装)$/.test(part)))
  const amountInFood = foodQuantity.test(row.food.normalize('NFKC').trim())
  if (!amountEntered && !amountInFood && !definiteNotes.some((part) => measured.test(part))) {
    if (mixedHot) add('portion', '吃掉的食材大概有多少？', '例如 400 克固体食材', ['一小碗食材', '一中碗食材', '一大碗食材'])
    else if (drink) add('portion', '大概喝了多少？', '例如 500 毫升装喝了半瓶', ['约 250 毫升', '约 350 毫升', '约 500 毫升'])
    else add('portion', '大概吃了多少？', '例如 150 克、半碗、两片', ['半份', '一份', '两份'])
  }

  const ingredients = hasIngredients(notes)
  const identifiedIngredients = /^(?:清汤)?(?:菜肉|猪肉|牛肉|虾仁|韭菜鸡蛋|白菜猪肉|鸡蛋|番茄鸡蛋|鸡腿|金枪鱼)(?:饺子|馄饨|盖饭|三明治)$/.test(name)
  if (mixedHot || dryMixed) {
    if (!ingredients) add('ingredients', '主要放了哪些食材？', '例如 蔬菜一半，粉丝约四分之一，其余是牛肉和豆腐',
      ['蔬菜和菌菇居多', '粉面等主食居多', '肉类和豆制品居多'])
  } else if (drink) {
    const blend = [name, ...definiteNotes].some((part) => /(?:无糖|不加糖|全糖|半糖|少糖|微糖|三分糖|加奶|不加奶|原味纯|纯牛奶|营养成分(?:表|标签))/.test(part))
    if (!blend && !ingredients) add('ingredients', '有没有加糖、奶或其他配料？', '例如 半糖加珍珠', ['无糖原味', '少糖', '正常糖'])
  } else if (!plain && !protein && !identifiedIngredients && !ingredients) {
    add('ingredients', mixed ? '主料和配菜是什么？' : '有哪些会影响估算的配料？',
      mixed ? '如 米饭、鸡腿、青菜' : '如 加了芝麻酱',
      mixed ? ['主菜以肉类为主', '配菜以蔬菜为主', '主食占大部分'] : ['原味，没额外加料', '另加了酱料或浇头'])
  }

  if (mixedHot) {
    const broth = [name, ...definiteNotes].some((part) => hotBroth.test(part))
    const drank = definiteNotes.some((part) => drankBroth.test(part) || /^(?:无汤|没汤|干拌)$/.test(part))
    if (!broth && !drank) add('preparation', '用的什么汤底？喝汤了吗？', '例如 番茄汤底，喝了半碗',
      ['清汤底，没喝汤', '红油汤底，没喝汤', '清汤底，喝了几口'])
    else if (!broth) add('preparation', '用的什么汤底？', '例如 菌菇汤底', ['清汤底', '番茄汤底', '牛油麻辣汤底'])
    else if (!drank) add('preparation', '喝了多少汤？', '例如 只尝了几口', ['没喝汤', '喝了几口', '约半碗'])
  } else {
    const prepared = [name, ...definiteNotes].some((part) => cooking.test(part) || /^(?:清蒸|水煮|白灼|油炸|香煎|红烧|炖煮|凉拌|蒸煮)\S+/.test(part))
    const seasoning = definiteNotes.some((part) => /^(?:少油|无油|没放油|没加油|不放油|不加酱|少酱|刷了油|用油)\S*$/.test(part))
    if (dryMixed && !seasoning) add('preparation', '拌料和用油大概什么样？', '例如 加了一勺芝麻酱', ['少酱少油', '油比较多', '加了芝麻酱'])
    else if (!dryMixed && !drink && !plain && !prepared && !seasoning) {
      add('preparation', '怎么做的？', '例如 用少量油煎', ['清蒸或水煮', '少油煎炒', '油炸'])
    }
  }
  return questions
}

export function mealReviewQuestions(rows: MealRow[]): MealReviewQuestion[] {
  return rows.flatMap(rowQuestions)
}

export function collectMealDetails(rows: MealRow[], answers: MealDetailAnswer[], useUnknown = false): MealDetailAnswer[] {
  return mealReviewQuestions(rows).flatMap(({ rowIndex, kind }) => {
    const answer = answers.find((item) => item.rowIndex === rowIndex && item.kind === kind)?.answer.trim()
    return answer || useUnknown ? [{ rowIndex, kind, answer: answer || unknownMealDetail }] : []
  })
}
