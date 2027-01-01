import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { useAppStore, useDownloadStats, useEffectiveProgress } from '../store/app'
import { useShallow } from 'zustand/shallow'
import { Spinner } from '../components/Spinner'
import { useDownloadCompletion, useRelogin, usePendingCourseJump } from '../hooks/useSharedBrowserHooks'
import { formatDate, isAuthSessionError } from '@shared/utils'
import { submitDownloadBatch } from '../download/submit'
import { resolveLocalDestination } from '../download/destination'
import { auditedTaskId, auditedPptItemTaskId, auditedPptPdfBatchTaskId, auditedTranscriptBatchTaskId } from '../download/taskIds'
import { runBatchAiSummaries, type BatchAiSummaryTarget } from '../download/batch-ai-summary'
import type {
  AuditCourseDetail,
  AuditCourseItem,
  AuditCourseVideo,
  Course,
  DownloadTaskSpec,
  VideoTask
} from '@shared/types'
import {
  GlobalCtrlButton,
  ProgressBar,
  TaskCtrlButtons,
  triStateFromCount
} from '../components/DownloadUI'
import {
  NetdiskCourseExplorer,
  type NetdiskNavState,
  type NetdiskCourseItem,
  type NetdiskCategoryItem,
  type NetdiskFileItem
} from '../components/NetdiskCourseExplorer'

// 稳定空数组：避免缺省时每次渲染都生成新引用，破坏子组件 memo 或触发隐藏页签重渲染
const EMPTY_TASKS: VideoTask[] = []

const AuditedBatchProgressRow = memo(function AuditedBatchProgressRow({
  tid
}: {
  tid: string
}) {
  const p = useEffectiveProgress(tid)
  if (!p) return null
  const isDone = p.state === 'done' || p.state === 'skipped'
  const isErr = p.state === 'error'
  const isDl = p.state === 'downloading' || p.state === 'pending'
  const pct = p.total > 0 ? Math.round((p.received / p.total) * 100) : (isDone ? 100 : 0)
  const barWidth = isDl ? Math.max(pct, 3) : pct
  const fill = isErr ? 'bg-warning' : isDone ? 'bg-success' : 'bg-gradient-to-r from-accent to-accent-light'
  const text = p.message || (isErr ? '处理失败' : isDone ? '已完成' : '处理中…')
  const textColor = isErr ? 'text-warning' : isDone ? 'text-success' : 'text-text-2'
  return (
    <div className="space-y-1">
      <div className="relative h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div className={`h-full rounded-full transition-[width] duration-300 ${fill}`} style={{ width: `${barWidth}%` }} />
      </div>
      <div className={`truncate text-2xs tabular-nums ${textColor}`} title={text}>{text}</div>
    </div>
  )
})

const AuditedItemProgress = memo(function AuditedItemProgress({
  tid,
  onPauseTask,
  onCancelTask,
  onResumeTask
}: {
  tid: string
  onPauseTask: (id: string) => void
  onCancelTask: (id: string) => void
  onResumeTask: (id: string) => void
}) {
  const p = useEffectiveProgress(tid)
  if (!p || (p.state !== 'downloading' && p.state !== 'pending' && p.state !== 'error' && p.state !== 'paused')) {
    return null
  }
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 min-w-[80px]">
        <ProgressBar p={p} />
      </div>
      <TaskCtrlButtons
        state={p.state}
        onPause={() => onPauseTask(tid)}
        onCancel={() => onCancelTask(tid)}
        onResume={() => onResumeTask(tid)}
      />
    </div>
  )
})

