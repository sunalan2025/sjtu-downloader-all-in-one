import type Electron from 'electron'
import type {
  CanvasAssignmentItem,
  CanvasFileItem,
  CanvasModule,
  CanvasTeacherSelection,
  CanvasVideoSession,
  CourseResourceSummary
} from '../../shared/types'
import { getSession } from './auth-sso'
import { clearVsjtuPptSlicesCache } from './ppt-download'
import { emitScanProgress } from './events'
import { fetchCourseAssignments } from './assignment-download'
import {
  fetchFolderMap,
  fetchCourseFiles,
  fetchCourseModules,
  fetchSyllabusBody,
  extractCanvasFileIds,
  fetchCourseTabs,
  fetchFileMeta,
  isForbiddenError
} from './api'
import {
  extractLtiToken,
  fetchVodVideoList,
  extractLectureNum,
  isClassVideoTab,
  isLegacyClassVideoTab,
  isNewClassVideoTab,
  mergeAndDeduplicateLectures
} from './video-tokens'
import {
  extractLegacyLtiToken,
  LegacyLtiError,
  fetchLegacyVodVideoList
} from './legacy-video'

const LTI_TOKEN_TTL_MS = 12 * 60 * 60 * 1000
const MAX_LTI_CACHE_ENTRIES = 500
let _ltiCacheEpoch = 0

/** 按课程隔离缓存的 LTI token（带 TTL、容量上限与世代校验，防止过期或跨账号串用凭据） */
const _cachedLtiTokensByCourse = new Map<string, { token: string; cachedAt: number }>()
/** 录像/讲次 ID -> Canvas 课程 ID 反查表，便于只传 videoCourseId 时自动定位课程并静默换票 */
const _videoToCanvasCourseMap = new Map<string, number>()
/** 同课程并发按需换票去重锁 */
const _inFlightLtiRefresh = new Map<string, Promise<{ token: string | null; authExpired?: boolean; error?: string }>>()

