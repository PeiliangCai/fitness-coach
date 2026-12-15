const action = '(?:制订|制定|拟定|设定|设置|生成|设计|定制|规划|安排|计算|算出|算一下|定(?:一个|个|一下)|给我|帮我|想要|需要|来一份)'
const target = '(?:营养目标|宏量营养(?:素)?(?:目标|范围|方案)|(?:饮食|膳食|营养)(?:计划|方案)|(?:热量|卡路里|蛋白质|碳水|脂肪)(?:目标|范围|摄入量)|(?:每天|每日|一天).{0,12}(?:热量|卡路里|宏量营养))'
const request = new RegExp(`${action}.{0,40}${target}`, 'u')
const mealPlan = /(?:制订|制定|拟定|生成|设计|定制|规划|安排).{0,12}餐食(?:计划|方案|(?:吗|吧)?$)/u
const personalIntake = /(?:我(?:每天|每日|一天)|(?:每天|每日|一天)我).{0,12}(?:吃|摄入|补充|需要).{0,10}多少.{0,8}(?:热量|卡路里|能量|蛋白质|碳水|脂肪)/u
const englishRequest = /\b(?:make|create|design|build|draft|generate|set|calculate|give me|i (?:want|need))\b.{0,50}\b(?:nutrition (?:goals?|targets?|plan)|(?:diet|dietary) plan|(?:daily )?(?:calorie|macro(?:nutrient)?|protein) (?:goals?|targets?|range))\b/iu
const discussion = /^(?:(?:我(?:暂时|现在|还|先)?)?(?:不用|不要|无需|先不|不需要|不想|别)|do not\b|don['’]t\b|no need to\b)|(?:怎么|怎样|如何).{0,8}(?:制定|制订|设定|设置|计算|算|规划|安排)|(?:解释|介绍|了解|查看|看看|看一下|查一下|是什么|的(?:方法|思路|原则|步骤))|(?:调整|修改|改动|改一下|优化|微调|更新).{0,16}(?:这[份个套]|现有|当前|原来|之前|上次|我的)|\b(?:how (?:to|do i|should i)|explain|show me (?:my|the) (?:current|existing)|revise|edit|modify)\b/iu

export function asksForNewNutritionTarget(message: string): boolean {
  return message.normalize('NFKC').split(/[，,。？！!?；;\n]+/u).some((clause) => {
    const text = clause.trim()
    return !discussion.test(text) && (request.test(text) || mealPlan.test(text) || personalIntake.test(text) || englishRequest.test(text))
  })
}
