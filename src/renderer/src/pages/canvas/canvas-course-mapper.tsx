import type {
  CanvasAnnouncementItem,
  CanvasCourse,
  CanvasCourseGradeSummary,
  CanvasDiscussionItem,
  CanvasFileItem,
  CanvasLectureGroup,
  CanvasPageItem,
  CanvasQuizItem,
  VideoQualityOption
} from '@shared/types'
import type {
  NetdiskCourseItem,
  NetdiskCategoryItem,
  NetdiskFileItem,
  VideoPerspective
} from '../../components/NetdiskCourseExplorer'
import type { TriState } from '../../components/DownloadUI'
import {
  canvasFileTaskId as fileTaskId,
  canvasAssignmentTaskId as assignmentTaskId,
  canvasLectureTaskId as lectureStreamTaskId,
  canvasExtToolTaskId as extToolVideoTaskId,
  canvasExtUrlTaskId as extUrlVideoTaskId
} from '../../download/taskIds'
import { formatDate } from '@shared/utils'
import { useAppStore } from '../../store/app'
import {
  type CourseData,
  buildPptPdfItems,
  iframeVideoTaskId
} from './canvas-tree-utils'
import {
  FileRowProgress,
  VideoRowProgress,
  PptPdfProgressRow,
  AssignmentProgressRow,
  VideoCategoryExtra
} from './canvas-progress-widgets'
import type { CanvasScanQueue } from '../../services/canvas-scan-queue'
import {
  handleDownloadSinglePpt,
  handleDownloadSingleAssignment,
  resolveEffectiveCourseVideoPrefs
} from './canvas-download-actions'

export interface CanvasCourseAcademicsBundle {
  announcements: CanvasAnnouncementItem[]
  gradeSummary?: CanvasCourseGradeSummary
  discussions: CanvasDiscussionItem[]
  quizzes: CanvasQuizItem[]
  pages: CanvasPageItem[]
  syllabusText?: string
  syllabusHtmlUrl?: string
  loaded: boolean
}

export interface BuildNetdiskCoursesOptions {
  filteredCourses: CanvasCourse[]
  canvasCourseData: Record<number, CourseData>
  canvasLectures: Record<number, CanvasLectureGroup[]>
  canvasModuleVideos: Record<number, {
    iframes: Array<{ moduleName: string; pageTitle: string; iframeUrl: string }>
    extTools: Array<{ moduleItemId: number; fileId: string; title: string }>
    extUrls: Array<{ uuid: string; title: string }>
  } | undefined>
  canvasAcademicsByCourse?: Record<number, CanvasCourseAcademicsBundle | undefined>
  doLoadCourseAcademics?: (courseId: number) => Promise<void>
  canvasCourseCategorySelections: Record<number, any>
  canvasCourseTaskIds?: Record<number, string[] | undefined>
  progressMap?: Record<string, any>
  downloadMode?: string
  cloudLinkedIds?: Record<string, string>
  videoQualityOption: string
  videoPerspectivePreference: VideoPerspective
  coursePerspectiveOverrides?: Record<number, VideoPerspective>
  selected: Set<string>
  scanningCourseIds: Record<number, boolean>
  scanningVideoCourseIds: Record<number, boolean>
  courseStates: (courseId: number) => {
    files: TriState
    teacher: TriState
    ppt: TriState
    moduleVideo: TriState
    assignments: TriState
    pptPdf: TriState
    course: TriState
  }
  courseTaskIds: (courseId: number) => {
    files: string[]
    teacher: string[]
    ppt: string[]
    moduleVideo: string[]
    assignments: string[]
    all: string[]
  }
  toggleSelect: (id: string) => void
  togglePptItem?: (courseId: number, id: string) => void
  toggleSelectMany: (ids: string[], on: boolean) => void
  setCanvasCourseCategorySelection: (courseId: number, patch: any) => void
  toggleCourse: (courseId: number) => void
  toggleCourseCategory: (courseId: number, categoryId: string, on: boolean) => void
  handleVideoPerspective: (courseId: number, p: 'all' | 'teacher' | 'ppt' | 'none' | 'audio') => void
  handleDownloadSingleFile: (courseId: number, file: CanvasFileItem) => void
  handleDownloadSingleVideo: (courseId: number, lectureNum: number, stream: 'teacher' | 'ppt') => void
  onDownload: () => void
  doScanFiles: (courseId: number) => Promise<void>
  doClassVideoScan: (courseId: number) => Promise<void>
  scanQueue: CanvasScanQueue | null
  scannedFilesCourseIds: Set<number>
  scannedVideoCourseIds: Set<number>
  onNotify?: (message: string, type?: 'error' | 'info' | 'success') => void
}

