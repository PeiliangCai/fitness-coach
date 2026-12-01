import hashlib
import json
import os
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path
from uuid import UUID

from appstoreserverlibrary.models.Environment import Environment
from appstoreserverlibrary.models.InAppOwnershipType import InAppOwnershipType
from appstoreserverlibrary.models.Type import Type
from appstoreserverlibrary.signed_data_verifier import SignedDataVerifier, VerificationException, VerificationStatus

from ..api.errors import ApiError
from .ledger import MICROS_PER_YUAN, wallet_view


@dataclass(frozen=True)
class VerifiedPurchase:
    transaction_id: str
    product_id: str
    credited: int


def configured_products(source):
    products = json.loads(source, parse_float=Decimal, parse_int=Decimal)
    if not isinstance(products, dict) or not products:
        raise ValueError("FITNESS_APPLE_PRODUCTS_JSON 须按商品 ID 配置到账人民币金额")
    amounts = {}
    for product, value in products.items():
        try:
            if not isinstance(value, (str, Decimal)):
                raise ValueError()
            micros = Decimal(value) * MICROS_PER_YUAN
            if not micros.is_finite() or not 0 < micros <= 10_000 * MICROS_PER_YUAN or micros != micros.to_integral_value():
                raise ValueError()
            amounts[product] = int(micros)
        except (InvalidOperation, ValueError) as error:
            raise ValueError("FITNESS_APPLE_PRODUCTS_JSON 的到账金额需为大于零的定点人民币元") from error
    return amounts


class ApplePurchases:
    def __init__(self, mode: str, bundle_id: str, apple_id: int | None, root_certificates, products):
        self.environment = Environment.SANDBOX if mode == "sandbox" else Environment.PRODUCTION
        self.verifier = SignedDataVerifier(root_certificates, True, self.environment, bundle_id, apple_id)
        self.products = products

    def verify(self, signed_transaction: str, user_id: str):
        invalid = ApiError(400, "INVALID_PURCHASE", "购买凭证未通过验证。")
        try:
            transaction = self.verifier.verify_and_decode_signed_transaction(signed_transaction)
        except VerificationException as error:
            if error.status == VerificationStatus.RETRYABLE_VERIFICATION_FAILURE:
                raise ApiError(503, "PURCHASE_VERIFICATION_UNAVAILABLE", "暂时无法核对购买凭证，请用原凭证重试。", True) from error
            raise invalid from error
        try:
            account_matches = UUID(transaction.appAccountToken or "") == UUID(user_id)
        except ValueError:
            account_matches = False
        if not account_matches:
            raise ApiError(403, "PURCHASE_ACCOUNT_MISMATCH", "该购买凭证未绑定当前账号。")
        if (
            transaction.environment != self.environment or transaction.type != Type.CONSUMABLE
            or transaction.inAppOwnershipType != InAppOwnershipType.PURCHASED or transaction.quantity != 1
            or transaction.revocationDate is not None or not transaction.transactionId
            or not transaction.transactionId.isdigit() or len(transaction.transactionId) > 128
            or transaction.productId not in self.products
        ):
            raise invalid
        return VerifiedPurchase(transaction.transactionId, transaction.productId, self.products[transaction.productId])

    def redeem(self, db, user_id, signed_transaction):
        environment = self.environment.value
        digest = hashlib.sha256(signed_transaction.encode()).hexdigest()
        with db.write() as connection:
            original = connection.execute(
                "SELECT * FROM purchases WHERE platform = 'ios' AND environment = ? AND jws_digest = ?",
                (environment, digest),
            ).fetchone()
            if original:
                return purchase_result(connection, user_id, original)

        receipt = self.verify(signed_transaction, user_id)
        with db.write() as connection:
            key = (environment, receipt.transaction_id)
            connection.execute(
                "INSERT INTO purchases VALUES ('ios', ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(platform, environment, transaction_id) DO NOTHING",
                (*key, user_id, receipt.product_id, receipt.credited, digest),
            )
            row = connection.execute(
                "SELECT * FROM purchases WHERE platform = 'ios' AND environment = ? AND transaction_id = ?", key,
            ).fetchone()
            if row["user_id"] != user_id:
                raise ApiError(403, "PURCHASE_ACCOUNT_MISMATCH", "该购买凭证未绑定当前账号。")
            connection.execute(
                "INSERT OR IGNORE INTO wallet_ledger VALUES (?, 'purchase', ?, 'paid', '', ?)",
                (user_id, f"ios:{environment}:{receipt.transaction_id}", row["credited"]),
            )
            return purchase_result(connection, user_id, row)


def purchase_result(connection, user_id, row):
    if row["user_id"] != user_id:
        raise ApiError(403, "PURCHASE_ACCOUNT_MISMATCH", "该购买凭证未绑定当前账号。")
    return {
        "transactionId": row["transaction_id"],
        "creditedCny": row["credited"] / MICROS_PER_YUAN,
        "wallet": wallet_view(connection, user_id),
    }


def apple_purchases(mode):
    if mode not in {"production", "sandbox"}:
        return None
    bundle_id = os.getenv("FITNESS_APPLE_BUNDLE_ID")
    product_json = os.getenv("FITNESS_APPLE_PRODUCTS_JSON")
    roots = os.getenv("FITNESS_APPLE_ROOT_CERTIFICATES")
    app_id = os.getenv("FITNESS_APPLE_APP_ID")
    if not (bundle_id and product_json and roots) or (mode == "production" and not app_id):
        return None
    certificates = [Path(path).read_bytes() for path in roots.split(os.pathsep) if path]
    if not certificates:
        raise ValueError("FITNESS_APPLE_ROOT_CERTIFICATES 须列出 Apple 根证书路径")
    return ApplePurchases(mode, bundle_id, int(app_id) if app_id else None, certificates, configured_products(product_json))
