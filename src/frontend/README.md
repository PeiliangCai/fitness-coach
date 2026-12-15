# 修身录客户端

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

这台家用电脑的日常接口为 `https://fitness-coach.tail2aef4f.ts.net/api/v1`，重建日常安卓包或配置 iOS 云构建时传入这个完整地址。API 服务地址也是登录与离线数据的隔离边界；在同一部手机上覆盖安装不同地址的版本时，各版本分别读取自己的账号资料。[日常服务和手机登录](../../plans/首版内测/手机外网使用与短信开通.md)

```bash
VITE_API_BASE_URL=https://api.example.com/api/v1 npm run sync:android
cd android
./gradlew bundleRelease
```

微信开放平台移动应用对应的公开 AppID 从 `FITNESS_WECHAT_APP_ID` 读入 Gradle。服务端配置相同 AppID、商户参数和商品目录，微信开放平台登记 `app.fitnesscoach.mobile` 和实际安装包的签名。客户端拉起付款后根据服务端查单刷新钱包。商户私钥和验签配置保留在服务端。 [微信支付 Android 接入要求](https://pay.wechatpay.cn/doc/v3/merchant/4055251379)

## iOS 云端构建

`ios/App/App.xcodeproj` 使用 Swift Package Manager，宿主部署目标为 iOS 15，编译使用 macOS 上的 Xcode 26 或更新版本。`App` 构建时会一同编译并嵌入 `WorkoutLiveActivity`，版本和构建号在项目层统一设置。GitHub Actions 的 **iOS simulator build** 可以手动运行，传入可访问的 HTTPS API 地址即可测试联机功能。构建脚本会核验 `App.app/PlugIns/WorkoutLiveActivity.appex`、扩展可执行文件及双方的 Bundle ID 和版本。 [云端构建配置](../../.github/workflows/build-ios.yml)

也可把仓库交给带 Xcode 的云端 Mac，使用以下命令构建模拟器包。

```bash
bash scripts/build-ios.sh simulator
```

在已有 Apple 开发团队授权、签名与 App Store Connect 应用条目的云端 Mac 上可构建真机归档。确认团队可以签署 `app.fitnesscoach.mobile` 和 `app.fitnesscoach.mobile.WorkoutLiveActivity` 两个 Bundle ID。归档生成在 `artifacts/FitnessCoach.xcarchive`，可通过 Xcode 上传并添加 TestFlight 测试者。 [Apple 分发流程](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases)

```bash
VITE_API_BASE_URL=https://api.example.com/api/v1 FITNESS_IOS_TEAM_ID=YOURTEAMID \
  bash scripts/build-ios.sh archive
```

模拟器和归档脚本均构建当前页面资源。小塔原声随工程打包，构建中的反馈页号默认是 38。构建其他页面版本时，将 `VITE_FEEDBACK_PAGE_VERSION` 设置为对应页号。本次 iOS 交付为 Xcode 工程和云构建配置，TestFlight 待分发。

在 iOS 16.1 或更新版本的 iPhone 上，从「我的 → 训练提醒」开启「训练实时活动」。开始一组后锁屏，核对动作、组次、重量、次数和本组计时。支持灵动岛的机型还可核对紧凑、展开及同时存在其他活动时的最小显示。完成一组后锁屏等休息倒数归零，点活动回到对应训练。iOS 16.2 起系统会把到点状态切为「休息结束」，iOS 16.1 的系统计时停在零并配有「归零后可继续」提示。结束训练、请假、取消训练、退出账号或关闭开关后，核对实时活动已移除。 [Apple 实时活动文档](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities)

休息到点后的返回训练入口有效十分钟。应用挂起时，iOS 可以继续显示已经归零的活动。应用恢复时会根据剩余有效时间和本机训练状态清理。

充值商品在 App Store Connect 建立为消耗型产品，并在服务端配置对应商品及到账额度。iOS 使用当前账号的 `userId` 作为 `appAccountToken`，在服务端验签入账后完结 StoreKit 交易。重开、恢复网络或批准待确认购买后会重新查找未完成交易。沙盒购买需要 TestFlight 或已签名且连通沙盒的构建及实际商品。 [Apple StoreKit 交易](https://developer.apple.com/documentation/storekit/transaction)

## 本机记录与提醒

首次使用时选「注册」，用本人中国大陆手机号收验证码，验证成功后自动登录。已有账号或换机时选「登录」，验证同一手机号即可恢复已同步的记录。退出账号可在「我的」操作。

注册、登录和下载记录需要联网。之后训练、体测和餐食使用按账号索引的 IndexedDB，保存完成即可关掉应用。重开、应用回前台或恢复网络时补传。同步冲突可在「我的」选择保留本机或云端版本。餐食先在本机免费核对。选「仅保存」可稍后估算，点「确认并估算」并已开启云端 AI 授权后，联网时提交该修订，同一个任务可安全续传。

在「我的 → 训练设置」可设置训练计时提醒和每日计划提醒。准备开始、定时动作和休息的倒计时播报最后 3 秒。点「提前结束休息」会撤销本次到点提醒。跟练页从页面 39 起会在下一动作前自动倒数 3 秒，可以点「取消倒计时」停在待开始状态。手动训练仍需点「开始下一组」。主动完成动作后直接保存记录。自然到点和试听在 Android 响铃或震动模式下，用闹钟音量播放约 8 秒的渐强多拍提示，可单独停止。闹钟音量归零时仍可按系统设置震动。静音、勿扰或关闭训练计时提醒时保持安静。Android 允许系统通知和「训练计时」类别后，切换 App 或锁屏时可由运行中的训练服务播报定时动作或休息。系统挂起服务时由已安排的通知在到点后提醒。iOS 在前台播报，切换 App 后由系统发送到点通知。开启「后台准时提醒」并授权可减少 Android 省电设置造成的延迟。[OPPO 试听和排查](../../plans/首版内测/安卓内测更新.md#安卓-115-训练计时提醒)

iOS 的训练本地通知使用随包提供的约 8 秒铃声，响铃与震动按系统通知、专注和静音设置。网页前台使用浏览器音频，可停止提醒，震动取决于设备和浏览器支持。iOS 的系统通知由系统播放。[Apple 本地通知音频](https://developer.apple.com/documentation/usernotifications/unnotificationsound)

换器械时可继续等候，实际间歇截至本人点击「开始下一组」。休息倒计时按已保存的完成、计划到点和实际开始时刻计算。每日提醒只随队首训练安排。未来日期尚无法直接使用每日循环时，先安排自首个可提醒日期起的 28 天，回到应用后重算。

## 从截图导入训练计划

在「训练计划 → 截图导入」选择一张相册截图，也可在教练里输入「把训练截图导入计划」。Android 1.13 起随包提供 ML Kit 中文识别，iOS 使用 Vision。系统选择器只授予本次选中图片的访问权。网页和较早的安装包可粘贴训练文字。

手机离线时可识别已保存在设备上的截图。编辑识别文字后，开启云端 AI 授权并联网点「AI 整理课程」。这一步只发送输入框里的文字，原图留在手机。整理使用基础档并按实际用量计费，重试原任务不会重复扣费。先核对原顺序、动作名称、次数和秒数，补全待确认步骤，再点「确认并启用计划」。

## Android 日常版和商店版

内测版右上角的「反馈」可在当前页面或打开的草案中提交现场报告。Android 日常签名版通过已有原生渠道标识启用并上报原生更新器读取的实际页面版本。本机开发、环回 API 联调和 iOS 模拟器构建默认支持这个入口。为 TestFlight 归档时设置 `VITE_FEEDBACK_ENABLED=true`，正式商店归档使用默认配置。没有原生更新器的构建使用 `VITE_FEEDBACK_PAGE_VERSION`，当前默认值为 38。[内测问题反馈](../../plans/首版内测/使用反馈与教练对话.md#内测问题反馈)

日常签名包默认使用 `daily` 构建渠道，提供已签名的页面更新和 Android 系统安装确认。使用同一签名给同一应用发布更高的构建号。面向 Google Play 的 release 采用 `-PfitnessAndroidChannel=store`，该渠道关闭内测侧载更新并省去「安装未知应用」权限。调试包使用本机联调服务。

当前 Android 配置为 1.17（构建 18），内置页面 38。定位和音乐唤起均需新版原生安装包。[跑步记录和音乐应用](../../plans/首版内测/户外跑步与运动听歌.md)

页面包和应用内安装包优先使用加速线路，均显示实际下载进度，中断后可续传同一文件。页面包校验通过后，应用会在前台且当前操作完成时自动重开。组内训练和组间休息按本地记录恢复。安装包通过校验后，由用户打开系统安装界面。[内测更新与训练状态](../../plans/首版内测/安卓内测更新.md)

在 `src/frontend/android` 目录可运行下列命令。两个 release 渠道使用常规 Gradle 产物路径，分别保留后再切换渠道。

```bash
./gradlew -PfitnessAndroidChannel=daily :app:assembleRelease
./gradlew -PfitnessAndroidChannel=store :app:bundleRelease
```
