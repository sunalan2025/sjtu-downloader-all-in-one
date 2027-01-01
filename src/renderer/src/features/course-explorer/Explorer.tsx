import { useToast } from '../../hooks/useToast'
import { Toast } from '../../components/Toast'
import { cloneElement, memo, useMemo, useEffect, useRef, useState, useCallback, type ReactElement } from 'react'
import { useShallow } from 'zustand/shallow'
import { NetdiskViewModeSwitch } from '../../components/DownloadUI'
import { Toolbar } from '../../components/ui'
import { IconArrowLeft, IconArrowRight, IconArrowUp } from '../../components/Icons'
import { useAppStore } from '../../store/app'
import { estimateResourceSize, getDownloadActionLabels } from '@shared/utils'
import { FloatingCommandIsland, type FloatingCommandIslandProps, type VideoPerspective, type CategorySelectionState } from '../../components/FloatingCommandIsland'
import { computeBatchStats } from '../../download/progress'
import { collectDeduplicatedSummaryTargets, runBatchAiSummaries } from '../../download/batch-ai-summary'
import { NetdiskCourseExplorerProps, resolveCategoryChipKey, type NetdiskFileItem } from './model'
import { FileDetailInspector } from './Inspectors'
import { LecturePreviewModal } from './LecturePreviewModal'
import { Dialog } from '../../components/ui'
import { ColumnView } from './ColumnView'
import { ListView } from './ListView'
import { GridView } from './GridView'
import { useVisibleCourses } from './useVisibleCourses'
import { CourseMenuContext, type CourseMenuEntry } from './Selection'
import type { MenuAction } from '../file-manager/ContextMenu'
import { copyFileText, isAudioFile, matchesFile, type FileInfo, type FileKind } from '../file-manager/files'
import { fileKindOptions } from '../file-manager/DirectoryFilter'
import { PropertiesDialog } from '../file-manager/PropertiesDialog'
import { useNavigationHistory } from '../file-manager/useNavigationHistory'
import { useClickOutside } from '../../hooks/useClickOutside'

const courseNameCollator = new Intl.Collator('zh-CN', { numeric: true })

export function shouldConsumeJumpTarget(
  target: { tab?: string; courseId?: number | string; query?: string } | null | undefined,
  activeTab: string,
  navCourseId?: number | string
): boolean {
  if (!target?.query) return false
  if (target.tab && target.tab !== activeTab) return false
  if (target.courseId !== undefined && String(target.courseId) !== String(navCourseId)) return false
  return true
}

function ExplorerFloatingIsland({
  hasSelectedItems,
  children
}: {
  hasSelectedItems: boolean
  children: ReactElement<FloatingCommandIslandProps>
}) {
  const storeDownloading = useAppStore(s => s.downloading)
  const batchProgress = useAppStore(
    useShallow(s => {
      if (!s.downloading || s.batchTaskIds.length === 0) return undefined
      const isBoth = s.downloadMode === 'both'
      return computeBatchStats(s.batchTaskIds, s.progress, s.cloudLinkedIds, isBoth)
    })
  )
  if (!hasSelectedItems && !storeDownloading) return null
  return cloneElement(children, { batchProgress })
}

const sortOptions: Array<{ value: 'name' | 'size' | 'modified'; label: string }> = [
  { value: 'name', label: '按名称' },
  { value: 'size', label: '按大小' },
  { value: 'modified', label: '按日期' }
]

// ─────────────────────────────────────────────────────────────
// NetdiskCourseExplorer Component
// ─────────────────────────────────────────────────────────────

