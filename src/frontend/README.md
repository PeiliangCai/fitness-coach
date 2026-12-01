# 训练搭档客户端

Android 和 iOS 共享 Vue、TypeScript 和 Vite 页面，由 Capacitor 加载。客户端通过 API v1 登录、同步、分享、运行教练任务和查验充值。 [API 契约](../../contracts/api/v1.md)

## 本地浏览器

使用 Node.js 22.12 或更新版本。在本目录执行以下命令，并同时启动本机服务端。 [服务端运行说明](../backend/README.md)

```bash
npm ci
npm run dev
```

浏览器用于开发与联调。Vite 默认代理 `/api/v1` 到 `http://127.0.0.1:8000`。后端使用其他端口时设置 `FITNESS_API_PROXY_TARGET`。浏览器走同源代理时留空 `VITE_API_BASE_URL`。供练友使用的手机安装包在构建时指定 `VITE_API_BASE_URL=https://你的服务域名/api/v1`。

```bash
FITNESS_API_PROXY_TARGET=http://127.0.0.1:8036 npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
npm test
npm run build
```

## Android

使用 JDK 21 和 Android SDK Platform 36、Build Tools 36、Platform Tools。开发包可以通过 USB 调试转发后访问本机 API。

```bash
VITE_API_BASE_URL=http://localhost:8000/api/v1 npm run sync:android
cd android
./gradlew assembleDebug
adb reverse tcp:8000 tcp:8000
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

在 PowerShell 中先设置 `$env:VITE_API_BASE_URL = 'http://localhost:8000/api/v1'`，再运行 `npm run sync:android`，通过 `android\gradlew.bat` 或进入 `android` 后执行 `./gradlew.bat assembleDebug`。模拟器也可用 `http://10.0.2.2:8000/api/v1` 重新打包。

正式包使用手机可访问的 HTTPS 地址和注册的发布签名。`assembleRelease` 与 `bundleRelease` 会检查已经同步进 Android 工程、实际供客户端读取的配置。每次切换服务地址后重新同步网页资源。

```bash
VITE_API_BASE_URL=https://api.example.com/api/v1 npm run sync:android
cd android
./gradlew bundleRelease
```

微信开放平台移动应用对应的公开 AppID 从 `FITNESS_WECHAT_APP_ID` 读入 Gradle。服务端配置相同 AppID、商户参数和商品目录，微信开放平台登记 `app.fitnesscoach.mobile` 和实际安装包的签名。客户端拉起付款后根据服务端查单刷新钱包。商户私钥和验签配置保留在服务端。 [微信支付 Android 接入要求](https://pay.wechatpay.cn/doc/v3/merchant/4055251379)

## iOS 云端构建

`ios/App/App.xcodeproj` 使用 Swift Package Manager，部署目标 iOS 15，编译使用 macOS 上的 Xcode 26 或更新版本。仓库推送后可手动运行 GitHub Actions 的 **iOS simulator build**，传入可访问的 HTTPS API 地址以测试联机功能。下载的 ZIP 包中包含供模拟器安装的 `App.app`。 [云端构建配置](../../.github/workflows/build-ios.yml)

也可把仓库交给带 Xcode 的云端 Mac，使用以下命令构建模拟器包。

```bash
bash scripts/build-ios.sh simulator
```

在已有 Apple 开发团队授权、签名与 App Store Connect 应用条目的云端 Mac 上可构建真机归档。按团队实际登记的 Bundle ID 配置工程。将生成的 `artifacts/FitnessCoach.xcarchive` 经 Xcode 上传并添加 TestFlight 测试者。 [Apple 分发流程](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases)

```bash
VITE_API_BASE_URL=https://api.example.com/api/v1 FITNESS_IOS_TEAM_ID=YOURTEAMID \
  bash scripts/build-ios.sh archive
```

充值商品在 App Store Connect 建立为消耗型产品，并在服务端配置对应商品及到账额度。iOS 使用当前账号的 `userId` 作为 `appAccountToken`，在服务端验签入账后完结 StoreKit 交易。重开、恢复网络或批准待确认购买后会重新查找未完成交易。沙盒购买需要 TestFlight 或已签名且连通沙盒的构建及实际商品。 [Apple StoreKit 交易](https://developer.apple.com/documentation/storekit/transaction)

## 本机记录与提醒

首次登录并下载记录需要联网。之后训练、体测和餐食使用按账号索引的 IndexedDB，保存完成即可关掉应用。重开、应用回前台或恢复网络时补传。同步冲突可在「我的」选择保留本机或云端版本。开启云端 AI 授权后，当前餐食修订才进入自动估算，同一个任务号可安全续传。

提醒需在 App 内启用系统通知。Android 可在系统设置另行允许精准闹钟。休息倒计时按已保存的完成、计划到点和实际开始时刻计算。每日提醒只随队首训练安排。未来日期尚无法直接使用每日循环时，先安排自首个可提醒日期起的 28 天，回到应用后重算。提醒的展示、振动和交付时间取决于系统设置。
