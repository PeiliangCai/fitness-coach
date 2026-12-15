import re
import unicodedata

ACTION = r"(?:制订|制定|拟定|设定|设置|生成|设计|定制|规划|安排|计算|算出|算一下|定(?:一个|个|一下)|给我|帮我|想要|需要|来一份)"
TARGET = (
    r"(?:营养目标|宏量营养(?:素)?(?:目标|范围|方案)|(?:饮食|膳食|营养)(?:计划|方案)"
    r"|(?:热量|卡路里|蛋白质|碳水|脂肪)(?:目标|范围|摄入量)|(?:每天|每日|一天).{0,12}(?:热量|卡路里|宏量营养))"
)
REQUEST = re.compile(rf"{ACTION}.{{0,40}}{TARGET}")
PERSONAL_INTAKE = re.compile(r"(?:我(?:每天|每日|一天)|(?:每天|每日|一天)我).{0,12}(?:吃|摄入|补充|需要).{0,10}多少.{0,8}(?:热量|卡路里|能量|蛋白质|碳水|脂肪)")
ENGLISH_REQUEST = re.compile(
    r"\b(?:make|create|design|build|draft|generate|set|calculate|give me|i (?:want|need))\b.{0,50}"
    r"\b(?:nutrition (?:goals?|targets?|plan)|(?:diet|dietary) plan|(?:daily )?(?:calorie|macro(?:nutrient)?|protein) (?:goals?|targets?|range))\b",
    re.I,
)
DISCUSSION = re.compile(
    r"^(?:(?:我(?:暂时|现在|还|先)?)?(?:不用|不要|无需|先不|不需要|不想|别)|do not\b|don['’]t\b|no need to\b)"
    r"|(?:怎么|怎样|如何).{0,8}(?:制定|制订|设定|设置|计算|算|规划|安排)"
    r"|(?:解释|介绍|了解|查看|看看|看一下|查一下|是什么|的(?:方法|思路|原则|步骤))"
    r"|(?:调整|修改|改动|改一下|优化|微调|更新).{0,16}(?:这[份个套]|现有|当前|原来|之前|上次|我的)"
    r"|\b(?:how (?:to|do i|should i)|explain|show me (?:my|the) (?:current|existing)|revise|edit|modify)\b",
    re.I,
)


def asks_for_new_nutrition_target(message):
    text = unicodedata.normalize("NFKC", message)
    return any(not DISCUSSION.search(part.strip()) and (
        REQUEST.search(part) or PERSONAL_INTAKE.search(part) or ENGLISH_REQUEST.search(part)
    ) for part in re.split(r"[，,。？！!?；;\n]+", text))