export function AuditedCourses(_props?: { isActive?: boolean }) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const toggleSelect = useCallback((taskId: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(taskId)) next.delete(taskId)
      else next.add(taskId)
      return next
    })
  }, [])
  const toggleSelectMany = useCallback((taskIds: string[], on: boolean) => {
    setSelected(prev => {
      const next = new Set(prev)
      for (const id of taskIds) {
        if (on) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }, [])

  // PERF: batch related primitive selectors with useShallow to reduce selector calls per render
  const {
    scanState, scanMessage, courses, tasksByCourse,
    downloadMode,
    cloudLinkedIds, downloading, setScan, setCourses, setTasksForCourse,
    resetScanResults,
    setDownloading,
    courseViewMode, setCourseViewMode,
    videoQualityOption,
    videoPerspectivePreference
  } = useAppStore(useShallow(s => ({
    scanState: s.scanState,
    scanMessage: s.scanMessage,
    courses: s.courses,
    tasksByCourse: s.tasksByCourse,
    downloadMode: s.downloadMode,
    cloudLinkedIds: s.cloudLinkedIds,
    downloading: s.downloading,
    setScan: s.setScan,
    setCourses: s.setCourses,
    setTasksForCourse: s.setTasksForCourse,
    resetScanResults: s.resetScanResults,
    setDownloading: s.setDownloading,
    courseViewMode: s.courseViewMode,
    setCourseViewMode: s.setCourseViewMode,
    videoQualityOption: s.videoQualityOption,
    videoPerspectivePreference: s.videoPerspectivePreference
  })))

  // ── 辅助：both 模式下判断单个任务是否完成 / 出错 ──
  const isBothMode = downloadMode === 'both' && Object.keys(cloudLinkedIds).length > 0
  const activeTab = useAppStore(s => s.activeTab)
  const globalSearchQuery = useAppStore(s => s.globalSearchQuery)
  const setActiveExplorerContext = useAppStore(s => s.setActiveExplorerContext)
  const [navState, setNavState] = useState<NetdiskNavState>({ level: 'root' })
  const searchQuery = activeTab === 'audited' && navState.level === 'root' ? globalSearchQuery : ''

  useEffect(() => {
    setActiveExplorerContext('audited', { courseId: navState.courseId, categoryId: navState.categoryId })
  }, [navState.courseId, navState.categoryId, setActiveExplorerContext])

  // ── 搜索筛选 ──
  const filteredCourses = useMemo(() => {
    if (!searchQuery.trim()) return courses
    const terms = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return courses.filter(c => {
      const hay = `${c.name} ${c.courseCode || ''} ${c.teacher || ''} ${c.org || ''} ${c.term || ''}`.toLowerCase()
      return terms.every(term => hay.includes(term))
    })
  }, [courses, searchQuery])

  // 把当前所有任务摊平一下，方便全选 / 计数（直接依赖 courses 与 tasksByCourse，避免长度相同但内容变更时漏刷）
  const allTasks = useMemo(() => {
    const out: VideoTask[] = []
    for (const c of courses) out.push(...(tasksByCourse[c.id] ?? []))
    return out
  }, [courses, tasksByCourse])

  // 选中任务的 id 列表 —— 喂给 useDownloadStats 做编码统计，
  // 避免顶层订阅整个 progress map 导致每 2s 进度回调都重渲染 Browser + ActionBar
  const selectedTaskIds = useMemo(
    () => allTasks.filter(t => selected.has(t.taskId)).map(t => t.taskId),
    [allTasks, selected]
  )
  const batchTaskIds = useAppStore(s => s.batchTaskIds)
  const trackedTaskIds = useMemo(
    () => (batchTaskIds.length > 0 ? batchTaskIds : selectedTaskIds),
    [batchTaskIds, selectedTaskIds]
  )
  const stats = useDownloadStats(trackedTaskIds, isBothMode)

  // 进入页面自动扫描，防止 strict-mode 双调用用 ref 锁一下
  const scanStartedRef = useRef(false)
  const isMountedRef = useRef(true)
  const scanGenRef = useRef(0)
  const downloadStartLockRef = useRef(false)
  const cancelRequestedRef = useRef(false)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const runScan = useCallback(async (): Promise<void> => {
    const gen = ++scanGenRef.current
    resetScanResults()
    setScan('scanning', '正在获取课程列表…')
    try {
      const env = await window.api.vsjtu.scanAudit(1, 100)
      if (!isMountedRef.current || scanGenRef.current !== gen) return
      if (!env?.success) {
        const msg = env?.message || (env as any)?.code || '获取课程列表失败'
        const codeStr = String((env as any)?.code ?? '')
        const isExpired =
          isAuthSessionError(msg) ||
          isAuthSessionError(codeStr) ||
          msg.toLowerCase().includes('expired') ||
          codeStr === 'auth.authz.jwt.expired'

        if (isExpired) {
          setScan('error', '旁听课程认证凭据已失效，请重试或重新授权登录')
        } else {
          setScan('error', msg)
        }
        return
      }
      const rawList = (env.data as any)?.records ?? env.data?.list ?? []
      const records: AuditCourseItem[] = Array.isArray(rawList) ? rawList : []
      const approved = records.filter(r => r.applyStatus === 1)
      // 同一门课多次申请按 resourceId 去重，保留最近一条
      const dedup = new Map<number, Course>()
      for (const r of approved) {
        const res = (r.auditCourseResources && r.auditCourseResources[0]) || {}
        const rid = res.resourceId || r.id
        if (!rid) continue
        dedup.set(rid, {
          id: rid,
          applyId: r.id,
          name: r.subjName || res.courseName || '未命名课程',
          courseCode: r.subjCode,
          teacher: r.teacName,
          term: r.acteTerm,
          org: r.orgaName
        })
      }
      const list = Array.from(dedup.values())
      setCourses(list)

      if (list.length === 0) {
        setScan('done', '没有找到已批准的旁听课程')
        return
      }

      setScan('scanning', `正在扫描视频…0 / ${list.length}`)
      let done = 0
      // [R5] 课程详情分批控制并发（每批 5 个），避免瞬时并发击穿或触发 429
      const BATCH_SIZE = 5
      for (let i = 0; i < list.length; i += BATCH_SIZE) {
        if (!isMountedRef.current || scanGenRef.current !== gen) return
        const batch = list.slice(i, i + BATCH_SIZE)
        await Promise.all(
          batch.map(async c => {
            try {
              const det = await window.api.vsjtu.auditCourseDetail(c.id)
              if (!isMountedRef.current || scanGenRef.current !== gen) return
              if (det?.success && det.data) {
                const tasks = buildTasksForCourse(c, det.data)
                setTasksForCourse(c.id, tasks)
              } else {
                setTasksForCourse(c.id, [])
              }
            } catch {
              if (!isMountedRef.current || scanGenRef.current !== gen) return
              setTasksForCourse(c.id, [])
            } finally {
              done += 1
              if (isMountedRef.current && scanGenRef.current === gen) {
                setScan('scanning', `正在扫描视频…${done} / ${list.length}`)
              }
            }
          })
        )
      }
      if (isMountedRef.current && scanGenRef.current === gen) {
        setScan('done')
      }
    } catch (err) {
      if (isMountedRef.current && scanGenRef.current === gen) {
        setScan('error', '扫描出错：' + String(err))
      }
    }
  }, [
    resetScanResults,
    setScan,
    setCourses,
    setTasksForCourse
  ])

  useEffect(() => {
    if (scanStartedRef.current) return
    if (scanState !== 'idle') return
    scanStartedRef.current = true
    void runScan()
  }, [runScan, scanState])

  useEffect(() => {
    if (!window.api?.ppt?.onProgress) return
    return window.api.ppt.onProgress(p => {
      if (!p.taskId || !p.taskId.startsWith('audited_ppt_')) return
      useAppStore.getState().applyProgress({
        taskId: p.taskId,
        state: 'downloading',
        received: p.current,
        total: p.total,
        fileName: p.lectureName ? `${p.lectureName} · PPT课件` : undefined,
        message: p.phase
      })
    })
  }, [])

  // 全任务都到 final 状态时收尾（使用共享 hook，绑定 audited 批次归属防跨页签干扰）
  // [Bug 29 Fix] 传入 skipWhenEmpty=true：当 selectedTaskIds 为空时不要立即判定完成，
  // 因为 main 进程中的任务可能仍在运行（用户取消全选不会取消已开始的任务）。
  useDownloadCompletion(trackedTaskIds, stats.active, true, stats.done, stats.failed, 'audited')

  // [Bug Fix] 下载进行中锁定选择：selectedTaskIds 派生自实时 selected，若下载开始后
  // 用户取消勾选部分任务，selectedTaskIds 缩小，剩余选中项跑完就 active===0 →
  // useDownloadCompletion 提前把 downloading 置 false，而被取消勾选的任务仍在 main 里跑，
  // 随后还能再点开始触发与上一批 taskId 重叠的二次提交。下载期间禁用勾选即可根治。
  const onToggle = useCallback((id: string) => {
    if (downloading) return
    toggleSelect(id)
  }, [downloading, toggleSelect])
  const onToggleMany = useCallback((ids: string[], on: boolean) => {
    if (downloading) return
    toggleSelectMany(ids, on)
  }, [downloading, toggleSelectMany])

  const exportAuditedTranscripts = useCallback(async (
    videoTasks: VideoTask[],
    opts?: { preResolvedDestRoot?: string; cancelRef?: { current: boolean } }
  ): Promise<void> => {
    const snap = useAppStore.getState()
    const exportSrt = snap.canvasExportSrt
    const exportMarkdown = snap.canvasExportMarkdown
    const needsLocal = snap.downloadMode === 'local' || snap.downloadMode === 'both'
    if ((!exportSrt && !exportMarkdown) || !needsLocal || videoTasks.length === 0) return
    if (!window.api?.canvas?.downloadTranscriptBatch) return
    if (opts?.cancelRef?.current) return

    const localDestRoot = opts?.preResolvedDestRoot !== undefined
      ? opts.preResolvedDestRoot
      : await resolveLocalDestination(snap.downloadMode, snap.localDestRoot)
    if (opts?.cancelRef?.current) return
    const isAudioOnly = snap.videoQualityOption === 'audio_only'
    const byCourse = new Map<number, VideoTask[]>()
    for (const t of videoTasks) {
      const list = byCourse.get(t.courseId) ?? []
      list.push(t)
      byCourse.set(t.courseId, list)
    }

    for (const [cid, list] of byCourse) {
      const transcriptTaskId = auditedTranscriptBatchTaskId(cid)
      if (opts?.cancelRef?.current) {
        snap.applyProgress({
          taskId: transcriptTaskId,
          state: 'cancelled',
          received: 0,
          total: list.length,
          unit: 'count',
          message: '已取消'
        })
        continue
      }
      // 同一讲次若同时勾选教师视角与 PPT 视角，优先保留教师视角以便 .srt 与主视频同名挂载
      const sorted = [...list].sort((a, b) => a.angle - b.angle)
      const dedupByRef: VideoTask[] = []
      const seenRef = new Set<number>()
      for (const t of sorted) {
        const key = t.refId || t.videoId
        if (seenRef.has(key)) continue
        seenRef.add(key)
        dedupByRef.push(t)
      }
      if (dedupByRef.length === 0) continue

      const first = dedupByRef[0]
      snap.addBatchTaskIds([transcriptTaskId])
      snap.applyProgress({
        taskId: transcriptTaskId,
        state: 'pending',
        received: 0,
        total: dedupByRef.length,
        unit: 'count',
        fileName: `${first.courseName} 语音逐字稿 (${dedupByRef.length}讲)`,
        courseName: first.courseName,
        transferKind: 'course-download',
        message: `正在导出 AI 字幕与逐字稿 (${dedupByRef.length} 讲)…`
      })
      try {
        const trRes = await window.api.canvas.downloadTranscriptBatch({
          source: 'vsjtu',
          taskId: transcriptTaskId,
          courseName: first.courseName,
          term: first.term,
          destRoot: localDestRoot,
          namingTemplate: snap.namingTemplate,
          exportSrt,
          exportMarkdown,
          includeOfficialSummary: snap.aiAppendSummaryToNotes,
          lectures: dedupByRef.map(t => ({
            lectureName: t.lectureLabel,
            videoBaseName: t.fileName.replace(/\.(mp4|m4a)$/i, ''),
            resourceId: t.courseId,
            refId: t.refId,
            videoId: t.videoId,
            category: isAudioOnly ? '教师原声音频' : (t.angle === 3 ? '课堂PPT实录' : '教师实录'),
            videoSession: {
              beginTime: t.lectureDate || '',
              teacher: t.teacher || '',
              classroom: ''
            }
          }))
        })
        const totalCount = dedupByRef.length
        const successCount = trRes.results?.filter(x => x.ok).length ?? 0
        const failCount = totalCount - successCount
        const hasPartialOrTotalFail = !trRes.ok || failCount > 0
        snap.applyProgress({
          taskId: transcriptTaskId,
          state: hasPartialOrTotalFail ? 'error' : 'done',
          received: successCount,
          total: totalCount,
          unit: 'count',
          fileName: `${first.courseName} 语音逐字稿 (${totalCount}讲)`,
          courseName: first.courseName,
          message: !trRes.ok
            ? (trRes.error || '字幕导出失败')
            : failCount > 0
              ? `AI 字幕：成功 ${successCount} 讲，失败 ${failCount} 讲`
              : `AI 字幕：全部 ${totalCount} 讲导出完成`
        })
      } catch {
        snap.applyProgress({
          taskId: transcriptTaskId,
          state: 'error',
          received: 0,
          total: dedupByRef.length,
          unit: 'count',
          fileName: `${first.courseName} 语音逐字稿 (${dedupByRef.length}讲)`,
          courseName: first.courseName,
          message: '字幕导出异常'
        })
      }
    }
  }, [])

  const onDownload = async (overrideSelected?: Set<string>): Promise<void> => {
    const activeSelection = overrideSelected ?? selected
    if (activeSelection.size === 0 || downloadStartLockRef.current || useAppStore.getState().downloading) return

    const curProgress = useAppStore.getState().progress
    const curDownloadMode = useAppStore.getState().downloadMode
    const curLinked = useAppStore.getState().cloudLinkedIds
    const snap = useAppStore.getState()
    const needsLocal = curDownloadMode === 'local' || curDownloadMode === 'both'
    const needsCloud = curDownloadMode === 'cloud' || curDownloadMode === 'both'

    const chosen = allTasks.filter(t => activeSelection.has(t.taskId))

    // 筛选已选中的旁听 PPT 课件任务（每讲从 teacherTasks 读取 refId）
    const selectedPptByCourse = new Map<number, { course: Course; lectures: VideoTask[] }>()
    for (const c of courses) {
      const courseTeacherTasks = (tasksByCourse[c.id] ?? EMPTY_TASKS).filter(t => t.angle === 0)
      const picked = courseTeacherTasks.filter(t => activeSelection.has(auditedPptItemTaskId(c.id, t.videoId)))
      if (picked.length > 0) {
        selectedPptByCourse.set(c.id, { course: c, lectures: picked })
      }
    }

    // 按 lecture (videoId) 分组：一次 vod-info 同时解出教师 + PPT 两路
    const byLecture = new Map<number, VideoTask[]>()
    for (const t of chosen) {
      const arr = byLecture.get(t.videoId) ?? []
      arr.push(t)
      byLecture.set(t.videoId, arr)
    }

    // 构建需要处理的任务 spec：跳过已完全完成的（本地 done 且云端 done）
    const specs: DownloadTaskSpec[] = []
    for (const items of byLecture.values()) {
      for (const t of items) {
        const localDone = curProgress[t.taskId]?.state === 'done' || curProgress[t.taskId]?.state === 'skipped'
        // [Bug Fix] 仅 both 模式查镜像映射：cloudLinkedIds 残留历史批次的陈旧
        // 映射会让单模式批次误判 cloudDone、把未完成任务当成已完成而跳过
        const cloudId = curDownloadMode === 'both' ? curLinked[t.taskId] : undefined
        const cloudDone = !cloudId
          || curProgress[cloudId]?.state === 'done'
          || curProgress[cloudId]?.state === 'skipped'
        if (localDone && cloudDone) continue
        const isAudioOnly = snap.videoQualityOption === 'audio_only'
        // 在仅提取音频模式下，自动跳过无声/重复的 PPT 视角 (angle=3)，只保留教师视角 (angle=0)！
        if (isAudioOnly && t.angle === 3) continue
        const finalFileName = isAudioOnly ? t.fileName.replace(/\.mp4$/, '.m4a') : t.fileName

        specs.push({
          taskId: t.taskId,
          url: '',
          courseName: t.courseName,
          term: t.term,
          teacher: t.teacher,
          category: isAudioOnly ? '教师原声音频' : (t.angle === 3 ? '课堂PPT实录' : '教师实录'),
          platform: '旁听课程',
          fileName: finalFileName,
          refId: t.refId,
          angle: t.angle,
          extractAudio: isAudioOnly
        })
      }
    }

    if (specs.length === 0 && selectedPptByCourse.size === 0) return

    downloadStartLockRef.current = true
    cancelRequestedRef.current = false
    let videoBatchStarted = false
    try {
      const localDestRoot = needsLocal ? await resolveLocalDestination(curDownloadMode, snap.localDestRoot) : ''
      const workerEnabled = Boolean(snap.privateWorkerConfig?.enabled && snap.privateWorkerConfig.endpointUrl?.trim())
      const pptStorageMode = workerEnabled && snap.privateWorkerConfig?.storageMode === 'server_local'
        ? 'server_local'
        : curDownloadMode === 'cloud'
          ? 'cloudpan'
          : undefined

      // 在将 downloading 置为 true 前，先清空旧批次并预先入队全部 PPT / 逐字稿任务 ID，
      // 防止 useDownloadCompletion 在异步 resolveLocalDestination 期间误判提前收尾
      const st = useAppStore.getState()
      st.resetBatchTaskIds()
      const preEnqueueIds: string[] = []
      for (const [cid, { course, lectures }] of selectedPptByCourse) {
        const courseName = [course.name, course.teacher || '未署名'].filter(Boolean).join('-')
        const pptTaskId = auditedPptPdfBatchTaskId(cid)
        preEnqueueIds.push(pptTaskId)
        st.applyProgress({
          taskId: pptTaskId,
          state: 'pending',
          received: 0,
          total: lectures.length,
          fileName: `${course.name} · 课堂讲义 (PPT/PDF)`,
          courseName,
          storageMode: pptStorageMode,
          transferKind: pptStorageMode === 'server_local' ? 'worker-relay' : curDownloadMode === 'cloud' ? 'cloud-stream' : 'course-download',
          message: `正在获取PPT课件 (${lectures.length} 讲)…`
        })
      }
      const willExportTranscripts = needsLocal
        && (st.canvasExportSrt || st.canvasExportMarkdown)
        && Boolean(window.api?.canvas?.downloadTranscriptBatch)
        && specs.length > 0
        && chosen.length > 0
      if (willExportTranscripts) {
        const transcriptCids = new Set(chosen.map(t => t.courseId))
        for (const cid of transcriptCids) {
          const tId = auditedTranscriptBatchTaskId(cid)
          preEnqueueIds.push(tId)
          st.applyProgress({
            taskId: tId,
            state: 'pending',
            received: 0,
            total: chosen.filter(t => t.courseId === cid).length,
            unit: 'count',
            message: '排队等待导出 AI 字幕与逐字稿…'
          })
        }
      }
      if (preEnqueueIds.length > 0) {
        st.addBatchTaskIds(preEnqueueIds)
      }

      setDownloading(true, 'audited')

      if (specs.length > 0) {
        // [Phase 1] 提交编排收口到领域层 submitDownloadBatch：占位 pending、
        // batchTaskIds、both 镜像、IPC 启动与失败回滚统一处理。
        const result = await submitDownloadBatch(specs, {
          isBothMode: curDownloadMode === 'both',
          existingCloudLinkedIds: useAppStore.getState().cloudLinkedIds
        })
        videoBatchStarted = result.ok
        if (videoBatchStarted && chosen.length > 0) {
          void exportAuditedTranscripts(chosen, { preResolvedDestRoot: localDestRoot, cancelRef: cancelRequestedRef })
        } else if (willExportTranscripts) {
          for (const cid of new Set(chosen.map(t => t.courseId))) {
            useAppStore.getState().applyProgress({
              taskId: auditedTranscriptBatchTaskId(cid),
              state: 'cancelled',
              received: 0,
              total: 0,
              message: '视频任务未启动'
            })
          }
        }
      }

      if (selectedPptByCourse.size > 0) {
        for (const [cid, { course, lectures }] of selectedPptByCourse) {
          const courseName = [course.name, course.teacher || '未署名'].filter(Boolean).join('-')
          const pptTaskId = auditedPptPdfBatchTaskId(cid)
          if (cancelRequestedRef.current) {
            useAppStore.getState().applyProgress({
              taskId: pptTaskId,
              state: 'cancelled',
              received: 0,
              total: lectures.length,
              fileName: `${course.name} · 课堂讲义 (PPT/PDF)`,
              courseName,
              storageMode: pptStorageMode,
              message: '已取消'
            })
            continue
          }
          try {
            if (needsCloud && !useAppStore.getState().cloudUserToken && pptStorageMode !== 'server_local') {
              throw new Error('请先连接交大云盘')
            }
            const r = await window.api.ppt.downloadBatch({
              source: 'vsjtu',
              taskId: pptTaskId,
              lectures: lectures.map(l => ({
                ivsVideoId: String(l.refId),
                refId: l.refId,
                lectureName: `${l.lectureLabel}${l.lectureDate ? ` ${formatDate(l.lectureDate, { includeTime: false, fallback: '' })}` : ''}`
              })),
              courseName,
              destRoot: localDestRoot,
              cloudUserToken: needsCloud ? useAppStore.getState().cloudUserToken ?? undefined : undefined,
              conflictStrategy: snap.fileConflictStrategy,
              term: course.term,
              saveImages: snap.pptSaveImages,
              cloudDestRoot: snap.cloudDestRoot,
              privateWorker: snap.privateWorkerConfig,
              namingTemplate: snap.namingTemplate
            })
            const successCount = r.results?.filter(x => x.ok && !x.skipped).length ?? 0
            const skippedCount = r.results?.filter(x => x.skipped).length ?? 0
            const failCount = (r.results?.length ?? 0) - successCount - skippedCount
            const parts: string[] = []
            if (successCount > 0) parts.push(`${successCount}成功`)
            if (skippedCount > 0) parts.push(`${skippedCount}跳过`)
            if (failCount > 0) parts.push(`${failCount}失败`)
            useAppStore.getState().applyProgress({
              taskId: pptTaskId,
              state: !r.ok || failCount > 0 ? 'error' : 'done',
              received: successCount,
              total: lectures.length,
              fileName: `${course.name} · 课堂讲义 (PPT/PDF)`,
              courseName,
              filePath: (needsLocal || pptStorageMode === 'server_local') ? r.results?.find(x => x.path)?.path : undefined,
              cloudPath: r.results?.find(x => x.cloudPath)?.cloudPath,
              storageMode: pptStorageMode,
              message: !r.ok ? (r.error || 'PPT获取失败') : `PPT: ${parts.join('，') || '无操作'}`
            })
          } catch (err) {
            useAppStore.getState().applyProgress({
              taskId: pptTaskId,
              state: 'error',
              received: 0,
              total: lectures.length,
              fileName: `${course.name} · 课堂讲义 (PPT/PDF)`,
              courseName,
              storageMode: pptStorageMode,
              message: err instanceof Error ? err.message : 'PPT获取失败'
            })
          }
        }
      }

      // 若用户开启了「下载旁听课程时自动附带 AI 总结 (.md)」，同步对本次已选讲次去重生成 AI 总结
      if (useAppStore.getState().autoAiSummaryForAudited && !cancelRequestedRef.current) {
        const seenRef = new Set<number>()
        const autoTargets: BatchAiSummaryTarget[] = []
        for (const t of chosen) {
          if (seenRef.has(t.refId)) continue
          seenRef.add(t.refId)
          autoTargets.push({
            title: `${t.courseName} - ${t.lectureLabel}`,
            preview: {
              platform: 'audited',
              previewKind: 'ppt',
              courseName: t.courseName,
              term: t.term,
              categoryName: 'AI课堂总结',
              taskId: t.taskId,
              auditedResourceId: t.courseId,
              auditedRefId: t.refId,
              auditedVideoId: t.videoId,
              summaryDedupeKey: `audited_auto_${t.refId}`,
              candidateFileNames: [t.fileName]
            }
          })
        }
        for (const { course, lectures } of selectedPptByCourse.values()) {
          for (const l of lectures) {
            if (seenRef.has(l.refId)) continue
            seenRef.add(l.refId)
            autoTargets.push({
              title: `${course.name} - ${l.lectureLabel}`,
              preview: {
                platform: 'audited',
                previewKind: 'ppt',
                courseName: course.name,
                term: course.term,
                categoryName: 'AI课堂总结',
                taskId: l.taskId,
                auditedResourceId: course.id,
                auditedRefId: l.refId,
                auditedVideoId: l.videoId,
                summaryDedupeKey: `audited_auto_${l.refId}`,
                candidateFileNames: [l.fileName]
              }
            })
          }
        }
        if (autoTargets.length > 0) {
          if (videoBatchStarted) {
            void runBatchAiSummaries(autoTargets)
          } else {
            await runBatchAiSummaries(autoTargets)
          }
        }
      }
    } finally {
      downloadStartLockRef.current = false
      if (!videoBatchStarted) {
        setDownloading(false)
      }
    }
  }

  // 单讲旁听 PPT 课件（图片/PDF）直下/转存通道
  const handleSingleAuditedPpt = useCallback(
    async (course: Course, task: VideoTask) => {
      const snap = useAppStore.getState()
      const taskId = auditedPptItemTaskId(course.id, task.videoId)
      if (['pending', 'downloading', 'uploading'].includes(snap.progress[taskId]?.state ?? '')) return
      const needsLocal = snap.downloadMode === 'local' || snap.downloadMode === 'both'
      const needsCloud = snap.downloadMode !== 'local'
      const workerEnabled = Boolean(snap.privateWorkerConfig?.enabled && snap.privateWorkerConfig.endpointUrl?.trim())
      const pptStorageMode = workerEnabled && snap.privateWorkerConfig?.storageMode === 'server_local'
        ? 'server_local'
        : snap.downloadMode === 'cloud'
          ? 'cloudpan'
          : undefined
      const lectureName = `${task.lectureLabel}${task.lectureDate ? ` ${formatDate(task.lectureDate, { includeTime: false, fallback: '' })}` : ''}`
      if (!useAppStore.getState().downloading) snap.resetBatchTaskIds()
    snap.addBatchTaskIds([taskId])
      snap.applyProgress({
        taskId,
        state: 'pending',
        received: 0,
        total: 0,
        courseName: task.courseName,
        fileName: `${lectureName} · PPT课件`,
        storageMode: pptStorageMode,
        transferKind: pptStorageMode === 'server_local' ? 'worker-relay' : snap.downloadMode === 'cloud' ? 'cloud-stream' : 'course-download',
        message: '准备提取单讲 PPT 课件…'
      })
      try {
        const localDestRoot = needsLocal ? await resolveLocalDestination(snap.downloadMode, snap.localDestRoot) : ''
        if (needsCloud && !snap.cloudUserToken && pptStorageMode !== 'server_local') {
          throw new Error('请先连接交大云盘')
        }
        const r = await window.api.ppt.download({
          source: 'vsjtu',
          refId: task.refId,
          taskId,
          ivsVideoId: String(task.refId),
          courseName: task.courseName,
          lectureName,
          destRoot: localDestRoot,
          cloudUserToken: needsCloud ? snap.cloudUserToken ?? undefined : undefined,
          conflictStrategy: snap.fileConflictStrategy,
          term: course.term,
          saveImages: snap.pptSaveImages,
          cloudDestRoot: snap.cloudDestRoot,
          privateWorker: snap.privateWorkerConfig,
          namingTemplate: snap.namingTemplate
        })
        if (!r.ok) throw new Error(r.error || '单讲 PPT 课件获取失败')
        snap.applyProgress({
          taskId,
          state: r.skipped ? 'skipped' : 'done',
          received: 1,
          total: 1,
          filePath: (needsLocal || pptStorageMode === 'server_local') ? r.path : undefined,
          cloudPath: r.cloudPath,
          storageMode: pptStorageMode,
          message: r.skipped ? '已存在，跳过' : '单讲 PPT 课件已完成'
        })
      } catch (error) {
        snap.applyProgress({
          taskId,
          state: 'error',
          received: 0,
          total: 0,
          storageMode: pptStorageMode,
          message: error instanceof Error ? error.message : '单讲 PPT 课件获取失败'
        })
      }
    },
    []
  )

  // 单条极速下载/上传通道
  const handleSingleDownloadTask = useCallback(
    async (task: VideoTask) => {
      const isAudioOnly = useAppStore.getState().videoQualityOption === 'audio_only'
      if (isAudioOnly && task.angle === 3) return
      const finalFileName = isAudioOnly ? task.fileName.replace(/\.mp4$/, '.m4a') : task.fileName
      const spec: DownloadTaskSpec = {
        taskId: task.taskId,
        url: '',
        courseName: task.courseName,
        term: task.term,
        teacher: task.teacher,
        category: isAudioOnly ? '教师原声音频' : (task.angle === 3 ? '课堂PPT实录' : '教师实录'),
        platform: '旁听课程',
        fileName: finalFileName,
        refId: task.refId,
        angle: task.angle,
        extractAudio: isAudioOnly
      }
      const curLinked = useAppStore.getState().cloudLinkedIds
      if (!useAppStore.getState().downloading) useAppStore.getState().resetBatchTaskIds()
      setDownloading(true, 'audited')
      const result = await submitDownloadBatch([spec], {
        isBothMode: downloadMode === 'both',
        existingCloudLinkedIds: curLinked
      })
      if (!result.ok) {
        setDownloading(false)
      } else {
        void exportAuditedTranscripts([task])
      }
    },
    [downloadMode, exportAuditedTranscripts, setDownloading]
  )

  // 单任务 / 全局 控制
  const onPauseTask = useCallback((id: string) => {
    window.api.download.pause(id).catch(() => undefined)
  }, [])
  const onCancelTask = useCallback((id: string) => {
    window.api.download.cancel(id).catch(() => undefined)
  }, [])
  const onResumeTask = useCallback((id: string) => {
    window.api.download.resume(id).catch(() => undefined)
  }, [])
  const onPauseAll = useCallback(() => {
    window.api.download.pauseAll().catch(() => undefined)
  }, [])
  const onCancelAll = useCallback(() => {
    cancelRequestedRef.current = true
    window.api.download.cancelAll().catch(() => undefined)
    // 幽灵兜底：cancelAll 后立即把本轮提交的非终态任务标 cancelled，兜底主进程漏发终态，
    // 让 useDownloadCompletion 的 activeCount 归零、downloading 解除。
    useAppStore.getState().markBatchPendingCancelled()
  }, [])
  const onResumeAll = useCallback(() => {
    window.api.download.resumeAll().catch(() => undefined)
  }, [])

  // 批量下载进度环由 NetdiskCourseExplorer / FloatingCommandIsland 基于 batchTaskIds 统一展示

  const netdiskCourses = useMemo<NetdiskCourseItem[]>(() => {
    return filteredCourses.map(c => {
      const tasks = tasksByCourse[c.id] ?? EMPTY_TASKS
      // 按全局视角 / 仅音频设置严格过滤可见文件夹
      const isAudioOnly = videoQualityOption === 'audio_only' || videoPerspectivePreference === 'audio'
      const showTeacherFolder = isAudioOnly || videoPerspectivePreference === 'teacher' || videoPerspectivePreference === 'all'
      const showPptFolders = !isAudioOnly && (videoPerspectivePreference === 'ppt' || videoPerspectivePreference === 'all')
      const teacherTasks = tasks.filter(t => t.angle === 0)
      const pptTasks = tasks.filter(t => t.angle === 3)
      const pptPdfIds = teacherTasks.map(t => auditedPptItemTaskId(c.id, t.videoId))
      const selectableIds = [
        ...(showTeacherFolder ? teacherTasks.map(t => t.taskId) : []),
        ...(showPptFolders ? [...pptTasks.map(t => t.taskId), ...pptPdfIds] : [])
      ]
      const selCount = selectableIds.filter(id => selected.has(id)).length
      const triState = triStateFromCount(selCount, selectableIds.length)

      const teacherItems: NetdiskFileItem[] = teacherTasks.map(t => ({
        id: t.taskId,
        name: isAudioOnly
          ? `${c.name} - ${t.lectureLabel} (教师音频 M4A)`
          : `${c.name} - ${t.lectureLabel} (教师 MP4)`,
        type: isAudioOnly ? 'M4A' : 'MP4',
        date: t.lectureDate,
        selected: selected.has(t.taskId),
        onToggle: () => onToggle(t.taskId),
        onDownloadSingle: () => { void handleSingleDownloadTask(t) },
        lecturePreview: {
          platform: 'audited',
          previewKind: 'media',
          courseName: c.name,
          term: c.term,
          categoryName: isAudioOnly ? '教师原声音频 (M4A)' : '教师实录 (MP4)',
          taskId: t.taskId,
          isAudio: isAudioOnly,
          auditedResourceId: c.id,
          auditedRefId: t.refId,
          auditedVideoId: t.videoId,
          summaryDedupeKey: `audited_lec_${c.id}_${t.refId}`,
          candidateFileNames: [t.fileName]
        },
        renderExtra: (
          <AuditedItemProgress
            tid={t.taskId}
            onPauseTask={onPauseTask}
            onCancelTask={onCancelTask}
            onResumeTask={onResumeTask}
          />
        )
      }))

      const pptItems: NetdiskFileItem[] = pptTasks.map(t => ({
        id: t.taskId,
        name: isAudioOnly
          ? `${c.name} - ${t.lectureLabel} (PPT 纯画面/无独立音频)`
          : `${c.name} - ${t.lectureLabel} (PPT MP4)`,
        type: isAudioOnly ? 'DISABLED' : 'MP4',
        disabled: isAudioOnly,
        disabledReason: isAudioOnly ? '无独立音频流' : undefined,
        date: t.lectureDate,
        selected: isAudioOnly ? false : selected.has(t.taskId),
        onToggle: () => {
          if (isAudioOnly) return
          onToggle(t.taskId)
        },
        onDownloadSingle: () => {
          if (isAudioOnly) return
          void handleSingleDownloadTask(t)
        },
        lecturePreview: isAudioOnly
          ? undefined
          : {
              platform: 'audited',
              previewKind: 'media',
              courseName: c.name,
              term: c.term,
              categoryName: '课堂PPT实录 (MP4)',
              taskId: t.taskId,
              isAudio: false,
              auditedResourceId: c.id,
              auditedRefId: t.refId,
              auditedVideoId: t.videoId,
              summaryDedupeKey: `audited_lec_${c.id}_${t.refId}`,
              candidateFileNames: [t.fileName]
            },
        renderExtra: (
          <AuditedItemProgress
            tid={t.taskId}
            onPauseTask={onPauseTask}
            onCancelTask={onCancelTask}
            onResumeTask={onResumeTask}
          />
        )
      }))

      const pptPdfItems: NetdiskFileItem[] = teacherTasks.map(t => {
        const pid = auditedPptItemTaskId(c.id, t.videoId)
        return {
          id: pid,
          name: `${c.name} - ${t.lectureLabel} PPT课件.pdf`,
          type: 'PDF',
          date: t.lectureDate,
          selected: selected.has(pid),
          onToggle: () => onToggle(pid),
          onDownloadSingle: () => { void handleSingleAuditedPpt(c, t) },
          lecturePreview: {
            platform: 'audited',
            previewKind: 'ppt',
            courseName: c.name,
            term: c.term,
            categoryName: 'PPT课件 (PDF/图片)',
            taskId: pid,
            auditedResourceId: c.id,
            auditedRefId: t.refId,
            auditedVideoId: t.videoId,
            summaryDedupeKey: `audited_lec_${c.id}_${t.refId}`,
            candidateFileNames: [`${c.name} - ${t.lectureLabel} PPT课件.pdf`]
          },
          renderExtra: (
            <AuditedItemProgress
              tid={pid}
              onPauseTask={onPauseTask}
              onCancelTask={onCancelTask}
              onResumeTask={onResumeTask}
            />
          )
        }
      })

      const teacherSelCount = teacherTasks.filter(t => selected.has(t.taskId)).length
      const pptSelCount = pptTasks.filter(t => selected.has(t.taskId)).length
      const pptPdfSelCount = pptPdfIds.filter(id => selected.has(id)).length

      const categories: NetdiskCategoryItem[] = []
      if (showTeacherFolder) {
        categories.push({
          id: 'teacher',
          chipKey: 'videos',
          name: isAudioOnly ? '教师原声音频 (M4A)' : '教师实录 (MP4)',
          icon: isAudioOnly ? 'audio' : 'video',
          state: triStateFromCount(teacherSelCount, teacherTasks.length),
          onToggle: () => {
            onToggleMany(teacherTasks.map(t => t.taskId), teacherSelCount === 0)
          },
          items: teacherItems,
          emptyMessage: isAudioOnly ? '暂无教师音频录像' : '暂无教师视角录像',
          renderExtra: <AuditedBatchProgressRow tid={auditedTranscriptBatchTaskId(c.id)} />
        })
      }
      if (showPptFolders) {
        categories.push(
          {
            id: 'ppt',
            chipKey: 'videos',
            name: '课堂PPT实录 (MP4)',
            icon: 'video',
            state: triStateFromCount(pptSelCount, pptTasks.length),
            onToggle: () => {
              onToggleMany(pptTasks.map(t => t.taskId), pptSelCount === 0)
            },
            items: pptItems,
            emptyMessage: '暂无课堂PPT视角录像'
          },
          {
            id: 'pptPdf',
            chipKey: 'pptPdf',
            name: 'PPT课件 (PDF/图片)',
            icon: 'presentation',
            state: triStateFromCount(pptPdfSelCount, pptPdfItems.length),
            onToggle: () => {
              onToggleMany(pptPdfIds, pptPdfSelCount === 0)
            },
            items: pptPdfItems,
            emptyMessage: '暂无可用讲次的 PPT 课件',
            renderExtra: <AuditedBatchProgressRow tid={auditedPptPdfBatchTaskId(c.id)} />
          }
        )
      }

      return {
        id: c.id,
        name: c.name,
        code: c.courseCode,
        teacher: c.teacher,
        term: c.term,
        state: triState,
        itemCount: selectableIds.length,
        categories,
        onToggle: () => {
          onToggleMany(selectableIds, triState === 'none')
        }
      }
    })
  }, [
    filteredCourses, tasksByCourse, selected,
    onToggleMany, onToggle, onPauseTask, onCancelTask, onResumeTask,
    videoQualityOption, videoPerspectivePreference, handleSingleDownloadTask, handleSingleAuditedPpt
  ])

  const handleRelogin = useRelogin()

  // ── 导航与选择态解耦：进入子文件夹/分类时自动清空全选态，保持未选择状态 ──
  const handleNavigate = useCallback(
    (next: NetdiskNavState) => {
      if ((next.level === 'course' || next.level === 'category') && next.courseId) {
        const cId = Number(next.courseId)
        const tasks = tasksByCourse[cId] ?? EMPTY_TASKS
        if (tasks.length > 0) {
          setSelected(prev => {
            const nextSet = new Set(prev)
            for (const t of tasks) nextSet.delete(t.taskId)
            return nextSet
          })
        }
      }
      setNavState(next)
    },
    [tasksByCourse]
  )

  const jumpToCourse = useCallback((courseId: number | string) => {
    handleNavigate({ level: 'course', courseId: Number(courseId) })
  }, [handleNavigate])
  usePendingCourseJump('audited', jumpToCourse)

  return (
    <div className="ui-page">
      <div className="flex-1 min-h-0 overflow-hidden">
        {scanState === 'scanning' && courses.length === 0 && <ScanningHero msg={scanMessage} />}
        {scanState === 'error' && courses.length === 0 && (
          <ErrorHero msg={scanMessage} onRetry={() => void runScan()} onRelogin={handleRelogin} />
        )}
        {scanState === 'done' && courses.length === 0 && <EmptyHero />}
        {courses.length > 0 && (
          <NetdiskCourseExplorer
            courses={netdiskCourses}
            viewMode={courseViewMode}
            onViewModeChange={setCourseViewMode}
            navState={navState}
            onNavigate={handleNavigate}
            onDownloadSingle={item => {
              if (item.onDownloadSingle) item.onDownloadSingle()
            }}
            onDownloadEntries={files => void onDownload(new Set(files.map(f => f.id)))}
            onStartDownload={() => void onDownload()}
            hideCategoryChips
            emptySearchPlaceholder={
              <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center text-center p-6">
                <div className="text-base font-medium text-text-1">没有匹配的旁听课程</div>
                <div className="mt-2 text-sm text-text-3">请尝试更改搜索关键词</div>
              </div>
            }
            toolbarStatus={
              scanState === 'scanning' ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-text-3 whitespace-nowrap">
                  <Spinner size={12} /> {scanMessage}
                </span>
              ) : undefined
            }
            toolbarControls={
              downloading ? (
                <div className="flex items-center gap-1 rounded-lg bg-surface-2 p-0.5">
                  <GlobalCtrlButton kind="pause" onClick={onPauseAll} title="暂停全部下载任务" />
                  <GlobalCtrlButton kind="resume" onClick={onResumeAll} title="继续全部下载任务" />
                  <GlobalCtrlButton kind="cancel" onClick={onCancelAll} title="取消全部下载任务" />
                </div>
              ) : undefined
            }
            moreMenuExtra={closeMenu => (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  closeMenu()
                  void runScan()
                }}
                className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 cursor-pointer"
              >
                刷新课程列表
              </button>
            )}
          />
        )}
      </div>
    </div>
  )
}



