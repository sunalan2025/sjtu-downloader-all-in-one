import { useAppStore } from '../../store/app'
import { isLegacyCanvasVideo } from '@shared/canvas-video'
import type {
  CanvasCourse,
  CanvasDownloadTaskSpec,
  CanvasFileItem,
  CanvasLectureDownloadItem,
  CanvasAssignmentItem,
  VideoPerspective,
  VideoQualityOption
} from '@shared/types'
import {
  canvasFileTaskId as fileTaskId,
  canvasAssignmentTaskId as assignmentTaskId,
  canvasLectureTaskId as lectureStreamTaskId,
  canvasTranscriptBatchTaskId,
  canvasPptPdfBatchTaskId,
  canvasPptItemTaskId,
  canvasAssignBatchTaskId,
  canvasExtToolTaskId as extToolVideoTaskId,
  canvasExtUrlTaskId as extUrlVideoTaskId,
  collectCourseIds
} from '../../download/taskIds'
import { submitDownloadBatch } from '../../download/submit'
import { isFinalState } from '../../download/progress'
import { resolveLocalDestination } from '../../download/destination'
import {
  buildCourseData,
  iframeVideoTaskId,
  moduleVideoBaseName
} from './canvas-tree-utils'
import type {
  NetdiskFileItem,
  NetdiskCourseItem,
  NetdiskCategoryItem
} from '../../components/NetdiskCourseExplorer'

export function buildCanvasCourseName(c: CanvasCourse): string {
  const st = useAppStore.getState()
  const sel = st.canvasSelectedTeachers[c.courseId]
  const all = st.canvasTeachers[c.courseId]?.filter(t => t.selected).map(t => t.teacher)
  const teachers = sel?.length ? sel : (all?.length ? all : c.teachers)
  const teacherStr = teachers.length > 0 ? teachers.join('/') : ''
  return [c.name, teacherStr].filter(Boolean).join('-')
}

function releaseCanvasDownloadingIfIdle(finishedTaskId?: string): void {
  const cur = useAppStore.getState()
  if (cur.downloadBatchOwner !== 'canvas') return
  const otherIds = finishedTaskId
    ? cur.batchTaskIds.filter(id => id !== finishedTaskId)
    : cur.batchTaskIds
  if (otherIds.length === 0) {
    cur.setDownloading(false)
    return
  }
  const hasActive = otherIds.some(id => {
    const local = cur.progress[id]?.state
    if (!isFinalState(local)) return true
    const cloudId = cur.downloadMode === 'both' ? cur.cloudLinkedIds[id] : undefined
    if (cloudId && !isFinalState(cur.progress[cloudId]?.state)) return true
    return false
  })
  if (!hasActive) {
    cur.setDownloading(false)
  }
}

/** 单课件文件直下调度函数 */
export async function handleDownloadSingleFile(courseId: number, file: CanvasFileItem): Promise<void> {
  const st = useAppStore.getState()
  const c = st.canvasCourses.find(cc => cc.courseId === courseId)
  if (!c) return
  const needsLocal = st.downloadMode === 'local' || st.downloadMode === 'both'

  const tid = fileTaskId(courseId, file.fileId)
  const submitMode = st.downloadMode
  if (!st.downloading) st.resetBatchTaskIds()
  st.addBatchTaskIds([tid])
  st.setDownloading(true, 'canvas')
  st.applyProgress({ taskId: tid, state: 'pending', received: 0, total: file.size || 0, message: '准备下载…' })

  try {
    const localDestRoot = await resolveLocalDestination(submitMode, st.localDestRoot)
    const cd = st.canvasCourseData[courseId]
    const folderMap = cd?.folderMap ?? {}
    const courseName = buildCanvasCourseName(c)

    const r = await window.api?.canvas?.buildDownloadSpecs(
      courseName,
      courseId,
      [file],
      folderMap,
      needsLocal ? localDestRoot : '',
      c.term || ''
    )
    const specs = r?.specs ?? []
    if (!r?.ok || specs.length === 0) throw new Error(r?.error || '没有可下载的课件文件')
    specs[0].taskId = tid
    const res = await submitDownloadBatch(specs, {
      isBothMode: submitMode === 'both',
      existingCloudLinkedIds: useAppStore.getState().cloudLinkedIds
    })
    if (!res.ok) {
      releaseCanvasDownloadingIfIdle(tid)
      return
    }
    const waitIds = submitMode === 'both' ? [tid, `${tid}_cloud`] : [tid]
    void waitForCourseCompletion(waitIds, {
      shouldAbort: () => {
        const cur = useAppStore.getState()
        return !cur.downloading || cur.downloadBatchOwner !== 'canvas'
      }
    }).finally(() => {
      releaseCanvasDownloadingIfIdle()
    })
  } catch (err) {
    st.applyProgress({
      taskId: tid,
      state: 'error',
      received: 0,
      total: 0,
      message: err instanceof Error ? err.message : '下载启动失败'
    })
    releaseCanvasDownloadingIfIdle(tid)
  }
}

export function resolveEffectiveCourseVideoPrefs(
  globalQuality: VideoQualityOption,
  globalPerspective: VideoPerspective,
  courseOverride?: VideoPerspective
): {
  perspective: VideoPerspective
  qualityOption: VideoQualityOption
  isAudioOnly: boolean
  wantTeacher: boolean
  wantPpt: boolean
} {
  const perspective: VideoPerspective = courseOverride ?? globalPerspective
  const isAudioOnly = courseOverride !== undefined
    ? courseOverride === 'audio'
    : (globalQuality === 'audio_only' || globalPerspective === 'audio')
  const qualityOption: VideoQualityOption = isAudioOnly
    ? 'audio_only'
    : (courseOverride !== undefined && globalQuality === 'audio_only' ? 'origin' : globalQuality)
  const wantTeacher = isAudioOnly || perspective === 'teacher' || perspective === 'all'
  const wantPpt = !isAudioOnly && (perspective === 'ppt' || perspective === 'all')
  return { perspective, qualityOption, isAudioOnly, wantTeacher, wantPpt }
}

