import os
import re
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    mode: str
    db_path: Path
    allowed_phones: frozenset[str] = frozenset()
    cors_origins: tuple[str, ...] = ()

    @property
    def local_providers(self):
        return self.mode in {"development", "test"}

    @classmethod
    def from_environment(cls):
        mode = os.getenv("FITNESS_MODE", "production")
        if mode not in {"production", "sandbox", "development", "test"}:
            raise ValueError("FITNESS_MODE 须为 production、sandbox、development 或 test")
        db_path = os.getenv("FITNESS_DB_PATH")
        if mode == "test" and not db_path:
            raise ValueError("隔离测试须通过 FITNESS_DB_PATH 指定临时数据库")
        allowed = os.getenv("FITNESS_ALLOWED_PHONES", "") if mode != "test" else ""
        phones = frozenset(value.strip() for value in allowed.split(",") if value.strip())
        if any(not re.fullmatch(r"\+861[3-9][0-9]{9}", phone) for phone in phones):
            raise ValueError("FITNESS_ALLOWED_PHONES 必须是以逗号分隔的 +86 手机号")
        origins = tuple(origin.strip() for origin in os.getenv("FITNESS_CORS_ORIGINS", "").split(",") if origin.strip())
        if "*" in origins:
            raise ValueError("FITNESS_CORS_ORIGINS 应逐项指定允许的来源")
        return cls(mode, Path(db_path or f"data/{mode}.sqlite3").expanduser().resolve(), phones, origins)
