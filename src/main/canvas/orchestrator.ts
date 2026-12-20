/**
 * Canvas 下载编排器 — 注册 IPC 处理器，协调扫描 / 下载流程
 *
 * 对应 Python main.py 的 _run_course_pipeline 以及各 downloader 模块的调用入口。
 * 所有 Canvas IPC handler 在这里集中注册。
 */
import { ipcMain, dialog } from 'electron'
import { validateIpcSender, DEFAULT_UNTRUSTED_IPC_ERROR } from '../utils/ipc-guard'
import { triggerRescheduleAll } from '../concurrency'
import { existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { digest } from '../backup/catalog'
import type {
  CanvasAssignmentItem,
  CanvasDownloadTaskSpec,
  CanvasFileItem,
  CanvasLectureDownloadItem,
  CanvasVideoSession,
  VideoQualityOption,
  CanvasAssignmentExportOptions
} from '../../shared/types'
import { buildCloudRemoteSegments, resolveArchiveFolderSegments } from '../../shared/utils'
import { downloadAssignmentArchive } from './assignment-download'
import {
  downloadLectureTranscript,
  downloadVsjtuLectureTranscript,
  exportCanvasSummaryDocx,
  fetchAiTranscript,
  fetchCanvasTextSummary,
  fetchVsjtuTextSummary,
  fetchVsjtuTranscript
} from './transcript-download'
import {
  listCourses,
  fetchCourseModules,
  fetchPageBody,
  extractVideoIframes,
  extractVshareLinks,
  sanitizeFsName
} from './api'
import {
  buildClassVideoFileName,
  extractLectureNum
} from './video-tokens'
import { fetchLegacyVodStreamUrls } from './legacy-video'
import { isLegacyCanvasVideo } from '../../shared/canvas-video'
import { downloadModuleVideo } from './hls-download'
import { cloudFileExists, uploadLocalFileToCloud } from '../cloudpan'

import {
  setCanvasSession,
  getSession,
  invalidateCanvasLogin,
  ensureCanvasLogin
} from './auth-sso'
import {
  setCanvasEmitter,
  emitToRenderer,
  emitCanvasTaskSnapshot
} from './events'
import {
  scanCourse,
  scanCanvasClassVideos,
  setCachedLtiToken,
  getCachedToken,
  ensureCanvasLtiToken
} from './scanner'
import { fetchPptSliceList, fetchVsjtuPptSliceList } from './ppt-download'
import { resolveIvsVideoId } from './video-tokens'
import {
  handlePptDownload,
  handlePptDownloadBatch
} from './ppt-orchestrator'

export {
  setCanvasSession,
  invalidateCanvasLogin,
  ensureCanvasLogin,
  setCanvasEmitter,
  scanCourse,
  scanCanvasClassVideos,
  setCachedLtiToken
}

// ─── 并发槽位控制 ─────────────────────────────────────────────

type ConcurrencyProvider = () => { active: number; concurrency: number }
let _concurrencyProvider: ConcurrencyProvider | null = null

export function setConcurrencyProvider(provider: ConcurrencyProvider): void {
  _concurrencyProvider = provider
}

type HlsActiveReporter = (delta: number) => void
let _hlsActiveReporter: HlsActiveReporter | null = null

export function setHlsActiveReporter(reporter: HlsActiveReporter): void {
  _hlsActiveReporter = reporter
}

const concurrencyResolvers = new Set<() => void>()

export function notifyConcurrencySlotAvailable(): void {
  if (concurrencyResolvers.size === 0) return
  const waiters = Array.from(concurrencyResolvers)
  concurrencyResolvers.clear()
  for (const r of waiters) r()
}

const activeHlsControllers = new Map<string, AbortController>()

export function cancelHlsDownloadTask(taskId: string): boolean {
  const ctrl = activeHlsControllers.get(taskId)
  if (!ctrl) return false
  activeHlsControllers.delete(taskId)
  ctrl.abort()
  return true
}

export function cancelAllHlsDownloads(): void {
  for (const [id, ctrl] of activeHlsControllers.entries()) {
    activeHlsControllers.delete(id)
    ctrl.abort()
  }
  notifyConcurrencySlotAvailable()
}

function isAbortLikeError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.message === 'AbortError')
}

async function waitForConcurrencySlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    const err = new Error('AbortError')
    err.name = 'AbortError'
    throw err
  }
  if (!_concurrencyProvider) return
  while (true) {
    if (signal?.aborted) {
      const err = new Error('AbortError')
      err.name = 'AbortError'
      throw err
    }
    const { active, concurrency } = _concurrencyProvider()
    if (active < concurrency) return
    let resolver!: () => void
    const slotPromise = new Promise<void>(r => { resolver = r })
    concurrencyResolvers.add(resolver)
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => { resolver() }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await Promise.race([
        slotPromise,
        new Promise<void>(r => { timer = setTimeout(r, 10_000) })
      ])
    } finally {
      signal?.removeEventListener('abort', onAbort)
      concurrencyResolvers.delete(resolver)
      if (timer) clearTimeout(timer)
    }
  }
}

// ─── 注册所有 Canvas IPC handler ──────────────────────────────

