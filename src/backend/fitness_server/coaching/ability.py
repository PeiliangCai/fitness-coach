import re
import unicodedata

from ..api.errors import ApiError
from .models import TrainingAbility

INTAKE_MESSAGE = "请先在制定训练计划的流程里确认当前训练能力。有训练基础时，说明一个最近能完成的动作。"

LEVEL_DESCRIPTIONS = (
    ("returning", r"returning|(?:正在)?(?:恢复|重新开始)训练|停练(?:了|过)?|停训"),
    ("beginner", r"beginner|novice|初学(?:者)?|新手|零基础|刚(?:刚)?开始(?:规律)?(?:训练|健身)|(?:没有|没什么)训练(?:经验|基础)"),
    ("regular", r"regular|experienced|有(?:一定)?(?:训练)?基础|已有训练经验|(?:一直在|一直)?规律训练|经常训练"),
)
NO_CURRENT_BASELINE = re.compile(
    r"(?:没有|暂无|没有可用的|无可用的).{0,18}(?:近期(?:表现|记录|基线|数据)|可参考的(?:表现|记录|数据|基线))"
    r"|(?:没有|暂无)(?:可参考的|可用的)?(?:训练)?基线"
    r"|\b(?:no recent (?:baseline|training|performance)|nothing recent to use)\b",
    re.I,
)
PERFORMANCE_PLACEHOLDERS = frozenset({
    "暂不补充", "无", "没有", "略", "跳过", "不清楚", "不确定", "不知道", "不记得", "没有记录", "不知道重量",
    "有基础", "我有基础", "有训练基础", "有一定基础", "有训练经验", "已有训练经验", "规律训练", "一直在规律训练",
    "正在恢复训练", "恢复训练", "随便", "等等", "就这样", "不方便说",
    "na", "none", "unknown", "notsure", "dontknow", "regular", "experienced", "returning",
})
MOVEMENT = r"(?:卧推|俯卧撑|深蹲|蹲起|划船|硬拉|引体|推举|下拉|弯举|弓步|箭步|臀桥|平板支撑|卷腹|倒立|腿举|跳绳|跑步|跳箱|bench press|push[- ]?ups?|squats?|deadlifts?|pull[- ]?ups?|planks?|lunges?|rows?)"
WORKING_PERFORMANCE = re.compile(
    rf"{MOVEMENT}.{{0,24}}(?:\d+(?:\.\d+)?\s*(?:kg|公斤|千克|磅|lbs?|次|个|秒|min|reps?)|(?:组|次)\d+|[x×*]\s*\d+)"
    rf"|(?:能做|能完成|可做|可完成|做得了|熟悉|可以做|能独立做|做过|完成了|最近练过).{{0,16}}{MOVEMENT}"
    rf"|{MOVEMENT}.{{0,14}}(?:动作稳定|动作熟悉|用弹力带辅助|需辅助|需扶|没问题|不吃力)",
    re.I,
)
FUTURE_ONLY = re.compile(r"目标|计划|希望|想要|想练到|准备|打算|预计|极限|1\s*rm|\bpr\b", re.I)


def training_ability_required():
    return ApiError(422, "TRAINING_ABILITY_REQUIRED", INTAKE_MESSAGE)


def normalized(text):
    return unicodedata.normalize("NFKC", text or "").strip()


def describes_performance(text):
    text = normalized(text).strip(" 。.!！?？")
    word = "".join(character for character in text if character.isalnum()).casefold()
    return (
        bool(word)
        and word not in PERFORMANCE_PLACEHOLDERS
        and not NO_CURRENT_BASELINE.fullmatch(text)
    )


def legacy_training_ability(experience, strength):
    descriptions = [normalized(experience), normalized(strength)]
    level = next((
        level
        for text in descriptions
        for level, description in LEVEL_DESCRIPTIONS
        if re.match(rf"(?:我(?:是|有|已|刚)?\s*)?(?:{description})(?=$|[，,。！!；;\s]|\d)", text, re.I)
    ), None)
    if level == "beginner":
        return TrainingAbility(level=level)
    if level == "returning" and any(NO_CURRENT_BASELINE.search(text) for text in descriptions):
        return TrainingAbility(level=level, needsReassessment=True)
    for text in (descriptions[1], descriptions[0]):
        if any(
            WORKING_PERFORMANCE.search(clause) and not FUTURE_ONLY.search(clause)
            for clause in re.split(r"[。；;！!\n]", text)
        ):
            return TrainingAbility(level=level or "regular", recentPerformance=text[:1200])
    return None


def resolve_training_ability(provided, preferences):
    if provided is None:
        return legacy_training_ability(preferences.get("experience"), preferences.get("strength"))
    if provided.level == "beginner" or provided.needs_reassessment:
        return provided
    report = provided.recent_performance
    if (provided.level == "returning" and NO_CURRENT_BASELINE.search(normalized(report))
            and not WORKING_PERFORMANCE.search(normalized(report))):
        return TrainingAbility(level="returning", needsReassessment=True)
    return provided if describes_performance(report) else None