function setBoundedMap<K, V>(map: Map<K, V>, key: K, value: V, max = MAX_LTI_CACHE_ENTRIES): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > max) {
    const oldest = map.keys().next().value as K | undefined
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function setCachedLtiToken(token: string | null, courseId?: string | number | null): void {
  const key = courseId !== undefined && courseId !== null ? String(courseId).trim() : ''
  if (token === null && !key) {
    clearLtiTokenCache()
    return
  }
  if (!key) return
  if (token && token.trim()) {
    setBoundedMap(_cachedLtiTokensByCourse, key, { token: token.trim(), cachedAt: Date.now() })
  } else {
    _cachedLtiTokensByCourse.delete(key)
  }
}

export function clearLtiTokenCache(): void {
  _ltiCacheEpoch++
  _cachedLtiTokensByCourse.clear()
  _videoToCanvasCourseMap.clear()
  _inFlightLtiRefresh.clear()
  clearVsjtuPptSlicesCache()
}

export function getCachedToken(courseId?: string | number | null): string | null {
  const key = courseId !== undefined && courseId !== null ? String(courseId).trim() : ''
  if (!key) return null
  const entry = _cachedLtiTokensByCourse.get(key)
  if (!entry) return null
  if (Date.now() - entry.cachedAt >= LTI_TOKEN_TTL_MS) {
    _cachedLtiTokensByCourse.delete(key)
    return null
  }
  return entry.token
}

/**
 * 按需获取或静默刷新 Canvas 课堂视频 LTI 凭据：
 * 1. 优先命中内存缓存（同时兼容 videoCourseId 与 canvasCourseId）
 * 2. 若缓存缺失（如重启恢复后）或强制刷新（如 401 过期），复用已登录的 jAccount/Canvas 会话自动静默换票
 * 3. 同课程并发调用自动合并为一次网络请求，不再提示“请先进入课程完成扫描”
 */
export async function ensureCanvasLtiToken(
  session: Electron.Session,
  opts: {
    canvasCourseId?: string | number | null
    videoCourseId?: string | number | null
    forceRefresh?: boolean
  }
): Promise<{ token: string | null; authExpired?: boolean; error?: string }> {
  const vKey = opts.videoCourseId !== undefined && opts.videoCourseId !== null ? String(opts.videoCourseId).trim() : ''
  const cKey = opts.canvasCourseId !== undefined && opts.canvasCourseId !== null ? String(opts.canvasCourseId).trim() : ''

  if (!opts.forceRefresh) {
    const cached = (vKey ? getCachedToken(vKey) : null) || (cKey ? getCachedToken(cKey) : null)
    if (cached) return { token: cached }
  }

  const resolvedCanvasIdNum =
    cKey && Number.isFinite(Number(cKey))
      ? Number(cKey)
      : (vKey ? _videoToCanvasCourseMap.get(vKey) : undefined)

  if (!resolvedCanvasIdNum) {
    return { token: null, error: '当前讲次缺少所属课程信息，请刷新课程列表后重试' }
  }

  const lockKey = `${resolvedCanvasIdNum}:${opts.forceRefresh ? 'refresh' : 'ensure'}`
  const existingPromise = _inFlightLtiRefresh.get(lockKey)
  if (existingPromise) return existingPromise

  const startEpoch = _ltiCacheEpoch
  const refreshTaskRef: { current?: Promise<{ token: string | null; authExpired?: boolean; error?: string }> } = {}
  const refreshTask = (async (): Promise<{ token: string | null; authExpired?: boolean; error?: string }> => {
    try {
      const tabs = await fetchCourseTabs(session, resolvedCanvasIdNum)
      const legacyTab = tabs.find(t => isLegacyClassVideoTab(t.label, t.htmlUrl))
      const newTab = tabs.find(t => isNewClassVideoTab(t.label, t.htmlUrl) && t !== legacyTab)
      if (!newTab) {
        return { token: null, error: '当前课程未开通新版课堂实录服务' }
      }
      const tokenData = await extractLtiToken(session, newTab.htmlUrl)
      if (!tokenData?.token) {
        return { token: null, error: '自动获取课堂视频凭据失败，请稍后重试' }
      }
      if (_ltiCacheEpoch !== startEpoch) {
        return { token: null, authExpired: true, error: '登录状态已变更，请重试' }
      }
      setCachedLtiToken(tokenData.token, resolvedCanvasIdNum)
      if (tokenData.canvasCourseId) {
        setCachedLtiToken(tokenData.token, tokenData.canvasCourseId)
      }
      if (vKey) {
        setCachedLtiToken(tokenData.token, vKey)
        setBoundedMap(_videoToCanvasCourseMap, vKey, resolvedCanvasIdNum)
      }
      return { token: tokenData.token }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const isAuthErr = /401|NEED_LOGIN|未登录|登录.*失效|会话.*过期/i.test(msg)
      return {
        token: null,
        authExpired: isAuthErr,
        error: isAuthErr ? '交大登录状态已失效，请重新登录' : msg
      }
    } finally {
      if (_inFlightLtiRefresh.get(lockKey) === refreshTaskRef.current) {
        _inFlightLtiRefresh.delete(lockKey)
      }
    }
  })()
  refreshTaskRef.current = refreshTask

  _inFlightLtiRefresh.set(lockKey, refreshTask)
  return refreshTask
}

/** 批量取文件 meta（并发 5），把补漏 fileId 列表转成完整 CanvasFileItem[] */
export async function fetchFileMetaBatch(
  session: Electron.Session,
  fileIds: number[],
  folderIdOverride?: number
): Promise<CanvasFileItem[]> {
  if (fileIds.length === 0) return []
  const CONCURRENCY = 5
  const results: CanvasFileItem[] = []
  for (let i = 0; i < fileIds.length; i += CONCURRENCY) {
    const batch = fileIds.slice(i, i + CONCURRENCY)
    const metas = await Promise.allSettled(batch.map(fid => fetchFileMeta(session, fid)))
    metas.forEach((r, idx) => {
      if (r.status !== 'fulfilled' || !r.value || !r.value.url) return
      const fid = batch[idx]
      results.push({
        fileId: fid,
        displayName: r.value.displayName,
        filename: r.value.displayName,
        url: r.value.url,
        size: r.value.size,
        updatedAt: r.value.updatedAt,
        folderId: folderIdOverride ?? r.value.folderId,
        locked: false
      })
    })
  }
  return results
}

export interface LectureGroup {
  lectureNum: number
  date: string
  teacher?: CanvasVideoSession
}

/** 将视频列表按讲次分组。每条记录 = 1 讲，内含教师+PPT 两路流 */
export function groupLectures(sessions: CanvasVideoSession[]): LectureGroup[] {
  const withNum = sessions.map(s => ({
    session: s,
    num: extractLectureNum(s.videoName)
  }))
  withNum.sort((a, b) => a.num - b.num || a.session.beginTime.localeCompare(b.session.beginTime))

  return withNum.map((item, idx) => ({
    lectureNum: idx + 1,
    date: item.session.beginTime.split(' ')[0] || 'unknown',
    teacher: item.session
  }))
}

/**
 * 扫描单个 Canvas 课程资源（含 403 文件 Tab 容错与模块/大纲附件补漏） (R2-F2)
 */
export async function scanCourse(
  session: Electron.Session,
  courseId: number
): Promise<CourseResourceSummary> {
  try {
    emitScanProgress(courseId, 'files', '正在扫描文件和模块…')

    const [folderMapRes, filesRes, modulesRes, syllabusRes, assignmentsRes] = await Promise.allSettled([
      fetchFolderMap(session, courseId),
      fetchCourseFiles(session, courseId),
      fetchCourseModules(session, courseId),
      fetchSyllabusBody(session, courseId),
      fetchCourseAssignments(session, courseId)
    ])

    let filesTabAccessible = true
    let files: CanvasFileItem[]
    let folderMap: Map<number, string>
    let warning: string | undefined

    if (filesRes.status === 'fulfilled') {
      files = filesRes.value
    } else {
      if (isForbiddenError(filesRes.reason)) {
        filesTabAccessible = false
        files = []
        warning = '教师已禁用文件列表，已自动从单元和大纲提取可用课件'
        console.warn(`[canvas] 课程 ${courseId} 文件 Tab 禁用 (403 Forbidden)，已降级至模块和大纲提取`)
      } else {
        throw filesRes.reason
      }
    }

    const partialWarnings: string[] = warning ? [warning] : []

    if (folderMapRes.status === 'fulfilled') {
      folderMap = folderMapRes.value
    } else {
      if (isForbiddenError(folderMapRes.reason) || !filesTabAccessible) {
        folderMap = new Map<number, string>()
      } else {
        console.warn(`[canvas] 课程 ${courseId} fetchFolderMap 失败:`, folderMapRes.reason)
        partialWarnings.push('目录结构获取失败')
        folderMap = new Map<number, string>()
      }
    }

    let modules: CanvasModule[] = []
    if (modulesRes.status === 'fulfilled') {
      modules = modulesRes.value
    } else {
      console.warn(`[canvas] 课程 ${courseId} fetchCourseModules 失败:`, modulesRes.reason)
      partialWarnings.push('模块列表获取失败')
      modules = []
    }

    let syllabusHtml = ''
    if (syllabusRes.status === 'fulfilled') {
      syllabusHtml = syllabusRes.value
    } else {
      console.warn(`[canvas] 课程 ${courseId} fetchSyllabusBody 失败:`, syllabusRes.reason)
      partialWarnings.push('课程大纲获取失败')
      syllabusHtml = ''
    }

    let assignments: CanvasAssignmentItem[] = []
    if (assignmentsRes.status === 'fulfilled') {
      assignments = assignmentsRes.value
    } else {
      console.warn(`[canvas] 课程 ${courseId} fetchCourseAssignments 失败:`, assignmentsRes.reason)
      partialWarnings.push('课程作业获取失败')
      assignments = []
    }

    const finalWarning = partialWarnings.length > 0 ? partialWarnings.join('；') : undefined

    const knownFileIds = new Set(files.filter(f => f.url).map(f => f.fileId))
    const moduleFileIds: number[] = []
    for (const m of modules) {
      for (const item of m.items) {
        if (item.type === 'File' && item.contentId && !knownFileIds.has(item.contentId)) {
          moduleFileIds.push(item.contentId)
          knownFileIds.add(item.contentId)
        }
      }
    }

    const syllabusFileIds = extractCanvasFileIds(syllabusHtml)
      .filter(id => !knownFileIds.has(id))

    const moduleFiles = await fetchFileMetaBatch(session, moduleFileIds)
    const syllabusFiles = await fetchFileMetaBatch(session, syllabusFileIds, -3)

    emitScanProgress(courseId, 'done', '扫描完成')

    return {
      ok: true,
      filesTabAccessible,
      files: files.filter(f => f.url && !f.locked),
      folderMap: Object.fromEntries(folderMap),
      moduleFiles,
      syllabusFiles,
      assignments,
      warning: finalWarning
    }
  } catch (err) {
    return {
      ok: false,
      filesTabAccessible: false,
      files: [],
      folderMap: {},
      moduleFiles: [],
      syllabusFiles: [],
      assignments: [],
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

/** 扫描单个 Canvas 课程的课堂视频（新旧双轨融合） */
export async function scanCanvasClassVideos(courseId: number): Promise<{
  ok: boolean
  sessions?: CanvasVideoSession[]
  teachers?: CanvasTeacherSelection[]
  lectures?: LectureGroup[]
  token?: string
  canvasCourseId?: string
  legacyCourseId?: string
  warning?: string
  error?: string
}> {
  try {
    const session = getSession()

    emitScanProgress(courseId, 'class-video', '')
    const tabs = await fetchCourseTabs(session, courseId)
    const matchingTabs = tabs.filter(t => isClassVideoTab(t.label) || isLegacyClassVideoTab(t.label, t.htmlUrl) || isNewClassVideoTab(t.label, t.htmlUrl))
    if (matchingTabs.length === 0) return { ok: true, sessions: [], teachers: [], lectures: [] }

    const legacyTab = matchingTabs.find(t => isLegacyClassVideoTab(t.label, t.htmlUrl))
    const newTab = matchingTabs.find(t => isNewClassVideoTab(t.label, t.htmlUrl) && t !== legacyTab)

    let newSessions: CanvasVideoSession[] = []
    let tokenData: { token: string; canvasCourseId: string } | null = null
    const warnings: string[] = []
    let successfulSources = 0

    // 2. 扫描新版 Tab (Tool 8329 / v.sjtu.edu.cn)
    if (newTab) {
      const startEpoch = _ltiCacheEpoch
      try {
        tokenData = await extractLtiToken(session, newTab.htmlUrl)
        if (!tokenData) throw new Error('新版课堂视频登录失败')
        if (_ltiCacheEpoch === startEpoch) {
          setCachedLtiToken(tokenData.token, courseId)
          if (tokenData.canvasCourseId) {
            setCachedLtiToken(tokenData.token, tokenData.canvasCourseId)
          }
        }
        newSessions = await fetchVodVideoList(session, tokenData.token, tokenData.canvasCourseId)
        if (_ltiCacheEpoch === startEpoch) {
          for (const s of newSessions) {
            if (s.courId !== undefined && s.courId !== null) {
              setCachedLtiToken(tokenData.token, s.courId)
              setBoundedMap(_videoToCanvasCourseMap, String(s.courId), courseId)
            }
            if (s.videoId) {
              setCachedLtiToken(tokenData.token, s.videoId)
              setBoundedMap(_videoToCanvasCourseMap, String(s.videoId), courseId)
            }
          }
        }
        successfulSources++
        console.log('[canvas] 新版课堂视频列表:', newSessions.length, '条记录')
      } catch {
        warnings.push('新版课堂视频读取失败，请刷新重试')
      }
    }

    // 3. 扫描旧版 Tab (Tool 18717 / courses.sjtu.edu.cn)
    let legacySessions: CanvasVideoSession[] = []
    let legacyTokenData: { canvasCourseId: string } | null = null

    if (legacyTab) {
      try {
        legacyTokenData = await extractLegacyLtiToken(session, legacyTab.htmlUrl)
        if (!legacyTokenData?.canvasCourseId) throw new Error('部分录播资源同步超时，请刷新重试')
        legacySessions = await fetchLegacyVodVideoList(session, legacyTokenData.canvasCourseId)
        successfulSources++
        console.log('[canvas] 旧版课堂视频列表:', legacySessions.length, '条记录')
      } catch (error) {
        // Only expose a fixed failure stage/status, never raw URLs or LTI credentials.
        warnings.push(error instanceof LegacyLtiError ? error.message : '部分录播资源同步超时，请刷新重试')
      }
    }

    if (successfulSources === 0) {
      emitScanProgress(courseId, 'class-video-done', '课堂视频扫描失败')
      return { ok: false, error: warnings.join('；') || '课堂视频读取失败' }
    }

    // 4. 双轨并集去重融合
    const mergedSessions = mergeAndDeduplicateLectures(newSessions, legacySessions)
    console.log('[canvas] 双轨融合完成:', mergedSessions.length, '条记录')

    // 5. 按讲次分组
    const lectures = groupLectures(mergedSessions)
    console.log('[canvas] 分组完成:', lectures.length, '讲')

    // 6. 统计教师
    const teacherMap = new Map<string, number>()
    for (const s of mergedSessions) {
      if (s.teacher) {
        teacherMap.set(s.teacher, (teacherMap.get(s.teacher) || 0) + 1)
      }
    }
    const teachers: CanvasTeacherSelection[] = [...teacherMap.entries()]
      .map(([teacher, count]) => ({ teacher, count, selected: teacherMap.size <= 1 }))
      .sort((a, b) => b.count - a.count)

    emitScanProgress(courseId, 'class-video-done', '课堂视频扫描完成')

    return {
      ok: true,
      sessions: mergedSessions,
      teachers,
      lectures,
      token: tokenData?.token || '',
      canvasCourseId: tokenData?.canvasCourseId || String(courseId),
      warning: warnings.length ? warnings.join('；') : undefined,
      legacyCourseId: legacyTokenData?.canvasCourseId || mergedSessions.find(s => s.legacyCourseId)?.legacyCourseId
    }
  } catch (err) {
    console.log('[canvas] 课堂视频扫描异常:', err)
    emitScanProgress(courseId, 'class-video-done', '课堂视频扫描失败')
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