export const NetdiskCourseExplorer = memo(function NetdiskCourseExplorer({
  courses: sourceCourses,
  viewMode,
  navState,
  onNavigate: navigateTo,
  emptyPlaceholder,
  groupByTerm = true,
  onDownloadSingle,
  onDownloadEntries,
  onDownloadCourse,
  onStartDownload,
  perspective,
  onPerspectiveChange,
  hasPptPdf,
  onTogglePptPdf,
  downloadMode: _downloadMode,
  onViewModeChange,
  hideCategoryChips,
  emptySearchPlaceholder,
  toolbarLeading,
  toolbarStatus,
  toolbarControls,
  moreMenuExtra,
  hasActiveExtraFilter = false
}: NetdiskCourseExplorerProps) {
  const [detailFile, setDetailFile] = useState<NetdiskFileItem | null>(null)
  const [previewTarget, setPreviewTarget] = useState<{
    item: NetdiskFileItem
    initialTab?: 'transcript' | 'official' | 'ai'
  } | null>(null)
  const [batchSummarizing, setBatchSummarizing] = useState(false)
  const [includeAiSummary, setIncludeAiSummary] = useState(false)
  const globalSearchQuery = useAppStore(s => s.globalSearchQuery)
  const setGlobalSearchQuery = useAppStore(s => s.setGlobalSearchQuery)
  const activeTab = useAppStore(s => s.activeTab)
  const librarySearchEntries = useAppStore(s => s.librarySearchEntries)
  const [subscribingCourse, setSubscribingCourse] = useState(false)
  const activeSearchInSubdir =
    viewMode === 'column' ? Boolean(navState.courseId) : navState.level !== 'root'
  const query = activeSearchInSubdir ? globalSearchQuery : ''
  const [kind, setKind] = useState<FileKind>('all')
  const [sort, setSort] = useState<'name' | 'size' | 'modified'>('name')
  const [descending, setDescending] = useState(false)
  const [properties, setProperties] = useState<FileInfo[] | null>(null)
  const [toolbarMoreOpen, setToolbarMoreOpen] = useState(false)
  const toolbarMoreRef = useRef<HTMLDivElement>(null)
  useClickOutside(toolbarMoreRef, () => setToolbarMoreOpen(false), { enabled: toolbarMoreOpen })

  const courses = useMemo(() => sourceCourses.map(course => {
    const isTargetCourse = String(course.id) === String(navState.courseId)
    const normalizedCourseQuery = isTargetCourse && (viewMode === 'column' ? !navState.categoryId : navState.level === 'course')
      ? query.trim().toLowerCase()
      : ''
    const fileExtraText = (item: NetdiskFileItem): string =>
      [item.details, item.assignmentMeta?.dueAt].filter(Boolean).join(' ')
    const nextCategories = course.categories
      .filter(category => {
        if (!normalizedCourseQuery) return true
        const catMatch = normalizedCourseQuery
          .split(/\s+/)
          .filter(Boolean)
          .every(term => category.name.toLowerCase().includes(term))
        if (catMatch) return true
        return category.items.some(item =>
          matchesFile({ ...item, modified: item.date }, normalizedCourseQuery, 'all', fileExtraText(item))
        )
      })
      .map(category => {
        if (!isTargetCourse || category.id !== navState.categoryId) return category
        const filtered = category.items.filter(item => matchesFile({ ...item, modified: item.date }, query, kind, fileExtraText(item)))
        const dir = descending ? -1 : 1
        const sortedItems = sort === 'modified'
          ? filtered
              .map(item => ({ item, ts: Date.parse(item.date ?? '') || 0 }))
              .sort((a, b) => ((a.ts - b.ts) || courseNameCollator.compare(a.item.name, b.item.name)) * dir)
              .map(entry => entry.item)
          : filtered.sort((a, b) => {
              const difference = sort === 'size' ? (a.size ?? 0) - (b.size ?? 0) : courseNameCollator.compare(a.name, b.name)
              return (difference || courseNameCollator.compare(a.name, b.name)) * dir
            })
        return {
          ...category,
          items: sortedItems
        }
      })
    return { ...course, categories: nextCategories }
  }), [sourceCourses, viewMode, navState.level, navState.courseId, navState.categoryId, query, kind, sort, descending])
  const viewportRef = useVisibleCourses(courses, `${viewMode}:${navState.level}:${navState.courseId ?? ''}:${groupByTerm}`)
  const pendingJumpTarget = useAppStore(s => s.pendingJumpTarget)
  const setPendingJumpTarget = useAppStore(s => s.setPendingJumpTarget)
  useEffect(() => {
    if (!shouldConsumeJumpTarget(pendingJumpTarget, activeTab, navState.courseId) || !pendingJumpTarget?.query) return
    const qLower = pendingJumpTarget.query.trim().toLowerCase()
    const matchedCourse = sourceCourses.find(c => String(c.id) === String(navState.courseId))
    if (matchedCourse && qLower && ((viewMode !== 'column' && navState.level === 'course') || (viewMode === 'column' && !navState.categoryId))) {
      const matchedCat = matchedCourse.categories.find(cat =>
        cat.items.some(it => it.name.toLowerCase().includes(qLower))
      )
      if (matchedCat) {
        navigateTo({ level: 'category', courseId: matchedCourse.id, categoryId: matchedCat.id })
      }
    }
    setGlobalSearchQuery(pendingJumpTarget.query)
    setPendingJumpTarget(null)
  }, [pendingJumpTarget, activeTab, navState.courseId, navState.level, navState.categoryId, sourceCourses, viewMode, navigateTo, setGlobalSearchQuery, setPendingJumpTarget])
  const onNavigate: NetdiskCourseExplorerProps['onNavigate'] = next => {
    setDetailFile(null)
    setPreviewTarget(null)
    if (!useAppStore.getState().pendingJumpTarget) {
      setGlobalSearchQuery('')
    }
    setKind('all')
    navigateTo(next)
  }
  const historyScope = useMemo(() => JSON.stringify(sourceCourses.map(course => course.id)), [sourceCourses])
  const history = useNavigationHistory(navState, onNavigate, historyScope)
  const filterChanged = () => {
    setDetailFile(null)
    setPreviewTarget(null)
  }
  const storeDownloadMode = useAppStore(s => s.downloadMode)
  const effectiveStoreMode = typeof useAppStore.getState === 'function' ? useAppStore.getState().downloadMode : storeDownloadMode
  const currentDownloadMode = _downloadMode ?? effectiveStoreMode ?? storeDownloadMode ?? 'local'
  // 当前处于的课程对象
  const currentCourse = useMemo(() => {
    if (!navState?.courseId) return undefined
    return courses.find(c => String(c.id) === String(navState.courseId))
  }, [courses, navState?.courseId])

  // 当前处于的分类对象
  const currentCategory = useMemo(() => {
    if (!currentCourse || !navState.categoryId) return undefined
    return currentCourse.categories.find(cat => cat.id === navState.categoryId)
  }, [currentCourse, navState.categoryId])

  // 在 Column 分栏视图下，当前活跃选中的课程与分类（严格单层步进，未点击时不默认预选 courses[0]）
  const columnActiveCourse = useMemo(() => {
    return currentCourse
  }, [currentCourse])

  const columnActiveCategory = useMemo(() => {
    if (!columnActiveCourse || !navState.categoryId) return undefined
    return columnActiveCourse.categories.find(cat => cat.id === navState.categoryId)
  }, [columnActiveCourse, navState.categoryId])

  const globalPerspective = useAppStore(s => s.videoPerspectivePreference)
  const globalVideoQuality = useAppStore(s => s.videoQualityOption)
  const isAudioOnly = globalVideoQuality === 'audio_only' || globalPerspective === 'audio'

  const lastEnteredCourseIdRef = useRef<number | string | null>(null)

  // Column 模式下仅在选中的课程 ID 变化时触发进入加载（阻断每帧重新触发的死循环）
  useEffect(() => {
    if (viewMode === 'column' && columnActiveCourse?.id) {
      if (lastEnteredCourseIdRef.current !== columnActiveCourse.id) {
        lastEnteredCourseIdRef.current = columnActiveCourse.id
        columnActiveCourse.onEnter?.()
      }
    } else if (viewMode !== 'column') {
      lastEnteredCourseIdRef.current = null
    }
  }, [viewMode, columnActiveCourse])

  // 导航路径上下文（用于与交大云盘完全一致的 Finder 单行面包屑与「上一级」按钮）
  const targetCourseForBar = viewMode === 'column' ? columnActiveCourse : currentCourse
  const targetCategoryForBar = viewMode === 'column' ? columnActiveCategory : currentCategory
  const canNavigateUp = viewMode === 'column'
    ? Boolean(columnActiveCategory || columnActiveCourse)
    : navState.level !== 'root'

  const handleNavigateUp = () => {
    if (viewMode === 'column') {
      if (columnActiveCategory && columnActiveCourse) {
        onNavigate({ level: 'course', courseId: columnActiveCourse.id })
      } else if (columnActiveCourse) {
        onNavigate({ level: 'root' })
      }
      return
    }
    if (navState.level === 'category' && currentCourse) {
      onNavigate({ level: 'course', courseId: currentCourse.id })
    } else if (navState.level !== 'root') {
      onNavigate({ level: 'root' })
    }
  }

  // 全局 Toast 提示状态（统一收口至 useToast）
  const { toast, showToast, hideToast } = useToast(2500)

  const isSingleCourse = navState.level !== 'root' && !!currentCourse

  // 动作岛统计汇总与体积估算
  const selectedStats = useMemo(() => {
    let courseCount = 0
    let categoryCount = 0
    let totalItems = 0
    let filesCount = 0
    let videoCount = 0
    let assignCount = 0
    let pptCount = 0
    let fileBytes = 0

    // 统计选中课程数
    for (const c of courses) {
      if (c.state === 'all' || c.state === 'some') {
        courseCount++
      }
    }

    // 统计当前课程内选中的分类数
    if (currentCourse) {
      for (const cat of currentCourse.categories) {
        if (cat.state === 'all' || cat.state === 'some') {
          categoryCount++
        }
      }
    }

    const selectedPreviewCandidates: NetdiskFileItem[] = []
    const relevantCourses = isSingleCourse ? [currentCourse!] : courses
    for (const c of relevantCourses) {
      for (const cat of c.categories) {
        const chipKey = resolveCategoryChipKey(cat)

        for (const item of cat.items) {
          if (item.selected) {
            totalItems++
            if (item.lecturePreview && !item.disabled) {
              selectedPreviewCandidates.push(item)
            }
            if (chipKey === 'files') {
              filesCount++
              fileBytes += item.size || 0
            } else if (chipKey === 'videos') {
              videoCount++
            } else if (chipKey === 'assignments') {
              assignCount++
            } else if (chipKey === 'pptPdf') {
              pptCount++
            }
          }
        }

        // 未展开/未扫描分类兜底：若勾选了该分类但尚未拉取具体 items，计入 1 项
        if (cat.items.length === 0 && (cat.state === 'all' || cat.state === 'some')) {
          totalItems++
          if (chipKey === 'files') filesCount++
          else if (chipKey === 'videos') videoCount++
          else if (chipKey === 'assignments') assignCount++
          else if (chipKey === 'pptPdf') pptCount++
        }
      }

      // 未扫描课程兜底
      if (c.categories.length === 0 && (c.state === 'all' || c.state === 'some')) {
        totalItems += c.itemCount || 1
        fileBytes += c.totalBytes || 0
        filesCount += c.itemCount || 1
      }
    }

    const effectivePerspective: VideoPerspective = isAudioOnly
      ? 'audio'
      : (perspective ?? currentCourse?.perspective ?? globalPerspective ?? 'teacher')

    const estimated = estimateResourceSize({
      fileBytes,
      videoCount,
      perspective: effectivePerspective,
      hasAssignments: assignCount > 0,
      assignmentCount: assignCount,
      hasPptPdf: pptCount > 0,
      pptPdfCount: pptCount
    })

    const summaryTargets = collectDeduplicatedSummaryTargets(selectedPreviewCandidates)

    return {
      courseCount,
      categoryCount,
      totalItems,
      formattedSize: estimated.formattedSize,
      totalBytes: estimated.totalBytes,
      filesCount,
      videoCount,
      assignCount,
      pptCount,
      summaryTargets,
      isSingleCourse,
      effectivePerspective
    }
  }, [courses, isSingleCourse, currentCourse, perspective, isAudioOnly, globalPerspective])

  // 动作岛分类过滤芯片勾选状态（根视图下严格收口至当前已勾选的课程）
  const categorySelectionState = useMemo<CategorySelectionState>(() => {
    const targetCourses = isSingleCourse
      ? (currentCourse ? [currentCourse] : [])
      : courses.filter(c => c.state !== 'none')
    let hasFiles = false
    let hasVideos = false
    let hasAssignments = false
    let hasPptPdf = false

    for (const c of targetCourses) {
      for (const cat of c.categories) {
        if (cat.state !== 'none') {
          const chipKey = resolveCategoryChipKey(cat)
          if (chipKey === 'files') hasFiles = true
          else if (chipKey === 'videos') hasVideos = true
          else if (chipKey === 'assignments') hasAssignments = true
          else if (chipKey === 'pptPdf') hasPptPdf = true
        }
      }
    }

    return {
      files: hasFiles,
      videos: hasVideos,
      assignments: hasAssignments,
      pptPdf: hasPptPdf
    }
  }, [courses, isSingleCourse, currentCourse])

  const handleToggleIslandCategory = useCallback(
    (catKey: 'files' | 'videos' | 'assignments' | 'pptPdf') => {
      const targetCourses = isSingleCourse
        ? (currentCourse ? [currentCourse] : [])
        : courses.filter(c => c.state !== 'none')
      if (targetCourses.length === 0) return

      const nextOn = !categorySelectionState[catKey]

      for (const c of targetCourses) {
        const matchedCategories = c.categories.filter(k => resolveCategoryChipKey(k) === catKey)
        if (c.onToggleCategory) {
          c.onToggleCategory(catKey, nextOn)
        } else if (matchedCategories.length > 0) {
          for (const cat of matchedCategories) {
            if ((nextOn && cat.state !== 'all') || (!nextOn && cat.state !== 'none')) {
              cat.onToggle()
            }
          }
        }
      }
    },
    [isSingleCourse, currentCourse, courses, categorySelectionState]
  )

  const handleClearSelection = useCallback(() => {
    setIncludeAiSummary(false)
    if (isSingleCourse && currentCourse) {
      if (currentCourse.state !== 'none') currentCourse.onToggle()
    } else {
      for (const c of courses) {
        if (c.state !== 'none') c.onToggle()
      }
    }
  }, [isSingleCourse, currentCourse, courses])

  const triggerBatchAiSummaries = useCallback(() => {
    if (batchSummarizing || selectedStats.summaryTargets.length === 0) return
    setBatchSummarizing(true)
    showToast(`已启动 ${selectedStats.summaryTargets.length} 项批量 AI 总结，可在传输中心查看进度`, 'info')
    void runBatchAiSummaries(selectedStats.summaryTargets)
      .then(res => {
        if (res.failed === 0 && res.done > 0) {
          showToast(`已完成 ${res.done} 份 AI 课堂总结 (.md)，可在传输中心直接打开`, 'success')
        } else if (res.done > 0) {
          showToast(`AI 总结完成 ${res.done} 份，失败 ${res.failed} 份（${res.firstError || '请查看传输中心'}）`, 'info')
        } else if (res.firstError) {
          showToast(`批量 AI 总结失败：${res.firstError}`, 'info')
        }
      })
      .finally(() => setBatchSummarizing(false))
  }, [batchSummarizing, selectedStats.summaryTargets, showToast])

  const handleStartDownload = useCallback(() => {
    const shouldAlsoRunAi =
      includeAiSummary &&
      selectedStats.summaryTargets.length > 0 &&
      !(useAppStore.getState().autoAiSummaryForAudited && selectedStats.summaryTargets.every(t => t.preview.platform === 'audited'))

    // [Bug Fix] 原兜底链 course.onDownload → onDownloadCourse → courses[0].onDownload
    // 在旁听/好大学页三环皆空 → 岛的主按钮点击无任何反应。改为优先走页面级
    // onStartDownload 提交函数（各页 onDownload），仅 Column 视图 inspector 走
    // onDownloadCourse / course.onDownload（那两个视图不挂岛）。
    if (onStartDownload) {
      onStartDownload()
      if (shouldAlsoRunAi) triggerBatchAiSummaries()
      return
    }
    if (isSingleCourse && currentCourse?.onDownload) {
      currentCourse.onDownload()
    } else if (onDownloadCourse && currentCourse) {
      onDownloadCourse(currentCourse)
    } else {
      const selCourses = courses.filter(c => c.state !== 'none')
      if (selCourses.length > 0) {
        selCourses.forEach(c => {
          if (c.onDownload) {
            c.onDownload()
          } else if (onDownloadCourse) {
            onDownloadCourse(c)
          }
        })
      }
      // 兜底链末环（courses[0]?.onDownload?.()）删除：单课程下载是 inspector 的职责，
      // 岛是批量提交入口，无回调可用时保持静默而非随机下载列表第一门课。
    }
    if (shouldAlsoRunAi) triggerBatchAiSummaries()
  }, [includeAiSummary, selectedStats.summaryTargets, onStartDownload, isSingleCourse, currentCourse, onDownloadCourse, courses, triggerBatchAiSummaries])

  if (courses.length === 0 && !emptySearchPlaceholder) {
    return <div className="h-full w-full">{emptyPlaceholder}</div>
  }

  const menuActions = (entries: CourseMenuEntry[]): MenuAction[] => {
    const labels = getDownloadActionLabels(currentDownloadMode)
    const info: FileInfo[] = entries.map(entry => {
      const owner = entry.kind === 'course' ? entry.item : entry.kind === 'category' ? currentCourse : sourceCourses.find(course => course.categories.some(category => category.items.some(item => item.id === entry.item.id)))
      const category = entry.kind === 'file' ? owner?.categories.find(category => category.items.some(item => item.id === entry.item.id)) : undefined
      return { name: entry.item.name, path: `课程资源:/${[owner?.term, owner?.name, category?.name, entry.kind !== 'course' ? entry.item.name : null].filter(Boolean).join('/')}`, directory: entry.kind !== 'file', size: entry.kind === 'file' ? entry.item.size : undefined, modified: entry.kind === 'file' ? entry.item.date : undefined }
    })
    const copy = (text: string) => { void copyFileText(text).then(() => showToast('已复制')).catch(() => showToast('复制失败，请检查剪贴板权限', 'error')) }
    return [{ id: 'download', label: `${currentDownloadMode === 'cloud' ? '转存到云盘' : labels.verb}${entries.length > 1 ? `（${entries.length} 项）` : ''}`, run: () => {
      if (entries.length === 1 && entries[0].kind === 'file') {
        const file = entries[0].item
        const owner = courses.find(course => course.categories.some(category => category.items.some(item => item.id === file.id)))
        const category = owner?.categories.find(category => category.items.some(item => item.id === file.id))
        if (file.onDownloadSingle) file.onDownloadSingle()
        else if (file.onDownload) file.onDownload()
        else onDownloadSingle?.(file, owner, category)
      } else {
        const seenFileIds = new Set<string>()
        const resolvedFiles: NetdiskFileItem[] = []
        const pushFile = (f: NetdiskFileItem) => {
          if (!seenFileIds.has(f.id)) {
            seenFileIds.add(f.id)
            resolvedFiles.push(f)
          }
        }
        for (const entry of entries) {
          if (entry.kind === 'file') pushFile(entry.item)
          else if (entry.kind === 'category') entry.item.items.forEach(pushFile)
          else if (entry.kind === 'course') entry.item.categories.forEach(cat => cat.items.forEach(pushFile))
        }
        if (onDownloadEntries && resolvedFiles.length > 0) {
          onDownloadEntries(resolvedFiles)
        } else if (entries.length === 1 && entries[0].kind === 'course') {
          const targetCourse = entries[0].item
          if (targetCourse.onDownload) targetCourse.onDownload()
          else if (onDownloadCourse) onDownloadCourse(targetCourse)
          else showToast('该课程暂无可下载资源', 'info')
        } else if (resolvedFiles.length === 0) {
          showToast('所选项目暂无可下载资源', 'info')
        } else {
          handleStartDownload()
        }
      }
    } },
    { id: 'copy-name', label: '复制名称', divider: true, run: () => copy(info.map(file => file.name).join('\n')) },
    { id: 'copy-path', label: '复制目录路径', run: () => copy(info.map(file => file.path).join('\n')) },
    { id: 'properties', label: '属性', run: () => setProperties(info) }]
  }

  const hasMoreActive = kind !== 'all' || sort !== 'name' || descending || hasActiveExtraFilter

  return (
    <CourseMenuContext.Provider value={menuActions}>
    <div ref={viewportRef} className="ui-page" onKeyDown={history.onKeyDown}>
      {/* 对齐交大云盘的单行 Finder 工具栏：导航控制 + 面包屑 + 视图切换 + 智能搜索 + 「⋯」更多菜单 */}
      <Toolbar data-testid="course-finder-toolbar" className="flex-nowrap justify-between gap-2 px-4 py-2 sticky top-0 z-30 no-drag">
        {/* 左侧：macOS Finder 风格导航按钮 + 路径面包屑 + 可选根目录前置控件 */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-bd bg-surface-2 p-0.5 shadow-2xs">
            <button
              type="button"
              disabled={!history.canBack}
              onClick={history.back}
              title="后退 (Alt+←)"
              aria-label="后退"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-1 transition-colors hover:bg-surface-1 active:scale-95 disabled:text-text-3/65 disabled:pointer-events-none cursor-pointer"
            >
              <IconArrowLeft size={15} />
            </button>
            <button
              type="button"
              disabled={!history.canForward}
              onClick={history.forward}
              title="前进 (Alt+→)"
              aria-label="前进"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-1 transition-colors hover:bg-surface-1 active:scale-95 disabled:text-text-3/65 disabled:pointer-events-none cursor-pointer"
            >
              <IconArrowRight size={15} />
            </button>
            <span className="mx-0.5 h-3.5 w-px bg-bd" aria-hidden="true" />
            <button
              type="button"
              disabled={!canNavigateUp}
              onClick={handleNavigateUp}
              title="返回上一级"
              aria-label="返回上一级"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-1 transition-colors hover:bg-surface-1 active:scale-95 disabled:text-text-3/65 disabled:pointer-events-none cursor-pointer"
            >
              <IconArrowUp size={15} />
            </button>
          </div>

          <nav aria-label="课程路径" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-xs select-none">
            <button
              type="button"
              className={`shrink-0 rounded-md px-2 py-1 transition-colors hover:bg-surface-2 cursor-pointer ${
                !targetCourseForBar ? 'font-semibold text-text-1' : 'text-text-2'
              }`}
              onClick={() => onNavigate({ level: 'root' })}
            >
              全部课程
            </button>
            {targetCourseForBar && (
              <span className="flex min-w-0 shrink-0 items-center gap-0.5">
                <span className="text-text-4">›</span>
                <button
                  type="button"
                  className={`max-w-44 truncate rounded-md px-2 py-1 transition-colors hover:bg-surface-2 cursor-pointer ${
                    !targetCategoryForBar || (viewMode !== 'column' && navState.level !== 'category')
                      ? 'font-semibold text-text-1'
                      : 'text-text-2'
                  }`}
                  title={targetCourseForBar.name}
                  onClick={() => onNavigate({ level: 'course', courseId: targetCourseForBar.id })}
                >
                  {targetCourseForBar.name}
                </button>
              </span>
            )}
            {targetCategoryForBar && (viewMode === 'column' || navState.level === 'category') && (
              <span className="flex min-w-0 shrink-0 items-center gap-0.5">
                <span className="text-text-4">›</span>
                <button
                  type="button"
                  className="max-w-44 truncate rounded-md px-2 py-1 font-semibold text-text-1 transition-colors hover:bg-surface-2 cursor-default"
                  title={targetCategoryForBar.name}
                >
                  {targetCategoryForBar.name}
                </button>
              </span>
            )}
          </nav>

          {toolbarLeading && <div className="shrink-0">{toolbarLeading}</div>}
        </div>

        {/* 右侧：状态提示 + 一键加入资源库 + 下载控制 + 视图切换 + 「⋯」更多菜单 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {toolbarStatus}
          {targetCourseForBar && (activeTab === 'canvas' || activeTab === 'audited' || activeTab === 'cnmooc') && (() => {
            const subCourseKey = `${activeTab}:${targetCourseForBar.id}`
            const alreadySubscribed = librarySearchEntries.some(e => e.courseKey === subCourseKey)
            return (
              <button
                type="button"
                disabled={subscribingCourse || alreadySubscribed}
                onClick={async () => {
                  if (!window.api?.backup?.saveSubscription || subscribingCourse || alreadySubscribed) return
                  setSubscribingCourse(true)
                  try {
                    const st = useAppStore.getState()
                    const res = await window.api.backup.saveSubscription({
                      course: {
                        key: subCourseKey,
                        source: activeTab,
                        id: String(targetCourseForBar.id),
                        name: targetCourseForBar.name,
                        term: targetCourseForBar.term
                      },
                      selection: {
                        files: true,
                        videos: activeTab !== 'canvas',
                        perspective: st.videoPerspectivePreference === 'ppt' ? 'ppt' : 'teacher'
                      },
                      options: {
                        mode: st.downloadMode,
                        localDestRoot: st.localDestRoot,
                        cloudDestRoot: st.cloudDestRoot,
                        namingTemplate: st.namingTemplate,
                        conflictStrategy: st.fileConflictStrategy,
                        privateWorker: st.privateWorkerConfig
                      },
                      enabled: true,
                      autoDownload: false,
                      intervalMinutes: 30
                    })
                    if (res.ok) {
                      if (!st.librarySearchEntries.some(e => e.courseKey === subCourseKey)) {
                        st.setLibrarySearchEntries([
                          ...st.librarySearchEntries,
                          {
                            key: subCourseKey,
                            courseKey: subCourseKey,
                            courseName: targetCourseForBar.name,
                            platform: activeTab,
                            itemCount: targetCourseForBar.itemCount || 0,
                            hasUpdates: false
                          }
                        ])
                      }
                      showToast('已加入资源库自动同步')
                    } else {
                      showToast(res.error || '加入资源库失败', 'error')
                    }
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '加入资源库失败', 'error')
                  } finally {
                    setSubscribingCourse(false)
                  }
                }}
                title={alreadySubscribed ? '该课程已在资源库订阅自动同步' : '加入资源库自动同步，随时跟踪课件更新'}
                className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-2xs font-medium transition-colors whitespace-nowrap ${
                  alreadySubscribed
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 cursor-default'
                    : 'border-bd bg-surface-2 text-text-2 hover:border-accent/45 hover:text-accent cursor-pointer'
                }`}
              >
                <span>{alreadySubscribed ? '已在资源库 ✓' : subscribingCourse ? '加入中…' : '+ 加入资源库'}</span>
              </button>
            )
          })()}
          {toolbarControls}
          {onViewModeChange && (
            <NetdiskViewModeSwitch mode={viewMode} onChange={onViewModeChange} />
          )}

          <div ref={toolbarMoreRef} className="relative">
            <button
              type="button"
              onClick={() => setToolbarMoreOpen(v => !v)}
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={toolbarMoreOpen}
              title="排序、筛选与更多操作"
              className={`relative inline-flex h-8 w-8 items-center justify-center rounded-lg border text-sm font-semibold transition-colors cursor-pointer select-none ${
                toolbarMoreOpen
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-bd bg-surface-2 text-text-2 hover:border-bd-strong hover:bg-surface-1 hover:text-text-1'
              }`}
            >
              ⋯
              {hasMoreActive && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
              )}
            </button>
            {toolbarMoreOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 mt-1.5 w-56 rounded-xl border border-bd bg-surface-1/98 p-1.5 shadow-xl backdrop-blur-xl animate-fadeIn text-xs"
              >
                <div className="px-2 py-1 text-2xs font-medium text-text-4">排序方式</div>
                {sortOptions.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={sort === opt.value}
                    onClick={() => setSort(opt.value)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 cursor-pointer"
                  >
                    <span>{opt.label}</span>
                    {sort === opt.value && <span className="text-accent font-semibold">✓</span>}
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setDescending(v => !v)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-text-2 transition-colors hover:bg-surface-2 hover:text-text-1 cursor-pointer"
                >
                  <span>排序方向</span>
                  <span className="font-medium text-text-1">{descending ? '降序 ↓' : '升序 ↑'}</span>
                </button>

                <div className="my-1 border-t border-bd" />
                <div className="flex items-center justify-between px-2 py-1 text-2xs font-medium text-text-4">
                  <span>文件类型</span>
                  {kind !== 'all' && (
                    <button
                      type="button"
                      onClick={() => {
                        filterChanged()
                        setKind('all')
                      }}
                      className="text-accent hover:underline cursor-pointer"
                    >
                      重置
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1 px-1 pb-1">
                  {fileKindOptions.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={kind === opt.value}
                      onClick={() => {
                        filterChanged()
                        setKind(opt.value)
                      }}
                      className={`rounded-md px-2 py-1 text-left transition-colors cursor-pointer ${
                        kind === opt.value
                          ? 'bg-accent/12 font-semibold text-accent'
                          : 'text-text-2 hover:bg-surface-2 hover:text-text-1'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {moreMenuExtra && (
                  <>
                    <div className="my-1 border-t border-bd" />
                    {moreMenuExtra(() => setToolbarMoreOpen(false))}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </Toolbar>

      {/* 核心视图区域：依据 viewMode 呈现（带平滑渐入微缩放过渡动效，12px 适度呼吸微留白） */}
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden p-3">
        <div key={viewMode} className="h-full w-full animate-fadeIn">
          {courses.length === 0 ? (
            <div className="h-full w-full">{emptySearchPlaceholder ?? emptyPlaceholder}</div>
          ) : viewMode === 'column' ? (
            <ColumnView
              courses={courses}
              activeCourse={columnActiveCourse}
              activeCategory={columnActiveCategory}
              onSelectCourse={c => {
                if (lastEnteredCourseIdRef.current !== c.id) {
                  lastEnteredCourseIdRef.current = c.id
                  c.onEnter?.()
                }
                onNavigate({
                  level: 'course',
                  courseId: c.id
                })
              }}
              onSelectCategory={cat => {
                if (columnActiveCourse) {
                  onNavigate({
                    level: 'category',
                    courseId: columnActiveCourse.id,
                    categoryId: cat.id
                  })
                }
              }}
              groupByTerm={groupByTerm}
              onDownloadSingle={onDownloadSingle}
              onDownloadCourse={onDownloadCourse}
              perspective={perspective}
              onPerspectiveChange={onPerspectiveChange}
              hasPptPdf={hasPptPdf}
              onTogglePptPdf={onTogglePptPdf}
              hasSelection={selectedStats.totalItems > 0}
              downloadMode={currentDownloadMode}
            />
          ) : viewMode === 'list' ? (
            <ListView
              courses={courses}
              currentCourse={currentCourse}
              currentCategory={currentCategory}
              navState={navState}
              onNavigate={onNavigate}
              groupByTerm={groupByTerm}
              onDownloadSingle={onDownloadSingle}
              onInspectFile={setDetailFile}
              onPreviewLecture={item =>
                setPreviewTarget({
                  item,
                  initialTab: item.lecturePreview?.platform === 'audited' ? 'ai' : undefined
                })
              }
              onDownloadCourse={onDownloadCourse}
              perspective={perspective}
              onPerspectiveChange={onPerspectiveChange}
              showToast={showToast}
              hasSelection={selectedStats.totalItems > 0}
              downloadMode={currentDownloadMode}
            />
          ) : (
            <GridView
              courses={courses}
              currentCourse={currentCourse}
              currentCategory={currentCategory}
              navState={navState}
              onNavigate={onNavigate}
              groupByTerm={groupByTerm}
              onDownloadSingle={onDownloadSingle}
              onInspectFile={setDetailFile}
              onPreviewLecture={item =>
                setPreviewTarget({
                  item,
                  initialTab: item.lecturePreview?.platform === 'audited' ? 'ai' : undefined
                })
              }
              onDownloadCourse={onDownloadCourse}
              perspective={perspective}
              onPerspectiveChange={onPerspectiveChange}
              showToast={showToast}
              hasSelection={selectedStats.totalItems > 0}
              downloadMode={currentDownloadMode}
            />
          )}
        </div>
      </div>

      {/* 底部浮动命令动作岛 (选中项 > 0 或本轮批量下载进行中)。
          batchProgress 订阅下沉至 ExplorerFloatingIsland，避免高频进度帧重绘整个 Explorer。 */}
      <ExplorerFloatingIsland hasSelectedItems={selectedStats.totalItems > 0}>
        <FloatingCommandIsland
          selectedSummary={{
            courseCount: selectedStats.courseCount,
            categoryCount: selectedStats.categoryCount,
            totalItems: selectedStats.totalItems,
            formattedSize: selectedStats.formattedSize,
            filesCount: selectedStats.filesCount,
            videoCount: selectedStats.videoCount,
            assignCount: selectedStats.assignCount,
            pptCount: selectedStats.pptCount
          }}
          isSingleCourse={selectedStats.isSingleCourse}
          hideCategoryChips={hideCategoryChips}
          categorySelection={categorySelectionState}
          onToggleCategory={handleToggleIslandCategory}
          perspective={selectedStats.effectivePerspective ?? perspective ?? currentCourse?.perspective}
          onStartDownload={handleStartDownload}
          onClearSelection={handleClearSelection}
          includeAiSummary={includeAiSummary}
          onToggleIncludeAiSummary={() => setIncludeAiSummary(v => !v)}
          summarizableCount={selectedStats.summaryTargets.length}
          batchSummarizing={batchSummarizing}
          onBatchAiSummarize={triggerBatchAiSummaries}
          downloadMode={currentDownloadMode}
        />
      </ExplorerFloatingIsland>

      {/* Toast 提示浮条 */}
      {detailFile && <Dialog title={detailFile.academicDetail ? (currentCategory?.name || '详情') : '课件详情'} onClose={() => setDetailFile(null)}>
        <FileDetailInspector
          item={currentCategory?.items.find(item => item.id === detailFile.id) ?? detailFile}
          course={currentCourse}
          category={currentCategory}
          onClose={() => setDetailFile(null)}
          onDownloadSingle={onDownloadSingle}
          downloadMode={currentDownloadMode}
          inDialog
          onOpenPreview={target => {
            setDetailFile(null)
            setPreviewTarget({
              item: target,
              initialTab: target.lecturePreview?.platform === 'audited' ? 'ai' : undefined
            })
          }}
        />
      </Dialog>}
      <LecturePreviewModal
        open={Boolean(previewTarget)}
        onClose={() => setPreviewTarget(null)}
        title={previewTarget?.item.name || ''}
        preview={previewTarget?.item.lecturePreview}
        isAudio={previewTarget ? isAudioFile(previewTarget.item) : false}
        initialTab={previewTarget?.initialTab}
        onTriggerDownload={
          previewTarget && !previewTarget.item.disabled
            ? () => {
                const targetItem = previewTarget.item
                if (onDownloadSingle) onDownloadSingle(targetItem, currentCourse, currentCategory)
                else (targetItem.onDownloadSingle ?? targetItem.onDownload)?.()
              }
            : undefined
        }
      />
      <Toast toast={toast} onClose={hideToast} />
      {properties && <PropertiesDialog files={properties} onClose={() => setProperties(null)} />}
    </div>
    </CourseMenuContext.Provider>
  )
})
