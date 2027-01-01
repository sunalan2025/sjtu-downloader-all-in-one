/** Render the actual desktop React application with isolated example IPC responses. */
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
import { installDesktopFixture } from './desktop-fixture.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
process.chdir(root)
const require = createRequire(path.join(root, 'package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const { default: react } = await import(pathToFileURL(require.resolve('@vitejs/plugin-react')).href)
const output = path.join(root, 'docs/images/desktop')
await fs.mkdir(output, { recursive: true })

const server = await createServer({
  configFile: false,
  root: path.join(root, 'src/renderer'),
  plugins: [react()],
  css: { postcss: root },
  resolve: {
    alias: {
      '@renderer': path.join(root, 'src/renderer/src'),
      '@shared': path.join(root, 'src/shared')
    }
  },
  server: { host: '127.0.0.1', port: 5198, strictPort: true, fs: { allow: [root] } }
})
await server.listen()

const browser = await chromium.launch({
  executablePath: process.env.UI_TEST_BROWSER || undefined,
  headless: true,
  args: ['--no-sandbox']
})

try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    colorScheme: 'light',
    reducedMotion: 'reduce'
  })
  const errors = []
  page.on('pageerror', error => {
    errors.push(error.message)
    console.error('Renderer error:', error.message)
  })
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('Browser:', msg.text())
  })
  await page.clock.install({ time: new Date('2026-11-04T10:20:00+08:00') })
  await page.addInitScript(installDesktopFixture)
  await page.goto('http://127.0.0.1:5198')

  // 1. Canvas courses (grid view)
  await page.getByText('高等数学 A', { exact: true }).first().waitFor()
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    const s = useAppStore.getState()
    for (const c of window.__documentationData.courses) {
      s.setCanvasCourseData(c.courseId, window.__documentationData.data)
    }
  })
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(output, 'courses.png') })

  // 2. Canvas course files (list view with selections)
  await page.getByText('高等数学 A', { exact: true }).first().dblclick()
  await page.getByText('课件资料', { exact: true }).first().dblclick()
  await page.getByText('第一章 课程导论.pdf', { exact: true }).first().waitFor()
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    useAppStore.getState().setCourseViewMode('list')
  })
  await page.waitForTimeout(700)
  await page.getByText('第一章 课程导论.pdf', { exact: true }).first().click()
  await page.getByText('第二章 基本概念.pdf', { exact: true }).first().click({ modifiers: ['Control'] })
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(output, 'files.png') })

  // 3. Schedule — Week view (courses, deadlines, exams)
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    const s = useAppStore.getState()
    s.setScheduleViewMode('week')
    s.setActiveTab('schedule')
  })
  await page.getByText('大学物理期中考试').first().waitFor()
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(output, 'schedule.png') })

  // 4. Schedule — New Month Artwork Calendar + Upcoming Todos & Day Detail
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    useAppStore.getState().setScheduleViewMode('todo')
  })
  await page.getByText('2026年 11月').first().waitFor()
  await page.waitForTimeout(900)
  await page.screenshot({ path: path.join(output, 'calendar.png') })

  // 5. Schedule — Independent Daily Journal View
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    useAppStore.getState().setScheduleViewMode('journal')
  })
  await page.getByText('今日学习记录').first().waitFor()
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(output, 'journal.png') })

  // 6. CloudPan Drive Explorer
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    useAppStore.getState().setActiveTab('cloudpan')
  })
  await page.getByText('本周学习计划.md', { exact: true }).first().waitFor()
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(output, 'cloud-drive.png') })

  // 7. Dark mode (with 2 files still selected on Canvas files view)
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    const s = useAppStore.getState()
    s.setTheme('dark')
    s.setActiveTab('canvas')
  })
  await page.waitForTimeout(700)
  await page.screenshot({ path: path.join(output, 'dark-mode.png') })

  // 8. AI Copilot Sidebar alongside clean Canvas files (light mode, clear selection so bottom bar doesn't overlap input)
  await page.evaluate(async () => {
    const { useAppStore } = await import('/src/store/app.ts')
    const s = useAppStore.getState()
    s.setTheme('light')
    s.setActiveTab('canvas')
  })
  await page.waitForTimeout(300)
  await page.getByRole('button', { name: '清空已选' }).click().catch(async () => {
    await page.getByText('第一章 课程导论.pdf', { exact: true }).first().click({ modifiers: ['Control'] })
    await page.getByText('第二章 基本概念.pdf', { exact: true }).first().click({ modifiers: ['Control'] })
  })
  await page.evaluate(() => {
    window.dispatchEvent(new Event('app:open-copilot'))
  })
  await page.getByText('加入本地下载队列（2 份课件）').first().waitFor()
  await page.waitForTimeout(800)
  await page.screenshot({ path: path.join(output, 'copilot.png') })

  if (errors.length) throw new Error(errors.join('\n'))
  console.log('Captured 8 desktop screens from application components with sanitized example data')
} finally {
  await browser.close()
  await server.close()
}
