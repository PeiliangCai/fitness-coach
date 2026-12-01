# 训练搭档

供三位练友各自记录训练、体测和饮食，共享增肌训练计划。Android 内测包可安装，iOS 交付 Xcode 工程和云构建配置。Apple 开发者账号就绪后分发 TestFlight。

[内测交付与安装说明](plans/首版内测/内测交付.md)包括首次登录、测试服务、安装包和已验证的范围。

| 位置 | 内容 |
| --- | --- |
| [首版方案](plans/首版方案.md) | 产品范围、使用流程和技术选择 |
| [阶段计划](plans/首版内测/实施与验收.md) | 双端真机验收场景和 AI 对照评测 |
| [真实模型与新版界面验收](plans/首版内测/真实联调与交互改版.md) | AGICTO 双档测试、实际用量、Android 离线与通知、移动端视觉与冷启动 |
| [API 契约](contracts/api/v1.md) | 账号、同步、分享、教练和账本的数据格式 |
| [客户端运行说明](src/frontend/README.md) | Vue 3、TypeScript、Vite、Capacitor 和双端构建 |
| [服务端运行说明](src/backend/README.md) | 用 uv 和 Python 3.13 启动 FastAPI，配置 SQLite、短信、模型和验单 |
| [iOS 云构建](.github/workflows/build-ios.yml) | 手动触发的 macOS 模拟器构建 |
| [参考资料](references/资料索引.md) | 训练资料候选和技术服务的官方文档 |

前后端分别维护依赖、配置和测试，通过 HTTP API v1 交互。源代码在 `src/`，子阶段方案在 `plans/`，本次可下载的交付件在 `artifacts/内测/`。从源码压缩包也可按客户端说明独立构建两个手机平台。