export function registerCanvasHandlers(): void {
  const handle: typeof ipcMain.handle = (channel, listener) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!validateIpcSender(event)) {
        return { ok: false, error: DEFAULT_UNTRUSTED_IPC_ERROR }
      }
      return listener(event, ...args)
    })

  // ─── 列出课程 ───
  handle('canvas:list-courses', async () => {
    try {
      const loggedIn = await ensureCanvasLogin()
      if (!loggedIn) return { ok: false, error: 'Canvas 登录失败，请先登录 jAccount' }

      try {
        const courses = await listCourses(getSession())
        return { ok: true, courses }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.includes('401') || msg.includes('未经身份验证')) {
          console.log('[canvas] API 401，清除 SSO 缓存重试')
          invalidateCanvasLogin()
          const loggedIn2 = await ensureCanvasLogin()
          if (!loggedIn2) return { ok: false, error: 'Canvas 登录失败' }
          const courses = await listCourses(getSession())
          return { ok: true, courses }
        }
        throw err
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 扫描课程（文件 + modules + syllabus） ───
  handle('canvas:scan-course', async (_e, courseId: number) => {
    return scanCourse(getSession(), courseId)
  })

  // ─── 构建下载任务 spec 列表 ───
  handle(
    'canvas:build-download-specs',
    async (
      _e,
      courseName: string,
      courseId: number,
      files: CanvasFileItem[],
      folderMap: Record<number, string>,
      _destRoot: string,
      term?: string
    ) => {
      const specs: CanvasDownloadTaskSpec[] = []
      const cleanCourse = sanitizeFsName(courseName)

      for (const f of files) {
        const relDir = folderMap[f.folderId ?? -1] || ''
        specs.push({
          taskId: `canvas_file_${courseId}_${f.fileId}`,
          url: f.url,
          courseName: cleanCourse,
          term,
          category: '课件资料',
          subDir: relDir || undefined,
          platform: 'Canvas课程',
          fileName: sanitizeFsName(f.displayName),
          source: 'canvas-files',
          rawFileId: f.fileId,
          resourceSize: f.size,
          resourceVersion: digest(JSON.stringify([f.fileId, f.updatedAt || '', f.size, f.displayName])),
          backupCourse: { key: `canvas:${courseId}`, source: 'canvas', id: String(courseId), name: courseName, term },
          canvasCourseId: courseId,
          canvasRelPath: relDir
        })
      }

      return { ok: true, specs }
    }
  )

  // ─── 课堂视频扫描 ───
  handle('canvas:class-video-scan', (_e, courseId: number) => scanCanvasClassVideos(courseId))

  // ─── 课堂视频下载 ───
  handle(
    'canvas:class-video-download',
    async (
      _e,
      courseName: string,
      courseId: number,
      sessions: CanvasVideoSession[],
      selectedTeachers: string[],
      token: string,
      _canvasCourseId: string,
      destRoot: string,
      conflictStrategy?: 'skip' | 'overwrite',
      term?: string,
      namingTemplate?: string
    ) => {
      try {
        const session = getSession()
        const cleanCourse = sanitizeFsName(courseName)
        const folderSegs = resolveArchiveFolderSegments(namingTemplate, {
          term,
          course: courseName,
          category: '课堂视频',
          platform: 'Canvas课程'
        })
        const videosDir = destRoot ? join(destRoot, ...folderSegs) : ''
        if (videosDir) mkdirSync(videosDir, { recursive: true })

        const overwrite = conflictStrategy === 'overwrite'
        const filtered = sessions.filter(s => selectedTeachers.includes(s.teacher))
        const specs: CanvasDownloadTaskSpec[] = []

        for (let idx = 0; idx < filtered.length; idx++) {
          const s = filtered[idx]
          const isLegacy = isLegacyCanvasVideo(s)
          if (isLegacy) {
            const streamUrls = await fetchLegacyVodStreamUrls(session, s.videoId)
            const lecNum = extractLectureNum(s.videoName) || (idx + 1)
            if (streamUrls.teacherUrl) {
              const fileName = `${cleanCourse} - 第${lecNum}讲 教师视角 (MP4).mp4`
              const destPath = videosDir ? join(videosDir, fileName) : ''
              const taskId = `canvas_legacy_vid_${courseId}_${s.videoId}_0`
              if (!overwrite && destPath && existsSync(destPath) && statSync(destPath).size > 0) {
                emitToRenderer('download:progress', {
                  taskId, state: 'skipped', received: 0, total: 0, filePath: destPath, message: '已存在，跳过'
                })
              } else {
                specs.push({
                  taskId,
                  url: streamUrls.teacherUrl,
                  courseName: cleanCourse,
                  term,
                  category: '课堂视频',
                  platform: 'Canvas课程',
                  fileName,
                  source: 'canvas-video',
                  canvasCourseId: courseId,
                  canvasVideoId: s.videoId,
                  canvasStreamIdx: 0,
                  isHls: false
                })
              }
            }
            if (streamUrls.pptUrl) {
              const fileName = `${cleanCourse} - 第${lecNum}讲 PPT投影视角 (MP4).mp4`
              const destPath = videosDir ? join(videosDir, fileName) : ''
              const taskId = `canvas_legacy_vid_${courseId}_${s.videoId}_1`
              if (!overwrite && destPath && existsSync(destPath) && statSync(destPath).size > 0) {
                emitToRenderer('download:progress', {
                  taskId, state: 'skipped', received: 0, total: 0, filePath: destPath, message: '已存在，跳过'
                })
              } else {
                specs.push({
                  taskId,
                  url: streamUrls.pptUrl,
                  courseName: cleanCourse,
                  term,
                  category: '课堂视频',
                  platform: 'Canvas课程',
                  fileName,
                  source: 'canvas-video',
                  canvasCourseId: courseId,
                  canvasVideoId: s.videoId,
                  canvasStreamIdx: 1,
                  isHls: false
                })
              }
            }
          } else {
            for (let chIdx = 0; chIdx < 2; chIdx++) {
              const fileName = buildClassVideoFileName(courseName, s, chIdx)
              const destPath = videosDir ? join(videosDir, fileName) : ''
              const taskId = `canvas_cvid_${courseId}_${s.courId}_${chIdx}`
              if (!overwrite && destPath && existsSync(destPath) && statSync(destPath).size > 0) {
                emitToRenderer('download:progress', {
                  taskId, state: 'skipped', received: 0, total: 0, filePath: destPath, message: '已存在，跳过'
                })
                continue
              }
              specs.push({
                taskId,
                url: '',
                courseName: cleanCourse,
                term,
                category: '课堂视频',
                platform: 'Canvas课程',
                fileName,
                source: 'canvas-class-video',
                canvasCourseId: courseId,
                canvasVideoId: s.videoId,
                canvasVideoToken: token,
                canvasStreamIdx: chIdx,
                isHls: true
              })
            }
          }
        }

        return { ok: true, specs }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  // ─── 按讲次下载课堂视频 ───
  handle(
    'canvas:download-lectures',
    async (
      _e,
      courseName: string,
      courseId: number,
      lectureItems: CanvasLectureDownloadItem[],
      token: string,
      destRoot: string,
      conflictStrategy?: 'skip' | 'overwrite',
      term?: string,
      qualityOption?: VideoQualityOption,
      namingTemplate?: string
    ) => {
      try {
        const cleanCourse = sanitizeFsName(courseName)
        const overwrite = conflictStrategy === 'overwrite'
        const isAudioOnly = qualityOption === 'audio_only'
        const videoCategory = isAudioOnly ? '课堂原声音频' : '课堂视频'
        const folderSegs = resolveArchiveFolderSegments(namingTemplate, {
          term,
          course: courseName,
          category: videoCategory,
          platform: 'Canvas课程'
        })
        const videosDir = destRoot ? join(destRoot, ...folderSegs) : ''
        if (videosDir) mkdirSync(videosDir, { recursive: true })
        const specs: CanvasDownloadTaskSpec[] = []
        for (const item of lectureItems) {
          const session = item.teacher ?? item.ppt
          if (!session) continue
          const isLegacy = isLegacyCanvasVideo(session)

          if (isLegacy) {
            const streamUrls = await fetchLegacyVodStreamUrls(getSession(), session.videoId)
            if (item.teacher && streamUrls.teacherUrl) {
              const rawFileName = `${cleanCourse} - 第${item.lectureNum}讲 教师视角 (MP4).mp4`
              const fileName = isAudioOnly ? rawFileName.replace(/\.mp4$/, '.m4a') : rawFileName
              const destPath = videosDir ? join(videosDir, fileName) : ''
              const taskId = `canvas_lecture_${courseId}_${item.lectureNum}_teacher`
              if (!overwrite && destPath && existsSync(destPath) && statSync(destPath).size > 0) {
                emitToRenderer('download:progress', {
                  taskId, state: 'skipped', received: 0, total: 0, filePath: destPath, message: '已存在，跳过'
                })
              } else {
                specs.push({
                  taskId,
                  url: streamUrls.teacherUrl,
                  courseName: cleanCourse,
                  term,
                  category: videoCategory,
                  platform: 'Canvas课程',
                  fileName,
                  source: 'canvas-video',
                  canvasCourseId: courseId,
                  canvasVideoId: session.videoId,
                  canvasStreamIdx: 0,
                  isHls: false,
                  extractAudio: isAudioOnly
                })
              }
            }
            if (item.ppt && !isAudioOnly && streamUrls.pptUrl) {
              const fileName = `${cleanCourse} - 第${item.lectureNum}讲 PPT投影视角 (MP4).mp4`
              const destPath = videosDir ? join(videosDir, fileName) : ''
              const taskId = `canvas_lecture_${courseId}_${item.lectureNum}_ppt`
              if (!overwrite && destPath && existsSync(destPath) && statSync(destPath).size > 0) {
                emitToRenderer('download:progress', {
                  taskId, state: 'skipped', received: 0, total: 0, filePath: destPath, message: '已存在，跳过'
                })
              } else {
                specs.push({
                  taskId,
                  url: streamUrls.pptUrl,
                  courseName: cleanCourse,
                  term,
                  category: videoCategory,
                  platform: 'Canvas课程',
                  fileName,
                  source: 'canvas-video',
                  canvasCourseId: courseId,
                  canvasVideoId: session.videoId,
                  canvasStreamIdx: 1,
                  isHls: false
                })
              }
            }
          } else {
            const roles: Array<{ role: 'teacher' | 'ppt'; idx: number }> = []
            if (item.teacher) roles.push({ role: 'teacher', idx: 0 })
            if (item.ppt && !isAudioOnly) roles.push({ role: 'ppt', idx: 1 })
            for (const { role: chRole, idx: chIdx } of roles) {
              const taskId = `canvas_lecture_${courseId}_${item.lectureNum}_${chRole}`
              const rawFileName = buildClassVideoFileName(courseName, session, chIdx)
              const fileName = isAudioOnly ? rawFileName.replace(/\.mp4$/, '.m4a') : rawFileName
              const destPath = videosDir ? join(videosDir, fileName) : ''
              if (!overwrite && destPath && existsSync(destPath) && statSync(destPath).size > 0) {
                emitToRenderer('download:progress', {
                  taskId, state: 'skipped', received: 0, total: 0, filePath: destPath, message: '已存在，跳过'
                })
                continue
              }
              specs.push({
                taskId,
                url: '',
                courseName: cleanCourse,
                term,
                category: videoCategory,
                platform: 'Canvas课程',
                fileName,
                source: 'canvas-class-video',
                canvasCourseId: courseId,
                canvasVideoId: session.videoId,
                canvasVideoToken: token,
                canvasStreamIdx: chIdx,
                isHls: true,
                extractAudio: isAudioOnly
              })
            }
          }
        }

        return { ok: true, specs }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  // ─── 模块视频扫描 ───
  handle('canvas:module-video-scan', async (_e, courseId: number) => {
    try {
      const session = getSession()
      const modules = await fetchCourseModules(session, courseId)

      const iframes: Array<{ moduleName: string; pageTitle: string; iframeUrl: string }> = []
      const extTools: Array<{ moduleItemId: number; fileId: string; title: string }> = []
      const extUrls: Array<{ uuid: string; title: string }> = []

      const extToolRe = /playerPage\/index\?fileId=(\d+)/
      const vshareRe = /vshare\.sjtu\.edu\.cn\/play\/([a-f0-9-]+)/i

      const knownVshareUuids = new Set<string>()
      const pageItems: Array<{ moduleName: string; pageTitle: string; pageUrl: string }> = []
      for (const m of modules) {
        for (const item of m.items) {
          if (item.type === 'ExternalTool' && item.externalUrl) {
            const m1 = extToolRe.exec(item.externalUrl)
            if (m1 && item.id) {
              extTools.push({ moduleItemId: item.id, fileId: m1[1], title: item.title })
            }
          } else if (item.type === 'ExternalUrl' && item.externalUrl) {
            const m2 = vshareRe.exec(item.externalUrl)
            if (m2) {
              extUrls.push({ uuid: m2[1], title: item.title })
              knownVshareUuids.add(m2[1])
            }
          } else if (item.type === 'Page' && item.pageUrl) {
            pageItems.push({ moduleName: m.name, pageTitle: item.title, pageUrl: item.pageUrl })
          }
        }
      }

      const CONCURRENCY = 5
      for (let i = 0; i < pageItems.length; i += CONCURRENCY) {
        const batch = pageItems.slice(i, i + CONCURRENCY)
        const results = await Promise.allSettled(
          batch.map(async p => {
            const body = await fetchPageBody(session, courseId, p.pageUrl)
            return { page: p, body }
          })
        )
        for (let j = 0; j < results.length; j++) {
          const r = results[j]
          if (r.status !== 'fulfilled') {
            console.warn(`[canvas:module-video-scan] 页面抓取失败: ${batch[j].pageUrl}`, r.reason)
            continue
          }
          const found = extractVideoIframes(r.value.body)
          for (const url of found) {
            iframes.push({
              moduleName: r.value.page.moduleName,
              pageTitle: r.value.page.pageTitle,
              iframeUrl: url
            })
          }
          const vshareUuids = extractVshareLinks(r.value.body)
          for (const uuid of vshareUuids) {
            if (!knownVshareUuids.has(uuid)) {
              knownVshareUuids.add(uuid)
              extUrls.push({ uuid, title: r.value.page.pageTitle })
            }
          }
        }
      }

      console.log(`[canvas:module-video-scan] 课程 ${courseId}: iframe=${iframes.length} extTool=${extTools.length} extUrl=${extUrls.length}`)
      return { ok: true, tasks: iframes, extTools, extUrls }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 模块视频下载（直接 MP4，走 download:start） ───
  handle(
    'canvas:module-video-download',
    async (
      _e,
      courseName: string,
      courseId: number,
      extTools: Array<{ moduleItemId: number; fileId: string; title: string }>,
      extUrls: Array<{ uuid: string; title: string }>,
      destRoot: string,
      conflictStrategy?: 'skip' | 'overwrite',
      term?: string,
      namingTemplate?: string
    ) => {
      try {
        const cleanCourse = sanitizeFsName(courseName)
        const folderSegs = resolveArchiveFolderSegments(namingTemplate, {
          term,
          course: courseName,
          category: '课堂视频',
          subDir: '单元视频',
          platform: 'Canvas课程'
        })
        const videosDir = destRoot ? join(destRoot, ...folderSegs) : ''
        if (videosDir) mkdirSync(videosDir, { recursive: true })

        const overwrite = conflictStrategy === 'overwrite'
        const specs: CanvasDownloadTaskSpec[] = []

        for (const t of extTools) {
          const taskId = `canvas_exttool_${courseId}_${t.fileId}`
          const baseName = sanitizeFsName(`${courseName}-${t.title}`)
          const mp4Path = videosDir ? join(videosDir, `${baseName}.mp4`) : ''
          if (!overwrite && mp4Path && existsSync(mp4Path) && statSync(mp4Path).size > 0) {
            emitToRenderer('download:progress', { taskId, state: 'skipped', received: 0, total: 0, filePath: mp4Path, message: '已存在，跳过' })
            continue
          }
          specs.push({
            taskId,
            url: '',
            courseName: cleanCourse,
            term,
            category: '课堂视频',
            subDir: '单元视频',
            platform: 'Canvas课程',
            fileName: `${baseName}.mp4`,
            source: 'canvas-exttool-video',
            canvasCourseId: courseId,
            canvasModuleItemId: t.moduleItemId,
            canvasFileId: t.fileId
          })
        }

        for (const u of extUrls) {
          const taskId = `canvas_exturl_${courseId}_${u.uuid}`
          const baseName = sanitizeFsName(`${courseName}-${u.title}`)
          const mp4Path = videosDir ? join(videosDir, `${baseName}.mp4`) : ''
          if (!overwrite && mp4Path && existsSync(mp4Path) && statSync(mp4Path).size > 0) {
            emitToRenderer('download:progress', { taskId, state: 'skipped', received: 0, total: 0, filePath: mp4Path, message: '已存在，跳过' })
            continue
          }
          specs.push({
            taskId,
            url: '',
            courseName: cleanCourse,
            term,
            category: '课堂视频',
            subDir: '单元视频',
            platform: 'Canvas课程',
            fileName: `${baseName}.mp4`,
            source: 'canvas-exturl-video',
            canvasCourseId: courseId,
            canvasVshareUuid: u.uuid
          })
        }

        return { ok: true, specs }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
  )

  // ─── 模块嵌入视频实时下载（HLS 流程） ───
  handle(
    'canvas:download-module-video-now',
    async (
      _e,
      courseName: string,
      iframeUrl: string,
      baseName: string,
      destRoot: string,
      taskId: string,
      cloudUserToken?: string,
      conflictStrategy?: 'skip' | 'overwrite',
      qualityOption?: number | string,
      term?: string,
      cloudDestRoot?: string,
      namingTemplate?: string
    ) => {
      const abortController = new AbortController()
      if (taskId) {
        activeHlsControllers.set(taskId, abortController)
      }
      try {
        const session = getSession()
        const localDest = destRoot || (process.platform === 'win32' ? 'C:/tmp' : '/tmp')
        const folderSegs = resolveArchiveFolderSegments(namingTemplate, {
          term,
          course: courseName,
          category: '课堂视频',
          subDir: '单元视频',
          platform: 'Canvas课程'
        })
        const videosDir = join(localDest, ...folderSegs)
        mkdirSync(videosDir, { recursive: true })

        const strategy = conflictStrategy ?? 'skip'
        const remotePathBase = buildCloudRemoteSegments(
          cloudDestRoot,
          [...folderSegs, sanitizeFsName(baseName)],
          'SJTU Canvas课程'
        ).join('/')
        const localMp4 = join(videosDir, `${baseName}.mp4`)
        const localTs = join(videosDir, `${baseName}.ts`)

        if (cloudUserToken && !destRoot && strategy === 'skip') {
          if (await cloudFileExists(cloudUserToken, `${remotePathBase}.mp4`)) {
            console.log(`[hls] 云盘已存在，跳过: ${remotePathBase}.mp4`)
            return { ok: true, skipped: true, cloudPath: `${remotePathBase}.mp4` }
          }
        }

        if (strategy === 'overwrite') {
          try { if (existsSync(localMp4)) unlinkSync(localMp4) } catch { /* ignore */ }
          try { if (existsSync(localTs)) unlinkSync(localTs) } catch { /* ignore */ }
        }

        if (taskId) {
          emitCanvasTaskSnapshot({
            taskId,
            state: 'downloading',
            received: 0,
            total: 0,
            fileName: `${baseName}.mp4`,
            courseName,
            transferKind: 'course-download',
            canPause: false,
            message: '等待并发槽位…'
          })
        }

        await waitForConcurrencySlot(abortController.signal)

        _hlsActiveReporter?.(1)
        const isAudioOnly = qualityOption === 'audio_only'

        let result
        try {
          result = await downloadModuleVideo(
            session,
            iframeUrl,
            videosDir,
            baseName,
            p => {
              if (abortController.signal.aborted) return
              if (taskId) {
                emitCanvasTaskSnapshot({
                  taskId,
                  state: 'downloading',
                  received: p.bytesWritten || p.segmentsDone || 0,
                  total: p.segmentsTotal || 0,
                  unit: p.bytesWritten ? 'bytes' : 'count',
                  message: p.message || '下载 HLS 视频流…'
                })
              }
              emitToRenderer('canvas:hls-progress', {
                taskId,
                baseName,
                ...p
              })
            },
            isAudioOnly,
            abortController.signal
          )
        } catch (hlsErr) {
          if (taskId) {
            const canceled = abortController.signal.aborted || isAbortLikeError(hlsErr)
            emitCanvasTaskSnapshot({
              taskId,
              state: canceled ? 'cancelled' : 'error',
              received: 0,
              total: 0,
              message: canceled ? '已取消' : (hlsErr instanceof Error ? hlsErr.message : String(hlsErr))
            })
          }
          throw hlsErr
        } finally {
          _hlsActiveReporter?.(-1)
          notifyConcurrencySlotAvailable()
          triggerRescheduleAll()
        }

        if (!cloudUserToken) {
          if (taskId) {
            emitCanvasTaskSnapshot({
              taskId,
              state: result.skipped ? 'skipped' : 'done',
              received: 1,
              total: 1,
              filePath: result.path,
              message: result.skipped ? '已存在，跳过' : '完成'
            })
          }
          return { ok: true, skipped: result.skipped, path: result.path, format: result.format }
        }

        const remotePath = `${remotePathBase}.${result.format}`
        if (taskId) {
          emitCanvasTaskSnapshot({
            taskId,
            state: 'downloading',
            received: 0,
            total: 0,
            message: '正在上传到云盘…'
          })
        }
        emitToRenderer('canvas:hls-progress', {
          taskId, baseName,
          phase: 'uploading', segmentsDone: 0, segmentsTotal: 0, bytesWritten: 0,
          message: '正在上传到云盘…'
        })
        try {
          const r = await uploadLocalFileToCloud(
            cloudUserToken,
            result.path,
            remotePath,
            strategy,
            (uploaded, total) => {
              if (abortController.signal.aborted) return
              if (taskId) {
                emitCanvasTaskSnapshot({
                  taskId,
                  state: 'downloading',
                  received: uploaded,
                  total,
                  message: `上传中 ${Math.round(uploaded / 1048576)}/${Math.round(total / 1048576)}MB`
                })
              }
              emitToRenderer('canvas:hls-progress', {
                taskId, baseName,
                phase: 'uploading', segmentsDone: 0, segmentsTotal: 0,
                bytesWritten: uploaded,
                message: `上传中 ${Math.round(uploaded / 1048576)}/${Math.round(total / 1048576)}MB`
              })
            },
            undefined,
            { signal: abortController.signal }
          )
          const cloudPath = r.path?.[0] ?? remotePath

          if (!destRoot) {
            try { unlinkSync(result.path) } catch { /* ignore */ }
          }
          if (taskId) {
            emitCanvasTaskSnapshot({
              taskId,
              state: 'done',
              received: 1,
              total: 1,
              filePath: destRoot ? result.path : undefined,
              cloudPath,
              message: '完成'
            })
          }
          return { ok: true, path: destRoot ? result.path : undefined, format: result.format, cloudPath }
        } catch (err) {
          if (err instanceof Error && err.name === 'FileExistsError' && (conflictStrategy ?? 'skip') === 'skip') {
            if (!destRoot) {
              try { unlinkSync(result.path) } catch { /* ignore */ }
            }
            if (taskId) {
              emitCanvasTaskSnapshot({
                taskId,
                state: 'skipped',
                received: 1,
                total: 1,
                cloudPath: remotePath,
                message: '已存在，跳过'
              })
            }
            return { ok: true, skipped: true, cloudPath: remotePath }
          }
          if (!destRoot) {
            try { unlinkSync(result.path) } catch { /* ignore */ }
          }
          const msg = err instanceof Error ? err.message : String(err)
          if (taskId) {
            const canceled = abortController.signal.aborted || isAbortLikeError(err) || /aborted/i.test(msg)
            emitCanvasTaskSnapshot({
              taskId,
              state: canceled ? 'cancelled' : 'error',
              received: 0,
              total: 0,
              message: canceled ? '已取消' : `云盘转存失败: ${msg}`
            })
          }
          if (abortController.signal.aborted || isAbortLikeError(err) || /aborted/i.test(msg)) {
            return { ok: false, canceled: true, error: '已取消' }
          }
          return { ok: false, path: destRoot ? result.path : undefined, error: `云盘转存失败: ${msg}` }
        }
      } catch (err) {
        if (abortController.signal.aborted || isAbortLikeError(err)) {
          if (taskId) {
            emitCanvasTaskSnapshot({
              taskId,
              state: 'cancelled',
              received: 0,
              total: 0,
              message: '已取消'
            })
          }
          return { ok: false, canceled: true, error: '已取消' }
        }
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      } finally {
        if (taskId) activeHlsControllers.delete(taskId)
      }
    }
  )

  // ─── PPT 课件单讲 / 批量下载 ───
  handle('canvas:ppt-download', async (_event, opts) => handlePptDownload(opts))
  handle('canvas:ppt-download-batch', async (_event, opts) => handlePptDownloadBatch(opts))

  // ─── 批量下载课程作业 (Assignments & Submissions) ───
  handle('canvas:assignment-download-batch', async (_event, opts: {
    taskId?: string
    courseId: number
    courseName: string
    assignments: CanvasAssignmentItem[]
    destRoot: string
    term?: string
    conflictStrategy?: 'skip' | 'overwrite'
    options?: CanvasAssignmentExportOptions
    cloudUserToken?: string
    cloudDestRoot?: string
    namingTemplate?: string
  }) => {
    try {
      const session = getSession()
      const taskId = opts.taskId
      const total = opts.assignments.length
      const results: Array<{ assignmentName: string; ok: boolean; path?: string; cloudPath?: string; error?: string }> = []

      if (taskId) {
        emitCanvasTaskSnapshot({
          taskId,
          state: 'downloading',
          received: 0,
          total,
          unit: 'count',
          fileName: `${opts.courseName} 课程作业归档 (${total}项)`,
          courseName: opts.courseName,
          transferKind: 'course-download',
          canPause: false,
          message: '开始归档课程作业…'
        })
        emitToRenderer('canvas:assignment-progress', { taskId, current: 0, total, phase: '开始归档课程作业…' })
      }

      for (let i = 0; i < opts.assignments.length; i++) {
        const assignment = opts.assignments[i]
        if (taskId) {
          emitToRenderer('canvas:assignment-progress', {
            taskId, current: i, total,
            phase: `正在归档 ${assignment.name}…`,
            assignmentName: assignment.name
          })
        }

        const res = await downloadAssignmentArchive(
          session,
          {
            courseName: opts.courseName,
            courseId: opts.courseId,
            assignment,
            destRoot: opts.destRoot,
            term: opts.term,
            conflictStrategy: opts.conflictStrategy,
            options: opts.options,
            cloudUserToken: opts.cloudUserToken,
            cloudDestRoot: opts.cloudDestRoot,
            namingTemplate: opts.namingTemplate
          },
          (phase) => {
            if (!taskId) return
            emitCanvasTaskSnapshot({
              taskId,
              state: 'downloading',
              received: i,
              total,
              unit: 'count',
              message: `${assignment.name} · ${phase}`
            })
            emitToRenderer('canvas:assignment-progress', {
              taskId, current: i, total,
              phase,
              assignmentName: assignment.name
            })
          }
        )

        results.push({ assignmentName: assignment.name, ok: res.ok, path: res.path, cloudPath: res.cloudPath, error: res.error })

        if (taskId) {
          emitCanvasTaskSnapshot({
            taskId,
            state: 'downloading',
            received: i + 1,
            total,
            unit: 'count',
            message: res.ok ? `${assignment.name} 归档完成` : `${assignment.name} 归档失败`
          })
          emitToRenderer('canvas:assignment-progress', {
            taskId, current: i + 1, total,
            phase: res.ok ? `${assignment.name} 归档完成` : `${assignment.name} 归档失败`,
            assignmentName: assignment.name
          })
        }
      }

      if (taskId) {
        const failedCount = results.filter(r => !r.ok).length
        emitCanvasTaskSnapshot({
          taskId,
          state: failedCount === total && total > 0 ? 'error' : 'done',
          received: total,
          total,
          unit: 'count',
          message: failedCount > 0 ? `完成 ${total - failedCount}/${total} 项（${failedCount} 项失败）` : '完成'
        })
        emitToRenderer('canvas:assignment-progress', { taskId, current: total, total, phase: '完成' })
      }

      return { ok: true, results }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 在线获取单讲课堂视频 AI 语音逐字稿（不写盘，支持 Canvas 与旁听双源；缺失凭据自动静默换票） ───
  handle('canvas:fetch-transcript', async (_event, opts: {
    source?: 'canvas' | 'vsjtu'
    courseId?: string | number
    canvasCourseId?: string | number
    token?: string
    auditedResourceId?: number
    auditedRefId?: number
    auditedVideoId?: number
  }) => {
    try {
      if (opts.source === 'vsjtu' || (!opts.courseId && (opts.auditedRefId || opts.auditedVideoId))) {
        const items = await fetchVsjtuTranscript({
          resourceId: opts.auditedResourceId,
          refId: opts.auditedRefId,
          videoId: opts.auditedVideoId
        })
        return { ok: true, items }
      }
      if (!opts.courseId) {
        return { ok: false, error: '缺少课堂讲次编号' }
      }
      const session = getSession()
      let token = opts.token || null
      if (!token) {
        const ensured = await ensureCanvasLtiToken(session, {
          canvasCourseId: opts.canvasCourseId,
          videoCourseId: opts.courseId
        })
        if (!ensured.token) {
          return { ok: false, error: ensured.error || '自动获取视频凭据失败，请稍后重试' }
        }
        token = ensured.token
      }
      const items = await fetchAiTranscript(session, token, opts.courseId)
      return { ok: true, items }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 在线获取单讲课堂视频官方概要与思维导图（支持 Canvas 与旁听双源；缺失凭据自动静默换票） ───
  handle('canvas:fetch-text-summary', async (_event, opts: {
    source?: 'canvas' | 'vsjtu'
    courseId?: string | number
    canvasCourseId?: string | number
    token?: string
    auditedResourceId?: number
    auditedRefId?: number
    auditedVideoId?: number
  }) => {
    try {
      if (opts.source === 'vsjtu' || (!opts.courseId && (opts.auditedRefId || opts.auditedVideoId))) {
        const data = await fetchVsjtuTextSummary({
          resourceId: opts.auditedResourceId,
          refId: opts.auditedRefId,
          videoId: opts.auditedVideoId
        })
        return { ok: true, data }
      }
      if (!opts.courseId) {
        return { ok: false, error: '缺少课堂讲次编号' }
      }
      const session = getSession()
      let token = opts.token || null
      if (!token) {
        const ensured = await ensureCanvasLtiToken(session, {
          canvasCourseId: opts.canvasCourseId,
          videoCourseId: opts.courseId
        })
        if (!ensured.token) {
          return { ok: false, error: ensured.error || '自动获取视频凭据失败，请稍后重试' }
        }
        token = ensured.token
      }
      const data = await fetchCanvasTextSummary(session, token, opts.courseId)
      return { ok: true, data }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 在线获取单讲 PPT 幻灯片切片列表（供弹窗左侧在线翻页预览，支持 Canvas 与旁听双源） ───
  handle('canvas:fetch-ppt-slices', async (_event, opts: {
    source: 'canvas' | 'vsjtu'
    canvasCourseId?: string | number
    videoCourseId?: string | number
    ivsVideoId?: string | number
    auditedRefId?: number
  }) => {
    try {
      if (opts.source === 'vsjtu') {
        if (!opts.auditedRefId) return { ok: false, error: '缺少旁听讲次编号' }
        const slices = await fetchVsjtuPptSliceList(opts.auditedRefId)
        return {
          ok: true,
          slices: slices.map((s, idx) => ({
            index: idx + 1,
            url: s.pptImgUrl,
            createSec: Number(s.createSec || 0)
          }))
        }
      }
      if (!opts.ivsVideoId) return { ok: false, error: '当前讲次暂无 PPT 幻灯片记录' }
      const session = getSession()
      const ensured = await ensureCanvasLtiToken(session, {
        canvasCourseId: opts.canvasCourseId,
        videoCourseId: opts.videoCourseId
      })
      if (!ensured.token) {
        return { ok: false, error: ensured.error || '自动获取课堂 PPT 凭据失败，请稍后重试' }
      }
      const realId = await resolveIvsVideoId(session, ensured.token, String(opts.ivsVideoId))
      if (!realId || !Number.isFinite(realId)) {
        return { ok: true, slices: [] }
      }
      const slices = await fetchPptSliceList(session, ensured.token, realId)
      return {
        ok: true,
        slices: slices.map((s, idx) => ({
          index: idx + 1,
          url: s.pptImgUrl,
          createSec: Number(s.createSec || 0)
        }))
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 代理拉取单张 PPT 幻灯片图片并按条数 + 字节双上限 LRU 缓存返回 data URL（P2-13） ───
  const pptPreviewImageCache = new Map<string, { dataUrl: string; bytes: number }>()
  let pptPreviewCacheTotalBytes = 0
  const PPT_PREVIEW_CACHE_MAX = 60
  const PPT_PREVIEW_CACHE_MAX_BYTES = 32 * 1024 * 1024 // 32MB 硬上限
  const isTrustedPptImageUrl = (rawUrl: string): boolean => {
    try {
      const u = new URL(rawUrl)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
      const host = u.hostname.toLowerCase()
      return (
        host === 'sjtu.edu.cn' ||
        host.endsWith('.sjtu.edu.cn') ||
        host === 'sjtu.cn' ||
        host.endsWith('.sjtu.cn')
      )
    } catch {
      return false
    }
  }

  handle('canvas:fetch-ppt-image-data-url', async (_event, url: string) => {
    try {
      const trimmed = (url || '').trim()
      if (!trimmed || !isTrustedPptImageUrl(trimmed)) {
        return { ok: false, error: '不支持的幻灯片图片地址' }
      }
      const cached = pptPreviewImageCache.get(trimmed)
      if (cached) {
        pptPreviewImageCache.delete(trimmed)
        pptPreviewImageCache.set(trimmed, cached)
        return { ok: true, dataUrl: cached.dataUrl }
      }

      const headers = {
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        Referer: 'https://v.sjtu.edu.cn/'
      }
      const tryFetchBuf = async (
        fn: (input: string, init?: RequestInit) => Promise<Response>
      ): Promise<{ buf: Buffer; mime: string } | null> => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 15_000)
        try {
          const resp = await fn(trimmed, { method: 'GET', headers, signal: controller.signal })
          if (!resp.ok) return null
          const ab = await resp.arrayBuffer()
          if (ab.byteLength === 0 || ab.byteLength > 12 * 1024 * 1024) return null
          const rawMime = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0].trim()
          const mime = rawMime.startsWith('image/') ? rawMime : 'image/jpeg'
          return { buf: Buffer.from(ab), mime }
        } catch {
          return null
        } finally {
          clearTimeout(timer)
        }
      }

      const ses = getSession()
      let fetched =
        ses && typeof ses.fetch === 'function'
          ? await tryFetchBuf(ses.fetch.bind(ses))
          : null
      if (!fetched) {
        fetched = await tryFetchBuf(fetch)
      }
      if (!fetched) {
        return { ok: false, error: '幻灯片图片加载失败' }
      }

      const dataUrl = `data:${fetched.mime};base64,${fetched.buf.toString('base64')}`
      const entryBytes = Buffer.byteLength(dataUrl, 'utf8')
      pptPreviewImageCache.set(trimmed, { dataUrl, bytes: entryBytes })
      pptPreviewCacheTotalBytes += entryBytes
      while (
        pptPreviewImageCache.size > PPT_PREVIEW_CACHE_MAX ||
        pptPreviewCacheTotalBytes > PPT_PREVIEW_CACHE_MAX_BYTES
      ) {
        const oldest = pptPreviewImageCache.entries().next().value as
          | [string, { dataUrl: string; bytes: number }]
          | undefined
        if (!oldest) break
        pptPreviewImageCache.delete(oldest[0])
        pptPreviewCacheTotalBytes = Math.max(0, pptPreviewCacheTotalBytes - oldest[1].bytes)
      }
      return { ok: true, dataUrl }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 导出单讲 Canvas 官方 AI 概要 Word 文档 (.docx) ───
  handle('canvas:export-summary-docx', async (_event, opts: {
    courseId: string | number
    canvasCourseId?: string | number
    defaultName?: string
    token?: string
  }) => {
    try {
      const session = getSession()
      let token = opts.token || null
      if (!token) {
        const ensured = await ensureCanvasLtiToken(session, {
          canvasCourseId: opts.canvasCourseId,
          videoCourseId: opts.courseId
        })
        if (!ensured.token) {
          return { ok: false, error: ensured.error || '自动获取视频凭据失败，请稍后重试' }
        }
        token = ensured.token
      }
      const safeName = sanitizeFsName(opts.defaultName || `课堂概要_${opts.courseId}.docx`)
      const dlg = await dialog.showSaveDialog({
        title: '保存 Canvas 官方概要文档',
        defaultPath: safeName.endsWith('.docx') ? safeName : `${safeName}.docx`,
        filters: [{ name: 'Word 文档', extensions: ['docx'] }]
      })
      if (dlg.canceled || !dlg.filePath) return { ok: false, canceled: true }
      return await exportCanvasSummaryDocx(session, token, opts.courseId, dlg.filePath)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 导出单讲课堂视频 AI 语音逐字稿与字幕 (.srt / .md) ───
  handle('canvas:transcript-download', async (_event, opts: {
    courseName: string
    term?: string
    lectureName: string
    videoBaseName: string
    videoSession?: { beginTime: string; teacher: string; classroom: string }
    destRoot: string
    courseId: string | number
    canvasCourseId?: string | number
    namingTemplate?: string
    exportSrt?: boolean
    exportMarkdown?: boolean
    includeOfficialSummary?: boolean
  }) => {
    try {
      const session = getSession()
      const ensured = await ensureCanvasLtiToken(session, {
        canvasCourseId: opts.canvasCourseId,
        videoCourseId: opts.courseId
      })
      if (!ensured.token) return { ok: false, error: ensured.error || '自动获取视频凭据失败，请稍后重试' }
      return await downloadLectureTranscript(session, { ...opts, token: ensured.token })
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // ─── 批量导出多讲课堂实录 AI 语音逐字稿与字幕（支持 Canvas 与旁听双源） ───
  handle('canvas:transcript-download-batch', async (_event, opts: {
    source?: 'canvas' | 'vsjtu'
    taskId?: string
    courseName: string
    term?: string
    destRoot: string
    namingTemplate?: string
    canvasCourseId?: string | number
    lectures: Array<{
      lectureName: string
      videoBaseName: string
      courseId?: string | number
      resourceId?: number
      refId?: number
      videoId?: number
      category?: string
      videoSession?: { beginTime: string; teacher: string; classroom: string }
    }>
    exportSrt?: boolean
    exportMarkdown?: boolean
    includeOfficialSummary?: boolean
  }) => {
    try {
      const isVsjtu = opts.source === 'vsjtu'
      const session = getSession()
      let fallbackToken: string | null = null
      if (!isVsjtu) {
        const firstCourseId = opts.lectures[0]?.courseId
        fallbackToken = firstCourseId ? getCachedToken(firstCourseId) : null
        if (!fallbackToken && (opts.canvasCourseId || firstCourseId)) {
          const ensured = await ensureCanvasLtiToken(session, {
            canvasCourseId: opts.canvasCourseId,
            videoCourseId: firstCourseId
          })
          fallbackToken = ensured.token
        }
        if (!fallbackToken && !opts.lectures.some(l => l.courseId && getCachedToken(l.courseId))) {
          return { ok: false, error: '自动获取课堂视频凭据失败，请刷新课程列表或检查登录状态' }
        }
      }

      const total = opts.lectures.length
      const results: Array<{ lectureName: string; ok: boolean; srtPath?: string; mdPath?: string; count?: number; error?: string }> = []

      if (opts.taskId) {
        emitCanvasTaskSnapshot({
          taskId: opts.taskId,
          state: 'downloading',
          received: 0,
          total,
          unit: 'count',
          fileName: `${opts.courseName} 语音逐字稿 (${total}讲)`,
          courseName: opts.courseName,
          transferKind: 'course-download',
          canPause: false,
          message: '开始导出语音逐字稿…'
        })
        emitToRenderer('canvas:transcript-progress', { taskId: opts.taskId, current: 0, total, phase: '开始导出语音逐字稿…' })
      }

      for (let i = 0; i < total; i++) {
        const lec = opts.lectures[i]
        if (opts.taskId) {
          emitCanvasTaskSnapshot({
            taskId: opts.taskId,
            state: 'downloading',
            received: i,
            total,
            unit: 'count',
            message: `正在处理 ${lec.lectureName}…`
          })
          emitToRenderer('canvas:transcript-progress', {
            taskId: opts.taskId,
            current: i,
            total,
            phase: `正在处理 ${lec.lectureName}…`
          })
        }

        let r: { ok: boolean; srtPath?: string; mdPath?: string; count?: number; error?: string }
        if (isVsjtu) {
          r = await downloadVsjtuLectureTranscript({
            courseName: opts.courseName,
            term: opts.term,
            category: lec.category,
            lectureName: lec.lectureName,
            videoBaseName: lec.videoBaseName,
            videoSession: lec.videoSession,
            destRoot: opts.destRoot,
            resourceId: lec.resourceId,
            refId: lec.refId,
            videoId: lec.videoId,
            namingTemplate: opts.namingTemplate,
            exportSrt: opts.exportSrt ?? true,
            exportMarkdown: opts.exportMarkdown ?? true,
            includeOfficialSummary: opts.includeOfficialSummary ?? true
          })
        } else {
          const lecToken = (lec.courseId ? getCachedToken(lec.courseId) : null) || fallbackToken
          if (!lecToken || !lec.courseId) {
            results.push({ lectureName: lec.lectureName, ok: false, error: '缺少该课程的视频访问凭据，请先重新扫描课程' })
            continue
          }
          r = await downloadLectureTranscript(session, {
            courseName: opts.courseName,
            term: opts.term,
            lectureName: lec.lectureName,
            videoBaseName: lec.videoBaseName,
            videoSession: lec.videoSession,
            destRoot: opts.destRoot,
            courseId: lec.courseId,
            token: lecToken,
            namingTemplate: opts.namingTemplate,
            exportSrt: opts.exportSrt ?? true,
            exportMarkdown: opts.exportMarkdown ?? true,
            includeOfficialSummary: opts.includeOfficialSummary ?? true
          })
        }

        results.push({ lectureName: lec.lectureName, ...r })

        if (opts.taskId) {
          emitCanvasTaskSnapshot({
            taskId: opts.taskId,
            state: 'downloading',
            received: i + 1,
            total,
            unit: 'count',
            message: r.ok ? `${lec.lectureName} 字幕已导出` : `${lec.lectureName} 导出失败`
          })
          emitToRenderer('canvas:transcript-progress', {
            taskId: opts.taskId,
            current: i + 1,
            total,
            phase: r.ok ? `${lec.lectureName} 字幕已导出` : `${lec.lectureName} 导出失败`
          })
        }
      }

      if (opts.taskId) {
        const failedCount = results.filter(r => !r.ok).length
        emitCanvasTaskSnapshot({
          taskId: opts.taskId,
          state: failedCount === total && total > 0 ? 'error' : 'done',
          received: total,
          total,
          unit: 'count',
          message: failedCount > 0 ? `完成 ${total - failedCount}/${total} 讲（${failedCount} 讲失败）` : '完成'
        })
        emitToRenderer('canvas:transcript-progress', { taskId: opts.taskId, current: total, total, phase: '完成' })
      }

      return { ok: true, results }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
}