export function buildNetdiskCourses(opts: BuildNetdiskCoursesOptions): NetdiskCourseItem[] {
  const {
    filteredCourses,
    canvasCourseData,
    canvasLectures,
    canvasModuleVideos,
    canvasAcademicsByCourse,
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
    toggleSelectMany,
    setCanvasCourseCategorySelection,
    toggleCourse,
    toggleCourseCategory,
    handleVideoPerspective,
    handleDownloadSingleFile,
    handleDownloadSingleVideo,
    onDownload,
    doScanFiles,
    doClassVideoScan,
    scanQueue,
    scannedFilesCourseIds,
    scannedVideoCourseIds,
    onNotify
  } = opts

  return filteredCourses.map(c => {
    const cd = canvasCourseData[c.courseId]
    const lec = canvasLectures[c.courseId]
    const mv = canvasModuleVideos[c.courseId]
    const catSel = canvasCourseCategorySelections[c.courseId]
    const cStates = courseStates(c.courseId)
    const tIds = courseTaskIds(c.courseId)

    // 课件项
    const fileItems: NetdiskFileItem[] = []
    let totalFilesBytes = 0
    if (cd) {
      const allFiles = [...cd.files, ...cd.moduleFiles, ...cd.syllabusFiles]
      for (const f of allFiles) {
        const tid = fileTaskId(c.courseId, f.fileId)
        totalFilesBytes += f.size || 0
        const lowerName = f.displayName.trim().toLowerCase()
        const isSummarizableDoc =
          Boolean(f.url) &&
          (lowerName.endsWith('.pdf') ||
            lowerName.endsWith('.txt') ||
            lowerName.endsWith('.md') ||
            lowerName.endsWith('.markdown'))
        fileItems.push({
          id: tid,
          name: f.displayName,
          size: f.size,
          type: f.displayName.includes('.') ? f.displayName.split('.').pop()?.toUpperCase() : 'FILE',
          selected: selected.has(tid),
          onToggle: () => toggleSelect(tid),
          onDownloadSingle: () => void handleDownloadSingleFile(c.courseId, f),
          renderExtra: <FileRowProgress tid={tid} />,
          lecturePreview: isSummarizableDoc
            ? {
                platform: 'canvas',
                previewKind: 'document',
                courseName: c.name,
                term: c.term,
                categoryName: '课程文件',
                taskId: tid,
                canvasCourseId: c.courseId,
                documentFile: {
                  fileId: f.fileId,
                  url: f.url,
                  fileName: f.displayName
                },
                summaryDedupeKey: `canvas_doc_${c.courseId}_${f.fileId}`,
                candidateFileNames: [f.displayName]
              }
            : undefined
        })
      }
    }

    // 视频/音频项（优先使用该课程的独立视角覆盖，否则回退到全局设置）
    const courseOverride = coursePerspectiveOverrides?.[c.courseId]
    const {
      perspective: effectivePerspective,
      isAudioOnly,
      wantTeacher,
      wantPpt
    } = resolveEffectiveCourseVideoPrefs(
      videoQualityOption as VideoQualityOption,
      videoPerspectivePreference,
      courseOverride
    )
    const videoItems: NetdiskFileItem[] = []
    if (lec) {
      for (const l of lec) {
        if (l.teacher) {
          const buildPreview = (fileName: string, isAudioItem: boolean) => ({
            platform: 'canvas' as const,
            previewKind: 'media' as const,
            courseName: c.name,
            term: c.term,
            categoryName: isAudioItem ? '课堂原声音频' : '课堂视频',
            taskId: lectureStreamTaskId(c.courseId, l.lectureNum, isAudioItem ? 'teacher' : 'teacher'),
            isAudio: isAudioItem,
            canvasCourseId: c.courseId,
            videoCourseId: l.teacher?.courId || c.courseId,
            ivsVideoId: l.teacher?.videoId,
            summaryDedupeKey: `canvas_lec_${c.courseId}_${l.lectureNum}`,
            candidateFileNames: [fileName]
          })
          if (isAudioOnly) {
            const tTid = lectureStreamTaskId(c.courseId, l.lectureNum, 'teacher')
            const itemName = `${c.name} - 第${l.lectureNum}讲 原声音频`
            videoItems.push({
              id: tTid,
              name: itemName,
              date: l.date,
              type: 'M4A',
              selected: selected.has(tTid),
              onToggle: () => toggleSelect(tTid),
              onDownloadSingle: () => void handleDownloadSingleVideo(c.courseId, l.lectureNum, 'teacher'),
              renderExtra: <VideoRowProgress tid={tTid} controllable={true} />,
              lecturePreview: buildPreview(`${itemName}.m4a`, true)
            })
          } else {
            if (wantTeacher) {
              const tTid = lectureStreamTaskId(c.courseId, l.lectureNum, 'teacher')
              const itemName = `${c.name} - 第${l.lectureNum}讲 教师视角`
              videoItems.push({
                id: tTid,
                name: itemName,
                date: l.date,
                type: 'MP4',
                selected: selected.has(tTid),
                onToggle: () => toggleSelect(tTid),
                onDownloadSingle: () => void handleDownloadSingleVideo(c.courseId, l.lectureNum, 'teacher'),
                renderExtra: <VideoRowProgress tid={tTid} controllable={true} />,
                lecturePreview: {
                  ...buildPreview(`${itemName} (MP4).mp4`, false),
                  taskId: tTid,
                  candidateFileNames: [`${itemName} (MP4).mp4`, `${itemName}.mp4`]
                }
              })
            }
            if (wantPpt) {
              const pTid = lectureStreamTaskId(c.courseId, l.lectureNum, 'ppt')
              const itemName = `${c.name} - 第${l.lectureNum}讲 PPT投影视角`
              videoItems.push({
                id: pTid,
                name: itemName,
                date: l.date,
                type: 'MP4',
                selected: selected.has(pTid),
                onToggle: () => toggleSelect(pTid),
                onDownloadSingle: () => void handleDownloadSingleVideo(c.courseId, l.lectureNum, 'ppt'),
                renderExtra: <VideoRowProgress tid={pTid} controllable={true} />,
                lecturePreview: {
                  ...buildPreview(`${itemName} (MP4).mp4`, false),
                  taskId: pTid,
                  candidateFileNames: [`${itemName} (MP4).mp4`, `${itemName}.mp4`]
                }
              })
            }
          }
        }
      }
    }

    // PPT 课件 (PDF) 逐讲明细
    const pptPdfItems = buildPptPdfItems(
      c.name,
      c.courseId,
      lec,
      catSel?.pptPdf ? true : selected,
      id => opts.togglePptItem ? opts.togglePptItem(c.courseId, id) : toggleSelect(id)
    )
    for (const item of pptPdfItems) {
      const lectureNum = Number(item.id.split('_').at(-1))
      const matchedLecture = lec?.find(l => l.lectureNum === lectureNum)
      item.onDownloadSingle = () => { void handleDownloadSinglePpt(c.courseId, lectureNum) }
      if (matchedLecture?.teacher) {
        item.lecturePreview = {
          platform: 'canvas',
          previewKind: 'ppt',
          courseName: c.name,
          term: c.term,
          categoryName: 'PPT课件 (PDF/图片)',
          taskId: item.id,
          canvasCourseId: c.courseId,
          videoCourseId: matchedLecture.teacher.courId || c.courseId,
          ivsVideoId: matchedLecture.teacher.videoId,
          summaryDedupeKey: `canvas_lec_${c.courseId}_${lectureNum}`,
          candidateFileNames: [item.name]
        }
      }
    }
    if (mv) {
      for (const t of mv.iframes) {
        const tid = iframeVideoTaskId(c.courseId, t.pageTitle)
        videoItems.push({
          id: tid,
          name: isAudioOnly ? `${t.pageTitle} 音频` : t.pageTitle,
          type: isAudioOnly ? 'M4A' : 'MP4',
          selected: selected.has(tid),
          onToggle: () => toggleSelect(tid),
          renderExtra: <VideoRowProgress tid={tid} controllable={false} />
        })
      }
      for (const t of mv.extTools) {
        const tid = extToolVideoTaskId(c.courseId, t.fileId)
        videoItems.push({
          id: tid,
          name: isAudioOnly ? `${t.title} 音频` : t.title,
          type: isAudioOnly ? 'M4A' : 'MP4',
          selected: selected.has(tid),
          onToggle: () => toggleSelect(tid),
          renderExtra: <VideoRowProgress tid={tid} controllable={true} />
        })
      }
      for (const t of mv.extUrls) {
        const tid = extUrlVideoTaskId(c.courseId, t.uuid)
        videoItems.push({
          id: tid,
          name: isAudioOnly ? `${t.title} 音频` : t.title,
          type: isAudioOnly ? 'M4A' : 'MP4',
          selected: selected.has(tid),
          onToggle: () => toggleSelect(tid),
          renderExtra: <VideoRowProgress tid={tid} controllable={true} />
        })
      }
    }

    // 课程作业与提交项（不在构建期订阅全局 progress，点击时按需读取最新状态）
    const assignmentItems: NetdiskFileItem[] = (cd?.assignments ?? []).map(a => {
      const tid = assignmentTaskId(c.courseId, a.id)
      const isSel = selected.has(tid)
      const ddlStr = a.dueAt ? `DDL: ${formatDate(a.dueAt, { includeTime: true, fallback: '无截止时间' })}` : '无截止时间'
      const scoreStr = a.submissionScore !== undefined ? `得分: ${a.submissionScore}分` : (a.hasSubmission ? '已提交未评分' : '未提交')
      const attCount = a.teacherAttachments.length
      const subCount = a.submissionFiles.length
      const detailParts: string[] = [ddlStr, scoreStr]
      if (attCount > 0) detailParts.push(`${attCount}个附件`)
      if (subCount > 0) detailParts.push(`${subCount}个原件`)

      return {
        id: tid,
        name: a.name,
        type: 'assignment',
        details: detailParts.join(' · '),
        assignmentMeta: {
          hasSubmission: a.hasSubmission,
          submittedAt: a.submittedAt,
          submissionScore: a.submissionScore,
          submissionGrade: a.submissionGrade,
          pointsPossible: a.pointsPossible,
          dueAt: a.dueAt,
          teacherAttachmentCount: attCount,
          submissionFileCount: subCount
        },
        selected: isSel,
        onToggle: () => toggleSelect(tid),
        onDownloadSingle: () => {
          const prog = useAppStore.getState().progress[tid]
          const isDone = prog?.state === 'done' || prog?.state === 'skipped'
          if (isDone && prog?.filePath) {
            void window.api.openPath(prog.filePath).then(res => {
              if (res && !res.ok) {
                onNotify?.(res.error || '无法打开已归档的作业文件', 'error')
              }
            }).catch(err => {
              onNotify?.(err instanceof Error ? err.message : '打开已归档的作业文件失败', 'error')
            })
          } else {
            void handleDownloadSingleAssignment(c.courseId, a)
          }
        },
        renderExtra: <FileRowProgress tid={tid} />
      }
    })

    const categories: NetdiskCategoryItem[] = [
      {
        id: 'files',
        chipKey: 'files',
        name: '课件资料',
        icon: 'file',
        state: cStates.files,
        onToggle: () => {
          const newOn = cStates.files !== 'all'
          setCanvasCourseCategorySelection(c.courseId, { files: newOn })
          if (tIds.files.length > 0) toggleSelectMany(tIds.files, newOn)
        },
        items: fileItems,
        isLoading: scanningCourseIds[c.courseId],
        loadingMessage: '正在扫描课程课件…',
        emptyMessage: cd ? '该课程无课件文件' : (scanningCourseIds[c.courseId] ? '正在获取课程课件…' : '当前课程暂无课件文件'),
        onEnter: () => {
          if (!cd && !scanningCourseIds[c.courseId]) void doScanFiles(c.courseId)
        }
      },
      {
        id: 'assignments',
        chipKey: 'assignments',
        name: '课程作业与提交',
        icon: 'assignment',
        itemUnit: '项作业',
        badge: cd?.assignments?.length ? `${cd.assignments.length}` : undefined,
        state: cStates.assignments,
        onToggle: () => {
          const newOn = cStates.assignments !== 'all'
          setCanvasCourseCategorySelection(c.courseId, { assignments: newOn })
          if (tIds.assignments.length > 0) toggleSelectMany(tIds.assignments, newOn)
        },
        items: assignmentItems,
        isLoading: scanningCourseIds[c.courseId],
        loadingMessage: '正在扫描课程作业…',
        emptyMessage: cd ? '该课程无作业任务' : (scanningCourseIds[c.courseId] ? '正在获取课程作业…' : '当前课程暂无作业任务'),
        onEnter: () => {
          if (!cd && !scanningCourseIds[c.courseId]) void doScanFiles(c.courseId)
        },
        renderExtra: (
          <AssignmentProgressRow
            courseId={c.courseId}
            hasCd={!!cd}
            isLoading={!!scanningCourseIds[c.courseId]}
            onScan={() => void doScanFiles(c.courseId)}
          />
        )
      },
      {
        id: 'videos',
        chipKey: 'videos',
        name: isAudioOnly ? '课堂原声音频' : '课堂视频',
        icon: isAudioOnly ? 'audio' : 'video',
        state: (() => {
          const activeStates: TriState[] = []
          if (wantTeacher) activeStates.push(cStates.teacher)
          if (wantPpt) activeStates.push(cStates.ppt)
          if (tIds.moduleVideo.length > 0) {
            activeStates.push(cStates.moduleVideo)
          }
          if (activeStates.length === 0) return 'none'
          if (activeStates.every(s => s === 'all')) return 'all'
          if (activeStates.every(s => s === 'none')) return 'none'
          return 'some'
        })(),
        onToggle: () => {
          const activeStates: TriState[] = []
          if (wantTeacher) activeStates.push(cStates.teacher)
          if (wantPpt) activeStates.push(cStates.ppt)
          if (tIds.moduleVideo.length > 0) {
            activeStates.push(cStates.moduleVideo)
          }
          const isAll = activeStates.length > 0 && activeStates.every(s => s === 'all')
          const newOn = !isAll
          setCanvasCourseCategorySelection(c.courseId, {
            teacher: wantTeacher ? newOn : false,
            ppt: wantPpt ? newOn : false,
            moduleVideo: newOn
          })
          const vIds = [...tIds.teacher, ...tIds.ppt, ...tIds.moduleVideo]
          if (vIds.length > 0) toggleSelectMany(vIds, newOn)
        },
        items: videoItems,
        isLoading: scanningVideoCourseIds[c.courseId],
        loadingMessage: isAudioOnly ? '正在扫描课堂音频…' : '正在扫描课堂视频…',
        emptyMessage: scanningVideoCourseIds[c.courseId]
          ? (isAudioOnly ? '正在获取课程音频…' : '正在获取课程录播…')
          : (lec ? (isAudioOnly ? '当前课程暂无课堂音频' : '当前课程暂无课堂录播') : (isAudioOnly ? '正在获取课程音频…' : '正在获取课程录播…')),
        onEnter: () => {
          if (!lec && !scanningVideoCourseIds[c.courseId]) void doClassVideoScan(c.courseId)
        },
        renderExtra: (
          <VideoCategoryExtra
            courseId={c.courseId}
            hasLectures={!!lec}
            isLoading={!!scanningVideoCourseIds[c.courseId]}
            isAudioOnly={isAudioOnly}
            onScan={() => void doClassVideoScan(c.courseId)}
            onSelectPerspective={p => handleVideoPerspective(c.courseId, p)}
          />
        )
      },
      ...(wantPpt
        ? [{
            id: 'pptPdf',
            chipKey: 'pptPdf' as const,
            name: 'PPT课件',
            icon: 'presentation' as const,
            state: cStates.pptPdf,
            onToggle: () => toggleCourseCategory(c.courseId, 'pptPdf', cStates.pptPdf !== 'all'),
            items: pptPdfItems,
            emptyMessage: !catSel?.pptPdf
              ? '点击勾选本分类，可在下载时自动提取课堂视频演示画面并合并导出为高清 PDF 讲义'
              : '已勾选：点击「开始下载」将自动提取板书与幻灯片并导出为 PDF 讲义',
            renderExtra: <PptPdfProgressRow courseId={c.courseId} />
          }]
        : [] )
    ]

    // 学业扩展分组（按需静默加载，仅在课程存在对应内容时展示，避免空分组干扰视线）
    const academics = canvasAcademicsByCourse?.[c.courseId]
    if (academics?.announcements && academics.announcements.length > 0) {
      categories.push({
        id: 'announcements',
        name: '课程公告',
        icon: 'file',
        badge: `${academics.announcements.length}`,
        itemUnit: '条公告',
        readOnly: true,
        state: 'none',
        onToggle: () => undefined,
        items: academics.announcements.map(ann => ({
          id: `canvas_ann_${c.courseId}_${ann.id}`,
          name: ann.title,
          type: '公告',
          date: ann.postedAt ? formatDate(ann.postedAt, { includeTime: true }) : undefined,
          details: ann.messageText.slice(0, 100),
          selected: false,
          onToggle: () => undefined,
          academicDetail: {
            kind: 'announcement',
            courseId: c.courseId,
            courseName: c.name,
            title: ann.title,
            subtitle: ann.authorName,
            bodyText: ann.messageText,
            htmlUrl: ann.htmlUrl,
            metaRows: [
              { label: '所属课程', value: c.name },
              ...(ann.authorName ? [{ label: '发布人', value: ann.authorName }] : []),
              ...(ann.postedAt ? [{ label: '发布时间', value: formatDate(ann.postedAt, { includeTime: true }) }] : [])
            ]
          }
        }))
      })
    }

    const gradeSummary = academics?.gradeSummary
    const gradeItems = gradeSummary?.items || []
    if (
      gradeSummary &&
      (gradeItems.length > 0 ||
        gradeSummary.currentScore != null ||
        gradeSummary.finalScore != null)
    ) {
      const totalLabel =
        gradeSummary.currentScore != null
          ? `${gradeSummary.currentScore}${gradeSummary.currentGrade ? ` (${gradeSummary.currentGrade})` : ''}`
          : undefined
      categories.push({
        id: 'grades',
        name: '成绩概览',
        icon: 'assignment',
        badge: totalLabel || `${gradeItems.length}`,
        itemUnit: '项成绩',
        readOnly: true,
        state: 'none',
        onToggle: () => undefined,
        items: gradeItems.map(g => {
          const scoreStr =
            g.score != null
              ? `${g.score}/${g.pointsPossible ?? '-'}`
              : g.workflowState === 'submitted'
                ? '已提交待批改'
                : '未评分'
          const flags = [g.late ? '迟交' : '', g.missing ? '缺交' : ''].filter(Boolean).join(' · ')
          const commentsText = (g.comments || [])
            .map(cm => `${cm.authorName || '教师'}：${cm.comment}`)
            .join('\n\n')
          return {
            id: `canvas_grade_${c.courseId}_${g.assignmentId}`,
            name: g.name,
            type: scoreStr,
            date: g.dueAt ? formatDate(g.dueAt) : undefined,
            details: [scoreStr, flags].filter(Boolean).join(' · '),
            selected: false,
            onToggle: () => undefined,
            academicDetail: {
              kind: 'grade',
              courseId: c.courseId,
              courseName: c.name,
              title: g.name,
              subtitle: flags || undefined,
              bodyText: commentsText || '（暂无教师评语）',
              htmlUrl: g.htmlUrl,
              metaRows: [
                { label: '所属课程', value: c.name },
                { label: '得分', value: scoreStr },
                ...(gradeSummary.currentScore != null
                  ? [{ label: '课程当前总评', value: String(gradeSummary.currentScore) }]
                  : []),
                ...(flags ? [{ label: '状态标记', value: flags }] : []),
                ...(g.dueAt ? [{ label: '截止时间', value: formatDate(g.dueAt, { includeTime: true }) }] : [])
              ]
            }
          }
        })
      })
    }

    const discCount = academics?.discussions?.length || 0
    const quizCount = academics?.quizzes?.length || 0
    if (discCount + quizCount > 0) {
      const combinedItems: NetdiskFileItem[] = [
        ...(academics?.discussions || []).map(d => ({
          id: `canvas_disc_${c.courseId}_${d.id}`,
          name: `${d.pinned ? '[置顶] ' : ''}${d.title}`,
          type: `讨论 · ${d.replyCount}回复`,
          date: d.lastReplyAt || d.postedAt ? formatDate(d.lastReplyAt || d.postedAt || '') : undefined,
          details: d.messageText.slice(0, 100),
          selected: false,
          onToggle: () => undefined,
          academicDetail: {
            kind: 'discussion' as const,
            courseId: c.courseId,
            courseName: c.name,
            title: d.title,
            subtitle: `${d.replyCount} 条回复`,
            bodyText: d.messageText,
            htmlUrl: d.htmlUrl,
            metaRows: [
              { label: '所属课程', value: c.name },
              ...(d.authorName ? [{ label: '发起人', value: d.authorName }] : []),
              { label: '回复数', value: `${d.replyCount}` },
              ...(d.lastReplyAt
                ? [{ label: '最新回复', value: formatDate(d.lastReplyAt, { includeTime: true }) }]
                : [])
            ]
          }
        })),
        ...(academics?.quizzes || []).map(q => ({
          id: `canvas_quiz_${c.courseId}_${q.id}`,
          name: q.title,
          type: q.questionCount ? `测验 · ${q.questionCount}题` : '测验',
          date: q.dueAt ? formatDate(q.dueAt, { includeTime: true }) : undefined,
          details: [
            q.questionCount ? `${q.questionCount} 题` : '',
            q.pointsPossible != null ? `满分 ${q.pointsPossible}` : ''
          ]
            .filter(Boolean)
            .join(' · '),
          selected: false,
          onToggle: () => undefined,
          academicDetail: {
            kind: 'quiz' as const,
            courseId: c.courseId,
            courseName: c.name,
            title: q.title,
            subtitle: q.pointsPossible != null ? `满分 ${q.pointsPossible}` : undefined,
            bodyText: q.descriptionText || '（该测验暂无文字说明）',
            htmlUrl: q.htmlUrl,
            metaRows: [
              { label: '所属课程', value: c.name },
              ...(q.questionCount != null ? [{ label: '题目数量', value: `${q.questionCount} 题` }] : []),
              ...(q.pointsPossible != null ? [{ label: '满分', value: `${q.pointsPossible}` }] : []),
              ...(q.timeLimit ? [{ label: '限时', value: `${q.timeLimit} 分钟` }] : []),
              ...(q.dueAt ? [{ label: '截止时间', value: formatDate(q.dueAt, { includeTime: true }) }] : [])
            ]
          }
        }))
      ]
      categories.push({
        id: 'discussionsAndQuizzes',
        name: '讨论与测验',
        icon: 'assignment',
        badge: `${combinedItems.length}`,
        itemUnit: '项内容',
        readOnly: true,
        state: 'none',
        onToggle: () => undefined,
        items: combinedItems
      })
    }

    const pageItemsList: NetdiskFileItem[] = [
      ...(academics?.syllabusText?.trim()
        ? [{
            id: `canvas_syllabus_${c.courseId}`,
            name: '课程教学大纲',
            type: '大纲',
            details: academics.syllabusText.slice(0, 100),
            selected: false,
            onToggle: () => undefined,
            academicDetail: {
              kind: 'page' as const,
              courseId: c.courseId,
              courseName: c.name,
              title: '课程教学大纲',
              bodyText: academics.syllabusText,
              htmlUrl: academics.syllabusHtmlUrl,
              metaRows: [{ label: '所属课程', value: c.name }]
            }
          }]
        : []),
      ...(academics?.pages || []).map(p => ({
        id: `canvas_page_${c.courseId}_${p.url}`,
        name: p.title,
        type: '页面',
        date: p.updatedAt ? formatDate(p.updatedAt) : undefined,
        selected: false,
        onToggle: () => undefined,
        academicDetail: {
          kind: 'page' as const,
          courseId: c.courseId,
          courseName: c.name,
          title: p.title,
          pageUrl: p.url,
          htmlUrl: p.htmlUrl,
          metaRows: [
            { label: '所属课程', value: c.name },
            ...(p.updatedAt ? [{ label: '更新时间', value: formatDate(p.updatedAt, { includeTime: true }) }] : [])
          ]
        }
      }))
    ]
    if (pageItemsList.length > 0) {
      categories.push({
        id: 'pages',
        name: '课程页面',
        icon: 'file',
        badge: `${pageItemsList.length}`,
        itemUnit: '篇页面',
        readOnly: true,
        state: 'none',
        onToggle: () => undefined,
        items: pageItemsList
      })
    }

    const handleCourseEnter = () => {
      requestScan()
      void doLoadCourseAcademics?.(c.courseId)
    }

    return {
      id: c.courseId,
      name: c.name,
      code: c.courseCode,
      term: c.term,
      state: cStates.course,
      itemCount: tIds.all.length,
      totalBytes: totalFilesBytes > 0 ? totalFilesBytes : undefined,
      categories,
      onToggle: () => {
        if (cStates.course === 'none') requestScan()
        toggleCourse(c.courseId)
      },
      onToggleCategory: (catId, on) => toggleCourseCategory(c.courseId, catId, on),
      onEnter: handleCourseEnter,
      onVisible: requestScan,
      isLoading: scanningCourseIds[c.courseId] || scanningVideoCourseIds[c.courseId],
      perspective: isAudioOnly ? 'audio' : effectivePerspective,
      onPerspectiveChange: p => handleVideoPerspective(c.courseId, p),
      onDownload: () => void onDownload()
    }

    function requestScan() {
      if (scanQueue) {
        scanQueue.enqueue({ courseId: c.courseId, priority: 'high', scanFiles: doScanFiles, scanVideos: doClassVideoScan })
        scanQueue.promote(c.courseId)
      } else {
        if (!canvasCourseData[c.courseId] && !scannedFilesCourseIds.has(c.courseId)) void doScanFiles(c.courseId)
        if (!canvasLectures[c.courseId] && !scannedVideoCourseIds.has(c.courseId)) void doClassVideoScan(c.courseId)
      }
    }
  })
}