/** 单录播视频文件直下调度函数 */
export async function handleDownloadSingleVideo(
  courseId: number,
  lectureNum: number,
  stream: 'teacher' | 'ppt',
  coursePerspectiveOverride?: VideoPerspective
): Promise<void> {
  const st = useAppStore.getState()
  const c = st.canvasCourses.find(cc => cc.courseId === courseId)
  if (!c) return
  const needsLocal = st.downloadMode === 'local' || st.downloadMode === 'both'

  const tid = lectureStreamTaskId(courseId, lectureNum, stream)
  const submitMode = st.downloadMode
  if (!st.downloading) st.resetBatchTaskIds()
  st.addBatchTaskIds([tid])
  st.setDownloading(true, 'canvas')
  st.applyProgress({ taskId: tid, state: 'pending', received: 0, total: 0, message: '准备下载视频…' })

  let sawSkipped = false
  const unsubSkip = window.api?.download?.onProgress?.(p => {
    if (p.taskId === tid && p.state === 'skipped') {
      sawSkipped = true
    }
  })

  try {
    const localDestRoot = await resolveLocalDestination(submitMode, st.localDestRoot)
    let lti = st.canvasLtiTokens[courseId]
    const lec = st.canvasLectures[courseId]?.find(l => l.lectureNum === lectureNum)
    if (!lec?.teacher) throw new Error('未找到所选讲次，请刷新课程')
    const needsToken = !isLegacyCanvasVideo(lec.teacher)
    if (!lti && needsToken && window.api?.canvas?.classVideoScan) {
      const scanRes = await window.api.canvas.classVideoScan(courseId)
      if (scanRes.ok && scanRes.token && scanRes.canvasCourseId) {
        lti = { token: scanRes.token, canvasCourseId: scanRes.canvasCourseId }
        st.setCanvasLtiToken(courseId, lti)
      }
    }
    if (!lti && needsToken) {
      st.applyProgress({ taskId: tid, state: 'error', received: 0, total: 0, message: '无法获取视频凭证' })
      releaseCanvasDownloadingIfIdle(tid)
      return
    }

    const courseName = buildCanvasCourseName(c)
    const item: CanvasLectureDownloadItem = {
      lectureNum,
      teacher: stream === 'teacher' ? lec?.teacher : undefined,
      ppt: stream === 'ppt' ? lec?.teacher : undefined
    }

    const { qualityOption } = resolveEffectiveCourseVideoPrefs(
      st.videoQualityOption,
      st.videoPerspectivePreference,
      coursePerspectiveOverride
    )

    const r = await window.api?.canvas?.downloadLectures(
      courseName,
      courseId,
      [item],
      lti?.token || '',
      needsLocal ? localDestRoot : '',
      st.fileConflictStrategy,
      c.term || '',
      qualityOption,
      st.namingTemplate
    )
    const specs = r?.specs ?? []
    if (r?.ok && specs.length === 0) {
      // Flush microtask batch so any skipped event emitted before IPC resolve is visible in store
      await Promise.resolve()
      if (sawSkipped || useAppStore.getState().progress[tid]?.state === 'skipped') {
        releaseCanvasDownloadingIfIdle(tid)
        return
      }
      throw new Error('所选视角暂无可下载的视频流')
    }
    if (!r?.ok) throw new Error(r?.error || '所选视角暂无可下载的视频流')
    specs[0].taskId = tid
    const res = await submitDownloadBatch(specs, {
      isBothMode: submitMode === 'both',
      existingCloudLinkedIds: useAppStore.getState().cloudLinkedIds
    })
    if (!res.ok) {
      releaseCanvasDownloadingIfIdle(tid)
      return
    }
    const waitIds = submitMode === 'both' ? [tid, `${tid}_cloud`] : [tid]
    void waitForCourseCompletion(waitIds, {
      shouldAbort: () => {
        const cur = useAppStore.getState()
        return !cur.downloading || cur.downloadBatchOwner !== 'canvas'
      }
    }).finally(() => {
      releaseCanvasDownloadingIfIdle()
    })
  } catch (err) {
    st.applyProgress({
      taskId: tid,
      state: 'error',
      received: 0,
      total: 0,
      message: err instanceof Error ? err.message : '下载启动失败'
    })
    releaseCanvasDownloadingIfIdle(tid)
  } finally {
    unsubSkip?.()
  }
}

/** 单个课程作业归档下载调度函数 */
export async function handleDownloadSingleAssignment(
  courseId: number,
  assignment: CanvasAssignmentItem
): Promise<void> {
  const st = useAppStore.getState()
  const c = st.canvasCourses.find(cc => cc.courseId === courseId)
  if (!c) return
  const needsLocal = st.downloadMode === 'local' || st.downloadMode === 'both'
  const needsCloud = st.downloadMode === 'cloud' || st.downloadMode === 'both'

  const tid = assignmentTaskId(courseId, assignment.id)
  const courseName = buildCanvasCourseName(c)
  const assignStorageMode = st.downloadMode === 'cloud' ? 'cloudpan' : undefined
  if (!st.downloading) st.resetBatchTaskIds()
  st.addBatchTaskIds([tid])
  st.setDownloading(true, 'canvas')
  st.applyProgress({
    taskId: tid,
    state: 'pending',
    received: 0,
    total: 1,
    fileName: assignment.name,
    courseName,
    storageMode: assignStorageMode,
    transferKind: st.downloadMode === 'cloud' ? 'cloud-stream' : 'course-download',
    message: '正在归档作业…'
  })

  try {
    const localDestRoot = needsLocal ? await resolveLocalDestination(st.downloadMode, st.localDestRoot) : ''

    const r = await window.api.canvas.downloadAssignments({
      taskId: tid,
      courseId,
      courseName,
      assignments: [assignment],
      destRoot: localDestRoot,
      term: c.term,
      conflictStrategy: st.fileConflictStrategy,
      options: st.canvasAssignmentOptions,
      cloudUserToken: needsCloud ? st.cloudUserToken ?? undefined : undefined,
      cloudDestRoot: st.cloudDestRoot,
      namingTemplate: st.namingTemplate
    })

    if (r.ok && r.results?.[0]?.ok) {
      const outPath = needsLocal ? r.results[0].path : undefined
      const cloudPath = r.results[0].cloudPath
      st.applyProgress({
        taskId: tid,
        state: 'done',
        received: 1,
        total: 1,
        fileName: assignment.name,
        courseName,
        filePath: outPath,
        cloudPath,
        storageMode: assignStorageMode,
        message: '归档完成'
      })
      window.api.notify('作业归档完成', `${assignment.name} 已归档`).catch(() => undefined)
    } else {
      st.applyProgress({
        taskId: tid,
        state: 'error',
        received: 0,
        total: 1,
        fileName: assignment.name,
        courseName,
        message: r.results?.[0]?.error || r.error || '作业归档失败'
      })
    }
  } catch (err) {
    st.applyProgress({
      taskId: tid,
      state: 'error',
      received: 0,
      total: 1,
      fileName: assignment.name,
      courseName,
      message: err instanceof Error ? err.message : '作业归档异常'
    })
  } finally {
    releaseCanvasDownloadingIfIdle(tid)
  }
}

