import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

// Pass an installed Playwright entry point when Playwright is kept outside this project.
const playwright = process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : 'playwright'
const { chromium } = await import(playwright)
const project = fileURLToPath(new URL('../', import.meta.url))
const source = await readFile(resolve(project, 'src/launch/relief.ts'), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage()
  const encoded = await page.evaluate((script) => {
    const exports = new Function(`const exports = {}; ${script}; return exports;`)()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = exports.launchMarkSize * 3
    exports.drawLaunchMark(canvas.getContext('2d'), 0)
    return canvas.toDataURL('image/png').split(',')[1]
  }, outputText)
  const png = Buffer.from(encoded, 'base64')
  for (const relative of [
    'src/launch/first-frame.png',
    'android/app/src/main/res/drawable-xxhdpi/brand_launch_frame.png',
    'ios/App/App/Assets.xcassets/Splash.imageset/training-mark@3x.png',
  ]) {
    const target = resolve(project, relative)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, png)
  }
} finally {
  await browser.close()
}