// ─────────────────────────────────────────────────────────────
// Hero 占位
// ─────────────────────────────────────────────────────────────

// PERF: memoize ScanningHero — pure render, no state dependencies
const ScanningHero = memo(function ScanningHero({ msg }: { msg: string }) {
  return (
    <div className="relative mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-hero-radial opacity-70 blur-2xl" />
      <div className="relative">
        <Spinner size={32} />
      </div>
      <div className="mt-5 text-base font-medium text-text-1">{msg || '正在扫描…'}</div>
      <div className="mt-2 max-w-xs text-sm leading-relaxed text-text-3">
        正在获取你旁听的每门课程的视频列表，稍等几秒
      </div>
    </div>
  )
})

// PERF: memoize ErrorHero — pure render with stable onRetry callback
const ErrorHero = memo(function ErrorHero({
  msg,
  onRetry,
  onRelogin
}: {
  msg: string
  onRetry: () => void
  onRelogin?: () => void
}) {
  const isAuthIssue = isAuthSessionError(msg)
  return (
    <div className="relative mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-hero-radial opacity-60 blur-2xl" />
      <svg className="h-12 w-12 text-warning/80" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
      </svg>
      <div className="mt-4 max-w-sm rounded-xl bg-warning-bg px-4 py-2.5 text-sm font-medium text-warning ring-1 ring-warning-ring">
        {msg}
      </div>
      <div className="mt-5 flex items-center gap-3">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-accent px-5 text-sm font-semibold text-white shadow-glow-sm transition-all duration-200 hover:scale-[1.02] hover:bg-accent-light hover:shadow-glow active:scale-[0.98] cursor-pointer"
        >
          重试扫描
        </button>
        {isAuthIssue && onRelogin && (
          <button
            type="button"
            onClick={onRelogin}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-bd bg-surface-2 px-4 text-sm font-medium text-text-1 shadow-2xs transition-all duration-200 hover:bg-surface-1 hover:border-bd-strong active:scale-[0.98] cursor-pointer"
          >
            重新登录
          </button>
        )}
      </div>
    </div>
  )
})

