import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { useShallow } from 'zustand/shallow'
import { useAppStore, useDownloadStats, useEffectiveProgress } from '../store/app'
import {
  useDownloadCompletion,
  useRelogin,
  usePendingCourseJump
} from '../hooks/useSharedBrowserHooks'
import { isAuthSessionError } from '@shared/utils'
import { prefetchCnmoocCourses } from '../services/prefetch'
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
import { Spinner } from '../components/Spinner'
import { submitDownloadBatch } from '../download/submit'
import { cnmoocTaskId as makeTid } from '../download/taskIds'
import { computeBatchStats } from '../download/progress'
import type {
  CnmoocChapter,
  CnmoocCourse,
  CnmoocItem,
  CnmoocSelectedItem,
  DownloadProgress,
  DownloadTaskSpec
} from '@shared/types'

const EMPTY_CHAPTERS: CnmoocChapter[] = []
const EMPTY_PROGRESS: Record<string, DownloadProgress> = {}

const CnmoocItemProgress = memo(function CnmoocItemProgress({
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

const QUIZ_TYPES = new Set(['30', '40', '50', '60', '70'])

/** 判断是否为无下载实体的练习题、测验、测试、作业、考试、问卷、讨论等项 */
export function isCnmoocQuizOrExercise(title: string, itemType?: string): boolean {
  if (itemType && QUIZ_TYPES.has(itemType)) return true
  if (itemType && /^(quiz|exercise|test|exam|discuss|homework|survey)$/i.test(itemType)) return true

  // 清洗尾部括号备注（支持中英文括号及方括号，如“（必做）”、“(选做)”、“[客观题]”）
  const cleanTitle = title.replace(/\s*[(（[][^)）\]]*[)）\]]\s*$/, '').trim()

  // 若带明确音视频/文档格式扩展名，则是真实文件
  if (/\.(mp4|flv|webm|mkv|avi|mov|wmv|pdf|ppt|pptx|doc|docx|xls|xlsx|zip|rar|7z|txt)$/i.test(cleanTitle)) {
    return false
  }

  // 若包含明确教学录像/讲座关键词（如“习题课/试卷讲评/讲解/答疑”），则是视频课件
  if (/(?:课|讲|讲解|讲评|答疑|点评|解析|串讲|导学|视频)$/i.test(cleanTitle)) {
    return false
  }
  if (/(?:习题课|复习课|试卷讲评|作业讲解|考试答疑)/i.test(cleanTitle)) {
    return false
  }

  // 纯在线练习题、测试题、测验、自测、小测、考试、作业、问卷、讨论
  const quizPattern = /(?:练习题?|测试题?|测验|自测|随堂测|小测|作业|课后习题|期[中末]考试?|考试|试卷|问卷|调查|互动讨论)$/i
  return quizPattern.test(cleanTitle)
}

export function classifyCnmoocItem(it: { title: string; itemType: string }, isAudioOnly = false): {
  isVideo: boolean
  type: string
  displayName: string
} {
  const rawTitle = it.title.trim()
  // 去除历史上或错误拼接的尾部 (MP4) / (M4A) / (音频 M4A) 标记
  const cleanTitle = rawTitle.replace(/\s*\((MP4|M4A|音频 M4A)\)\s*$/i, '').trim()
  const m = cleanTitle.match(/\.([a-zA-Z0-9]{2,5})$/)
  const ext = m ? m[1].toLowerCase() : ''

  const isDocExt = ['pdf', 'ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'zip', 'rar', '7z'].includes(ext)
  const isVideoExt = ['mp4', 'flv', 'webm', 'mkv', 'avi', 'mov', 'wmv', 'm4v', 'ts'].includes(ext)

  let isVideo = false
  if (isVideoExt) {
    isVideo = true
  } else if (isDocExt) {
    isVideo = false
  } else if (it.itemType === '10') {
    if (/\((课件|文档|资料|PPT|PDF)\)/i.test(cleanTitle) || /课件|讲义|大纲/i.test(cleanTitle)) {
      isVideo = false
    } else {
      isVideo = true
    }
  } else {
    isVideo = false
  }

  let type: string
  if (isDocExt) {
    type = ext.toUpperCase()
  } else if (isVideo) {
    type = isAudioOnly ? 'M4A' : (ext ? ext.toUpperCase() : 'MP4')
  } else {
    if (/pdf/i.test(cleanTitle)) type = 'PDF'
    else if (/ppt/i.test(cleanTitle) || /课件/i.test(cleanTitle)) type = 'PPT'
    else type = 'DOC'
  }

  let displayName = cleanTitle
  if (isVideo && isAudioOnly) {
    if (cleanTitle.toLowerCase().endsWith('.mp4')) {
      displayName = cleanTitle.replace(/\.mp4$/i, '.m4a')
    } else if (!cleanTitle.includes('音频') && !cleanTitle.includes('M4A')) {
      displayName = `${cleanTitle} (音频 M4A)`
    }
  }

  return { isVideo, type, displayName }
}

export function CnmoocBrowser(props?: { isActive?: boolean }) {
  const isActiveView = props?.isActive !== false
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

  const {
    courses,
    scanState,
    scanMessage,
    courseData,
    downloadMode,
    resourceFilter,
    downloading,
    setResourceFilter,
    setDownloading,
    resetCnmoocScanResults,
    courseViewMode,
    setCourseViewMode,
    videoQualityOption
  } = useAppStore(
    useShallow(s => ({
      courses: s.cnmoocCourses,
      scanState: s.cnmoocScanState,
      scanMessage: s.cnmoocScanMessage,
      courseData: s.cnmoocCourseData,
      downloadMode: s.downloadMode,
      resourceFilter: s.cnmoocResourceFilter,
      downloading: s.downloading,
      setResourceFilter: s.setCnmoocResourceFilter,
      setDownloading: s.setDownloading,
      resetCnmoocScanResults: s.resetCnmoocScanResults,
      courseViewMode: s.courseViewMode,
      setCourseViewMode: s.setCourseViewMode,
      videoQualityOption: s.videoQualityOption
    }))
  )

  const activeTab = useAppStore(s => s.activeTab)
  const globalSearchQuery = useAppStore(s => s.globalSearchQuery)
  const setActiveExplorerContext = useAppStore(s => s.setActiveExplorerContext)
  const [navState, setNavState] = useState<NetdiskNavState>({ level: 'root' })
  const searchQuery = activeTab === 'cnmooc' && navState.level === 'root' ? globalSearchQuery : ''

  useEffect(() => {
    setActiveExplorerContext('cnmooc', { courseId: navState.courseId, categoryId: navState.categoryId })
  }, [navState.courseId, navState.categoryId, setActiveExplorerContext])

  // 摊平所有条目的 taskId（用于全选 / 计数 / 统计）。
  const allTaskIds = useMemo(() => {
    const out: string[] = []
    const isAudioOnly = videoQualityOption === 'audio_only'
    for (const c of courses) {
      const chapters = courseData[c.courseId]?.chapters ?? EMPTY_CHAPTERS
      for (const ch of chapters) {
        for (const it of ch.items) {
          if (isCnmoocQuizOrExercise(it.title, it.itemType)) continue
          if (resourceFilter !== 'all') {
            const meta = classifyCnmoocItem(it, isAudioOnly)
            if (resourceFilter === 'video' && !meta.isVideo) continue
            if (resourceFilter === 'document' && meta.isVideo) continue
          }
          out.push(makeTid(c.courseId, it.itemId))
        }
      }
    }
    return out
  }, [courses, courseData, resourceFilter, videoQualityOption])

  const selectedTaskIds = useMemo(
    () => allTaskIds.filter(id => selected.has(id)),
    [allTaskIds, selected]
  )
  const batchTaskIds = useAppStore(s => s.batchTaskIds)
  const trackedTaskIds = useMemo(
    () => (batchTaskIds.length > 0 ? batchTaskIds : selectedTaskIds),
    [batchTaskIds, selectedTaskIds]
  )
  const isBothMode = downloadMode === 'both'
  const stats = useDownloadStats(trackedTaskIds, isBothMode)

  // ─── 扫描：课程列表 + 并行拉取每门课章节（仅 HTML，不预探直链） ───
  const scanStartedRef = useRef(false)
  const autoRetryOnErrorRef = useRef(false)
  const runScan = useCallback(async (): Promise<void> => {
    resetCnmoocScanResults()
    await prefetchCnmoocCourses()
  }, [resetCnmoocScanResults])

  useEffect(() => {
    if (scanStartedRef.current) return
    if (scanState !== 'idle') return
    scanStartedRef.current = true
    void runScan()
  }, [runScan, scanState])

  // 若登录后台预加载因瞬态抖动失败，用户切入 CNMOOC 页时自动静默重试一次（最多一次，避免死循环）
  useEffect(() => {
    if (activeTab !== 'cnmooc') return
    if (scanState !== 'error' || courses.length > 0) return
    if (autoRetryOnErrorRef.current) return
    autoRetryOnErrorRef.current = true
    void runScan()
  }, [activeTab, courses.length, runScan, scanState])


  // 搜索过滤课程
  const filteredCourses = useMemo(() => {
    if (!searchQuery.trim()) return courses
    const terms = searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return courses.filter(c => {
      const chaptersText = (courseData[c.courseId]?.chapters ?? [])
        .map(ch => `${ch.chapter} ${ch.items.map(it => it.title).join(' ')}`)
        .join(' ')
      const hay = `${c.name} ${c.courseId} ${chaptersText}`.toLowerCase()
      return terms.every(term => hay.includes(term))
    })
  }, [courses, searchQuery, courseData])

  // 全部任务到终态时收尾（绑定 cnmooc 批次归属，避免 Keep-Alive 隐藏态干扰其他页签批次）
  useDownloadCompletion(trackedTaskIds, stats.active, true, stats.done, stats.failed, 'cnmooc')

  // 下载进行中锁定选择
  const onToggle = useCallback((id: string) => {
    if (useAppStore.getState().downloading) return
    toggleSelect(id)
  }, [toggleSelect])
  const onToggleMany = useCallback((ids: string[], on: boolean) => {
    if (useAppStore.getState().downloading) return
    toggleSelectMany(ids, on)
  }, [toggleSelectMany])

  // ─── 下载：收集选中条目 → build-specs（占位 url）→ download:start ───
  const onDownload = useCallback(async (overrideSelected?: Set<string>): Promise<void> => {
    const activeSelection = overrideSelected ?? selected
    if (activeSelection.size === 0 || downloading) return

    const curProgress = useAppStore.getState().progress
    const curDownloadMode = useAppStore.getState().downloadMode
    const curLinked = useAppStore.getState().cloudLinkedIds

    // 按课程分组选中条目
    const byCourse = new Map<string, { course: CnmoocCourse; items: CnmoocSelectedItem[] }>()
    for (const c of courses) {
      const chapters = courseData[c.courseId]?.chapters ?? EMPTY_CHAPTERS
      const picked: CnmoocSelectedItem[] = []
      for (const ch of chapters) {
        for (const it of ch.items) {
          const tid = makeTid(c.courseId, it.itemId)
          if (!activeSelection.has(tid)) continue
          // 跳过已完全完成的（本地+云端均 done/skipped）。
          // [Bug Fix] 仅 both 模式查镜像映射：cloudLinkedIds 残留历史批次的陈旧
          // 映射会让单模式批次误判 cloudDone、把未完成任务当成已完成而跳过
          const localDone = curProgress[tid]?.state === 'done' || curProgress[tid]?.state === 'skipped'
          const cloudId = curDownloadMode === 'both' ? curLinked[tid] : undefined
          const cloudDone = !cloudId
            || curProgress[cloudId]?.state === 'done'
            || curProgress[cloudId]?.state === 'skipped'
          if (localDone && cloudDone) continue
          picked.push({ itemId: it.itemId, itemType: it.itemType, title: it.title, chapter: ch.chapter })
        }
      }
      if (picked.length > 0) byCourse.set(c.courseId, { course: c, items: picked })
    }

    if (byCourse.size === 0) return

    useAppStore.getState().resetBatchTaskIds()

    const isAudioOnly = useAppStore.getState().videoQualityOption === 'audio_only'
    const specs: DownloadTaskSpec[] = []
    for (const { course, items } of byCourse.values()) {
      const r = await window.api.cnmooc.buildSpecs(course.name, course.courseId, items, resourceFilter)
      if (r.ok && r.specs) {
        for (const spec of r.specs) {
          if (isAudioOnly && (spec.fileName.endsWith('.mp4') || (spec as any).source === 'cnmooc-video')) {
            spec.fileName = spec.fileName.replace(/\.mp4$/, '.m4a')
            spec.extractAudio = true
          }
          specs.push(spec)
        }
      }
    }
    if (specs.length === 0) return

    setDownloading(true, 'cnmooc')

    // [Phase 1] 提交编排收口到领域层 submitDownloadBatch：占位 pending、batchTaskIds、
    // both 镜像、IPC 启动与失败回滚统一处理。
    const result = await submitDownloadBatch(specs, {
      isBothMode: downloadMode === 'both',
      existingCloudLinkedIds: curLinked
    })
    if (!result.ok) {
      setDownloading(false)
    }
  }, [downloading, courses, courseData, selected, resourceFilter, downloadMode, setDownloading])

  // 单条极速下载/上传通道
  const handleSingleDownloadItem = useCallback(
    async (course: CnmoocCourse, item: CnmoocItem, chapterTitle: string) => {
      const isAudioOnly = useAppStore.getState().videoQualityOption === 'audio_only'
      const picked: CnmoocSelectedItem = {
        itemId: item.itemId,
        itemType: item.itemType,
        title: item.title,
        chapter: chapterTitle
      }
      const r = await window.api.cnmooc.buildSpecs(course.name, course.courseId, [picked], resourceFilter)
      if (!r.ok || !r.specs || r.specs.length === 0) return
      const specs = r.specs
      for (const spec of specs) {
        if (isAudioOnly && (spec.fileName.endsWith('.mp4') || (spec as any).source === 'cnmooc-video')) {
          spec.fileName = spec.fileName.replace(/\.mp4$/, '.m4a')
          spec.extractAudio = true
        }
      }
      const curLinked = useAppStore.getState().cloudLinkedIds
      if (!useAppStore.getState().downloading) {
        useAppStore.getState().resetBatchTaskIds()
      }
      setDownloading(true, 'cnmooc')
      const result = await submitDownloadBatch(specs, {
        isBothMode: downloadMode === 'both',
        existingCloudLinkedIds: curLinked
      })
      if (!result.ok) {
        setDownloading(false)
      }
    },
    [downloadMode, resourceFilter, setDownloading]
  )

  // 单任务 / 全局 控制
  const onPauseTask = useCallback((id: string) => { window.api.download.pause(id).catch(() => undefined) }, [])
  const onCancelTask = useCallback((id: string) => { window.api.download.cancel(id).catch(() => undefined) }, [])
  const onResumeTask = useCallback((id: string) => { window.api.download.resume(id).catch(() => undefined) }, [])
  const onPauseAll = useCallback(() => { window.api.download.pauseAll().catch(() => undefined) }, [])
  const onResumeAll = useCallback(() => { window.api.download.resumeAll().catch(() => undefined) }, [])
  const onCancelAll = useCallback(() => {
    window.api.download.cancelAll().catch(() => undefined)
    useAppStore.getState().markBatchPendingCancelled()
  }, [])

  const progressMap = useAppStore(s => (isActiveView ? s.progress : EMPTY_PROGRESS))
  const cloudLinkedIds = useAppStore(s => s.cloudLinkedIds)

  const netdiskCourses = useMemo<NetdiskCourseItem[]>(() => {
    return filteredCourses.map(c => {
      const isAudioOnly = videoQualityOption === 'audio_only'
      const chapters = courseData[c.courseId]?.chapters ?? EMPTY_CHAPTERS
      const allChapterItems = chapters.flatMap(ch => ch.items).filter(it => {
        if (isCnmoocQuizOrExercise(it.title, it.itemType)) return false
        if (resourceFilter === 'all') return true
        const meta = classifyCnmoocItem(it, isAudioOnly)
        return resourceFilter === 'video' ? meta.isVideo : !meta.isVideo
      })
      const ids: string[] = allChapterItems.map(it => makeTid(c.courseId, it.itemId))
      const selCount = ids.filter(id => selected.has(id)).length
      const triState = triStateFromCount(selCount, ids.length)

      const categories: NetdiskCategoryItem[] = chapters.map(ch => {
        const filteredChapterItems = ch.items.filter(it => {
          if (isCnmoocQuizOrExercise(it.title, it.itemType)) return false
          if (resourceFilter === 'all') return true
          const meta = classifyCnmoocItem(it, isAudioOnly)
          return resourceFilter === 'video' ? meta.isVideo : !meta.isVideo
        })
        const chIds = filteredChapterItems.map(it => makeTid(c.courseId, it.itemId))
        const chSelCount = chIds.filter(id => selected.has(id)).length
        const chTri = triStateFromCount(chSelCount, chIds.length)

        const items: NetdiskFileItem[] = filteredChapterItems.map(it => {
          const tid = makeTid(c.courseId, it.itemId)
          const meta = classifyCnmoocItem(it, isAudioOnly)
          return {
            id: tid,
            name: meta.displayName,
            type: meta.type,
            selected: selected.has(tid),
            onToggle: () => onToggle(tid),
            onDownloadSingle: () => { void handleSingleDownloadItem(c, it, ch.chapter) },
            lecturePreview: meta.isVideo
              ? {
                  platform: 'cnmooc',
                  courseName: c.name,
                  categoryName: ch.chapter,
                  taskId: tid,
                  isAudio: isAudioOnly,
                  candidateFileNames: [meta.displayName]
                }
              : undefined,
            renderExtra: (
              <CnmoocItemProgress
                tid={tid}
                onPauseTask={onPauseTask}
                onCancelTask={onCancelTask}
                onResumeTask={onResumeTask}
              />
            )
          }
        })

        return {
          id: ch.chapter,
          name: ch.chapter,
          // [Bug Fix] 章节是混合容器（视频+课件混排），类型筛选由
          // ResourceTypeSegmented 表达；显式钉死 files，防章节名含
          // 「视频处理」「作业」等字样被 resolveCategoryChipKey 嗅探误归类、
          // 点芯片整章误勾/误退。
          chipKey: 'files',
          icon: 'folder',
          state: chTri,
          onToggle: () => {
            onToggleMany(chIds, chTri === 'none')
          },
          items,
          emptyMessage: '该章节暂无可下载资源'
        }
      })

      // 课程级聚合进度（[Phase 1] 收口到领域层 computeBatchStats，消除三份手抄；
      //  与 Canvas/Audited 口径一致：无进度条目的任务静默不计）
      let stats: ReturnType<typeof computeBatchStats> | undefined
      if (ids.length > 0) {
        stats = computeBatchStats(ids, progressMap, cloudLinkedIds, true)
        const started = ids.some(id => progressMap[id] !== undefined
          || (cloudLinkedIds[id] && progressMap[cloudLinkedIds[id]] !== undefined))
        if (!started) stats = undefined
      }

      return {
        id: c.courseId,
        name: c.name,
        state: triState,
        itemCount: ids.length,
        categories,
        onToggle: () => {
          onToggleMany(ids, triState === 'none')
        },
        onToggleCategory: (catId, on) => {
          const cd = courseData[c.courseId]
          if (!cd) return
          const matchedIds: string[] = []
          for (const ch of cd.chapters) {
            for (const it of ch.items) {
              if (isCnmoocQuizOrExercise(it.title, it.itemType)) continue
              const meta = classifyCnmoocItem(it, isAudioOnly)
              if (catId === 'videos' && meta.isVideo) {
                matchedIds.push(makeTid(c.courseId, it.itemId))
              } else if (catId === 'files' && !meta.isVideo) {
                matchedIds.push(makeTid(c.courseId, it.itemId))
              }
            }
          }
          if (matchedIds.length > 0) onToggleMany(matchedIds, on)
        },
        summary: stats && (stats.done > 0 || stats.active > 0 || stats.failed > 0)
          ? { done: stats.done, downloading: stats.active, errors: stats.failed, inflight: stats.inflight, total: stats.total }
          : undefined
      }
    })
  }, [
    filteredCourses, courseData, selected, progressMap, cloudLinkedIds,
    onToggleMany, onToggle, onPauseTask, onCancelTask, onResumeTask,
    videoQualityOption, resourceFilter, handleSingleDownloadItem
  ])

  // ── 导航与选择态解耦：进入子文件夹/分类时自动清空全选态，保持未选择状态 ──
  const handleNavigate = useCallback(
    (next: NetdiskNavState) => {
      if ((next.level === 'course' || next.level === 'category') && next.courseId) {
        const cId = String(next.courseId)
        const cd = courseData[cId]
        const idsToRemove = cd
          ? cd.chapters.flatMap(ch =>
              ch.items
                .filter(it => !isCnmoocQuizOrExercise(it.title, it.itemType))
                .map(it => makeTid(cId, it.itemId))
            )
          : []
        if (idsToRemove.length > 0) {
          setSelected(prev => {
            const nextSet = new Set(prev)
            for (const id of idsToRemove) nextSet.delete(id)
            return nextSet
          })
        }
      }
      setNavState(next)
    },
    [courseData]
  )

  const jumpToCourse = useCallback((courseId: number | string) => {
    handleNavigate({ level: 'course', courseId: String(courseId) })
  }, [handleNavigate])
  usePendingCourseJump('cnmooc', jumpToCourse)

  const handleRelogin = useRelogin()

  return (
    <div className="ui-page">
      {/* 课程列表：统一交大云盘风格单行 Finder 顶栏 */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {scanState === 'scanning' && courses.length === 0 && <ScanningHero msg={scanMessage} />}
        {scanState === 'error' && courses.length === 0 && <ErrorHero msg={scanMessage} onRetry={() => void runScan()} onRelogin={handleRelogin} />}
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
                <div className="text-base font-medium text-text-1">没有匹配的好大学课程</div>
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
            hasActiveExtraFilter={resourceFilter !== 'all'}
            moreMenuExtra={closeMenu => (
              <>
                <div className="flex items-center justify-between px-2 py-1 text-2xs font-medium text-text-4">
                  <span>资源类型</span>
                  {resourceFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setResourceFilter('all')}
                      className="text-accent hover:underline cursor-pointer"
                    >
                      重置
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1 px-1 pb-1">
                  {([
                    { value: 'all', label: '全部' },
                    { value: 'video', label: '仅视频' },
                    { value: 'document', label: '仅文档' }
                  ] as const).map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={resourceFilter === opt.value}
                      onClick={() => setResourceFilter(opt.value)}
                      className={`rounded-md px-2 py-1 text-center transition-colors cursor-pointer ${
                        resourceFilter === opt.value
                          ? 'bg-accent/12 font-semibold text-accent'
                          : 'text-text-2 hover:bg-surface-2 hover:text-text-1'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="my-1 border-t border-bd" />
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
              </>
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

const ScanningHero = memo(function ScanningHero({ msg }: { msg: string }) {
  return (
    <div className="relative mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-hero-radial opacity-70 blur-2xl" />
      <div className="relative"><Spinner size={32} /></div>
      <div className="mt-5 text-base font-medium text-text-1">{msg || '正在扫描…'}</div>
      <div className="mt-2 max-w-xs text-sm leading-relaxed text-text-3">
        正在连接好大学在线并解析课程章节，稍等几秒
      </div>
    </div>
  )
})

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
      <div className="mt-4 max-w-sm rounded-xl bg-warning-bg px-4 py-2.5 text-sm font-medium text-warning ring-1 ring-warning-ring">{msg}</div>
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

const EmptyHero = memo(function EmptyHero() {
  return (
    <div className="relative mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
      <div className="pointer-events-none absolute inset-0 -z-10 bg-hero-radial opacity-50 blur-2xl" />
      <svg className="h-12 w-12 text-text-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 3h6a4 4 0 014 4v14a3 3 0 00-3-3H2z" />
        <path d="M22 3h-6a4 4 0 00-4 4v14a3 3 0 013-3h7z" />
      </svg>
      <div className="mt-4 text-xl font-bold text-text-1">没有找到好大学在线课程</div>
      <div className="mt-3 max-w-xs text-sm leading-relaxed text-text-3">
        请确认你在 cnmooc.sjtu.cn（好大学在线）有「正在学习」的课程。
      </div>
    </div>
  )
})
