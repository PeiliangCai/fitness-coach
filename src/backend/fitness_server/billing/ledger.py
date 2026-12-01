from datetime import datetime
from zoneinfo import ZoneInfo

from ..api.errors import ApiError

MICROS_PER_YUAN = 1_000_000
MONTHLY_GIFT = 10 * MICROS_PER_YUAN
ZONE = ZoneInfo("Asia/Shanghai")


def billing_month():
    return datetime.now(ZONE).strftime("%Y-%m")


def wallet_amounts(connection, user_id, month):
    connection.execute(
        "INSERT OR IGNORE INTO wallet_ledger VALUES (?, 'monthly_gift', ?, 'gift', ?, ?)",
        (user_id, month, month, MONTHLY_GIFT),
    )
    gift, paid = connection.execute(
        "SELECT coalesce(sum(CASE WHEN bucket = 'gift' AND month = ? THEN amount END), 0), "
        "coalesce(sum(CASE WHEN bucket = 'paid' THEN amount END), 0) FROM wallet_ledger WHERE user_id = ?",
        (month, user_id),
    ).fetchone()
    held_gift, held_paid = connection.execute(
        "SELECT coalesce(sum(CASE WHEN gift_month = ? THEN hold_gift END), 0), coalesce(sum(hold_paid), 0) "
        "FROM ai_tasks WHERE user_id = ? AND state IN ('running', 'usage_pending')",
        (month, user_id),
    ).fetchone()
    auto_paid = connection.execute("SELECT auto_paid_meals FROM accounts WHERE id = ?", (user_id,)).fetchone()[0]
    return gift - held_gift, paid - held_paid, bool(auto_paid)


def wallet_view(connection, user_id):
    gift, paid, auto_paid = wallet_amounts(connection, user_id, billing_month())
    return {"giftCny": gift / MICROS_PER_YUAN, "paidCny": paid / MICROS_PER_YUAN, "autoPaidMeals": auto_paid}


def funds_for_task(connection, user_id, month, kind, tier, maximum):
    gift, paid, auto_paid = wallet_amounts(connection, user_id, month)
    eligible_gift = min(gift, maximum) if tier == "basic" else 0
    eligible_paid = 0 if kind == "meal" and tier == "basic" and not auto_paid else paid
    required_paid = maximum - eligible_gift
    if eligible_paid < required_paid:
        raise ApiError(402, "INSUFFICIENT_FUNDS", "可用额度不足，记录会继续保存。")
    return eligible_gift, required_paid


def charge_task(connection, task, cost):
    gift = min(task["hold_gift"], cost)
    paid = cost - gift
    if paid > task["hold_paid"]:
        raise ValueError("任务实际用量超出已预留额度")
    for bucket, month, amount in (("gift", task["gift_month"], gift), ("paid", "", paid)):
        if amount:
            connection.execute(
                "INSERT INTO wallet_ledger VALUES (?, 'ai_task', ?, ?, ?, ?)",
                (task["user_id"], task["task_id"], bucket, month, -amount),
            )
