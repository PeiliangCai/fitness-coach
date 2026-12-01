import re
import secrets
import sqlite3
import time

from fastapi import APIRouter, Request, Response
from starlette.concurrency import run_in_threadpool

from ..accounts.routes import Account
from ..api.dependencies import Db
from ..api.errors import ApiError
from ..api.models import Identifier, RequestModel
from .ledger import MICROS_PER_YUAN, wallet_view
from .wechat import WechatRejected, unavailable

router = APIRouter(prefix="/wallet/wechat")


class PlaceOrder(RequestModel):
    product_id: Identifier
    request_id: Identifier


def get_provider(request):
    provider = request.app.state.wechat
    if provider is None:
        raise ApiError(503, "PURCHASE_NOT_CONFIGURED", "微信充值尚未开通。")
    return provider


def find_order(connection, order_id, user_id=None):
    if user_id is None:
        row = connection.execute("SELECT * FROM wechat_orders WHERE id = ?", (order_id,)).fetchone()
    else:
        row = connection.execute("SELECT * FROM wechat_orders WHERE id = ? AND user_id = ?", (order_id, user_id)).fetchone()
    if row is None:
        raise ApiError(404, "PURCHASE_ORDER_NOT_FOUND", "找不到该充值订单。")
    return row


def check_provider(provider, order):
    if (order["app_id"], order["merchant_id"]) != (provider.app_id, provider.merchant_id):
        raise ApiError(503, "WECHAT_CONFIGURATION_ERROR", "该订单需由下单时的商户配置核对。")


def purchase_view(db, order, provider=None):
    result = {
        "orderId": order["id"], "status": order["state"],
        "priceCny": order["price_fen"] / 100, "creditedCny": order["credited"] / MICROS_PER_YUAN,
    }
    if order["state"] == "paid":
        with db.write() as connection:
            result["wallet"] = wallet_view(connection, order["user_id"])
    if provider and order["state"] == "pending" and order["prepay_id"] and order["expires_at"] > time.time():
        result["payment"] = provider.sdk_parameters(order)
    return result


def apply_transaction(db, order_id, payment):
    with db.write() as connection:
        order = find_order(connection, order_id)
        state = payment.get("trade_state")
        if (
            payment.get("out_trade_no") != order["id"] or payment.get("appid") != order["app_id"]
            or payment.get("mchid") != order["merchant_id"]
            or payment.get("trade_type") not in {None, "APP"}
        ):
            raise ApiError(400, "WECHAT_ORDER_MISMATCH", "微信交易与原充值订单信息不一致。")
        if state == "SUCCESS":
            amount = payment.get("amount")
            transaction = payment.get("transaction_id")
            if (
                not isinstance(amount, dict) or type(amount.get("total")) is not int
                or amount["total"] != order["price_fen"] or amount.get("currency") != "CNY"
                or not isinstance(transaction, str) or not re.fullmatch(r"[0-9]{1,32}", transaction)
            ):
                raise ApiError(400, "WECHAT_ORDER_MISMATCH", "微信交易金额、币种或标识未通过核对。")
            if order["state"] == "paid" and transaction == order["wechat_transaction_id"]:
                return order
            if order["state"] != "pending":
                raise ApiError(409, "WECHAT_ORDER_MISMATCH", "微信交易与已保存的订单状态不一致。")
            try:
                connection.execute("UPDATE wechat_orders SET state = 'paid', wechat_transaction_id = ? WHERE id = ?", (transaction, order_id))
            except sqlite3.IntegrityError as error:
                raise ApiError(409, "WECHAT_ORDER_MISMATCH", "该微信交易已关联其他订单。") from error
            connection.execute(
                "INSERT INTO wallet_ledger VALUES (?, 'purchase', ?, 'paid', '', ?)",
                (order["user_id"], f"wechat:{transaction}", order["credited"]),
            )
        elif state in {"CLOSED", "REFUND", "REVOKED", "PAYERROR"} and order["state"] == "pending":
            connection.execute("UPDATE wechat_orders SET state = 'closed' WHERE id = ?", (order_id,))
        elif state not in {"NOTPAY", "USERPAYING", "CLOSED", "REFUND", "REVOKED", "PAYERROR"}:
            raise unavailable()
        return find_order(connection, order_id)