/** 通用单条目下载入口回调 */
export function handleDownloadSingle(
  item: NetdiskFileItem,
  _course?: NetdiskCourseItem,
  _category?: NetdiskCategoryItem
): void {
  if (item.onDownloadSingle) {
    item.onDownloadSingle()
    return
  }
  if (item.onDownload) {
    item.onDownload()
    return
  }
  if (!item.selected) {
    item.onToggle()
  }
}

/** The backend already supports one lecture; keep the request scoped to that lecture. */
export async function handleDownloadSinglePpt(courseId: number, lectureNum: number): Promise<void> {
  const st = useAppStore.getState()
  const course = st.canvasCourses.find(c => c.courseId === courseId)
  const lecture = st.canvasLectures[courseId]?.find(l => l.lectureNum === lectureNum)
  if (!course || !lecture?.teacher) return
  const taskId = canvasPptItemTaskId(courseId, lectureNum)
  if (['pending', 'downloading', 'uploading'].includes(st.progress[taskId]?.state ?? '')) return
  const needsLocal = st.downloadMode === 'local' || st.downloadMode === 'both'
  const needsCloud = st.downloadMode !== 'local'
  const workerEnabled = Boolean(st.privateWorkerConfig?.enabled && st.privateWorkerConfig.endpointUrl?.trim())
  const pptStorageMode = workerEnabled && st.privateWorkerConfig?.storageMode === 'server_local'
    ? 'server_local'
    : st.downloadMode === 'cloud'
      ? 'cloudpan'
      : undefined
  const courseName = buildCanvasCourseName(course)
  if (!st.downloading) st.resetBatchTaskIds()
  st.addBatchTaskIds([taskId])
  st.setDownloading(true, 'canvas')
  st.applyProgress({
    taskId,
    state: 'pending',
    received: 0,
    total: 0,
    courseName,
    fileName: `第${lectureNum}讲 PPT课件`,
    storageMode: pptStorageMode,
    transferKind: pptStorageMode === 'server_local' ? 'worker-relay' : st.downloadMode === 'cloud' ? 'cloud-stream' : 'course-download',
    message: '准备提取单讲课件…'
  })
  try {
    const localDestRoot = needsLocal ? await resolveLocalDestination(st.downloadMode, st.localDestRoot) : ''
    if (needsCloud && !st.cloudUserToken && pptStorageMode !== 'server_local') throw new Error('请先登录交大云盘')
    if (isLegacyCanvasVideo(lecture.teacher)) throw new Error('当前仅支持新版录播提取 PPT 课件')
    const r = await window.api.ppt.download({
      ltiToken: st.canvasLtiTokens[courseId]?.token,
      taskId, ivsVideoId: lecture.teacher.videoId, courseName, lectureName: `第${lectureNum}讲 ${lecture.date}`,
      destRoot: localDestRoot, cloudUserToken: needsCloud ? st.cloudUserToken ?? undefined : undefined,
      conflictStrategy: st.fileConflictStrategy, term: course.term, saveImages: st.pptSaveImages, cloudDestRoot: st.cloudDestRoot,
      privateWorker: st.privateWorkerConfig,
      namingTemplate: st.namingTemplate,
      videoSession: { beginTime: lecture.teacher.beginTime, teacher: lecture.teacher.teacher, classroom: lecture.teacher.classroom }
    })
    if (!r.ok) throw new Error(r.error || '单讲课件下载失败')
    st.applyProgress({
      taskId,
      state: r.skipped ? 'skipped' : 'done',
      received: 1,
      total: 1,
      filePath: (needsLocal || pptStorageMode === 'server_local') ? r.path : undefined,
      cloudPath: r.cloudPath,
      storageMode: pptStorageMode,
      message: r.skipped ? '已存在，跳过' : '单讲课件已完成'
    })
  } catch (error) {
    st.applyProgress({ taskId, state: 'error', received: 0, total: 0, storageMode: pptStorageMode, message: error instanceof Error ? error.message : '单讲课件下载失败' })
  } finally {
    releaseCanvasDownloadingIfIdle(taskId)
  }
}

/** 等待一门课的所有任务完成（done/skipped/error/cancelled），支持外部取消与 store 终态监听防死锁 */
export function waitForCourseCompletion(
  taskIds: string[],
  opts?: { shouldAbort?: () => boolean; timeoutMs?: number }
): Promise<void> {
  return new Promise(resolve => {
    if (taskIds.length === 0 || opts?.shouldAbort?.()) { resolve(); return }
    const remaining = new Set(taskIds)
    let done = false

    const pruneFromStore = (): void => {
      const curProgress = useAppStore.getState().progress
      for (const id of [...remaining]) {
        if (isFinalState(curProgress[id]?.state)) {
          remaining.delete(id)
        }
      }
    }

    pruneFromStore()
    if (remaining.size === 0) { resolve(); return }

    let abortTimer: ReturnType<typeof setInterval> | undefined
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
    const cleanups: Array<(() => void) | undefined> = []

    const finish = (): void => {
      if (done) return
      done = true
      for (const fn of cleanups) fn?.()
      if (abortTimer) clearInterval(abortTimer)
      if (timeoutTimer) clearTimeout(timeoutTimer)
      resolve()
    }

    cleanups.push(window.api?.download?.onProgress?.(p => {
      if (done) return
      if (opts?.shouldAbort?.()) { finish(); return }
      if (!remaining.has(p.taskId)) return
      if (isFinalState(p.state)) {
        remaining.delete(p.taskId)
        if (remaining.size === 0) finish()
      }
    }))

    cleanups.push(useAppStore.subscribe(() => {
      if (done) return
      if (opts?.shouldAbort?.()) { finish(); return }
      pruneFromStore()
      if (remaining.size === 0) finish()
    }))

    if (opts?.shouldAbort) {
      abortTimer = setInterval(() => {
        if (opts.shouldAbort?.()) finish()
      }, 250)
    }

    if (typeof opts?.timeoutMs === 'number' && opts.timeoutMs > 0) {
      timeoutTimer = setTimeout(finish, opts.timeoutMs)
    }
  })
}

