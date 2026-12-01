import os

import uvicorn

from .app import create_app, is_loopback
from .settings import Settings


def main():
    settings = Settings.from_environment()
    host = os.getenv("FITNESS_HOST", "127.0.0.1")
    if settings.local_providers and not is_loopback(host):
        raise SystemExit("本机开发和测试模式须绑定环回 IP")
    uvicorn.run(create_app(settings), host=host, port=int(os.getenv("FITNESS_PORT", "8000")), proxy_headers=False)


if __name__ == "__main__":
    main()
