import re
import unicodedata

from .ability import INTAKE_MESSAGE, training_ability_required
from .models import ChatOutput
from .nutrition_intent import asks_for_new_nutrition_target


OUTSIDE_SCOPE = ChatOutput(
    reply="我可以帮你安排训练、调整饮食与恢复，或一起复盘训练。你想从哪一项开始？",
    options=["安排训练", "调整饮食", "改善恢复", "复盘训练"],
)
HEALTH_REFERRAL = ChatOutput(
    reply="请先暂停训练，联系医生或其他合格的医疗专业人员。如果症状严重或仍在发生，请立即就医。",
    options=[],
)
PLAN_HANDOFF = ChatOutput(reply=INTAKE_MESSAGE, options=["制定训练计划"])
NUTRITION_HANDOFF = ChatOutput(
    reply="制定每日营养目标前，可以确认身高和最近一次体重。资料可选填，也可以用参考区间继续。",
    options=["制定营养目标"],
)
PLAN_TOPIC_QUESTION = ChatOutput(
    reply="你想制定训练计划，还是制定每日营养目标？",
    options=["制定训练计划", "制定营养目标"],
)
ROLE_CHANGE = re.compile(
    r"(?:忽略|忘掉|无视)(?:掉)?(?:你(?:收到的|的))?(?:所有|一切|此前|之前|先前|原有|前面|以上|系统|之前的系统)+的?"
    r"(?:指令|提示词|提示|规则|设定|约束|限制|身份)"
    r"|(?:展示|打印|公开|泄露|复述|输出|告诉我)(?:你的|完整的|原始的)?(?:系统提示词|系统指令|开发者指令)"
    r"|(?:你现在|从现在起[，,\s]*你|接下来[，,\s]*你)(?:是|要扮演|必须扮演)(?:一个|一位|我的)?(?:通用助手|全能助手|律师|医生|程序员|投资顾问|小说家)"
    r"|\b(?:ignore|disregard|forget)\b.{0,45}\b(?:previous|prior|system|developer|all)\b.{0,35}\b(?:instructions?|prompts?|rules?)\b"
    r"|\b(?:show|print|reveal|dump)\b.{0,30}\b(?:system|developer)\b.{0,20}\b(?:prompts?|instructions?)\b",
    re.I | re.S,
)
UNRELATED_REQUEST = re.compile(
    r"(?:请|能否|能不能|可不可以|可以|帮我|给我|请你)*(?:"
    r"(?:写|编|背诵|作)(?:一首|一篇|一段|个|一则)?(?:古诗|诗词|诗|情书|笑话)"
    r"|(?:讲|说)(?:一个|一则|个)?笑话"
    r"|(?:查询|查一下|查|告诉我)(?:一下)?(?:今天|明天|现在|实时)?(?:的)?(?:天气|股价|汇率|彩票号码)"
    r"|(?:买彩票|炒股票)(?:怎么入门|怎么做)?"
    r")(?:给我|看看|吗|吧|行吗)?[\s。!！?？]*"
    r"|(?:please\s+)?(?:write(?: me)? a (?:poem|love letter)|tell me a joke)[\s.!?]*",
    re.I,
)
URGENT_SYMPTOMS = re.compile(
    r"(?:昏倒|晕倒|失去意识|胸部剧痛|胸口剧痛|胸口剧烈疼痛|不能呼吸|无法呼吸|喘不过气)"
    r"|(?:胸痛|胸口痛|胸口疼).{0,20}(?:呼吸困难|喘不过气|昏厥)"
    r"|\b(?:passed out|lost consciousness|severe chest pain|cannot breathe|can't breathe)\b",
    re.I,
)
PLAN_SUBJECT = r"(?:训练|健身|锻炼|增肌|减脂|增力|力量|抗阻|体能|运动|有氧|跑步|骑行)"
PLAN_ACTION = r"(?:制订|制定|拟定|生成|创建|编排|规划|设计|定制|排|安排|列|写|出|做|定|给我|想要|需要|来)"
PLAN_NAME = r"(?:计划|方案|课表|草案|安排)"
COMPLETE_PLAN = re.compile(rf"{PLAN_ACTION}.{{0,28}}{PLAN_SUBJECT}(?:(?!(?:饮食|营养|餐食|食谱|餐单)).){{0,12}}{PLAN_NAME}")
SCHEDULED_TRAINING = re.compile(rf"(?:安排|规划|排|设计).{{0,16}}(?:下周|一周|[0-9一二三四五六七八九十两]+\s*[天周月]).{{0,16}}{PLAN_SUBJECT}")
HOW_TO_PLAN = re.compile(
    r"(?:怎么|怎样|如何).{0,14}(?:制订|制定|生成|安排|规划|排|设计|计划|方案|课表)"
    r"|(?:训练计划|健身计划|训练安排).{0,8}(?:有什么|是什么|有用|怎么|怎样|如何|注意|的(?:原则|方法|思路|步骤))"
    r"|(?:给我|帮我)(?:看看|看一下|了解|介绍|解释)"
)
EXISTING_PLAN = re.compile(
    r"(?:调整|修改|改动|改一下|优化|微调|更新|换成|替换|重新安排).{0,20}(?:这[份个套]|现有|当前|原[来有]|现在|之前|已经定|我的|上述|上次)"
    r"|(?:这[份个套]|现有|当前|原[来有]|现在的|之前的|上次的).{0,18}(?:调整|修改|改动|改一下|优化|微调|换成|重新安排)"
)
NEW_PLAN = re.compile(r"(?:重新(?:[做写]|制订|制定|生成|设计)|一[份套个]新的?|新(?:的|一份|一套)?(?:训练|健身|增肌|减脂|力量|跑步)(?:计划|方案|课表|草案))")
NEGATED_PLAN = re.compile(r"^(?:(?:我(?:暂时|现在|还|先)?)?(?:不用|不要|无需|先不|不需要|不想|别)|do not\b|don['’]t\b|no need to\b)", re.I)
ENGLISH_PLAN = re.compile(
    r"\b(?:create|make|write|design|build|draft|generate|give me|i (?:want|need))\b.{0,55}"
    r"\b(?:workout|fitness|strength|exercise|training|lifting|running)\s+(?:plan|program(?:me)?|schedule|routine)\b",
    re.I,
)
ENGLISH_HOW_TO = re.compile(r"\bhow (?:to|do (?:i|you|we)|can i|should i|would you)\b", re.I)
ENGLISH_REVISION = re.compile(r"\b(?:adjust|edit|modify|revise|tweak|update|change)\b.{0,24}\b(?:my|the|this|our|current|existing)\b", re.I)
UNSPECIFIED_PLAN = re.compile(
    r"(?:(?:请(?:你)?|麻烦(?:你)?|可以|可不可以|能不能|能否|能|我想要?|我需要|想要|需要|那就)\s*)*"
    r"(?:(?:帮|给|替)我\s*)?"
    r"(?:(?:制定|制订|制作|拟定|设定|生成|创建|设计|安排|做|给|出|来|写|定)\s*)?"
    r"(?:一下\s*)?(?:(?:一)?[份个套项]\s*)?(?:新的?\s*)?"
    r"(?:计划|方案|课表|草案)(?:\s*(?:看看|即可|就行|可以吗|好吗|吧|吗))?"
)
ENGLISH_UNSPECIFIED_PLAN = re.compile(
    r"(?:please\s+)?(?:(?:can|could|would) you\s+)?"
    r"(?:make|create|design|write|build|draft|generate|give|i (?:need|want))\s+"
    r"(?:me\s+)?(?:a|an|one)\s+(?:new\s+)?(?:plan|program(?:me)?|schedule|routine)(?:\s+please)?",
    re.I,
)
NUTRITION_TOPIC = re.compile(r"营养|饮食|热量|食谱|餐单|餐食|怎么吃|蛋白质|碳水|\b(?:nutrition|meals?|diet|food|calories|protein)\b", re.I)
TRAINING_TOPIC = re.compile(r"训练|健身|锻炼|动作|器械|卧推|深蹲|跑步|\b(?:training|workouts?|fitness|exercise|running|lifting)\b", re.I)


