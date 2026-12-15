import hmac
import json
import os
import secrets

from ..api.errors import ApiError

SMS_TTL = 300
SMS_RESEND_SECONDS = 60


class SmsDeliveryUnknown(ApiError):
    def __init__(self):
        super().__init__(
            503, "SMS_DELIVERY_UNKNOWN",
            f"暂时无法确认短信是否送达。请等待 {SMS_RESEND_SECONDS} 秒后重新获取验证码。", True,
        )


def verification_unavailable():
    return ApiError(503, "SMS_VERIFICATION_UNAVAILABLE", "暂时无法核验验证码。请稍后重试，验证码失效后可重新获取。", True)


class LocalSms:
    def send(self, phone: str, request_id: str):
        return f"{secrets.randbelow(1_000_000):06d}"

    def verify(self, phone: str, request_id: str, code: str, code_digest: str | None):
        return bool(code_digest and hmac.compare_digest(code_digest, local_code_digest(request_id, code)))


def local_code_digest(request_id: str, code: str):
    return hmac.digest(request_id.encode(), code.encode(), "sha256").hex()


class AliyunSms:
    def __init__(self, access_id: str, access_secret: str, sign: str, template: str):
        from alibabacloud_dypnsapi20170525.client import Client
        from alibabacloud_tea_openapi.models import Config
        from alibabacloud_tea_util.models import RuntimeOptions

        self.client = Client(Config(
            access_key_id=access_id,
            access_key_secret=access_secret,
            security_token=os.getenv("ALIBABA_CLOUD_SECURITY_TOKEN"),
            endpoint="dypnsapi.aliyuncs.com",
        ))
        self.runtime = RuntimeOptions(autoretry=False, read_timeout=8000, connect_timeout=3000)
        self.sign = sign
        self.template = template
        self.scheme = os.getenv("FITNESS_SMS_SCHEME") or None
        self.template_parameters = os.getenv("FITNESS_SMS_TEMPLATE_PARAMETERS", '{"code":"##code##","min":"5"}')
        parameters = json.loads(self.template_parameters)
        if not isinstance(parameters, dict) or "##code##" not in parameters.values():
            raise ValueError("FITNESS_SMS_TEMPLATE_PARAMETERS 须包含动态验证码占位符 ##code##")

    def send(self, phone: str, request_id: str):
        from alibabacloud_dypnsapi20170525.models import SendSmsVerifyCodeRequest

        try:
            response = self.client.send_sms_verify_code_with_options(SendSmsVerifyCodeRequest(
                phone_number=phone[3:], country_code="86", out_id=request_id,
                sign_name=self.sign, template_code=self.template, scheme_name=self.scheme,
                template_param=self.template_parameters, code_length=6, code_type=1,
                valid_time=SMS_TTL, duplicate_policy=1, return_verify_code=False, auto_retry=0,
            ), self.runtime)
            body = response.body
        except Exception as error:
            raise SmsDeliveryUnknown() from error
        if getattr(response, "status_code", None) != 200:
            raise SmsDeliveryUnknown()
        code = getattr(body, "code", None)
        success = getattr(body, "success", None)
        if success is False or (isinstance(code, str) and code != "OK"):
            raise ApiError(503, "SMS_SEND_FAILED", f"短信服务未接受发送请求。请等待 {SMS_RESEND_SECONDS} 秒后重新获取。", True)
        if code != "OK" or success is not True:
            raise SmsDeliveryUnknown()
        return None

    def verify(self, phone: str, request_id: str, code: str, code_digest: str | None):
        from alibabacloud_dypnsapi20170525.models import CheckSmsVerifyCodeRequest

        try:
            response = self.client.check_sms_verify_code_with_options(CheckSmsVerifyCodeRequest(
                phone_number=phone[3:], country_code="86", out_id=request_id,
                verify_code=code, scheme_name=self.scheme,
            ), self.runtime)
            body = response.body
        except Exception as error:
            raise verification_unavailable() from error
        if (getattr(response, "status_code", None) != 200
                or getattr(body, "code", None) != "OK" or getattr(body, "success", None) is not True):
            raise verification_unavailable()
        model = getattr(body, "model", None)
        result = getattr(model, "verify_result", None)
        if not isinstance(result, str):
            raise verification_unavailable()
        return result == "PASS" and getattr(model, "out_id", None) in (None, "", request_id)


def aliyun_sms_credentials():
    values = tuple(os.getenv(name) for name in (
        "ALIBABA_CLOUD_ACCESS_KEY_ID", "ALIBABA_CLOUD_ACCESS_KEY_SECRET", "FITNESS_SMS_SIGN", "FITNESS_SMS_TEMPLATE",
    ))
    return values if all(values) else None


def sms_provider(local: bool):
    if local:
        return LocalSms()
    credentials = aliyun_sms_credentials()
    return AliyunSms(*credentials) if credentials else None
