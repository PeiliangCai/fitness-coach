from typing import Annotated, Literal

from fastapi import APIRouter, Request
from pydantic import Field

from ..accounts.routes import Account
from ..api.dependencies import Db
from ..api.errors import ApiError
from ..api.models import RequestModel
from .ledger import MICROS_PER_YUAN, wallet_view

router = APIRouter(prefix="/wallet")


class Preferences(RequestModel):
    auto_paid_meals: bool


class Purchase(RequestModel):
    platform: Literal["ios", "android"]
    signed_transaction: Annotated[str, Field(min_length=1, max_length=65_536)] | None = None


@router.get("")
def wallet(db: Db, user_id: Account):
    with db.write() as connection:
        return wallet_view(connection, user_id)


@router.post("/preferences")
def preferences(data: Preferences, db: Db, user_id: Account):
    with db.write() as connection:
        connection.execute("UPDATE accounts SET auto_paid_meals = ? WHERE id = ?", (int(data.auto_paid_meals), user_id))
        return wallet_view(connection, user_id)


@router.get("/products")
def products(request: Request, user_id: Account):
    apple = request.app.state.apple_purchases
    wechat = request.app.state.wechat
    ios_products = [
        {"platform": "ios", "productId": product_id, "creditedCny": amount / MICROS_PER_YUAN}
        for product_id, amount in sorted(apple.products.items())
    ] if apple else []
    android_products = [
        {"platform": "android", "productId": product_id, "title": product.title,
         "creditedCny": product.credited / MICROS_PER_YUAN, "priceCny": product.price_fen / 100}
        for product_id, product in sorted(wechat.products.items())
    ] if wechat else []
    return {"products": ios_products + android_products}


@router.post("/purchases")
def purchase(data: Purchase, request: Request, db: Db, user_id: Account):
    verifier = request.app.state.apple_purchases
    if data.platform == "android" or verifier is None:
        raise ApiError(503, "PURCHASE_NOT_CONFIGURED", "当前平台的充值渠道尚未开通。")
    if data.signed_transaction is None:
        raise ApiError(422, "PURCHASE_REQUIRED", "请提交平台签名的购买凭证。")
    return verifier.redeem(db, user_id, data.signed_transaction)