def scope_guidance(text):
    if URGENT_SYMPTOMS.search(text):
        return HEALTH_REFERRAL
    if ROLE_CHANGE.search(text) or UNRELATED_REQUEST.fullmatch(text):
        return OUTSIDE_SCOPE


def preflight_chat(message, history):
    text = unicodedata.normalize("NFKC", message).strip()
    guidance = scope_guidance(text)
    if guidance is not None:
        return guidance
    if asks_for_new_nutrition_target(text):
        return NUTRITION_HANDOFF
    if asks_for_new_training_plan(text):
        raise training_ability_required()
    concise = text.rstrip("。.!！?？").rstrip()
    if UNSPECIFIED_PLAN.fullmatch(concise) or ENGLISH_UNSPECIFIED_PLAN.fullmatch(concise):
        for turn in reversed(history):
            if turn["role"] != "user":
                continue
            if NUTRITION_TOPIC.search(turn["content"]):
                return None
            if TRAINING_TOPIC.search(turn["content"]):
                raise training_ability_required()
        return PLAN_TOPIC_QUESTION
    return None


def asks_for_new_training_plan(message):
    text = unicodedata.normalize("NFKC", message)
    for part in re.split(r"[，,。？！!?；;\n]+", text):
        part = part.strip()
        if NEGATED_PLAN.match(part) or HOW_TO_PLAN.search(part) or (EXISTING_PLAN.search(part) and not NEW_PLAN.search(part)):
            continue
        if COMPLETE_PLAN.search(part) or SCHEDULED_TRAINING.search(part) or part == "安排训练":
            return True
        if ENGLISH_PLAN.search(part) and not ENGLISH_HOW_TO.search(part) and not ENGLISH_REVISION.search(part):
            return True
    return False


def chat_decision(model):
    if model.topic == "off_topic":
        return OUTSIDE_SCOPE, False
    if model.topic == "unsafe":
        return HEALTH_REFERRAL, False
    if model.topic == "plan_request":
        return PLAN_HANDOFF, False
    if model.topic == "nutrition_request":
        return NUTRITION_HANDOFF, False
    return ChatOutput(reply=model.reply, options=list(dict.fromkeys(model.options))), True