/** 处理单门课程的全部已选资源并提交下载 */
export async function processCourse(
  courseId: number,
  selected: Set<string>,
  cancelRequestedRef: { current: boolean },
  opts?: { explicitEntriesOnly?: boolean; coursePerspectiveOverrides?: Record<number, VideoPerspective> }
): Promise<{ started: boolean; taskIds: string[]; localOnlyTaskIds: string[]; waitTaskIds: string[] }> {
  const empty = { started: false, taskIds: [] as string[], localOnlyTaskIds: [] as string[], waitTaskIds: [] as string[] }
  const snap = useAppStore.getState()
  const st = { ...snap, localDestRoot: await resolveLocalDestination(snap.downloadMode, snap.localDestRoot) }
  const needsLocal = st.downloadMode === 'local' || st.downloadMode === 'both'
  const c = snap.canvasCourses.find(cc => cc.courseId === courseId)
  if (!c) return empty
  const courseOverride = opts?.coursePerspectiveOverrides?.[courseId]
  const effectiveVideoPrefs = resolveEffectiveCourseVideoPrefs(
    snap.videoQualityOption,
    snap.videoPerspectivePreference,
    courseOverride
  )
  const courseName = buildCanvasCourseName(c)
  const catSel = opts?.explicitEntriesOnly ? undefined : snap.canvasCourseCategorySelections[courseId]
  const courseSpecs: CanvasDownloadTaskSpec[] = []
  // Page iframe 模块视频（HLS，本地Only，不走 download:start 队列）
  const iframeTasks: Array<{ taskId: string; iframeUrl: string; baseName: string }> = []
  // PPT 课件聚合任务 id（batch 已 await 完成，计入返回用于完成统计；无云端镜像 → localOnly）
  let pptAggregateTaskId: string | undefined
  // 作业归档聚合任务 id（batch 已 await 完成，无云端镜像 → localOnly）
  let assignmentAggregateTaskId: string | undefined
  // AI 逐字稿/字幕聚合任务 id（异步在 download.start 后执行，无云端镜像 → localOnly）
  let transcriptAggregateTaskId: string | undefined
  let pendingTranscriptBatch: {
    taskId: string
    payload: Parameters<typeof window.api.canvas.downloadTranscriptBatch>[0]
    totalCount: number
  } | undefined
  // 跨步骤复用的最新扫描缓存引用，避免重复调用 IPC 扫描同一课程
  let courseCd = snap.canvasCourseData[courseId]
  let courseLectures = snap.canvasLectures[courseId]
  let courseLti = snap.canvasLtiTokens[courseId]

  // 课件文件
  const filesWanted = catSel?.files
  if (filesWanted || [...selected].some(id => id.startsWith(`canvas_file_${courseId}_`))) {
    let cd = courseCd ?? useAppStore.getState().canvasCourseData[courseId]
    if (!cd) {
      try {
        snap.applyProgress({ taskId: `canvas_course_scan_${courseId}`, state: 'pending', received: 0, total: 0, message: `正在扫描 ${c.name}…` })
        const r = await window.api.canvas.scanCourse(courseId)
        if (r.ok && r.files) {
          cd = buildCourseData(r)
          snap.setCanvasCourseData(courseId, cd)
          courseCd = cd
        }
      } catch { /* skip */ }
      snap.applyProgress({ taskId: `canvas_course_scan_${courseId}`, state: 'done', received: 0, total: 0 })
    }
    if (cancelRequestedRef.current) return empty
    if (cd) {
      // 合并常规文件 + 模块补漏 + 大纲补漏，统一走 canvas-files 下载路径
      const allFiles = [...cd.files, ...cd.moduleFiles, ...cd.syllabusFiles]
      const selFiles = catSel?.files ? allFiles : allFiles.filter(f => selected.has(fileTaskId(courseId, f.fileId)))
      if (selFiles.length > 0) {
        const r = await window.api.canvas.buildDownloadSpecs(courseName, courseId, selFiles, cd.folderMap, needsLocal ? st.localDestRoot : '', c.term || '')
        for (const spec of r.specs ?? []) {
          if (spec.rawFileId != null) {
            const origFile = selFiles.find(f => f.fileId === spec.rawFileId)
            if (origFile) spec.taskId = fileTaskId(courseId, origFile.fileId)
          }
        }
        courseSpecs.push(...(r.specs ?? []))
      }
    }
  }

  // 课堂视频
  const videoWanted = catSel?.teacher || catSel?.ppt
  if (videoWanted || [...selected].some(id => id.startsWith(`canvas_lecture_${courseId}_`))) {
    const freshSnap = useAppStore.getState()
    let lectures = courseLectures ?? freshSnap.canvasLectures[courseId]
    let lti = courseLti ?? freshSnap.canvasLtiTokens[courseId]

    if (!lectures || (!lti && lectures.some(l => l.teacher && !isLegacyCanvasVideo(l.teacher)))) {
      try {
        snap.applyProgress({ taskId: `canvas_video_scan_${courseId}`, state: 'pending', received: 0, total: 0, message: `正在扫描 ${c.name} 课堂视频…` })
        const r = await window.api.canvas.classVideoScan(courseId)
        if (r.ok) {
          if (!lectures) {
            lectures = r.lectures ?? []
            snap.setCanvasLectures(courseId, lectures)
            snap.setCanvasTeachers(courseId, r.teachers ?? [])
            const allTeachers = (r.teachers ?? []).filter(t => t.selected).map(t => t.teacher)
            if (allTeachers.length > 0) snap.setCanvasSelectedTeachers(courseId, allTeachers)
          }
          if (!lti && r.token && r.canvasCourseId) {
            lti = { token: r.token, canvasCourseId: r.canvasCourseId }
            snap.setCanvasLtiToken(courseId, lti)
          }
          courseLectures = lectures
          courseLti = lti
        }
      } catch { /* skip */ }
      snap.applyProgress({ taskId: `canvas_video_scan_${courseId}`, state: 'done', received: 0, total: 0 })
    }

    if (cancelRequestedRef.current) return empty
    if (lectures?.length) {
      const { isAudioOnly, perspective: pref, qualityOption } = effectiveVideoPrefs
      // 按角色携带意图：严格按课程覆盖偏好或全局设置/实际勾选
      const lectureItems: CanvasLectureDownloadItem[] = []
      for (const l of lectures) {
        if (!l.teacher) continue
        const teacherWanted = isAudioOnly
          ? (catSel?.teacher || catSel?.ppt || selected.has(lectureStreamTaskId(courseId, l.lectureNum, 'teacher')) || selected.has(lectureStreamTaskId(courseId, l.lectureNum, 'ppt')))
          : ((pref === 'teacher' || pref === 'all') && (catSel?.teacher || selected.has(lectureStreamTaskId(courseId, l.lectureNum, 'teacher'))))
        const pptWanted = isAudioOnly ? false : ((pref === 'ppt' || pref === 'all') && (catSel?.ppt || selected.has(lectureStreamTaskId(courseId, l.lectureNum, 'ppt'))))
        if (!teacherWanted && !pptWanted) continue
        lectureItems.push({
          lectureNum: l.lectureNum,
          teacher: teacherWanted ? l.teacher : undefined,
          ppt: pptWanted ? l.teacher : undefined
        })
      }
      if (lectureItems.length > 0) {
        const r = await window.api.canvas.downloadLectures(
          courseName,
          courseId,
          lectureItems,
          lti?.token || '',
          needsLocal ? st.localDestRoot : '',
          st.fileConflictStrategy,
          c.term || '',
          qualityOption,
          st.namingTemplate
        )
        if (r.ok && r.specs) courseSpecs.push(...r.specs)

        // AI 语音逐字稿与字幕导出 (.srt / .md)：延后至 download.start 之后异步执行，不阻塞视频下载启动
        const exportSrt = snap.canvasExportSrt
        const exportMarkdown = snap.canvasExportMarkdown
        if ((exportSrt || exportMarkdown) && needsLocal) {
          const transcriptTaskId = canvasTranscriptBatchTaskId(courseId)
          transcriptAggregateTaskId = transcriptTaskId
          pendingTranscriptBatch = {
            taskId: transcriptTaskId,
            totalCount: lectureItems.length,
            payload: {
              taskId: transcriptTaskId,
              courseName,
              term: c.term,
              destRoot: st.localDestRoot,
              namingTemplate: st.namingTemplate,
              exportSrt,
              exportMarkdown,
              includeOfficialSummary: snap.aiAppendSummaryToNotes,
              lectures: lectureItems.map(l => {
                const s = l.teacher ?? l.ppt
                return {
                  lectureName: `第${l.lectureNum}讲 ${s?.videoName || ''}`.trim(),
                  videoBaseName: `${s?.beginTime.split(' ')[0] || ''}-${s?.teacher || ''}-${s?.classroom || ''}-第${l.lectureNum}讲`,
                  courseId: s?.courId || courseId,
                  videoSession: s ? {
                    beginTime: s.beginTime,
                    teacher: s.teacher,
                    classroom: s.classroom
                  } : undefined
                }
              })
            }
          }
        }
      }
    }
  }

  // PPT 课件 PDF（需要课堂视频的 LTI token + 讲次列表）
  const pptPdfWanted = catSel?.pptPdf || [...selected].some(id => id.startsWith(`canvas_ppt_item_${courseId}_`))
  if (pptPdfWanted) {
    const freshSnap = useAppStore.getState()
    let pdfLectures = courseLectures ?? freshSnap.canvasLectures[courseId]
    let pdfLti = courseLti ?? freshSnap.canvasLtiTokens[courseId]

    // 若课堂视频未扫描，自动触发扫描获取 LTI token
    if (!pdfLectures || !pdfLti) {
      try {
        snap.applyProgress({ taskId: `canvas_ppt_scan_${courseId}`, state: 'pending', received: 0, total: 0, message: `正在扫描 ${c.name} 课堂视频（PPT）…` })
        const r = await window.api.canvas.classVideoScan(courseId)
        if (r.ok) {
          if (!pdfLectures) {
            pdfLectures = r.lectures ?? []
            snap.setCanvasLectures(courseId, pdfLectures)
            snap.setCanvasTeachers(courseId, r.teachers ?? [])
            const allTeachers = (r.teachers ?? []).filter(t => t.selected).map(t => t.teacher)
            if (allTeachers.length > 0) snap.setCanvasSelectedTeachers(courseId, allTeachers)
          }
          if (!pdfLti && r.token && r.canvasCourseId) {
            pdfLti = { token: r.token, canvasCourseId: r.canvasCourseId }
            snap.setCanvasLtiToken(courseId, pdfLti)
          }
          courseLectures = pdfLectures
          courseLti = pdfLti
        }
      } catch { /* skip */ }
      snap.applyProgress({ taskId: `canvas_ppt_scan_${courseId}`, state: 'done', received: 0, total: 0 })
    }

    if (cancelRequestedRef.current) return empty
    if (pdfLectures?.length && pdfLti) {
      const validLectures = pdfLectures.filter(l => l.teacher && !isLegacyCanvasVideo(l.teacher) && (catSel?.pptPdf || selected.has(canvasPptItemTaskId(courseId, l.lectureNum))))
      if (validLectures.length > 0) {
        const pptTaskId = canvasPptPdfBatchTaskId(courseId)
        const pptDestRoot = needsLocal ? st.localDestRoot : ''
        const needsCloudPpt = st.downloadMode === 'cloud' || st.downloadMode === 'both'
        const cloudToken = needsCloudPpt ? freshSnap.cloudUserToken ?? undefined : undefined
        const workerEnabled = Boolean(st.privateWorkerConfig?.enabled && st.privateWorkerConfig.endpointUrl?.trim())
        const pptStorageMode = workerEnabled && st.privateWorkerConfig?.storageMode === 'server_local'
          ? 'server_local'
          : st.downloadMode === 'cloud'
            ? 'cloudpan'
            : undefined

        snap.addBatchTaskIds([pptTaskId])
        snap.applyProgress({
          taskId: pptTaskId,
          state: 'pending',
          received: 0,
          total: validLectures.length,
          fileName: `${courseName} · 课堂讲义 (PPT/PDF)`,
          courseName,
          storageMode: pptStorageMode,
          transferKind: pptStorageMode === 'server_local' ? 'worker-relay' : st.downloadMode === 'cloud' ? 'cloud-stream' : 'course-download',
          message: `正在获取PPT课件 (${validLectures.length} 讲)…`
        })
        try {
          if (needsCloudPpt && !cloudToken && pptStorageMode !== 'server_local') {
            throw new Error('请先连接交大云盘')
          }
          const r = await window.api.ppt.downloadBatch({
            ltiToken: pdfLti.token,
            taskId: pptTaskId,
            lectures: validLectures.map(l => ({
              ivsVideoId: l.teacher!.videoId,
              lectureName: `第${l.lectureNum}讲 ${l.date}`,
              videoSession: {
                beginTime: l.teacher!.beginTime,
                teacher: l.teacher!.teacher,
                classroom: l.teacher!.classroom
              }
            })),
            courseName,
            destRoot: pptDestRoot,
            cloudUserToken: cloudToken,
            conflictStrategy: st.fileConflictStrategy,
            term: c.term,
            saveImages: freshSnap.pptSaveImages,
            cloudDestRoot: st.cloudDestRoot,
            privateWorker: st.privateWorkerConfig,
            namingTemplate: st.namingTemplate
          })
          const successCount = r.results?.filter(x => x.ok && !x.skipped).length ?? 0
          const skippedCount = r.results?.filter(x => x.skipped).length ?? 0
          const failCount = (r.results?.length ?? 0) - successCount - skippedCount
          const parts: string[] = []
          if (successCount > 0) parts.push(`${successCount}成功`)
          if (skippedCount > 0) parts.push(`${skippedCount}跳过`)
          if (failCount > 0) parts.push(`${failCount}失败`)
          const firstLocalPath = (needsLocal || pptStorageMode === 'server_local') ? r.results?.find(x => x.path)?.path : undefined
          const firstCloudPath = r.results?.find(x => x.cloudPath)?.cloudPath
          snap.applyProgress({
            taskId: pptTaskId,
            state: !r.ok || failCount > 0 ? 'error' : 'done',
            received: successCount,
            total: validLectures.length,
            fileName: `${courseName} · 课堂讲义 (PPT/PDF)`,
            courseName,
            filePath: firstLocalPath,
            cloudPath: firstCloudPath,
            storageMode: pptStorageMode,
            message: !r.ok ? (r.error || 'PPT下载失败') : `PPT: ${parts.join('，') || '无操作'}`
          })
          pptAggregateTaskId = pptTaskId
        } catch (err) {
          snap.applyProgress({
            taskId: pptTaskId,
            state: 'error',
            received: 0,
            total: validLectures.length,
            fileName: `${courseName} · 课堂讲义 (PPT/PDF)`,
            courseName,
            storageMode: pptStorageMode,
            message: err instanceof Error ? err.message : 'PPT下载失败'
          })
          pptAggregateTaskId = pptTaskId
        }
      }
    }
  }

  // 课程作业与提交归档 (Assignments & Submissions)
  const assignmentsWanted = catSel?.assignments
  if (assignmentsWanted || [...selected].some(id => id.startsWith(`canvas_assignment_${courseId}_`))) {
    const freshSnap = useAppStore.getState()
    let cd = courseCd ?? freshSnap.canvasCourseData[courseId]
    if (!cd) {
      try {
        snap.applyProgress({ taskId: `canvas_course_scan_${courseId}`, state: 'pending', received: 0, total: 0, message: `正在扫描 ${c.name} 作业与课件…` })
        const r = await window.api.canvas.scanCourse(courseId)
        if (r.ok && r.files) {
          cd = buildCourseData(r)
          snap.setCanvasCourseData(courseId, cd)
          courseCd = cd
        }
      } catch { /* skip */ }
      snap.applyProgress({ taskId: `canvas_course_scan_${courseId}`, state: 'done', received: 0, total: 0 })
    }
    if (cancelRequestedRef.current) return empty
    if (cd?.assignments?.length) {
      const selAssignments = assignmentsWanted
        ? cd.assignments
        : cd.assignments.filter(a => selected.has(assignmentTaskId(courseId, a.id)))
      if (selAssignments.length > 0) {
        const assignTaskId = canvasAssignBatchTaskId(courseId)
        const assignStorageMode = st.downloadMode === 'cloud' ? 'cloudpan' : undefined
        snap.addBatchTaskIds([assignTaskId])
        snap.applyProgress({
          taskId: assignTaskId,
          state: 'pending',
          received: 0,
          total: selAssignments.length,
          fileName: `${courseName} · 课程作业归档`,
          courseName,
          storageMode: assignStorageMode,
          transferKind: st.downloadMode === 'cloud' ? 'cloud-stream' : 'course-download',
          message: `正在归档作业 (${selAssignments.length} 项)…`
        })
        const assignmentOptions = freshSnap.canvasAssignmentOptions
        try {
          const r = await window.api.canvas.downloadAssignments({
            taskId: assignTaskId,
            courseId,
            courseName,
            assignments: selAssignments,
            destRoot: needsLocal ? st.localDestRoot : '',
            term: c.term,
            conflictStrategy: st.fileConflictStrategy,
            options: assignmentOptions,
            cloudUserToken: (st.downloadMode === 'cloud' || st.downloadMode === 'both') ? freshSnap.cloudUserToken ?? undefined : undefined,
            cloudDestRoot: st.cloudDestRoot,
            namingTemplate: st.namingTemplate
          })
          const successCount = r.results?.filter(x => x.ok).length ?? 0
          const failCount = (r.results?.length ?? 0) - successCount
          snap.applyProgress({
            taskId: assignTaskId,
            state: !r.ok || failCount > 0 ? 'error' : 'done',
            received: successCount,
            total: selAssignments.length,
            fileName: `${courseName} · 课程作业归档`,
            courseName,
            filePath: needsLocal ? r.results?.find(x => x.path)?.path : undefined,
            cloudPath: r.results?.find(x => x.cloudPath)?.cloudPath,
            storageMode: assignStorageMode,
            message: !r.ok
              ? (r.error || '作业归档失败')
              : `作业: ${successCount}成功${failCount > 0 ? `，${failCount}失败` : ''}`
          })
          assignmentAggregateTaskId = assignTaskId
        } catch (err) {
          snap.applyProgress({
            taskId: assignTaskId,
            state: 'error',
            received: 0,
            total: selAssignments.length,
            fileName: `${courseName} · 课程作业归档`,
            courseName,
            message: err instanceof Error ? err.message : '作业归档失败'
          })
          assignmentAggregateTaskId = assignTaskId
        }
      }
    }
  }

  // 模块视频
  const moduleVideoWanted = catSel?.moduleVideo
  const hasMvSelection = [...selected].some(id =>
    id.startsWith(`canvas_mvid_${courseId}_`) ||
    id.startsWith(`canvas_exttool_${courseId}_`) ||
    id.startsWith(`canvas_exturl_${courseId}_`)
  )
  if (moduleVideoWanted || hasMvSelection) {
    const freshSnap = useAppStore.getState()
    let mv = freshSnap.canvasModuleVideos[courseId]
    if (!mv) {
      try {
        snap.applyProgress({ taskId: `canvas_mvid_scan_${courseId}`, state: 'pending', received: 0, total: 0, message: `正在扫描 ${c.name} 单元视频…` })
        const r = await window.api.canvas.moduleVideoScan(courseId)
        if (r.ok) {
          mv = { iframes: r.tasks ?? [], extTools: r.extTools ?? [], extUrls: r.extUrls ?? [] }
          snap.setCanvasModuleVideos(courseId, mv)
        }
      } catch { /* skip */ }
      snap.applyProgress({ taskId: `canvas_mvid_scan_${courseId}`, state: 'done', received: 0, total: 0 })
    }
    if (cancelRequestedRef.current) return empty

    if (mv) {
      for (const t of mv.iframes) {
        const tid = iframeVideoTaskId(courseId, t.pageTitle)
        if (moduleVideoWanted || selected.has(tid)) {
          iframeTasks.push({ taskId: tid, iframeUrl: t.iframeUrl, baseName: moduleVideoBaseName(courseName, t.pageTitle) })
        }
      }
      const selExtTools = mv.extTools.filter(t => moduleVideoWanted || selected.has(extToolVideoTaskId(courseId, t.fileId)))
      const selExtUrls = mv.extUrls.filter(t => moduleVideoWanted || selected.has(extUrlVideoTaskId(courseId, t.uuid)))
      if (selExtTools.length > 0 || selExtUrls.length > 0) {
        try {
          const { qualityOption, isAudioOnly } = effectiveVideoPrefs
          const moduleVideoDownload = window.api.canvas.moduleVideoDownload as (
            courseName: string,
            courseId: number,
            extTools: Array<{ moduleItemId: number; fileId: string; title: string }>,
            extUrls: Array<{ uuid: string; title: string }>,
            destRoot: string,
            conflictStrategy?: typeof st.fileConflictStrategy,
            term?: string,
            namingTemplate?: string,
            qualityOption?: number | string
          ) => ReturnType<typeof window.api.canvas.moduleVideoDownload>
          const r = await moduleVideoDownload(
            courseName,
            courseId,
            selExtTools,
            selExtUrls,
            needsLocal ? st.localDestRoot : '',
            st.fileConflictStrategy,
            c.term || '',
            st.namingTemplate,
            qualityOption
          )
          if (r.ok && r.specs) {
            if (isAudioOnly) {
              for (const s of r.specs) {
                if (!s.fileName.toLowerCase().endsWith('.m4a')) {
                  s.fileName = /\.(mp4|flv|webm|mkv|avi|mov|wmv|m4v|ts)$/i.test(s.fileName)
                    ? s.fileName.replace(/\.(mp4|flv|webm|mkv|avi|mov|wmv|m4v|ts)$/i, '.m4a')
                    : `${s.fileName}.m4a`
                }
                s.extractAudio = true
              }
            }
            courseSpecs.push(...r.specs)
          }
        } catch { /* skip */ }
      }
    }
  }

  if (courseSpecs.length === 0 && iframeTasks.length === 0 && !pptAggregateTaskId && !assignmentAggregateTaskId && !transcriptAggregateTaskId) return empty
  if (cancelRequestedRef.current) return empty

  const curProgress = useAppStore.getState().progress
  if (courseSpecs.length > 0) snap.addBatchTaskIds(courseSpecs.map(s => s.taskId))
  for (const spec of courseSpecs) {
    if (!curProgress[spec.taskId]) {
      snap.applyProgress({ taskId: spec.taskId, state: 'pending', received: 0, total: 0 })
    }
  }

  if (iframeTasks.length > 0) snap.addBatchTaskIds(iframeTasks.map(m => m.taskId))
  for (const mvt of iframeTasks) {
    if (!curProgress[mvt.taskId]) {
      snap.applyProgress({ taskId: mvt.taskId, state: 'pending', received: 0, total: 0, message: '排队中' })
    }
  }

  if (pendingTranscriptBatch) {
    snap.addBatchTaskIds([pendingTranscriptBatch.taskId])
    snap.applyProgress({
      taskId: pendingTranscriptBatch.taskId,
      state: 'pending',
      received: 0,
      total: pendingTranscriptBatch.totalCount,
      message: `正在导出 AI 字幕与逐字稿 (${pendingTranscriptBatch.totalCount} 讲)…`
    })
  }

  const submittedWithBothMode = st.downloadMode === 'both'
  if (submittedWithBothMode && courseSpecs.length > 0) {
    const pairs: Record<string, string> = {}
    for (const spec of courseSpecs) pairs[spec.taskId] = spec.taskId + '_cloud'
    snap.setCloudLinkedIds(prev => ({ ...prev, ...pairs }))
  }

  let result: { ok: boolean; error?: string }
  try {
    const downloadOpts = {
      mode: st.downloadMode,
      conflictStrategy: st.fileConflictStrategy,
      localDestRoot: st.downloadMode !== 'cloud' ? st.localDestRoot : undefined,
      namingTemplate: st.namingTemplate,
      cloudDestRoot: st.cloudDestRoot,
      privateWorker: st.privateWorkerConfig
    }
    result = courseSpecs.length > 0
      ? await window.api.download.start(st.localDestRoot, courseSpecs, downloadOpts)
      : { ok: true }
  } catch (err) {
    result = { ok: false, error: err instanceof Error ? err.message : 'IPC 通信失败' }
  }

  if (!result.ok) {
    snap.setCloudLinkedIds(prev => {
      const next = { ...prev }
      for (const spec of courseSpecs) delete next[spec.taskId]
      return next
    })
    for (const spec of courseSpecs) {
      snap.applyProgress({ taskId: spec.taskId, state: 'error', received: 0, total: 0, message: result.error || '启动失败' })
    }
    for (const mvt of iframeTasks) {
      snap.applyProgress({ taskId: mvt.taskId, state: 'cancelled', received: 0, total: 0, message: '本课程下载未启动' })
    }
    if (pendingTranscriptBatch) {
      snap.applyProgress({ taskId: pendingTranscriptBatch.taskId, state: 'cancelled', received: 0, total: pendingTranscriptBatch.totalCount, message: '本课程下载未启动' })
    }
    return empty
  }

  // 下载已启动后异步导出 AI 逐字稿，避免串行请求阻塞视频与课件下载
  if (pendingTranscriptBatch && !cancelRequestedRef.current) {
    const { taskId: transcriptTaskId, payload, totalCount } = pendingTranscriptBatch
    void window.api.canvas.downloadTranscriptBatch(payload).then(trRes => {
      const successCount = trRes.results?.filter(x => x.ok).length ?? 0
      const failCount = totalCount - successCount
      const hasPartialOrTotalFail = !trRes.ok || failCount > 0
      useAppStore.getState().applyProgress({
        taskId: transcriptTaskId,
        state: hasPartialOrTotalFail ? 'error' : 'done',
        received: successCount,
        total: totalCount,
        message: !trRes.ok
          ? (trRes.error || '字幕导出失败')
          : failCount > 0
            ? `AI 字幕：成功 ${successCount} 讲，失败 ${failCount} 讲`
            : `AI 字幕：全部 ${totalCount} 讲导出完成`
      })
    }).catch(() => {
      useAppStore.getState().applyProgress({
        taskId: transcriptTaskId,
        state: 'error',
        received: 0,
        total: totalCount,
        message: '字幕导出异常'
      })
    })
  } else if (pendingTranscriptBatch) {
    snap.applyProgress({ taskId: pendingTranscriptBatch.taskId, state: 'cancelled', received: 0, total: pendingTranscriptBatch.totalCount, message: '已取消' })
  }

  const localTaskIds = courseSpecs.filter(s => !s.taskId.endsWith('_cloud')).map(s => s.taskId)
  const localDestForIframe = st.downloadMode !== 'cloud' ? st.localDestRoot : ''

  for (const mvt of iframeTasks) {
    if (cancelRequestedRef.current) {
      snap.applyProgress({ taskId: mvt.taskId, state: 'cancelled', received: 0, total: 0, message: '已取消' })
      continue
    }
    const needsCloud = st.downloadMode === 'cloud' || st.downloadMode === 'both'
    const cloudToken = needsCloud ? useAppStore.getState().cloudUserToken ?? undefined : undefined
    try {
      const r = await window.api.canvas.downloadModuleVideoNow(
        courseName, mvt.iframeUrl, mvt.baseName, localDestForIframe, mvt.taskId,
        cloudToken, cloudToken ? st.fileConflictStrategy : undefined,
        resolveEffectiveCourseVideoPrefs(
          useAppStore.getState().videoQualityOption,
          useAppStore.getState().videoPerspectivePreference,
          courseOverride
        ).qualityOption,
        c.term || '',
        st.cloudDestRoot,
        st.namingTemplate
      )
      if (r.ok) {
        const iframeStorageMode = st.downloadMode === 'cloud' ? 'cloudpan' : undefined
        if (r.skipped) {
          snap.applyProgress({ taskId: mvt.taskId, state: 'skipped', received: 0, total: 0, filePath: needsLocal ? r.path : undefined, cloudPath: r.cloudPath, storageMode: iframeStorageMode, message: '已存在，跳过' })
        } else {
          snap.applyProgress({ taskId: mvt.taskId, state: 'done', received: 0, total: 0, filePath: needsLocal ? r.path : undefined, cloudPath: r.cloudPath, storageMode: iframeStorageMode })
        }
      } else {
        snap.applyProgress({ taskId: mvt.taskId, state: 'error', received: 0, total: 0, message: r.error || 'HLS 下载失败' })
      }
    } catch (err) {
      snap.applyProgress({ taskId: mvt.taskId, state: 'error', received: 0, total: 0, message: err instanceof Error ? err.message : 'HLS 下载异常' })
    }
  }

  const iframeLocalOnly = (st.downloadMode === 'cloud') ? [] : iframeTasks.map(m => m.taskId)
  const taskIds = [...localTaskIds, ...iframeTasks.map(m => m.taskId)]
  const localOnlyIds = [...iframeLocalOnly]
  if (pptAggregateTaskId) {
    taskIds.push(pptAggregateTaskId)
    localOnlyIds.push(pptAggregateTaskId)
  }
  if (assignmentAggregateTaskId) {
    taskIds.push(assignmentAggregateTaskId)
    localOnlyIds.push(assignmentAggregateTaskId)
  }
  if (transcriptAggregateTaskId) {
    taskIds.push(transcriptAggregateTaskId)
    localOnlyIds.push(transcriptAggregateTaskId)
  }
  const waitTaskIds = submittedWithBothMode
    ? [...localTaskIds, ...localTaskIds.map(t => t + '_cloud')]
    : [...localTaskIds]
  return { started: true, taskIds, localOnlyTaskIds: localOnlyIds, waitTaskIds }
}

