import { isLegacyCanvasVideo } from '@shared/canvas-video'
import { CanvasScanQueue } from '../services/canvas-scan-queue'
import { isAuthSessionError, sortAcademicTerms } from '@shared/utils'
import { newestTermCourses } from '../services/canvas-scan-policy'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '../store/app'
import { useShallow } from 'zustand/shallow'
import { Spinner } from '../components/Spinner'
import { prefetchCanvasCourses } from '../services/prefetch'
import { useRelogin, usePendingCourseJump } from '../hooks/useSharedBrowserHooks'
import { useToast } from '../hooks/useToast'
import { Toast } from '../components/Toast'
import {
  DropdownSelect,
  GlobalCtrlButton,
  type TriState
} from '../components/DownloadUI'
import {
  NetdiskCourseExplorer,
  type NetdiskNavState,
  type NetdiskCourseItem,
  type VideoPerspective
} from '../components/NetdiskCourseExplorer'
import {
  canvasFileTaskId as fileTaskId,
  canvasAssignmentTaskId as assignmentTaskId,
  canvasLectureTaskId as lectureStreamTaskId,
  canvasPptItemTaskId as pptPdfTaskId,
  canvasExtToolTaskId as extToolVideoTaskId,
  canvasExtUrlTaskId as extUrlVideoTaskId,
  parseTaskId
} from '../download/taskIds'

import {
  type CourseData,
  buildCourseData,
  catStateOf,
  aggCourseState,
  combinePptPdf,
  buildPptPdfItems,
  iframeVideoTaskId
} from './canvas/canvas-tree-utils'

import {
  handleDownloadSingleFile,
  handleDownloadSingleVideo,
  handleDownloadSingle,
  executeCanvasDownload,
  resolveEffectiveCourseVideoPrefs
} from './canvas/canvas-download-actions'

import { buildNetdiskCourses, type CanvasCourseAcademicsBundle } from './canvas/canvas-course-mapper'
import { CanvasInboxDrawer } from './canvas/CanvasInboxDrawer'

export type { CourseData }
export { pptPdfTaskId, buildPptPdfItems }

