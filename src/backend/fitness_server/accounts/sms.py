import hmac
import json
import os
import secrets

from ..api.errors import ApiError

SMS_TTL = 300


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
            body = self.client.send_sms_verify_code_with_options(SendSmsVerifyCodeRequest(
                phone_number=phone[3:], country_code="86", out_id=request_id,
                sign_name=self.sign, template_code=self.template, scheme_name=self.scheme,
                template_param=self.template_parameters, code_length=6, code_type=1,
                valid_time=SMS_TTL, duplicate_policy=1, return_verify_code=False, auto_retry=0,
            ), self.runtime).body
        except Exception as error:
            raise ApiError(503, "SMS_PROVIDER_UNAVAILABLE", "短信服务暂时不可用，请稍后重试。", True) from error
        if body.code != "OK" or body.success is not True:
            raise ApiError(503, "SMS_SEND_FAILED", "短信服务未接受发送请求，请稍后重试。", True)
        return None

    def verify(self, phone: str, request_id: str, code: str, code_digest: str | None):
        from alibabacloud_dypnsapi20170525.models import CheckSmsVerifyCodeRequest

        try:
            body = self.client.check_sms_verify_code_with_options(CheckSmsVerifyCodeRequest(
                phone_number=phone[3:], country_code="86", out_id=request_id,
                verify_code=code, scheme_name=self.scheme,
            ), self.runtime).body
        except Exception as error:
            raise ApiError(503, "SMS_PROVIDER_UNAVAILABLE", "短信核验暂时不可用，请稍后重试。", True) from error
        return bool(body.code == "OK" and body.success is True and body.model and body.model.verify_result == "PASS")


def sms_provider(local: bool):
    if local:
        return LocalSms()
    values = [os.getenv(name) for name in (
        "ALIBABA_CLOUD_ACCESS_KEY_ID", "ALIBABA_CLOUD_ACCESS_KEY_SECRET", "FITNESS_SMS_SIGN", "FITNESS_SMS_TEMPLATE",
    )]
    if all(values):
        return AliyunSms(*values)
    return None
