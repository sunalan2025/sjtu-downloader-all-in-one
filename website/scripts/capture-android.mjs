/** Render the actual Android companion React application with sanitized example responses. */
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
import { mockNative } from '../../mobile/scripts/ui-fixtures.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const mobileRoot = path.join(root, 'mobile')
const require = createRequire(path.join(mobileRoot, 'package.json'))
const { preview } = await import(pathToFileURL(require.resolve('vite')).href)
const output = path.join(root, 'docs/images/android')
await fs.mkdir(output, { recursive: true })

const server = await preview({
  root: mobileRoot,
  preview: { host: '127.0.0.1', port: 5199, strictPort: true }
})

const browser = await chromium.launch({
  executablePath: process.env.UI_TEST_BROWSER || undefined,
  headless: true,
  args: ['--no-sandbox']
})

async function installAndroidDocOverrides(page) {
  await page.addInitScript(() => {
    const original = window.Capacitor.nativePromise
    const weekLessons = [
      { id: 'official:mon-1', title: '高等数学 A', startTime: '2026-11-02T08:00:00+08:00', endTime: '2026-11-02T09:40:00+08:00', courseName: '正式课表', location: '东中院 2-204', type: 'course' },
      { id: 'official:mon-2', title: '程序设计思想与方法', startTime: '2026-11-02T14:00:00+08:00', endTime: '2026-11-02T15:40:00+08:00', courseName: '正式课表', location: '东下院 103', type: 'course' },
      { id: 'official:tue-1', title: '大学物理', startTime: '2026-11-03T10:00:00+08:00', endTime: '2026-11-03T11:40:00+08:00', courseName: '正式课表', location: '东中院 2-105', type: 'course' },
      { id: 'official:tue-2', title: '线性代数', startTime: '2026-11-03T14:00:00+08:00', endTime: '2026-11-03T15:40:00+08:00', courseName: '正式课表', location: '东上院 201', type: 'course' },
      { id: 'official:wed-1', title: '高等数学 A', startTime: '2026-11-04T08:00:00+08:00', endTime: '2026-11-04T09:40:00+08:00', courseName: '正式课表', location: '东中院 2-204', type: 'course' },
      { id: 'official:wed-2', title: '大学英语', startTime: '2026-11-04T16:00:00+08:00', endTime: '2026-11-04T17:40:00+08:00', courseName: '正式课表', location: '东下院 205', type: 'course' },
      { id: 'official:thu-1', title: '程序设计思想与方法', startTime: '2026-11-05T10:00:00+08:00', endTime: '2026-11-05T11:40:00+08:00', courseName: '正式课表', location: '东下院 103', type: 'course' },
      { id: 'official:fri-1', title: '大学物理', startTime: '2026-11-06T08:00:00+08:00', endTime: '2026-11-06T09:40:00+08:00', courseName: '正式课表', location: '东中院 2-105', type: 'course' }
    ]
    const weekAssignments = [
      {
        id: 'assignment:doc-1',
        title: '第三章习题：线性空间与基变换',
        startTime: '2026-11-04T23:59:00+08:00',
        endTime: '2026-11-04T23:59:00+08:00',
        courseName: '线性代数',
        type: 'assignment',
        submissionKnown: true,
        submissionStatus: 'graded',
        score: 92,
        pointsPossible: 100,
        statusUpdatedAt: Date.now()
      },
      {
        id: 'assignment:doc-2',
        title: '力学实验数据分析报告',
        startTime: '2026-11-06T23:59:00+08:00',
        endTime: '2026-11-06T23:59:00+08:00',
        courseName: '大学物理',
        type: 'assignment',
        submissionKnown: true,
        submissionStatus: 'unsubmitted',
        pointsPossible: 100,
        statusUpdatedAt: Date.now()
      }
    ]
    const docExams = [
      {
        id: 'exam:study:doc-1',
        title: '大学物理',
        courseName: '大学物理',
        location: '东中院 2-105',
        startTime: '2026-11-06T14:00:00+08:00',
        endTime: '2026-11-06T16:00:00+08:00',
        type: 'exam',
        examType: '期中考试'
      }
    ]
    const docCourses = [
      { id: '1', name: '高等数学 A', code: 'MATH1201', term: '2026-2027-1' },
      { id: '2', name: '程序设计思想与方法', code: 'CS1501', term: '2026-2027-1' },
      { id: '3', name: '大学物理', code: 'PHYS1201', term: '2026-2027-1' },
      { id: '4', name: '线性代数', code: 'MATH1205', term: '2026-2027-1' },
      { id: '5', name: '大学英语', code: 'ENGL1101', term: '2026-2027-1' }
    ]

    window.Capacitor.nativePromise = async (plugin, method, args) => {
      if (method === 'status') return { loggedIn: true, name: '交大同学', loginId: 'example' }
      if (method === 'courses') return { items: docCourses }
      if (method === 'exams') return { items: docExams, connected: true, source: '学在交大' }
      if (method === 'calendarWeek') {
        const isTargetWeek = args?.weekStart === '2026-11-02'
        return {
          items: isTargetWeek ? [...weekLessons, ...weekAssignments] : [],
          officialConnected: true,
          needsSupplement: false
        }
      }
      if (method === 'calendarWeekOfficial') {
        const isTargetWeek = args?.weekStart === '2026-11-02'
        return { items: isTargetWeek ? weekLessons : [], connected: true }
      }
      return original(plugin, method, args)
    }
  })
}