export function CanvasBrowser(_props?: { isActive?: boolean }) {
  const { toast, showToast, hideToast } = useToast(3000)
  // PERF [split]: 3 separate subscriptions to minimize re-render scope
  // Group 1: rarely-changing state (courses, scan results, config)
  const {
    canvasCourses, canvasScanState, canvasScanMessage,
    canvasCourseData,
    canvasLectures, canvasModuleVideos, canvasCourseCategorySelections,
    courseViewMode, canvasGroupByTerm, videoQualityOption,
    videoPerspectivePreference
  } = useAppStore(useShallow(s => ({
    canvasCourses: s.canvasCourses,
    canvasScanState: s.canvasScanState,
    canvasScanMessage: s.canvasScanMessage,
    canvasCourseData: s.canvasCourseData,
    canvasLectures: s.canvasLectures,
    canvasModuleVideos: s.canvasModuleVideos,
    canvasCourseCategorySelections: s.canvasCourseCategorySelections,
    courseViewMode: s.courseViewMode,
    canvasGroupByTerm: s.canvasGroupByTerm,
    videoQualityOption: s.videoQualityOption,
    videoPerspectivePreference: s.videoPerspectivePreference
  })))
  const setCourseViewMode = useAppStore(s => s.setCourseViewMode)
  const setCanvasGroupByTerm = useAppStore(s => s.setCanvasGroupByTerm)
  const handleRelogin = useRelogin()
  // Group 2: frequently-changing (downloading flag — derived from progress)
  const downloading = useAppStore(s => s.downloading)
  // Group 3: stable action references
  const {
    setCanvasCourseData, setCanvasTeachers,
    setCanvasSelectedTeachers, setCanvasLtiToken, setCanvasLectures, setCanvasModuleVideos,
    setCanvasCourseCategorySelection,
    applyProgress
  } = useAppStore(useShallow(s => ({
    setCanvasCourseData: s.setCanvasCourseData,
    setCanvasTeachers: s.setCanvasTeachers,
    setCanvasSelectedTeachers: s.setCanvasSelectedTeachers,
    setCanvasLtiToken: s.setCanvasLtiToken,
    setCanvasLectures: s.setCanvasLectures,
    setCanvasModuleVideos: s.setCanvasModuleVideos,
    setCanvasCourseCategorySelection: s.setCanvasCourseCategorySelection,
    applyProgress: s.applyProgress
  })))

  const activeTab = useAppStore(s => s.activeTab)
  const globalSearchQuery = useAppStore(s => s.globalSearchQuery)
  const setActiveExplorerContext = useAppStore(s => s.setActiveExplorerContext)
  const selectedTerm = useAppStore(s => s.canvasSelectedTerm)
  const setSelectedTerm = useAppStore(s => s.setCanvasSelectedTerm)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [navState, setNavState] = useState<NetdiskNavState>({ level: 'root' })
  const searchQuery = activeTab === 'canvas' && navState.level === 'root' ? globalSearchQuery : ''

  useEffect(() => {
    setActiveExplorerContext('canvas', { courseId: navState.courseId, categoryId: navState.categoryId })
  }, [navState.courseId, navState.categoryId, setActiveExplorerContext])
  const [scanningCourseIds, setScanningCourseIds] = useState<Record<number, boolean>>({})
  const [scanningVideoCourseIds, setScanningVideoCourseIds] = useState<Record<number, boolean>>({})
  const [videoScanWarnings, setVideoScanWarnings] = useState<Record<number, string>>({})
  const [coursePerspectiveOverrides, setCoursePerspectiveOverrides] = useState<Record<number, VideoPerspective>>({})
  const [academicsByCourse, setAcademicsByCourse] = useState<Record<number, CanvasCourseAcademicsBundle>>({})
  const [inboxOpen, setInboxOpen] = useState(false)
  const [unreadInboxCount, setUnreadInboxCount] = useState(0)
  const academicsInFlightRef = useRef<Set<number>>(new Set())
  const academicsLoadedRef = useRef<Set<number>>(new Set())
  const coursePerspectiveOverridesRef = useRef(coursePerspectiveOverrides)
  coursePerspectiveOverridesRef.current = coursePerspectiveOverrides

  const getCourseVideoPrefs = useCallback((courseId: number) => resolveEffectiveCourseVideoPrefs(
    videoQualityOption,
    videoPerspectivePreference,
    coursePerspectiveOverrides[courseId]
  ), [videoQualityOption, videoPerspectivePreference, coursePerspectiveOverrides])

  const handleDownloadSingleVideoForCourse = useCallback(
    (courseId: number, lectureNum: number, stream: 'teacher' | 'ppt') =>
      handleDownloadSingleVideo(courseId, lectureNum, stream, coursePerspectiveOverridesRef.current[courseId]),
    []
  )

  const scanStartedRef = useRef(false)
  const isMountedRef = useRef(true)
  const scanGenRef = useRef(0)
  const scanningVideoInFlightRef = useRef<Set<number>>(new Set())
  const scannedVideoCourseIdsRef = useRef<Set<number>>(new Set())
  const scanningFilesInFlightRef = useRef<Set<number>>(new Set())
  const scannedFilesCourseIdsRef = useRef<Set<number>>(new Set())

  // 智能静默后台预扫描管线实例 (4并发秒级文件预扫, 2并发后台视频解析)
  const scanQueueRef = useRef<CanvasScanQueue | null>(null)
  if (!scanQueueRef.current) {
    scanQueueRef.current = new CanvasScanQueue(4, 30, 2)
  }

  // 卸载时清空后台队列并标记未挂载（不在 cleanup 递增 scanGenRef，避免 React StrictMode
  // 模拟卸载/重挂载时丢弃首次挂载已发起的在途扫描结果；仅在显式刷新时递增）
  useEffect(() => {
    isMountedRef.current = true
    const queue = scanQueueRef.current
    return () => {
      isMountedRef.current = false
      queue?.clear()
    }
  }, [])

  const doScanFiles = useCallback(async (courseId: number): Promise<void> => {
    const { canvasCourseData } = useAppStore.getState()
    if (canvasCourseData[courseId]) return
    if (scanningFilesInFlightRef.current.has(courseId)) return
    const gen = scanGenRef.current
    scanningFilesInFlightRef.current.add(courseId)
    setScanningCourseIds(prev => ({ ...prev, [courseId]: true }))
    try {
      const r = await window.api.canvas.scanCourse(courseId)
      if (!isMountedRef.current || scanGenRef.current !== gen) return
      if (r.ok && r.files) {
        setCanvasCourseData(courseId, buildCourseData(r))
        scannedFilesCourseIdsRef.current.add(courseId)
      }
    } catch { /* ignore */ }
    finally {
      scanningFilesInFlightRef.current.delete(courseId)
      if (isMountedRef.current) {
        setScanningCourseIds(prev => ({ ...prev, [courseId]: false }))
      }
    }
  }, [setCanvasCourseData])

  const doClassVideoScan = useCallback(async (courseId: number, force = false): Promise<void> => {
    // Persisted empty/partial results are display caches, not proof that every
    // source succeeded. Revalidate once when this course enters the scan queue,
    // and never lock out rescanning if lectures were cleared from store.
    const { canvasLectures } = useAppStore.getState()
    const hasLectures = canvasLectures[courseId] !== undefined
    if (scanningVideoInFlightRef.current.has(courseId) || (!force && hasLectures && scannedVideoCourseIdsRef.current.has(courseId))) return
    const gen = scanGenRef.current
    scanningVideoInFlightRef.current.add(courseId)
    setScanningVideoCourseIds(prev => ({ ...prev, [courseId]: true }))
    try {
      const r = await window.api.canvas.classVideoScan(courseId)
      if (!isMountedRef.current || scanGenRef.current !== gen) return
      const warnings: string[] = []
      if (r.warning || r.error) warnings.push(r.warning || r.error || '')
      if (r.ok) {
        setCanvasLectures(courseId, r.lectures ?? [])
        setCanvasTeachers(courseId, r.teachers ?? [])
        if (r.token && r.canvasCourseId) setCanvasLtiToken(courseId, { token: r.token, canvasCourseId: r.canvasCourseId })
        const allTeachers = (r.teachers ?? []).filter(t => t.selected).map(t => t.teacher)
        if (allTeachers.length > 0) setCanvasSelectedTeachers(courseId, allTeachers)
        scannedVideoCourseIdsRef.current.add(courseId)
      }
      const mv = await window.api.canvas.moduleVideoScan(courseId)
      if (!isMountedRef.current || scanGenRef.current !== gen) return
      if (mv.ok) {
        setCanvasModuleVideos(courseId, { iframes: mv.tasks ?? [], extTools: mv.extTools ?? [], extUrls: mv.extUrls ?? [] })
      } else if (mv.error) {
        warnings.push(mv.error)
      }
      setVideoScanWarnings(prev => ({ ...prev, [courseId]: warnings.filter(Boolean).join('；') }))
    } catch {
      if (isMountedRef.current && scanGenRef.current === gen) {
        setVideoScanWarnings(prev => ({ ...prev, [courseId]: '课堂视频扫描失败，请刷新重试' }))
      }
    } finally {
      scanningVideoInFlightRef.current.delete(courseId)
      if (isMountedRef.current) {
        setScanningVideoCourseIds(prev => ({ ...prev, [courseId]: false }))
      }
    }
  }, [setCanvasLectures, setCanvasTeachers, setCanvasLtiToken, setCanvasSelectedTeachers, setCanvasModuleVideos])

  const retryVideoScans = (): void => {
    const ids = navState.level === 'root'
      ? filteredCourses.filter(course => videoScanWarnings[course.courseId]).map(course => course.courseId)
      : [Number(navState.courseId)]
    for (const courseId of ids) {
      if (scanningVideoInFlightRef.current.has(courseId)) continue
      scanQueueRef.current?.promote(courseId)
      scanQueueRef.current?.retry({
        courseId, priority: 'high', scanFiles: async () => {},
        scanVideos: id => doClassVideoScan(id, true)
      })
    }
  }

  // ── 智能告警抑制（用户对齐决策 A1）：若已有讲次成功加载，不展示黄色警告 banner ──
  const currentCourseWarning = useMemo(() => {
    if (navState.level === 'root') return null
    const cId = Number(navState.courseId)
    const warn = videoScanWarnings[cId]
    if (!warn) return null
    const lecs = canvasLectures[cId]
    if (lecs && lecs.length > 0) return null
    return warn
  }, [navState, videoScanWarnings, canvasLectures])

  // ── 智能告警下沉：主页根目录不显示全局通栏告警；仅在课程内部且存在未解决警告时展示 ──
  const shouldShowWarningBanner = navState.level !== 'root' && Boolean(currentCourseWarning)

  // ── 学期列表 ──
  const terms = useMemo(() => {
    const set = new Set(canvasCourses.map(c => c.term || '未分学期'))
    return sortAcademicTerms([...set])
  }, [canvasCourses])

  const termOptions = useMemo(() => {
    return [
      { value: 'all', label: '全部学期', count: canvasCourses.length },
      ...terms.map(t => ({
        value: t,
        label: t,
        count: canvasCourses.filter(c => (c.term || '未分学期') === t).length
      }))
    ]
  }, [terms, canvasCourses])

  // ── 按学期与搜索关键词筛选课程 ──
  const filteredCourses = useMemo(() => {
    let list = canvasCourses
    if (selectedTerm !== 'all') {
      list = list.filter(c => (c.term || '未分学期') === selectedTerm)
    }
    if (searchQuery.trim()) {
      const terms = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
      list = list.filter(c => {
        const hay = `${c.name} ${c.courseCode || ''} ${c.term || ''} ${(c.teachers || []).join(' ')}`.toLowerCase()
        return terms.every(term => hay.includes(term))
      })
    }
    return list
  }, [canvasCourses, selectedTerm, searchQuery])

  const doLoadCourseAcademics = useCallback(async (courseId: number): Promise<void> => {
    if (!window.api?.canvas?.listAnnouncements) return
    if (academicsLoadedRef.current.has(courseId) || academicsInFlightRef.current.has(courseId)) return
    const gen = scanGenRef.current
    academicsInFlightRef.current.add(courseId)
    try {
      const [annRes, gradeRes, discRes, quizRes, pageRes, syllabusRes] = await Promise.all([
        window.api.canvas.listAnnouncements([courseId]).catch(() => ({ ok: false, items: [] })),
        window.api.canvas.getGrades(courseId).catch(() => ({ ok: false, grades: [] })),
        window.api.canvas.listDiscussions(courseId).catch(() => ({ ok: false, items: [] })),
        window.api.canvas.listQuizzes(courseId).catch(() => ({ ok: false, items: [] })),
        window.api.canvas.listPages(courseId).catch(() => ({ ok: false, items: [] })),
        window.api.canvas.getSyllabus
          ? window.api.canvas.getSyllabus(courseId).catch(() => ({ ok: false, text: '', htmlUrl: '' }))
          : Promise.resolve({ ok: false, text: '', htmlUrl: '' })
      ])
      if (!isMountedRef.current || scanGenRef.current !== gen) return
      academicsLoadedRef.current.add(courseId)
      setAcademicsByCourse(prev => ({
        ...prev,
        [courseId]: {
          announcements: annRes.ok ? annRes.items : [],
          gradeSummary: gradeRes.ok ? gradeRes.grades?.[0] : undefined,
          discussions: discRes.ok ? discRes.items : [],
          quizzes: quizRes.ok ? quizRes.items : [],
          pages: pageRes.ok ? pageRes.items : [],
          syllabusText: syllabusRes.ok && syllabusRes.text ? syllabusRes.text : undefined,
          syllabusHtmlUrl: syllabusRes.ok && syllabusRes.htmlUrl ? syllabusRes.htmlUrl : undefined,
          loaded: true
        }
      }))
    } finally {
      academicsInFlightRef.current.delete(courseId)
    }
  }, [])

  const loadCourses = useCallback(async (refresh = false): Promise<void> => {
    if (refresh) {
      scanGenRef.current++
      scanQueueRef.current?.clear()
      academicsLoadedRef.current.clear()
      academicsInFlightRef.current.clear()
      setAcademicsByCourse({})
    }
    await prefetchCanvasCourses()
  }, [])

  // 轻量读取未读课程消息数量（仅触发一次，避免频繁请求）
  useEffect(() => {
    if (canvasCourses.length === 0 || !window.api?.canvas?.listInbox) return
    let active = true
    void window.api.canvas
      .listInbox({ scope: 'unread', limit: 20 })
      .then(res => {
        if (active && res.ok) setUnreadInboxCount(res.unreadCount || 0)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [canvasCourses.length])

  useEffect(() => {
    if (scanStartedRef.current) return
    if (canvasScanState !== 'idle') return
    scanStartedRef.current = true
    void loadCourses()
  }, [loadCourses, canvasScanState])

  // Only the newest dated term is scanned in the background. Older courses enter
  // the priority queue when visible, opened or explicitly selected.
  useEffect(() => {
    if (canvasCourses.length === 0) return
    const queue = scanQueueRef.current
    if (!queue) return

    for (const c of newestTermCourses(canvasCourses)) {
        queue.enqueue({
          courseId: c.courseId,
          priority: 'low',
          scanFiles: doScanFiles,
          scanVideos: doClassVideoScan
        })
    }

  }, [canvasCourses, doScanFiles, doClassVideoScan])

  // ── HLS 模块视频进度订阅 ──
  const applyProgressRef = useRef(applyProgress)
  applyProgressRef.current = applyProgress
  useEffect(() => {
    const unsub = window.api.canvas.onHlsProgress(p => {
      if (!p.taskId) return
      const phaseLabel = p.phase === 'capturing' ? '捕获 m3u8…'
        : p.phase === 'remuxing' ? '转换 mp4…'
        : p.phase === 'downloading' ? `下载切片 ${p.segmentsDone}/${p.segmentsTotal}`
        : p.phase === 'transcoding' ? (p.message || '重编码中…')
        : p.phase === 'uploading' ? (p.message || '转存中…')
        : p.phase
      const postDownload = p.phase === 'remuxing' || p.phase === 'transcoding' || p.phase === 'uploading'
      applyProgressRef.current({
        taskId: p.taskId,
        state: 'downloading',
        received: postDownload ? 1 : p.segmentsDone,
        total: postDownload ? 1 : p.segmentsTotal,
        unit: 'count',
        message: p.message || phaseLabel
      })
    })
    return unsub
  }, [])

  // ── PPT 课件进度订阅 ──
  useEffect(() => {
    const unsub = window.api.ppt.onProgress(p => {
      if (!p.taskId || p.taskId.startsWith('audited_ppt_')) return
      applyProgressRef.current({
        taskId: p.taskId,
        state: 'downloading',
        received: p.current,
        total: p.total,
        fileName: p.lectureName ? `${p.lectureName} · PPT课件` : undefined,
        message: p.phase
      })
    })
    return unsub
  }, [])

  // ── 作业归档进度订阅 ──
  useEffect(() => {
    const unsub = window.api.canvas.onAssignmentProgress(p => {
      if (!p.taskId) return
      applyProgressRef.current({
        taskId: p.taskId,
        state: 'downloading',
        received: p.current,
        total: p.total,
        fileName: p.assignmentName || undefined,
        message: p.phase
      })
    })
    return unsub
  }, [])

  // ── AI 字幕与逐字稿笔记进度订阅 ──
  useEffect(() => {
    const unsub = window.api.canvas.onTranscriptProgress?.(p => {
      if (!p.taskId) return
      applyProgressRef.current({
        taskId: p.taskId,
        state: 'downloading',
        received: p.current,
        total: p.total,
        message: p.phase
      })
    })
    return unsub
  }, [])

  // ── 选择操作 ──
  const toggleSelectMany = useCallback((ids: string[], on: boolean) => {
    setSelected(prev => {
      const next = new Set(prev)
      for (const id of ids) on ? next.add(id) : next.delete(id)
      return next
    })
  }, [])

  // ── 课程已解析任务 id 派生 ──
  const courseTaskIds = useCallback((courseId: number, overridePerspective?: VideoPerspective): {
    files: string[]; teacher: string[]; ppt: string[]; moduleVideo: string[]; assignments: string[]; pptPdf: string[]; all: string[]
  } => {
    const cd = canvasCourseData[courseId]
    const lec = canvasLectures[courseId]
    const mv = canvasModuleVideos[courseId]
    const files: string[] = []
    if (cd) {
      for (const f of cd.files) files.push(fileTaskId(courseId, f.fileId))
      for (const f of cd.moduleFiles) files.push(fileTaskId(courseId, f.fileId))
      for (const f of cd.syllabusFiles) files.push(fileTaskId(courseId, f.fileId))
    }
    const { wantTeacher, wantPpt } = resolveEffectiveCourseVideoPrefs(
      videoQualityOption,
      videoPerspectivePreference,
      overridePerspective ?? coursePerspectiveOverrides[courseId]
    )
    const teacher: string[] = []
    const ppt: string[] = []
    if (lec) for (const l of lec) {
      if (!l.teacher) continue
      if (wantTeacher) {
        teacher.push(lectureStreamTaskId(courseId, l.lectureNum, 'teacher'))
      }
      if (wantPpt) {
        ppt.push(lectureStreamTaskId(courseId, l.lectureNum, 'ppt'))
      }
    }
    const moduleVideo: string[] = []
    if (mv) {
      for (const t of mv.iframes) moduleVideo.push(iframeVideoTaskId(courseId, t.pageTitle))
      for (const t of mv.extTools) moduleVideo.push(extToolVideoTaskId(courseId, t.fileId))
      for (const t of mv.extUrls) moduleVideo.push(extUrlVideoTaskId(courseId, t.uuid))
    }
    const assignments: string[] = []
    if (cd?.assignments) {
      for (const a of cd.assignments) {
        assignments.push(assignmentTaskId(courseId, a.id))
      }
    }
    const pptPdf = wantPpt
      ? (lec ?? []).filter(l => l.teacher && !isLegacyCanvasVideo(l.teacher)).map(l => pptPdfTaskId(courseId, l.lectureNum))
      : []
    return { files, teacher, ppt, moduleVideo, assignments, pptPdf, all: [...files, ...teacher, ...ppt, ...moduleVideo, ...assignments, ...pptPdf] }
  }, [canvasCourseData, canvasLectures, canvasModuleVideos, videoQualityOption, videoPerspectivePreference, coursePerspectiveOverrides])

  const toggleSelect = useCallback((id: string) => {
    const parsed = parseTaskId(id)
    const category = parsed?.source === 'canvas-file' ? 'files'
      : parsed?.source === 'canvas-assignment' ? 'assignments'
        : parsed?.source === 'canvas-ppt-item' ? 'pptPdf'
          : parsed?.source === 'canvas-lecture' ? (parsed.rest[1] === 'ppt' ? 'ppt' : 'teacher')
            : parsed && ['canvas-mvid', 'canvas-exttool', 'canvas-exturl'].includes(parsed.source) ? 'moduleVideo' : null
    const wasAll = parsed && category ? useAppStore.getState().canvasCourseCategorySelections[parsed.courseId]?.[category] : false
    const ids = parsed && category ? courseTaskIds(parsed.courseId)[category] : []
    if (parsed && category) setCanvasCourseCategorySelection(parsed.courseId, { [category]: false })
    setSelected(previous => {
      const next = new Set(previous)
      if (wasAll) for (const taskId of ids) next.add(taskId)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }, [courseTaskIds, setCanvasCourseCategorySelection])

  const togglePptItem = useCallback((_courseId: number, id: string) => toggleSelect(id), [toggleSelect])

  /** 单课程的五分类态 + pptPdf + 课程级态（按课程自身视角覆盖计算） */
  const courseStates = useCallback((courseId: number) => {
    const { wantTeacher, wantPpt } = getCourseVideoPrefs(courseId)
    const { files, teacher, ppt, moduleVideo, assignments, pptPdf: pdfIds } = courseTaskIds(courseId)
    const sel = canvasCourseCategorySelections[courseId]
    const f = catStateOf(files, selected, sel?.files)
    const t: TriState = wantTeacher ? catStateOf(teacher, selected, sel?.teacher) : 'none'
    const p: TriState = wantPpt ? catStateOf(ppt, selected, sel?.ppt) : 'none'
    const m = catStateOf(moduleVideo, selected, sel?.moduleVideo)
    const a = catStateOf(assignments, selected, sel?.assignments)
    const pptPdf: TriState = wantPpt ? (sel?.pptPdf ? 'all' : catStateOf(pdfIds, selected)) : 'none'
    const course = combinePptPdf(aggCourseState(f, t, p, m, a), pptPdf)
    return { files: f, teacher: t, ppt: p, moduleVideo: m, assignments: a, pptPdf, course }
  }, [getCourseVideoPrefs, courseTaskIds, canvasCourseCategorySelections, selected])

  const toggleCourseCategory = useCallback((courseId: number, categoryId: string, on: boolean) => {
    const { wantTeacher, wantPpt } = getCourseVideoPrefs(courseId)
    const { files, teacher, ppt, moduleVideo, assignments, pptPdf } = courseTaskIds(courseId)
    if (categoryId === 'files') {
      setCanvasCourseCategorySelection(courseId, { files: on })
      if (files.length > 0) toggleSelectMany(files, on)
    } else if (categoryId === 'videos') {
      setCanvasCourseCategorySelection(courseId, {
        teacher: wantTeacher ? on : false,
        ppt: wantPpt ? on : false,
        moduleVideo: on
      })
      const vIds = [...teacher, ...ppt, ...moduleVideo]
      if (vIds.length > 0) toggleSelectMany(vIds, on)
    } else if (categoryId === 'pptPdf') {
      setCanvasCourseCategorySelection(courseId, { pptPdf: wantPpt ? on : false })
      toggleSelectMany(pptPdf, wantPpt ? on : false)
    } else if (categoryId === 'assignments') {
      setCanvasCourseCategorySelection(courseId, { assignments: on })
      if (assignments.length > 0) toggleSelectMany(assignments, on)
    }
  }, [getCourseVideoPrefs, courseTaskIds, setCanvasCourseCategorySelection, toggleSelectMany])

  const handleVideoPerspective = useCallback((courseId: number, p: 'all' | 'teacher' | 'ppt' | 'none' | 'audio') => {
    if (p === 'none') {
      const { teacher, ppt, moduleVideo } = courseTaskIds(courseId)
      setCanvasCourseCategorySelection(courseId, { teacher: false, ppt: false, moduleVideo: false })
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of [...teacher, ...ppt, ...moduleVideo]) next.delete(id)
        return next
      })
      return
    }
    // 仅覆盖当前课程视角，不修改全局 videoPerspectivePreference / videoQualityOption
    setCoursePerspectiveOverrides(prev => ({ ...prev, [courseId]: p }))
    const prevIds = courseTaskIds(courseId)
    const nextIds = courseTaskIds(courseId, p)
    const allRelated = new Set([...prevIds.teacher, ...prevIds.ppt, ...prevIds.moduleVideo, ...nextIds.teacher, ...nextIds.ppt, ...nextIds.moduleVideo])
    if (p === 'audio' || p === 'teacher') {
      setCanvasCourseCategorySelection(courseId, { teacher: true, ppt: false, moduleVideo: false })
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of allRelated) next.delete(id)
        for (const id of nextIds.teacher) next.add(id)
        return next
      })
    } else if (p === 'all') {
      setCanvasCourseCategorySelection(courseId, { teacher: true, ppt: true, moduleVideo: true })
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of [...nextIds.teacher, ...nextIds.ppt, ...nextIds.moduleVideo]) next.add(id)
        return next
      })
    } else if (p === 'ppt') {
      setCanvasCourseCategorySelection(courseId, { teacher: false, ppt: true, moduleVideo: false })
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of allRelated) next.delete(id)
        for (const id of nextIds.ppt) next.add(id)
        return next
      })
    }
  }, [courseTaskIds, setCanvasCourseCategorySelection])

  const toggleCourse = useCallback((courseId: number) => {
    const { wantTeacher, wantPpt } = getCourseVideoPrefs(courseId)
    const st = courseStates(courseId)
    const { all } = courseTaskIds(courseId)
    if (st.course === 'none') {
      setCanvasCourseCategorySelection(courseId, {
        files: true,
        teacher: wantTeacher,
        ppt: wantPpt,
        moduleVideo: true,
        pptPdf: wantPpt,
        assignments: true
      })
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of all) next.add(id)
        return next
      })
    } else {
      setCanvasCourseCategorySelection(courseId, { files: false, teacher: false, ppt: false, moduleVideo: false, pptPdf: false, assignments: false })
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of all) next.delete(id)
        return next
      })
    }
  }, [getCourseVideoPrefs, courseStates, courseTaskIds, setCanvasCourseCategorySelection])

  // ── 批量下载主触发 ──
  const cancelRequestedRef = useRef(false)

  const onDownload = useCallback(async () => {
    await executeCanvasDownload(selected, cancelRequestedRef, {
      coursePerspectiveOverrides: coursePerspectiveOverridesRef.current
    })
  }, [selected])

  // ── 全局控制 ──
  const onPauseAll = useCallback(() => { window.api.download.pauseAll().catch(() => undefined) }, [])
  const onResumeAll = useCallback(() => { window.api.download.resumeAll().catch(() => undefined) }, [])
  const onCancelAll = useCallback(() => {
    cancelRequestedRef.current = true
    window.api.download.cancelAll().catch(() => undefined)
    useAppStore.getState().markBatchPendingCancelled()
  }, [])

  // ── 导航与选择态解耦：进入子文件夹/分类时自动清空全选态，保持未选择状态 ──
  const handleNavigate = useCallback((next: NetdiskNavState) => {
    if ((next.level === 'course' || next.level === 'category') && next.courseId) {
      const cId = Number(next.courseId)
      setCanvasCourseCategorySelection(cId, {
        files: false, teacher: false, ppt: false, moduleVideo: false, assignments: false, pptPdf: false
      })
      const { all } = courseTaskIds(cId)
      if (all.length > 0) {
        setSelected(prev => {
          const nextSet = new Set(prev)
          for (const id of all) nextSet.delete(id)
          return nextSet
        })
      }
    }
    setNavState(next)
  }, [courseTaskIds, setCanvasCourseCategorySelection])

  const jumpToCourse = useCallback((courseId: number | string) => {
    handleNavigate({ level: 'course', courseId: Number(courseId) })
  }, [handleNavigate])
  usePendingCourseJump('canvas', jumpToCourse)

  // ── 进入课程或分类目录时自动触发静默扫描与学业信息加载（杜绝出现“点击扫描…”按钮） ──
  useEffect(() => {
    if ((navState.level === 'course' || navState.level === 'category') && navState.courseId) {
      const cId = Number(navState.courseId)
      void doLoadCourseAcademics(cId)
      if (navState.level === 'category') {
        if ((navState.categoryId === 'videos' || navState.categoryId === 'pptPdf') && !canvasLectures[cId] && !scanningVideoCourseIds[cId]) {
          void doClassVideoScan(cId)
        } else if (navState.categoryId === 'files' && !canvasCourseData[cId] && !scanningCourseIds[cId]) {
          void doScanFiles(cId)
        } else if (navState.categoryId === 'assignments' && !canvasCourseData[cId] && !scanningCourseIds[cId]) {
          void doScanFiles(cId)
        }
      }
    }
  }, [navState, canvasLectures, scanningVideoCourseIds, canvasCourseData, scanningCourseIds, doClassVideoScan, doScanFiles, doLoadCourseAcademics])

  const netdiskCourses = useMemo<NetdiskCourseItem[]>(() => {
    return buildNetdiskCourses({
      filteredCourses,
      canvasCourseData,
      canvasLectures,
      canvasModuleVideos,
      canvasAcademicsByCourse: academicsByCourse,
      doLoadCourseAcademics,
      canvasCourseCategorySelections,
      videoQualityOption,
      videoPerspectivePreference,
      coursePerspectiveOverrides,
      selected,
      scanningCourseIds,
      scanningVideoCourseIds,
      courseStates,
      courseTaskIds,
      toggleSelect,
      togglePptItem,
      toggleSelectMany,
      setCanvasCourseCategorySelection,
      toggleCourse,
      toggleCourseCategory,
      handleVideoPerspective,
      handleDownloadSingleFile,
      handleDownloadSingleVideo: handleDownloadSingleVideoForCourse,
      onDownload,
      doScanFiles,
      doClassVideoScan,
      scanQueue: scanQueueRef.current,
      scannedFilesCourseIds: scannedFilesCourseIdsRef.current,
      scannedVideoCourseIds: scannedVideoCourseIdsRef.current,
      onNotify: showToast
    })
  }, [
    filteredCourses, canvasCourseData, canvasLectures, canvasModuleVideos,
    academicsByCourse, doLoadCourseAcademics,
    canvasCourseCategorySelections, courseStates, courseTaskIds, selected,
    toggleSelect, togglePptItem, toggleSelectMany, setCanvasCourseCategorySelection,
    scanningCourseIds, scanningVideoCourseIds, doScanFiles, doClassVideoScan,
    toggleCourse, toggleCourseCategory, handleVideoPerspective,
    handleDownloadSingleVideoForCourse,
    videoQualityOption, videoPerspectivePreference, coursePerspectiveOverrides, onDownload, showToast
  ])

  return (
    <div className="ui-page">
      <div className="flex-1 min-h-0 overflow-hidden">
        {canvasScanState === 'scanning' && canvasCourses.length === 0 && (
          <div className="relative mx-auto flex h-full max-w-md flex-col items-center justify-center text-center p-6">
            <div className="pointer-events-none absolute inset-0 -z-10 bg-hero-radial opacity-70 blur-2xl" />
            <Spinner size={32} />
            <div className="mt-5 text-base font-medium text-text-1">{canvasScanMessage || '正在扫描…'}</div>
          </div>
        )}
        {canvasScanState === 'error' && canvasCourses.length === 0 && (
          <div className="relative mx-auto flex h-full max-w-md flex-col items-center justify-center text-center p-6">
            <div className="pointer-events-none absolute inset-0 -z-10 bg-hero-radial opacity-60 blur-2xl" />
            <svg className="h-12 w-12 text-warning/80" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            <div className="mt-4 max-w-sm rounded-xl bg-warning-bg px-4 py-2.5 text-sm font-medium text-warning ring-1 ring-warning-ring">{canvasScanMessage}</div>
            <div className="mt-5 flex items-center gap-3">
              <button type="button" onClick={() => void loadCourses()} className="inline-flex h-10 items-center rounded-xl bg-accent px-5 text-sm font-semibold text-white shadow-glow-sm transition-all hover:scale-[1.02] hover:bg-accent-light active:scale-[0.98] cursor-pointer">重试</button>
              {isAuthSessionError(canvasScanMessage) && (
                <button type="button" onClick={handleRelogin} className="inline-flex h-10 items-center rounded-xl border border-bd bg-surface-2 px-4 text-sm font-medium text-text-1 shadow-2xs transition-all hover:bg-surface-1 hover:border-bd-strong active:scale-[0.98] cursor-pointer">重新登录</button>
              )}
            </div>
          </div>
        )}
        {canvasCourses.length > 0 && (
          <NetdiskCourseExplorer
            courses={netdiskCourses}
            viewMode={courseViewMode}
            onViewModeChange={setCourseViewMode}
            navState={navState}
            onNavigate={handleNavigate}
            groupByTerm={canvasGroupByTerm}
            onDownloadSingle={handleDownloadSingle}
            onDownloadEntries={files => void executeCanvasDownload(new Set(files.map(f => f.id)), cancelRequestedRef, {
              explicitEntriesOnly: true,
              coursePerspectiveOverrides: coursePerspectiveOverridesRef.current
            })}
            onDownloadCourse={() => void onDownload()}
            onStartDownload={() => void onDownload()}
            emptySearchPlaceholder={
              <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center text-center p-6">
                <div className="text-base font-medium text-text-1">没有匹配的课程</div>
                <div className="mt-2 text-sm text-text-3">请尝试更改搜索关键词或学期</div>
              </div>
            }
            toolbarLeading={
              navState.level === 'root' ? (
                <DropdownSelect
                  value={selectedTerm}
                  options={termOptions}
                  onChange={term => {
                    setSelectedTerm(term)
                    setNavState({ level: 'root' })
                    setSelected(new Set())
                    for (const courseId of Object.keys(canvasCourseCategorySelections)) {
                      setCanvasCourseCategorySelection(Number(courseId), { files: false, teacher: false, ppt: false, moduleVideo: false, assignments: false, pptPdf: false })
                    }
                  }}
                  size="sm"
                  buttonClassName="h-8 rounded-lg text-xs"
                />
              ) : undefined
            }
            toolbarStatus={
              canvasScanState === 'scanning' ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-text-3 whitespace-nowrap">
                  <Spinner size={12} /> {canvasScanMessage}
                </span>
              ) : undefined
            }
            toolbarControls={
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setInboxOpen(true)}
                  title="查看 Canvas 课程消息与作业评语"
                  className="relative inline-flex h-8 items-center gap-1.5 rounded-lg border border-bd bg-surface-2 px-2.5 text-xs font-medium text-text-2 transition-colors hover:bg-surface-3 hover:text-text-1 cursor-pointer whitespace-nowrap"
                >
                  <span>课程消息</span>
                  {unreadInboxCount > 0 && (
                    <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white">
                      {unreadInboxCount > 99 ? '99+' : unreadInboxCount}
                    </span>
                  )}
                </button>
                {downloading && (
                  <div className="flex items-center gap-1 rounded-lg bg-surface-2 p-0.5">
                    <GlobalCtrlButton kind="pause" onClick={onPauseAll} title="暂停全部" />
                    <GlobalCtrlButton kind="resume" onClick={onResumeAll} title="继续全部" />
                    <GlobalCtrlButton kind="cancel" onClick={onCancelAll} title="取消全部" />
                  </div>
                )}
              </div>
            }
            moreMenuExtra={closeMenu => (
              <>
                <div className="px-2 py-1 text-2xs font-medium text-text-4">课程展示</div>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={canvasGroupByTerm}
                  onClick={() => setCanvasGroupByTerm(!canvasGroupByTerm)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 cursor-pointer"
                >
                  <span>按学期分组</span>
                  {canvasGroupByTerm && <span className="text-accent font-semibold">✓</span>}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu()
                    void loadCourses(true)
                  }}
                  className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 cursor-pointer"
                >
                  刷新课程列表
                </button>
              </>
            )}
          />
        )}
      </div>
      {/* 课程视频异常提示条（脱离文档流悬浮展示，避免顶动可点击列表行） */}
      {shouldShowWarningBanner && (
        <div className="fixed bottom-20 inset-x-0 z-[60] flex justify-center px-4 pointer-events-none">
          <div role="status" className="pointer-events-auto flex max-w-[min(90vw,42rem)] flex-wrap items-center justify-between gap-3 rounded-xl border border-warning-ring bg-warning-bg/95 px-4 py-2 text-sm text-warning shadow-xl backdrop-blur-md">
            <span>{currentCourseWarning}</span>
            <button type="button" onClick={retryVideoScans}
              disabled={navState.level !== 'root' && !!scanningVideoCourseIds[Number(navState.courseId)]}
              className="rounded-lg border border-current/30 px-3 py-1 text-xs transition-colors hover:bg-warning/10 disabled:opacity-50 cursor-pointer">
              {scanningVideoCourseIds[Number(navState.courseId)] ? '正在重试…' : '重试本课程'}
            </button>
          </div>
        </div>
      )}
      <CanvasInboxDrawer
        open={inboxOpen}
        onClose={() => setInboxOpen(false)}
        onUnreadCountChange={setUnreadInboxCount}
        onNotify={showToast}
      />
      <Toast toast={toast} position="bottom-raised" onClose={hideToast} />
    </div>
  )
}