def refresh_order(db, provider, order):
    if order["state"] != "pending":
        return order
    check_provider(provider, order)
    expired = time.time() >= order["expires_at"]
    try:
        payment = provider.query(order)
    except WechatRejected as error:
        if str(error) != "ORDER_NOT_EXIST":
            raise unavailable() from error
        if not expired:
            return order
        with db.write() as connection:
            connection.execute("UPDATE wechat_orders SET state = 'closed' WHERE id = ? AND state = 'pending'", (order["id"],))
            return find_order(connection, order["id"])
    current = apply_transaction(db, order["id"], payment)
    if expired and current["state"] == "pending" and payment.get("trade_state") == "NOTPAY":
        try:
            provider.close(current)
        except WechatRejected as error:
            if str(error) not in {"ORDERPAID", "ORDERCLOSED"}:
                raise unavailable() from error
        try:
            payment = provider.query(current)
        except WechatRejected as error:
            raise unavailable() from error
        current = apply_transaction(db, order["id"], payment)
    return current


@router.post("/orders")
def place_order(data: PlaceOrder, request: Request, db: Db, user_id: Account):
    provider = get_provider(request)
    with db.write() as connection:
        order = connection.execute("SELECT * FROM wechat_orders WHERE user_id = ? AND request_id = ?", (user_id, data.request_id)).fetchone()
        if order is None:
            product = provider.products.get(data.product_id)
            if product is None:
                raise ApiError(404, "PURCHASE_PRODUCT_NOT_FOUND", "该充值商品当前不可用。")
            order_id = secrets.token_hex(16)
            connection.execute(
                "INSERT INTO wechat_orders (id, user_id, request_id, product_id, title, price_fen, credited, app_id, merchant_id, expires_at, state) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
                (order_id, user_id, data.request_id, data.product_id, product.title, product.price_fen, product.credited,
                 provider.app_id, provider.merchant_id, int(time.time()) + 20 * 60),
            )
            order = find_order(connection, order_id, user_id)
        elif order["product_id"] != data.product_id:
            raise ApiError(409, "PURCHASE_REQUEST_MISMATCH", "该购买请求已关联另一件商品。")
    if order["state"] != "pending" or order["expires_at"] <= time.time():
        return purchase_view(db, refresh_order(db, provider, order))
    check_provider(provider, order)
    if not order["prepay_id"]:
        try:
            prepay = provider.create(order)
        except WechatRejected as error:
            if str(error) not in {"ORDERPAID", "OUT_TRADE_NO_USED", "ORDERCLOSED"}:
                raise unavailable() from error
            return purchase_view(db, refresh_order(db, provider, order))
        with db.write() as connection:
            connection.execute(
                "UPDATE wechat_orders SET prepay_id = ? WHERE id = ? AND state = 'pending' AND prepay_id IS NULL", (prepay, order["id"]),
            )
            order = find_order(connection, order["id"], user_id)
    return purchase_view(db, order, provider)


@router.get("/orders/{order_id}")
def order_status(order_id: Identifier, request: Request, db: Db, user_id: Account):
    provider = get_provider(request)
    with db.connect() as connection:
        order = find_order(connection, order_id, user_id)
    return purchase_view(db, refresh_order(db, provider, order))


def verify_notification(provider, db, headers, body):
    event = provider.notification(headers, body)
    order_id = event.get("out_trade_no")
    if not isinstance(order_id, str) or not re.fullmatch(r"[0-9a-f]{32}", order_id):
        raise ApiError(400, "WECHAT_NOTIFICATION_INVALID", "微信通知缺少有效的订单号。")
    apply_transaction(db, order_id, event)


@router.post("/notify", status_code=204)
async def wechat_notify(request: Request, db: Db):
    provider = get_provider(request)
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 65_536:
            raise ApiError(413, "WECHAT_NOTIFICATION_INVALID", "微信通知超过接收容量。")
        body.extend(chunk)
    await run_in_threadpool(verify_notification, provider, db, request.headers, bytes(body))
    return Response(status_code=204)
