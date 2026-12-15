# 健身教练服务端

FastAPI 提供短信注册与登录、计划和实绩同步、训练模板分享、AI 任务及额度账本。Python 3.10 或更新版本和 SQLite 即可独立运行。客户端通过同一套 v1 接口访问。 [移动端 API v1](../../contracts/api/v1.md)

## 本机运行

安装 uv 后，从项目根目录进入 `src/backend`。`.python-version` 选择 Python 3.13，可随该系列的补丁版本更新。uv 按 `uv.lock` 同步依赖。 [uv 安装说明](https://docs.astral.sh/uv/getting-started/installation/)

```bash
cd src/backend
uv sync --locked
FITNESS_MODE=development uv run --locked python -m fitness_server
```

WSL 默认使用 `src/backend/.venv`。Windows PowerShell 在每个运行后端的终端设置 `UV_PROJECT_ENVIRONMENT`，使用 `LOCALAPPDATA` 下专属于此后端的环境。两端共用项目文件和 `uv.lock`，各自安装平台所需的依赖。 [uv 项目环境路径](https://docs.astral.sh/uv/concepts/projects/config/#project-environment-path)

```powershell
Set-Location src/backend
$env:UV_PROJECT_ENVIRONMENT = Join-Path $env:LOCALAPPDATA 'fitness-coach\backend-venv'
uv sync --locked
$env:FITNESS_MODE = 'development'
uv run --locked python -m fitness_server
```

当前 Windows 开发机已用签名解释器建好环境，可以直接执行上述命令。若重建时 Windows 应用控制拦截 uv 的临时构建解释器，可指定 Python Software Foundation 签名版 Python 3.13。尚未安装时可运行 `winget install --id Python.Python.3.13 -e --scope user`。在 `src/backend` 设置好上述 Windows 环境路径后同步依赖。

```powershell
uv sync --locked --python (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python313\python.exe')
```

本机开发默认地址为 `http://127.0.0.1:8000/api/v1`。`development` 使用本机验证码 `devCode`、固定教练响应和 `data/development.sqlite3`。Android 通过 `adb reverse tcp:8000 tcp:8000` 访问本机端口，iOS 模拟器使用环回地址。本机健康检查可访问 `/api/v1/health`。

### 隔离验收

从 `src/backend` 启动测试实例并使用专用临时数据库。测试结束后停止该实例并清理专用临时目录。

```bash
fitness_test_dir=$(mktemp -d)
FITNESS_MODE=test FITNESS_DB_PATH="$fitness_test_dir/contract.sqlite3" uv run --locked python -m fitness_server
```

Windows PowerShell 使用前文设置过 `UV_PROJECT_ENVIRONMENT` 的终端。

```powershell
$fitnessTestDir = Join-Path ([System.IO.Path]::GetTempPath()) ('fitness-coach-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fitnessTestDir | Out-Null
$env:FITNESS_MODE = 'test'
$env:FITNESS_DB_PATH = Join-Path $fitnessTestDir 'contract.sqlite3'
uv run --locked python -m fitness_server
```

另开一个终端，从项目根目录运行 HTTP 契约测试。

```bash
FITNESS_CONTRACT_URL=http://127.0.0.1:8000 node --test contracts/api/v1.test.mjs
```

```powershell
$env:FITNESS_CONTRACT_URL = 'http://127.0.0.1:8000'
node --test contracts/api/v1.test.mjs
```

从 `src/backend` 运行 `uv run --locked python -m unittest discover -s tests -v`，验证并发 AI 重试、对账、月赠额、StoreKit 账户绑定和微信签名回调。测试内生成的签名和凭证只在进程内使用，无需平台账号。 [接口验收与 AI 对照](../../contracts/api/验收与AI评测.md)

### AGICTO 烟测

从 `src/backend` 运行 `uv run --locked python -m fitness_server.coaching.smoke`，以固定响应演练基础计划、营养、高级复盘、估餐和集中澄清。脚本同时检查草案采纳、换机会话重放和两类额度。

真实运行需要已核对的基础与高级费率、AGICTO 密钥，以及本次授权的费用、调用次数和输出 token 上限。密钥只保存在后端 `src/backend/.env` 或服务端密钥环境中。普通 `development` 使用固定模型响应。使用后端 `.env` 执行真实验收时，在 `src/backend` 按本轮授权设置以下上限并创建独立空目录。

```bash
fitness_qa_dir=$(mktemp -d)
uv run --locked --env-file .env python -m fitness_server.coaching.smoke --live --run-dir "$fitness_qa_dir" \
  --max-cny "$FITNESS_QA_MAX_CNY" --max-calls "$FITNESS_QA_MAX_CALLS" \
  --max-output-tokens "$FITNESS_QA_MAX_OUTPUT_TOKENS"
```

可用一个或多个 `--case` 选择 `plan`、`nutrition`、`review` 或 `meal`。`--case meal_malatang` 用合成午餐验证初估和按常见情况澄清，最多发出两次模型请求。`--case chat` 验证训练时间的多轮调整及越界请求，最多发出两次模型请求。加 `--serve 8042` 可在自动用例结束后用同一预算和测试资料启动环回 API。`--serve-only` 直接启动 UI 验收。浏览器跨源访问可加 `--origin http://127.0.0.1:5173`。真实验收的健康响应含 `liveModelQa: true` 和 `coachMode: "live"`。UI 验收使用合成号码 `+8619800000001`，验证码从本机短信流程显示。测试充值余额来自隔离数据库的预置条目，外部模型费用按已配置费率和供应商用量核算。

`--case meal_confirmed_malatang` 验证仅保存和核对阶段没有模型调用或额度预留。随后把称重、配料比例、汤底和实际喝汤情况一并提交，取得一份整餐估算，并检查换机重放与更换任务标识时复用结算。此用例只需要一次模型调用。

`--case plan_intake` 验证生成前的训练能力确认以及从聊天转入计划的引导，模型调用和扣费均为零。`--case plan_beginner --case plan_regular` 比较相同目标、器械、可用时间和训练记录下的两种能力档位，共两次基础档调用。`--case plan_returning` 检查本人选择重新评估的起始安排。`--case plan_beginner_no_history` 使用另一个仅有资料的合成账号，核对缺少训练基线时每个动作的起始重量字段均为 0。后两项各用一次基础档调用。对照输出包括合成草案、训练安排的理由和依据，可核对起始组次、负荷、间歇和进阶条件。

每次发起上游请求前，按配置费率、输入上界和输出限制将保守预留计入本轮总额。失败或不确定响应也占用该次预算。`attempts.jsonl` 记录模型、响应状态、用量和结构诊断，可通过供应商请求编号匹配实际 AGICTO 账单。使用相同目录、费用和调用次数上限并附 `--resume`，会恢复已有预留和已完成的任务，继续执行尚未调用的阶段。例如初估已经完成时，可恢复初估并完成首次澄清。结果待核的阶段会单独报告，并使本次自动验收以失败状态退出。

线上 AI 故障诊断使用 Uvicorn 的标准错误输出，事件名为 `ai_task_failure`。在 POSIX 生产服务中，诊断同时写入服务账户的 `~/.local/state/fitness-coach/coach-errors.log`，每 1 MiB 轮转并保留最近三份备份。可按 App 显示的排查号搜索文件或后端终端错误输出。诊断字段包括阶段、错误类别、白名单字段路径、任务种类和 UTC 时间。

## 依赖维护

从 `src/backend` 执行以下命令。依赖声明和锁文件变更一起提交。

| 操作 | 命令 |
| --- | --- |
| 新增直接依赖 | `uv add 包名` |
| 移除直接依赖 | `uv remove 包名` |
| 在允许范围内更新单个依赖 | `uv lock --upgrade-package 包名`，再运行 `uv sync --locked` |
| 检查依赖声明和锁文件是否一致 | `uv lock --check` |
| 按锁文件重建缺失的项目环境 | `uv sync --locked` |

重建已有环境时，先停止使用该环境的进程并移开对应的虚拟环境目录，再运行 `uv sync --locked`。WSL 处理 `src/backend/.venv`，Windows 处理 `UV_PROJECT_ENVIRONMENT` 指向的目录。 [uv 锁定和同步](https://docs.astral.sh/uv/concepts/projects/sync/)

## 对外部署

Windows 电脑作为内测主机时，`run-remote.sh` 使用已有 uv 启动日常后端，默认监听环回端口 8010。重复执行同一条命令会先校验配置，再自动关闭同项目在目标端口运行的日常后端，并在当前终端启动新进程。服务使用独立的持久数据库，手机通过配置好的 HTTPS 地址访问。[启动脚本](run-remote.sh) · [PowerShell 一键启动与重启说明](../../plans/首版内测/手机外网使用与短信开通.md)

将 `.env.example` 列出的值放进部署环境变量或密钥配置。生产使用 `FITNESS_MODE=production`。TestFlight 商店沙盒服务器使用 `FITNESS_MODE=sandbox`，并分开配置持久数据库和访问地址。两种对外模式使用真实短信和模型配置。从 `src/backend` 执行下列命令。

```bash
uv sync --locked --no-dev
uv run --locked --no-dev python -m fitness_server
```

本机可将样例复制为 `.env`，按实际环境修改后通过 `uv run --locked --env-file .env python -m fitness_server` 加载配置。

`FITNESS_DB_PATH` 指向服务专用的持久磁盘，生产和沙盒各用独立的路径。SQLite 会核对文件首次使用时记录的模式。通知、更新和购买账本通过 SQLite 持久化，服务重启后仍可重放。生产可让 HTTPS 反向代理转发至 `FITNESS_HOST=127.0.0.1` 的应用端口，入站请求体上限可设为 3 MiB。原生 App 使用 HTTPS API，网页开发时用 `FITNESS_CORS_ORIGINS` 指定来源。

日常后端使用真实短信时，在 `.env.remote` 显式填写 `FITNESS_ALLOWED_PHONES=`，重启后支持现有短信通道覆盖的中国大陆手机号公开注册与登录。受限环境可在等号后填写以逗号分隔的 `+86` 手机号。进程环境中已设置的同名变量优先于文件。已有账号直接使用同一手机号登录，新账号按现有规则独立记账。

支持 POSIX 权限的文件系统在启动时会将数据库及侧文件的权限设为仅服务账户可读写的 `0600`。Windows 或未启用 POSIX 元数据的 WSL DrvFS 由 Windows 目录访问权限保护，也可以将 WSL 数据库路径放在 Linux 文件系统上。

### 日常用户数据

默认日常 SQLite 主库位于 WSL 用户目录 `~/.local/share/fitness-coach/remote/production.sqlite3`。已同步的训练、饮食、身体记录、教练对话、账户、额度与反馈保存在这台后端主机上。手机按服务和账号使用 IndexedDB 保存离线副本及待同步修改，部分尚未发送的输入和草稿保存在 App 的本机存储中。GitHub Releases 托管应用安装包和页面更新包。

### 重置现有账号的训练与餐食

从服务端目录运行以下命令可预览本次涉及的账号和记录数量。每次重置使用独立编号，同一编号重跑会返回第一次的执行结果。

```bash
uv run --locked --no-env-file python -m fitness_server.records.reset_activity \
  --database "$fitness_daily_db" --mode production --reset-id "$fitness_reset_id"
```

核对预览后，追加 `--apply --backup "$fitness_backup_path" --expect-accounts "$fitness_expected_accounts"`。备份路径指向本机私有目录中的新 SQLite 文件。命令先在写锁保护下备份并校验，再清理计划、实练、餐食和相关草案，保留身体资料、普通对话、账号和额度。清理后，各设备先更新到支持此次重置的版本，联网同步一次，再录入新内容。

### 本机查阅内测反馈

从项目根目录在日常后端所在的 WSL 用户终端运行。

```bash
bash src/backend/run-remote.sh --feedback
bash src/backend/run-remote.sh --feedback --limit 50
bash src/backend/run-remote.sh --feedback 01234567-89ab-4cde-8f01-23456789abcd
```

列表默认显示最近 20 条。用报告 UUID 或列表中的 `number` 查看一条报告的描述和现场信息。查询复用日常启动的 SQLite 路径，包括 `.env.remote` 或当前环境中的 `FITNESS_DB_PATH`，以只读方式打开已有数据库。

### 短信

向阿里云号码认证服务开通发送和校验权限，用 `ALIBABA_CLOUD_ACCESS_KEY_ID`、`ALIBABA_CLOUD_ACCESS_KEY_SECRET`、`FITNESS_SMS_SIGN` 和 `FITNESS_SMS_TEMPLATE` 配置。临时凭据另填 `ALIBABA_CLOUD_SECURITY_TOKEN`。自定义认证方案用 `FITNESS_SMS_SCHEME`，模板变量不同则用 `FITNESS_SMS_TEMPLATE_PARAMETERS`，在验证码变量的值填 `##code##`。校验结果为 `PASS` 才建立会话。 [发送接口](https://help.aliyun.com/zh/pnvs/developer-reference/api-dypnsapi-2017-05-25-sendsmsverifycode) · [核验接口](https://help.aliyun.com/zh/pnvs/developer-reference/api-dypnsapi-2017-05-25-checksmsverifycode)

### 模型和账本

`FITNESS_AGICTO_API_KEY` 和 `FITNESS_AGICTO_PRICES_JSON` 提供访问密钥和已核对的账户费率。价格 JSON 的键为模型 ID，值含 `input`、`output` 和可选 `cachedInput`，单位均为人民币元/百万 token。已配置的缓存输入与普通输入同价时，按供应商报告的输入总量结算。默认基础档为 `gpt-6-luna`，也可用 `FITNESS_AGICTO_BASIC_MODEL=deepseek-v4-flash`。高级档候选为 `deepseek-v4-pro`。服务根据 `FITNESS_AGICTO_OUTPUT_FIELD` 选择 `max_tokens` 或 `max_completion_tokens`，上限由 `FITNESS_AGICTO_OUTPUT_LIMIT` 指定，默认 8192。`FITNESS_AGICTO_BASIC_REASONING_EFFORT` 和 `FITNESS_AGICTO_PREMIUM_REASONING_EFFORT` 分别配置两档推理强度，默认 `low`，留空可省略该请求参数。 [AGICTO 模型目录](https://agicto.com/model) · [DeepSeek 推理参数](https://api-docs.deepseek.com/guides/thinking_mode/)

新任务先检查已同步的 AI 同意记录，再预留额度。用量有效且输出通过结构校验时，项目账本按配置费率与实际 token 数用整数微元结算。测试预留是预算上限，供应商实付费用以 AGICTO 账单为准。缓存命中缺少对应费率、已配置缓存差价却缺少用量分拆，或用量缺失、费用超出预留、模型身份不符、发生传输中断时，保留原任务供对账。供应商报告达到输出上限时，若用量可核，保留供应商用量并释放该用户任务的预留。赠额每月按北京时间提供 10 元，充值余额单独结算，高级档使用充值余额。基础档估餐动用充值余额前会查用户选择。

用量核对时，在 `src/backend` 使用目标服务的 `FITNESS_MODE` 和 `FITNESS_DB_PATH`，运行 `uv run --locked python -m fitness_server.reconcile` 查看待核表。取得实际账单、确认任务可用且金额在预留内后运行 `uv run --locked python -m fitness_server.reconcile --user-id UUID --task-id ID --billing-reference REF --settle-cny 金额`。任务缺少可用结果时用 `--release` 代替 `--settle-cny`。

教练读取本人需要的训练、体测和饮食字段。计划草案参考已核对的抗阻训练原则，采用前由用户确认。配置的默认档位可根据固定材料的真实评测结果更新。 [ACSM 健康成人抗阻训练立场声明](https://acsm.org/resistance-training-guidelines-update-2026/) · [对照评测材料](../../contracts/api/coaching-cases.json)

### iOS 购买

在 App Store Connect 创建消耗型商品，并用 `FITNESS_APPLE_BUNDLE_ID`、`FITNESS_APPLE_ROOT_CERTIFICATES` 和 `FITNESS_APPLE_PRODUCTS_JSON` 开启服务端验单。根证书为 Apple 官方 DER 文件的路径，用系统路径分隔符分隔。产品 JSON 采用按 StoreKit 商品 ID 映射到账人民币金额的结构，例如 `{"org.example.fitness.credit10":"10"}`。生产模式还须配置 `FITNESS_APPLE_APP_ID` 为该应用的数值 ID。服务核对签名链、应用、环境、产品、消耗型交易及 `appAccountToken` 后入账。历史购买完成后的退款由商户另行对账。 [Apple 服务端验单库](https://apple.github.io/app-store-server-library-python/appstoreserverlibrary.signed_data_verifier.html) · [TestFlight 内购测试](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testing-subscriptions-and-in-app-purchases-in-testflight)

### Android 微信支付

使用开通 APP 支付并绑定微信开放平台应用的收款商户。将 `FITNESS_WECHAT_APP_ID`、`FITNESS_WECHAT_MERCHANT_ID`、`FITNESS_WECHAT_MERCHANT_SERIAL` 和 `FITNESS_WECHAT_MERCHANT_KEY_PATH` 配置为商户资料。`FITNESS_WECHAT_PLATFORM_KEY_ID`、`FITNESS_WECHAT_PLATFORM_KEY_PATH` 是微信支付公钥 ID 及 PEM 公钥路径，也可使用平台证书序列号和 PEM 证书。`FITNESS_WECHAT_API_V3_KEY` 是商户平台设置的 32 字节 APIv3 密钥。`FITNESS_WECHAT_NOTIFY_URL` 使用公网 HTTPS 下的 `/api/v1/wallet/wechat/notify`。商品示例为 `{"credit10":{"title":"额度充值","priceCny":"10.00","creditedCny":"10"}}`，放入 `FITNESS_WECHAT_PRODUCTS_JSON`。 [商户开通与绑定](https://pay.wechatpay.cn/doc/v3/merchant/4013070176) · [APIv3 下单](https://pay.wechatpay.cn/doc/v3/merchant/4013070347)

微信支付在 `production` 且全部商户参数就绪时开启。下单价格和到账额来自服务器商品目录。App 返回时可查订单，微信签名通知也会触发核账。两条路径校验同一商户、应用、订单、金额和币种，以同一微信交易号最多记账一次。订单后续退款与 StoreKit 一样由商户另行对账。 [商户订单号查询](https://pay.wechatpay.cn/doc/v3/merchant/4013070356) · [支付结果与回调](https://pay.wechatpay.cn/doc/v3/merchant/4013070368)

### Android 更新发布

从项目根目录在 Linux 或 WSL 运行发布脚本。使用生产 Vite 构建目录和已签名 APK，并在本机设置对应的 `fitness_android_apk` 和 `fitness_update_private_key` 路径。清单私钥放在发布目录、仓库及网页构建目录之外。

```bash
python3 src/backend/scripts/publish_android_release.py \
  --dist src/frontend/dist \
  --apk "$fitness_android_apk" \
  --private-key "$fitness_update_private_key" \
  --public-key src/frontend/android/app/src/main/res/raw/fitness_updates_public.der \
  --web-version 25 --native-min 12 --native-max 12 --native-version 12 --native-label 1.11
```

服务和脚本默认使用 `~/.local/share/fitness-coach/android-releases`。用 `FITNESS_ANDROID_RELEASE_DIR` 统一覆盖，或在脚本端通过 `--release-dir` 显式指定已配置的目录。发布目录和两个资源子目录由发布者持有，权限为 `0700`。

发布脚本通过 OpenSSL 对清单签名，核对 APK 的应用 ID、版本、公钥和新原生版本的内置网页资源，再原子替换 `manifest.json`。网页更新复用已发布的同一份 APK。更换 APK 字节时递增原生版本号，修改已发布清单时递增网页版本号。用原参数和内容重试同一发布会校验并复用现有文件。给练友分享同一 HTTPS 主机的 `/download` 即可。浏览器直接下载当前安装包使用 `/api/v1/updates/android/install.apk?source=browser`。[Android 更新接口](../../contracts/api/v1.md#android-应用内更新与手机安装)

使用 Android 正式构建流程校验 APK 安装签名和证书后，再传给发布脚本。对内置 `assets/fitness-apk-assets-v1.txt` 的 1.9 及更新日常版 APK，当 `--native-min` 和 `--native-max` 都等于 `--native-version` 时，脚本会自动复用相同路径、长度和 SHA-256 的内置图片、字体、音频和视频。App 从当前安装包还原这些资源，组成可离线使用的完整页面。早期 APK 和跨原生版本的兼容范围使用完整网页 ZIP。

可将发布目录中当前清单匹配的 `packages/<apkSha256>.apk` 与 `bundles/<webSha256>.zip` 原样上传到公开 GitHub Release 或 HTTPS 对象存储。用 `fitness-coach-<版本>-<构建>.apk` 作为公开 APK 文件名，方便练友在手机文件管理中查找。使用无查询参数的长期匿名下载地址，例如 GitHub Release 的 `/releases/download/<标签>/<文件>`。对象存储可设置 `Content-Disposition: attachment`。

向练友提供独立下载时，把同一份已验签 APK 同时以 `fitness-coach.apk` 为名上传到本仓库的最新正式 Release。确认这个资源与带版本号的 APK 的字节数和 SHA-256 一致。固定 GitHub 链接在电脑或 Funnel 停止时仍可访问。镜像仍使用带标签和版本号的地址，使正在续传的设备继续下载同一份文件。[GitHub 备用下载页](https://github.com/PeiliangCai/fitness-coach/releases/latest) · [GitHub APK 直链](https://github.com/PeiliangCai/fitness-coach/releases/latest/download/fitness-coach.apk)

从 `src/backend` 运行下列命令。可只传其中一个文件的 URL。命令沿用 `FITNESS_ANDROID_RELEASE_DIR`，也接受 `--release-dir`。

```bash
uv run --locked python -m fitness_server.updates.mirrors \
  --apk-url "$fitness_apk_mirror_url" --web-url "$fitness_web_mirror_url"
```

命令使用系统环境中的 HTTP 代理设置，验证每个文件的完整字节数、SHA-256 和非零偏移的断点下载。所有校验成功后才写入独立的 `mirrors.json`，并按各自的摘要生效。若校验失败、超时或其间切换了发布，已有镜像继续生效。新发布的摘要可再次通过此命令开通。APK 镜像开通后，`/download` 提供「备用下载（原站）」。支持本机存储的浏览器也可用「断点下载（原站）」，固定下载页会按当前 APK 的签名清单摘要和大小保留经范围校验的分段，通过整包校验后提供文件保存入口。要即时恢复所有资源的原站下载，运行以下命令。

```bash
uv run --locked python -m fitness_server.updates.mirrors --disable
```

App 查询已验收的 GitHub Release 镜像和浏览器通过固定下载页请求 APK 时共用同一缓存。服务最多等待约 0.8 秒探测 HTTPS 跳转，剩余有效期充足的官方 CDN 地址只在内存中短时缓存。浏览器直接下载该地址，探测超时、失败或地址临近失效时从原站下载。探测失败时，App 仍会收到长期镜像地址。

如果部署环境需要代理才能连通 GitHub，可在服务环境中为 `FITNESS_ANDROID_MIRROR_PROXY` 填写可用的 HTTP 代理 URL。留空时使用服务进程的系统代理设置。该配置仅用于探测 GitHub Release 跳转。

验收时按已发布的 APK 和 ZIP 摘要各查一次 App 镜像接口，确认 `url` 指向 `release-assets.githubusercontent.com`。开启 GitHub Release 镜像时，从固定下载页取主链接，单独确认其 307 直接指向该主机，或在探测失败时直接收到同域 APK。从实际下载地址请求非零偏移的 `Range`，确认状态为 206 并核对字节。无参数的 `install.apk` 在镜像开启时仍返回长期地址，`install.apk?source=origin` 和按摘要访问的本机资源应返回 206。验收输出只记录状态、主机和耗时。

生产环境的 AI 故障日志可按界面排查号检索。[日志字段和轮转规则](../../plans/首版内测/使用反馈与教练对话.md#开发者排查)
