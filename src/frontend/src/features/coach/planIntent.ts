const planSubject = '(?:训练|健身|锻炼|增肌|减脂|增力|力量|抗阻|体能|运动|有氧|跑步|骑行)'
const planAction = '(?:制订|制定|拟定|生成|创建|编排|规划|设计|定制|排|安排|列|写|出|做|定|给我|想要|需要|来)'
const planName = '(?:计划|方案|课表|草案|安排)'
const completePlan = new RegExp(`${planAction}.{0,28}${planSubject}(?:(?!(?:饮食|营养|餐食|食谱|餐单)).){0,12}${planName}`, 'u')
const scheduledTraining = new RegExp(`(?:安排|规划|排|设计).{0,16}(?:下周|一周|[0-9一二三四五六七八九十两]+\\s*[天周月]).{0,16}${planSubject}`, 'u')
const howToPlan = /(?:怎么|怎样|如何).{0,14}(?:制订|制定|生成|安排|规划|排|设计|计划|方案|课表)|(?:训练计划|健身计划|训练安排).{0,8}(?:有什么|是什么|有用|怎么|怎样|如何|注意|的(?:原则|方法|思路|步骤))|(?:给我|帮我)(?:看看|看一下|了解|介绍|解释)/u
const existingPlan = /(?:调整|修改|改动|改一下|优化|微调|更新|换成|替换|重新安排).{0,20}(?:这[份个套]|现有|当前|原[来有]|现在|之前|已经定|我的|上述|上次)|(?:这[份个套]|现有|当前|原[来有]|现在的|之前的|上次的).{0,18}(?:调整|修改|改动|改一下|优化|微调|换成|重新安排)/u
const newPlan = /(?:重新(?:[做写]|制订|制定|生成|设计)|一[份套个]新的?|新(?:的|一份|一套)?(?:训练|健身|增肌|减脂|力量|跑步)(?:计划|方案|课表|草案))/u
const negatedPlan = /^(?:(?:我(?:暂时|现在|还|先)?)?(?:不用|不要|无需|先不|不需要|不想|别)|do not\b|don['’]t\b|no need to\b)/iu
const englishPlan = /\b(?:create|make|write|design|build|draft|generate|give me|i (?:want|need))\b.{0,55}\b(?:workout|fitness|strength|exercise|training|lifting|running)\s+(?:plan|program(?:me)?|schedule|routine)\b/iu
const englishHowTo = /\bhow (?:to|do (?:i|you|we)|can i|should i|would you)\b/iu
const englishRevision = /\b(?:adjust|edit|modify|revise|tweak|update|change)\b.{0,24}\b(?:my|the|this|our|current|existing)\b/iu
const chineseUnspecifiedPlan = /^(?:那就\s*)?(?:可不可以|可以|能不能|能否|能|请你?|麻烦你?|我想)?\s*(?:帮我|给我|为我|替我)?\s*(?:重新)?\s*(?:做|制定|制订|制作|设定|生成|创建|安排|拟定|设计|定制|写|出|定|编|列|来|弄|给我|我需要|想要|要)\s*(?:一下)?\s*(?:一个|个|一套|套|一份|份|一版|版)?\s*(?:新的?|适合我的|合适的)?\s*(?:计划|方案|课表|草案)(?:吧|行吗|可以吗|好不好|好吗|吗)?$/u
const englishUnspecifiedPlan = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:(?:create|make|write|design|give|build|generate)(?:\s+(?:me|us))?|i (?:want|need))\s+(?:a|an|another)\s+(?:new\s+)?plan(?:\s+please)?$/iu

export function asksForNewTrainingPlan(message: string): boolean {
  const text = message.normalize('NFKC').trim()
  return text.split(/[，,。？！!?；;\n]+/u).some((clause) => {
    const part = clause.trim()
    if (negatedPlan.test(part) || howToPlan.test(part) || (existingPlan.test(part) && !newPlan.test(part))) return false
    if (completePlan.test(part) || scheduledTraining.test(part) || part === '安排训练') return true
    return englishPlan.test(part) && !englishHowTo.test(part) && !englishRevision.test(part)
  })
}

export function asksForUnspecifiedPlan(message: string): boolean {
  const text = message.normalize('NFKC').trim().replace(/[。!?.]+$/u, '').trimEnd()
  return chineseUnspecifiedPlan.test(text) || englishUnspecifiedPlan.test(text)
}

export function asksToImportPlanScreenshot(message: string): boolean {
  const text = message.normalize('NFKC').trim()
  if (negatedPlan.test(text)) return false
  const asksToImport = /导入|录入|提取|(?:整理|做成|转成|保存)(?:.{0,8})(?:计划|课程|课表)|\b(?:import|transcribe)\b/iu
  const refersToScreenshot = /截图|截屏|长图|(?:课表|训练|课程|计划)(?:照片|图片)|\b(?:screen ?shot|photo of (?:a |my )?(?:workout|plan))\b/iu
  const trainingImage = /照片|图片|\b(?:image|photo)\b/iu.test(text) && /训练计划|跟练|课程|课表|\bworkout (?:plan|program)\b/iu.test(text)
  return asksToImport.test(text) && (refersToScreenshot.test(text) || trainingImage)
}
