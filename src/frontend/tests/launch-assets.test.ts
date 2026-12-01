import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { launchMarkSize } from '../src/launch/relief'

test('Android 和 iOS 使用与客户端相同的启动首帧', async () => {
  const root = new URL('../', import.meta.url)
  const [web, android, ios] = await Promise.all([
    readFile(new URL('src/launch/first-frame.png', root)),
    readFile(new URL('android/app/src/main/res/drawable-xxhdpi/brand_launch_frame.png', root)),
    readFile(new URL('ios/App/App/Assets.xcassets/Splash.imageset/training-mark@3x.png', root)),
  ])
  assert.equal(web.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.equal(web.readUInt32BE(16), launchMarkSize * 3)
  assert.equal(web.readUInt32BE(20), launchMarkSize * 3)
  assert.ok(android.equals(web))
  assert.ok(ios.equals(web))
})