/** 执行多课程批量下载主流程 */
export async function executeCanvasDownload(
  selected: Set<string>,
  cancelRequestedRef: { current: boolean },
  opts?: { explicitEntriesOnly?: boolean; coursePerspectiveOverrides?: Record<number, VideoPerspective> }
): Promise<void> {
  const st = useAppStore.getState()
  if (st.downloading) return
  const hasCatSel = !opts?.explicitEntriesOnly && Object.values(st.canvasCourseCategorySelections).some(s => s && (s.files || s.teacher || s.ppt || s.moduleVideo || s.pptPdf || s.assignments))
  if (selected.size === 0 && !hasCatSel) return

  st.resetBatchTaskIds()
  st.setDownloading(true, 'canvas')
  cancelRequestedRef.current = false

  const coursesToProcess = collectCourseIds(selected)
  if (!opts?.explicitEntriesOnly) {
    for (const id of Object.keys(st.canvasCourseCategorySelections)) {
      const sel = st.canvasCourseCategorySelections[Number(id)]
      if (sel && (sel.files || sel.teacher || sel.ppt || sel.moduleVideo || sel.pptPdf || sel.assignments)) {
        coursesToProcess.add(Number(id))
      }
    }
  }

  try {
    const allLocalTaskIds: string[] = []
    const allLocalOnlyTaskIds: string[] = []
    for (const id of coursesToProcess) {
      if (cancelRequestedRef.current) break
      const { started, taskIds, localOnlyTaskIds, waitTaskIds } = await processCourse(id, selected, cancelRequestedRef, opts)
      if (cancelRequestedRef.current) break
      if (started && taskIds.length > 0) {
        allLocalTaskIds.push(...taskIds)
        allLocalOnlyTaskIds.push(...localOnlyTaskIds)
        useAppStore.getState().setCanvasCourseTaskIds(id, taskIds)

        await waitForCourseCompletion(waitTaskIds, {
          shouldAbort: () => cancelRequestedRef.current
        })
      }
    }

    if (allLocalTaskIds.length > 0) {
      const progress = useAppStore.getState().progress
      const isBoth = useAppStore.getState().downloadMode === 'both'
      const localOnlySet = new Set(allLocalOnlyTaskIds)
      let done = 0
      let failed = 0
      for (const tid of allLocalTaskIds) {
        const localSt = progress[tid]?.state
        if (isBoth && !localOnlySet.has(tid)) {
          const cloudId = tid + '_cloud'
          const cloudSt = progress[cloudId]?.state
          if (localSt === 'error' || cloudSt === 'error') failed++
          else if ((localSt === 'done' || localSt === 'skipped') && (!cloudId || cloudSt === 'done' || cloudSt === 'skipped')) done++
        } else {
          if (localSt === 'done' || localSt === 'skipped') done++
          else if (localSt === 'error') failed++
        }
      }
      if (done > 0 || failed > 0) {
        const body = failed > 0 ? `成功 ${done} 项，失败 ${failed} 项` : `全部 ${done} 项完成`
        window.api.notify('下载完成', body).catch(() => undefined)
      }
    }
  } catch (error) {
    const taskId = 'canvas_batch_error'
    st.addBatchTaskIds([taskId])
    st.applyProgress({ taskId, state: 'error', received: 0, total: 0, message: error instanceof Error ? error.message : '下载启动失败' })
  } finally {
    useAppStore.getState().markBatchPendingCancelled()
    useAppStore.getState().setDownloading(false)
    if (useAppStore.getState().downloadMode !== 'both') {
      useAppStore.getState().setCloudLinkedIds({})
    }
  }
}
