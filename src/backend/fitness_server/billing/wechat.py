import base64
import binascii
import json
import os
import re
import secrets
import time
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from cryptography import x509
from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from ..api.errors import ApiError
from ..storage.database import json_text
from .ledger import MICROS_PER_YUAN, ZONE

HOST = "https://api.mch.weixin.qq.com"
ORDER_PATH = "/v3/pay/transactions/out-trade-no"


@dataclass(frozen=True)
class WechatProduct:
    title: str
    price_fen: int
    credited: int


class WechatRejected(Exception):
    pass


def unavailable():
    return ApiError(503, "WECHAT_UNAVAILABLE", "暂时无法核对微信订单，请沿用原订单重试。", True)


def configured_products(source):
    source = json.loads(source, parse_float=Decimal, parse_int=Decimal)
    if not isinstance(source, dict) or not source:
        raise ValueError("FITNESS_WECHAT_PRODUCTS_JSON 须按商品 ID 配置价格和到账额")
    products = {}
    for product_id, item in source.items():
        try:
            if not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}", product_id) or not isinstance(item, dict):
                raise ValueError()
            title = item["title"]
            if not isinstance(title, str) or not 1 <= len(title.strip().encode()) <= 127:
                raise ValueError()
            price_fen = amount_units(item["priceCny"], 100)
            credit = amount_units(item["creditedCny"], MICROS_PER_YUAN)
            products[product_id] = WechatProduct(title.strip(), price_fen, credit)
        except (InvalidOperation, KeyError, ValueError) as error:
            raise ValueError("微信商品须配置 title、精确到分的 priceCny 及定点 creditedCny") from error
    return products


def amount_units(value, scale):
    if not isinstance(value, (str, Decimal)):
        raise ValueError()
    total = Decimal(value) * scale
    if not total.is_finite() or not 0 < total <= 10_000 * scale or total != total.to_integral_value():
        raise ValueError()
    return int(total)