// PERF: memoize EmptyHero — zero props, prevents unnecessary subtree diffing
const EmptyHero = memo(function EmptyHero() {
  return (
    <div className="relative mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-hero-radial opacity-50 blur-2xl" />
      <svg className="h-12 w-12 text-text-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 3h6a4 4 0 014 4v14a3 3 0 00-3-3H2z" />
        <path d="M22 3h-6a4 4 0 00-4 4v14a3 3 0 013-3h7z" />
      </svg>
      <div className="mt-4 text-xl font-bold text-text-1">没有找到旁听课程</div>
      <div className="mt-3 max-w-xs text-sm leading-relaxed text-text-3">
        请确认你已成功旁听了至少一门课程，且申请已通过审核。
      </div>
    </div>
  )
})



// ─────────────────────────────────────────────────────────────
// 数据处理
// ─────────────────────────────────────────────────────────────

/** 从 audit-course-detail 的 videos[] 生成任务列表：
 *  每节课产 2 条（教师 angle=0 + PPT angle=3）。
 *  按 (sortTime, sort, id) 时间顺序重排后重新编号为 第1讲...第N讲，
 *  原始 sort 经常有错乱（同一门课的"第11讲"出现两次但日期不同），
 *  统一按时间序号显示能消除歧义并保持稳定。 */