try {
  // 1 & 2. Phone portrait (390x844 @ 1.5x -> 585x1266): home.png + courses.png
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1.5,
    locale: 'zh-CN',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    hasTouch: true,
    isMobile: true
  })
  const phoneErrors = []
  phone.on('pageerror', e => phoneErrors.push(e.message))
  await phone.clock.install({ time: new Date('2026-11-04T10:20:00+08:00') })
  await mockNative(phone, { schoolEvents: true })
  await installAndroidDocOverrides(phone)
  await phone.goto('http://127.0.0.1:5199')
  await phone.getByText('交大同学', { exact: true }).waitFor()
  await phone.getByText('高等数学 A').first().waitFor()
  await phone.waitForTimeout(600)
  await phone.screenshot({ path: path.join(output, 'home.png') })

  await phone.getByRole('button', { name: '课程', exact: true }).click()
  await phone.getByText('程序设计思想与方法', { exact: true }).first().waitFor()
  await phone.waitForTimeout(600)
  await phone.screenshot({ path: path.join(output, 'courses.png') })
  if (phoneErrors.length) throw new Error(phoneErrors.join('\n'))
  await phone.close()

  // 3. Tablet landscape (1280x800 @ 1.5x -> 1920x1200): tablet-calendar.png
  const tablet = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1.5,
    locale: 'zh-CN',
    colorScheme: 'light',
    reducedMotion: 'reduce'
  })
  const tabletErrors = []
  tablet.on('pageerror', e => tabletErrors.push(e.message))
  await tablet.clock.install({ time: new Date('2026-11-04T10:20:00+08:00') })
  await mockNative(tablet, { schoolEvents: true })
  await installAndroidDocOverrides(tablet)
  await tablet.goto('http://127.0.0.1:5199')
  await tablet.getByText('交大同学', { exact: true }).waitFor()
  await tablet.getByRole('button', { name: '日历', exact: true }).click()
  await tablet.getByText('大学物理考试').first().waitFor()
  await tablet.waitForTimeout(700)
  await tablet.screenshot({ path: path.join(output, 'tablet-calendar.png') })
  if (tabletErrors.length) throw new Error(tabletErrors.join('\n'))
  await tablet.close()

  console.log('Captured 3 Android screens from application components with sanitized example data')
} finally {
  await browser.close()
  await server.httpServer.close()
}