class WechatPay:
    def __init__(self, app_id, merchant_id, merchant_serial, private_key, platform_id, platform_key, api_key, notify_url, products):
        self.app_id = app_id
        self.merchant_id = merchant_id
        self.merchant_serial = merchant_serial
        self.private_key = private_key
        self.platform_id = platform_id
        self.platform_key = platform_key
        self.api_key = api_key
        self.notify_url = notify_url
        self.products = products

    def sign(self, message):
        return base64.b64encode(self.private_key.sign(message, padding.PKCS1v15(), hashes.SHA256())).decode()

    def verify(self, headers, body):
        try:
            serial = headers["Wechatpay-Serial"]
            timestamp = headers["Wechatpay-Timestamp"]
            nonce = headers["Wechatpay-Nonce"]
            signature = base64.b64decode(headers["Wechatpay-Signature"], validate=True)
            if serial != self.platform_id or not re.fullmatch(r"[0-9]{1,12}", timestamp) or abs(time.time() - int(timestamp)) > 300:
                return False
            message = f"{timestamp}\n{nonce}\n".encode() + body + b"\n"
            self.platform_key.verify(signature, message, padding.PKCS1v15(), hashes.SHA256())
            return True
        except (KeyError, ValueError, binascii.Error, InvalidSignature):
            return False

    def call(self, method, target, data=None):
        nonce, timestamp = secrets.token_hex(16), str(int(time.time()))
        body = json_text(data).encode() if data is not None else b""
        message = f"{method}\n{target}\n{timestamp}\n{nonce}\n".encode() + body + b"\n"
        signature = self.sign(message)
        authorization = (
            f'WECHATPAY2-SHA256-RSA2048 mchid="{self.merchant_id}",nonce_str="{nonce}",'
            f'timestamp="{timestamp}",serial_no="{self.merchant_serial}",signature="{signature}"'
        )
        try:
            with httpx.Client(timeout=httpx.Timeout(8, connect=3), trust_env=False, follow_redirects=False) as http:
                response = http.request(method, HOST + target, headers={
                    "Authorization": authorization, "Wechatpay-Serial": self.platform_id,
                    "Accept": "application/json", "Content-Type": "application/json",
                }, content=body)
            # 关单的 204 不提供交易状态，后续仍用带签名的查单结果确认。
            if response.status_code == 204 and target.endswith("/close") and not response.content:
                return {}
            if not self.verify(response.headers, response.content):
                raise unavailable()
            payload = response.json()
            if not isinstance(payload, dict):
                raise unavailable()
            if response.status_code != 200:
                code = payload.get("code")
                if code in {"ORDERPAID", "OUT_TRADE_NO_USED", "ORDER_NOT_EXIST", "ORDERCLOSED"}:
                    raise WechatRejected(code)
                if response.status_code in {400, 401, 403}:
                    raise ApiError(503, "WECHAT_CONFIGURATION_ERROR", "微信商户或商品尚未正确配置。")
                raise unavailable()
            return payload
        except (ValueError, httpx.HTTPError) as error:
            raise unavailable() from error

    def create(self, order):
        result = self.call("POST", "/v3/pay/transactions/app", {
            "appid": order["app_id"], "mchid": order["merchant_id"],
            "description": order["title"], "out_trade_no": order["id"], "notify_url": self.notify_url,
            "time_expire": datetime.fromtimestamp(order["expires_at"], ZONE).isoformat(timespec="seconds"),
            "amount": {"total": order["price_fen"], "currency": "CNY"},
        })
        prepay = result.get("prepay_id")
        if not isinstance(prepay, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", prepay):
            raise unavailable()
        return prepay

    def query(self, order):
        return self.call("GET", f"{ORDER_PATH}/{order['id']}?mchid={order['merchant_id']}")

    def close(self, order):
        return self.call("POST", f"{ORDER_PATH}/{order['id']}/close", {"mchid": order["merchant_id"]})

    def sdk_parameters(self, order):
        nonce, timestamp = secrets.token_hex(16), str(int(time.time()))
        message = f"{order['app_id']}\n{timestamp}\n{nonce}\n{order['prepay_id']}\n"
        return {
            "appId": order["app_id"], "partnerId": order["merchant_id"], "prepayId": order["prepay_id"],
            "packageValue": "Sign=WXPay", "nonceStr": nonce, "timeStamp": timestamp, "sign": self.sign(message.encode()),
        }

    def notification(self, headers, body):
        if not self.verify(headers, body):
            raise ApiError(401, "WECHAT_SIGNATURE_INVALID", "微信通知签名无法核验。")
        try:
            notice = json.loads(body)
            resource = notice["resource"]
            if notice["event_type"] != "TRANSACTION.SUCCESS" or resource["algorithm"] != "AEAD_AES_256_GCM":
                raise ValueError("unsupported event")
            plaintext = AESGCM(self.api_key).decrypt(
                resource["nonce"].encode(), base64.b64decode(resource["ciphertext"], validate=True),
                resource.get("associated_data", "").encode(),
            )
            document = json.loads(plaintext)
            if not isinstance(document, dict) or document.get("trade_state") != "SUCCESS":
                raise ValueError("invalid transaction")
            return document
        except (AttributeError, KeyError, TypeError, ValueError, binascii.Error, InvalidTag) as error:
            raise ApiError(400, "WECHAT_NOTIFICATION_INVALID", "微信通知内容无法核验。") from error


def wechat_pay(mode):
    if mode != "production":
        return None
    names = (
        "FITNESS_WECHAT_APP_ID", "FITNESS_WECHAT_MERCHANT_ID", "FITNESS_WECHAT_MERCHANT_SERIAL",
        "FITNESS_WECHAT_MERCHANT_KEY_PATH", "FITNESS_WECHAT_PLATFORM_KEY_ID", "FITNESS_WECHAT_PLATFORM_KEY_PATH",
        "FITNESS_WECHAT_API_V3_KEY", "FITNESS_WECHAT_NOTIFY_URL", "FITNESS_WECHAT_PRODUCTS_JSON",
    )
    values = [os.getenv(name) for name in names]
    if not all(values):
        return None
    app_id, merchant_id, serial, merchant_path, platform_id, platform_path, api_key, notify_url, products = values
    address = urlsplit(notify_url)
    if (
        not re.fullmatch(r"wx[a-zA-Z0-9]{10,30}", app_id) or not re.fullmatch(r"[0-9]{1,32}", merchant_id)
        or not re.fullmatch(r"[a-fA-F0-9]{1,64}", serial) or len(api_key.encode()) != 32
        or address.scheme != "https" or not address.hostname or address.username or address.password
        or address.query or address.fragment or not address.path.endswith("/api/v1/wallet/wechat/notify")
        or not re.fullmatch(r"[A-Za-z0-9_]{1,128}", platform_id)
    ):
        raise ValueError("微信商户、证书编号、APIv3 密钥或 HTTPS 回调地址配置无效")
    private_key = serialization.load_pem_private_key(Path(merchant_path).read_bytes(), None)
    key_data = Path(platform_path).read_bytes()
    if b"BEGIN CERTIFICATE" in key_data:
        certificate = x509.load_pem_x509_certificate(key_data)
        if format(certificate.serial_number, "X") != platform_id.upper():
            raise ValueError("平台证书与已配置的序列号不匹配")
        public_key = certificate.public_key()
        platform_id = platform_id.upper()
    else:
        public_key = serialization.load_pem_public_key(key_data)
    if not isinstance(private_key, rsa.RSAPrivateKey) or not isinstance(public_key, rsa.RSAPublicKey):
        raise ValueError("微信支付使用 RSA 商户私钥与平台公钥")
    return WechatPay(app_id, merchant_id, serial.upper(), private_key, platform_id, public_key,
                     api_key.encode(), notify_url, configured_products(products))