function buildTasksForCourse(course: Course, detail: AuditCourseDetail): VideoTask[] {
  const entries: AuditCourseVideo[] = Array.isArray(detail.videos) ? detail.videos : []
  const released = entries.filter(e => e.releaseStatus === undefined || e.releaseStatus === 1)

  const sorted = [...released].sort((a, b) => {
    const ta = a.sortTime ?? ''
    const tb = b.sortTime ?? ''
    if (ta !== tb) return ta.localeCompare(tb)
    const sa = a.sort ?? 0
    const sb = b.sort ?? 0
    if (sa !== sb) return sa - sb
    return (a.id ?? 0) - (b.id ?? 0)
  })

  const out: VideoTask[] = []
  sorted.forEach((e, idx) => {
    const lectureNo = idx + 1
    const lectureLabel = `第${lectureNo}讲`
    const lectureDate = e.sortTime
    for (const [angle, viewLabel] of [
      [0, '教师'],
      [3, 'PPT']
    ] as const) {
      out.push({
        // [Phase 1] taskId 生成收口到领域层工厂（原字符串拼接的 1/12 处）
        taskId: auditedTaskId(course.id, e.id, angle),
        courseId: course.id,
        videoId: e.id,
        refId: e.refId,
        angle,
        viewLabel,
        lectureLabel,
        lectureDate,
        sort: lectureNo,
        sortTime: e.sortTime,
        fileName: buildFileName(lectureLabel, viewLabel),
        courseName: [course.name, course.teacher || '未署名'].filter(Boolean).join('-'),
        teacher: course.teacher || '',
        term: course.term || ''
      })
    }
  })
  return out
}

/** 文件夹名规则：课程名-教师-学期（在 buildTasksForCourse 中设置） */
/** 文件名规则：第N讲-视角.mp4 */
function buildFileName(lectureLabel: string, viewLabel: '教师' | 'PPT'): string {
  return `${lectureLabel}-${viewLabel}.mp4`
}

export { AuditedCourses as Browser }

