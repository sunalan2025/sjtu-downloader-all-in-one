import { useState, useMemo, useEffect, useRef } from 'react'
import { useAppStore } from '../store/app'
import { ItemCheckbox, formatBytes } from '../components/DownloadUI'
import { FloatingDock } from '../components/FloatingDock'
import { formatDate, getParentDirDisplay, inferTransferCapabilities, sanitizeLocalDestRootPreference, simplifyCourseName, type TransferKind } from '../../../shared/utils'
import { aggregateTaskState } from '../download/progress'
import type { TransferSpeed } from '@shared/types'
import { useLibrarySnapshot } from '../features/resource-library/useLibrarySnapshot'
import { RecoverableTransfers } from '../features/transfers/RecoverableTransfers'
import { IconCheckCircle, IconClipboard, IconInbox } from '../components/Icons'
import { useToast } from '../hooks/useToast'
import { Toast } from '../components/Toast'

type KindFilter = 'all' | 'download' | 'upload' | 'worker'

function matchesTransferSearch(
  info: {
    fileName?: string
    courseName?: string
    filePath?: string
    cloudPath?: string
    storageMode?: string
    statusText?: string
  },
  searchQuery: string
): boolean {
  if (!searchQuery) return true
  const modeLabel =
    info.storageMode === 'server_local'
      ? '校内节点 服务器'
      : info.storageMode === 'cloudpan'
        ? '云盘'
        : '本地'
  const hay = [
    info.fileName,
    info.courseName,
    info.filePath,
    info.cloudPath,
    modeLabel,
    info.statusText
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return searchQuery.split(/\s+/).filter(Boolean).every(term => hay.includes(term))
}

/** 统一推导单条任务的简洁去向徽章（单卡片最多显示 1 个去向徽章，杜绝标签堆砌） */
function resolveDestinationBadge(opts: {
  storageMode?: string
  kind?: TransferKind
  isBoth?: boolean
  filePath?: string
  cloudPath?: string
}): { label: string; cls: string } {
  if (opts.storageMode === 'server_local' || opts.kind === 'worker-relay') {
    return {
      label: '校内节点',
      cls: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20'
    }
  }
  if (opts.isBoth || (opts.filePath && opts.cloudPath && opts.storageMode !== 'cloudpan')) {
    return {
      label: '本机 + 云盘',
      cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20'
    }
  }
  if (opts.kind === 'manual-upload') {
    return {
      label: '本机上传',
      cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20'
    }
  }
  if (opts.storageMode === 'cloudpan' || opts.kind === 'cloud-stream' || (opts.cloudPath && !opts.filePath)) {
    return {
      label: '交大云盘',
      cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20'
    }
  }
  return {
    label: '本机保存',
    cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
  }
}

export function TransferCenter(props?: { initialTab?: 'active' | 'failed' | 'history'; isActive?: boolean }) {
  const isActiveView = props?.isActive !== false
  const saved = useLibrarySnapshot('transfers')
  const storeHistory = useAppStore(s => s.downloadHistory)
  const removeHistoryItem = useAppStore(s => s.removeDownloadHistoryItem)
  const removeProgressItem = useAppStore(s => s.removeProgressItem)
  const clearHistory = useAppStore(s => s.clearDownloadHistory)
  const storeLocalDestRoot = useAppStore(s => s.localDestRoot)
  const storeProgress = useAppStore(s => s.progress)
  const storeCloudLinkedIds = useAppStore(s => s.cloudLinkedIds)
  const storeDownloadMode = useAppStore(s => s.downloadMode)
  const storeCanvasCourses = useAppStore(s => s.canvasCourses)
  const storeGlobalSearchQuery = useAppStore(s => s.globalSearchQuery)

  // 兼容服务端渲染(SSR / Vitest renderToStaticMarkup) 直接读取 Zustand 最新状态
  const snapshot = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null
  const history = snapshot?.downloadHistory ?? storeHistory
  const localDestRoot = snapshot?.localDestRoot ?? storeLocalDestRoot
  const progress = snapshot?.progress ?? storeProgress
  const cloudLinkedIds = snapshot?.cloudLinkedIds ?? storeCloudLinkedIds
  const downloadMode = snapshot?.downloadMode ?? storeDownloadMode
  const canvasCourses = snapshot?.canvasCourses ?? storeCanvasCourses
  const searchQuery = isActiveView ? (snapshot?.globalSearchQuery ?? storeGlobalSearchQuery ?? '').trim().toLowerCase() : ''

  const syncedTaskIdsRef = useRef<Set<string>>(new Set())

  const [speed, setSpeed] = useState<TransferSpeed>({ down: 0, up: 0 })
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [activePage, setActivePage] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [defaultDownloadsDir, setDefaultDownloadsDir] = useState<string>('')
  const { toast, showToast, hideToast } = useToast(3500)
  const [activeTab, setActiveTab] = useState<'active' | 'failed' | 'history'>(() => {
    if (props?.initialTab) return props.initialTab
    const prog = typeof useAppStore.getState === 'function' ? useAppStore.getState().progress : progress
    const hasActive = Object.values(prog).some(
      p =>
        (p.state === 'downloading' || p.state === 'pending' || p.state === 'paused') &&
        !p.taskId.endsWith('_cloud') &&
        !p.taskId.includes('_scan_')
    )
    if (hasActive) return 'active'
    const hist = typeof useAppStore.getState === 'function' ? useAppStore.getState().downloadHistory : history
    const hasFinished = Object.values(prog).some(
      p => (p.state === 'done' || p.state === 'skipped') && !p.taskId.endsWith('_cloud') && !p.taskId.includes('_scan_')
    )
    if (hist.length > 0 || hasFinished) return 'history'
    return 'active'
  })

  useEffect(() => {
    let mounted = true
    if (typeof window !== 'undefined' && window.api?.getDefaultDownloadsDir) {
      window.api
        .getDefaultDownloadsDir()
        .then(dir => {
          if (mounted && dir) setDefaultDownloadsDir(dir)
        })
        .catch(() => undefined)
    }
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (!isActiveView) return
    return window.api.download.onTransferSpeed(s => {
      setSpeed(prev => (prev.down === s.down && prev.up === s.up ? prev : s))
    })
  }, [isActiveView])

  // 预建 courseId -> 课程名 O(1) 索引，避免高频进度更新时对所有任务执行 O(N×M) 线性查找
  const courseNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const c of canvasCourses ?? []) {
      map.set(String(c.courseId), c.name)
    }
    return map
  }, [canvasCourses])

  const resolveTaskDisplay = (id: string, local: (typeof progress)[string], cloud: (typeof progress)[string] | undefined) => {
    let courseName = local.courseName || cloud?.courseName
    if (!courseName && courseNameById.size > 0) {
      const courseIdMatch = id.match(/_(\d+)(?:_|$)/)
      if (courseIdMatch) courseName = courseNameById.get(courseIdMatch[1])
    }

    let fileName = local.fileName || cloud?.fileName || local.filePath?.split(/[\\/]/).pop()
    if (!fileName || /^\d+$/.test(fileName) || fileName === id) {
      if (id.includes('_ppt_')) {
        fileName = '课堂讲义 (PPT/PDF)'
      } else if (id.includes('_assign_') || id.includes('_assignment_')) {
        fileName = '课程作业归档'
      } else if (id.includes('_transcript_')) {
        fileName = '课堂逐字稿与字幕'
      } else {
        fileName = id.split('_').pop() || id
      }
    }
    return { courseName, fileName }
  }

  // 轻量分桶：按状态切分活跃/失败/已完成条目，仅在需要渲染或首次同步历史时解析展示字段，避免 5000+ 任务高频全量重建
  const bucketedTasks = useMemo(() => {
    const activeEntries: Array<{
      taskId: string
      local: (typeof progress)[string]
      cloud: (typeof progress)[string] | undefined
      aggregate: ReturnType<typeof aggregateTaskState>
      capabilities: ReturnType<typeof inferTransferCapabilities>
    }> = []
    const failedEntries: Array<{
      taskId: string
      local: (typeof progress)[string]
      cloud: (typeof progress)[string] | undefined
      aggregate: ReturnType<typeof aggregateTaskState>
    }> = []
    const finishedEntries: Array<{
      taskId: string
      local: (typeof progress)[string]
      cloud: (typeof progress)[string] | undefined
      aggregate: ReturnType<typeof aggregateTaskState>
    }> = []

    for (const [id, local] of Object.entries(progress)) {
      if (id.endsWith('_cloud') || id.includes('_scan_')) continue
      const cloudId = downloadMode === 'both' ? cloudLinkedIds[id] : undefined
      const cloud = cloudId ? progress[cloudId] : undefined
      const aggregate = aggregateTaskState(local, cloud)
      const st = aggregate.state

      if (st === 'downloading' || st === 'pending' || st === 'paused') {
        const activeSource = aggregate.phase === 'uploading' && cloud ? cloud : local
        const capabilities =
          typeof inferTransferCapabilities === 'function'
            ? inferTransferCapabilities({
                taskId: id,
                transferKind: activeSource.transferKind,
                canPause: activeSource.canPause,
                resumeMode: activeSource.resumeMode,
                storageMode: activeSource.storageMode
              })
            : {
                kind: (id.startsWith('cloudpan_up_') ? 'manual-upload' : 'course-download') as TransferKind,
                kindLabel: id.startsWith('cloudpan_up_') ? '本机上传' : '课程下载',
                canPause: true,
                resumeMode: 'range' as const,
                resumeLabel: ''
              }
        activeEntries.push({ taskId: id, local, cloud, aggregate, capabilities })
      } else if (st === 'error') {
        failedEntries.push({ taskId: id, local, cloud, aggregate })
      } else if (st === 'done' || st === 'skipped') {
        finishedEntries.push({ taskId: id, local, cloud, aggregate })
      }
    }

    return { activeEntries, failedEntries, finishedEntries }
  }, [progress, cloudLinkedIds, downloadMode])

  const activeTasks = bucketedTasks.activeEntries

  const filteredActiveEntries = useMemo(() => {
    const byKind = kindFilter === 'all'
      ? activeTasks
      : kindFilter === 'download'
        ? activeTasks.filter(t => t.capabilities.kind === 'course-download')
        : kindFilter === 'upload'
          ? activeTasks.filter(
              t => t.capabilities.kind === 'manual-upload' || t.capabilities.kind === 'cloud-stream' || t.aggregate.phase === 'uploading'
            )
          : activeTasks.filter(t => t.capabilities.kind === 'worker-relay')
    if (!searchQuery) return byKind
    return byKind.filter(t => {
      const { courseName, fileName } = resolveTaskDisplay(t.taskId, t.local, t.cloud)
      const statusText = t.aggregate.state === 'paused' ? '已暂停' : t.aggregate.phase === 'uploading' ? '上传中' : '下载中 传输中'
      return matchesTransferSearch(
        {
          fileName,
          courseName,
          filePath: t.local.filePath || t.cloud?.filePath,
          cloudPath: t.local.cloudPath || t.cloud?.cloudPath,
          storageMode: t.local.storageMode || t.cloud?.storageMode,
          statusText
        },
        searchQuery
      )
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTasks, kindFilter, searchQuery, courseNameById])

  // 自动清理已离队或不再匹配筛选的选中 ID，保证计数精准
  const activeTaskIdSet = useMemo(() => new Set(filteredActiveEntries.map(t => t.taskId)), [filteredActiveEntries])
  const selectedActiveIds = useMemo(() => {
    const out: string[] = []
    for (const id of selectedIds) {
      if (activeTaskIdSet.has(id)) out.push(id)
    }
    return out
  }, [selectedIds, activeTaskIdSet])

  const failedTasks = useMemo(
    () =>
      bucketedTasks.failedEntries
        .map(({ taskId, local, cloud, aggregate }) => {
          const { courseName, fileName } = resolveTaskDisplay(taskId, local, cloud)
          return {
            taskId,
            fileName,
            courseName,
            storageMode: local.storageMode || cloud?.storageMode,
            aggregate
          }
        })
        .filter(t =>
          matchesTransferSearch(
            {
              fileName: t.fileName,
              courseName: t.courseName,
              storageMode: t.storageMode,
              statusText: '失败 异常'
            },
            searchQuery
          )
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bucketedTasks.failedEntries, courseNameById, searchQuery]
  )

  // 当「传输异常」清空时自动切回活跃或历史 Tab，避免停留在已消失的空视图
  useEffect(() => {
    if (activeTab === 'failed' && failedTasks.length === 0) {
      setActiveTab(activeTasks.length > 0 ? 'active' : 'history')
    }
  }, [activeTab, failedTasks.length, activeTasks.length])

  const recoverable = saved.data.recoverableTasks.filter(task => !progress[task.spec.taskId] || task.recovered)
  const activePages = Math.max(1, Math.ceil(filteredActiveEntries.length / 50))
  const currentActivePage = Math.min(activePage, activePages - 1)
  const visibleActiveTasks = useMemo(
    () =>
      filteredActiveEntries.slice(currentActivePage * 50, currentActivePage * 50 + 50).map(({ taskId, local, cloud, aggregate, capabilities }) => {
        const { courseName, fileName } = resolveTaskDisplay(taskId, local, cloud)
        return {
          taskId,
          fileName,
          courseName,
          filePath: local.filePath || cloud?.filePath,
          cloudPath: local.cloudPath || cloud?.cloudPath,
          manualUpload: capabilities.kind === 'manual-upload',
          storageMode: local.storageMode || cloud?.storageMode,
          capabilities,
          aggregate,
          isBoth: !!cloud
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredActiveEntries, currentActivePage, courseNameById]
  )
  const filteredHistory = useMemo(() => {
    if (!searchQuery) return history
    return history.filter(item =>
      matchesTransferSearch(
        {
          fileName: item.fileName,
          courseName: item.courseName,
          filePath: item.filePath,
          cloudPath: item.cloudPath,
          storageMode: item.storageMode,
          statusText: '已完成'
        },
        searchQuery
      )
    )
  }, [history, searchQuery])
  const [historyPage, setHistoryPage] = useState(0)
  const historyPages = Math.max(1, Math.ceil(filteredHistory.length / 50))
  const currentHistoryPage = Math.min(historyPage, historyPages - 1)

  // 兜底补齐：若当前会话内存中已有完成/跳过任务，但 downloadHistory 中未记录（如旧版本遗留未落盘）
  // 自动将其合入 downloadHistory，保证看板与顶栏计数完全一致；已同步过的任务直接 O(1) 跳过
  useEffect(() => {
    const finished = bucketedTasks.finishedEntries
    if (finished.length === 0) return

    for (const entry of finished) {
      const baseId = entry.taskId.replace(/_cloud$/, '')
      if (syncedTaskIdsRef.current.has(baseId)) {
        continue
      }
      syncedTaskIdsRef.current.add(baseId)

      const { courseName, fileName } = resolveTaskDisplay(entry.taskId, entry.local, entry.cloud)
      const fileSize =
        entry.aggregate.total > 0 ? entry.aggregate.total : entry.aggregate.received > 0 ? entry.aggregate.received : undefined
      useAppStore.getState().addDownloadHistory({
        taskId: entry.taskId,
        fileName,
        courseName,
        filePath: entry.local.filePath || entry.cloud?.filePath,
        cloudPath: entry.local.cloudPath || entry.cloud?.cloudPath,
        storageMode: entry.local.storageMode || entry.cloud?.storageMode,
        fileSize,
        completedAt: Date.now()
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bucketedTasks.finishedEntries, courseNameById])

  const safeLocalDestRoot =
    typeof sanitizeLocalDestRootPreference === 'function' ? sanitizeLocalDestRootPreference(localDestRoot) : localDestRoot
  const resolvedDownloadDir = safeLocalDestRoot || defaultDownloadsDir

  const handleOpenDownloadFolder = async (): Promise<void> => {
    let target = resolvedDownloadDir
    if (!target && window.api?.getDefaultDownloadsDir) {
      target = await window.api.getDefaultDownloadsDir()
    }
    if (!window.api?.openPath) return
    const res = await window.api.openPath(target || undefined)
    if (res && !res.ok) {
      showToast(res.error || '无法打开下载目录，请在设置中检查本地保存路径', 'error', 4500)
    }
  }

  const handleShowInFolder = async (path: string): Promise<void> => {
    if (!window.api?.showInFolder) return
    const res = await window.api.showInFolder(path)
    if (res && !res.ok) {
      showToast(res.error || '未找到目标文件或目录，可能已被移动或删除', 'error', 4500)
    } else if (res?.fallbackOpened && res.message) {
      showToast(res.message, 'info', 4000)
    }
  }

  const handleCopyServerPath = (path: string) => {
    if (!path) return
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(path)
      showToast('已复制路径', 'success', 2000)
    }
  }

  const toggleSelectTask = (taskId: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(taskId)) next.delete(taskId)
      else next.add(taskId)
      return next
    })
  }

  const visibleSelectedCount = visibleActiveTasks.filter(t => selectedActiveIds.includes(t.taskId)).length
  const allVisibleSelected = visibleActiveTasks.length > 0 && visibleSelectedCount === visibleActiveTasks.length

  const toggleSelectVisiblePage = () => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const t of visibleActiveTasks) next.delete(t.taskId)
      } else {
        for (const t of visibleActiveTasks) next.add(t.taskId)
      }
      return next
    })
  }

  const handleCancelAllActive = async () => {
    if (filteredActiveEntries.length === 0) return
    if (kindFilter === 'all') {
      await window.api.download.cancelAll().catch(() => undefined)
      useAppStore.getState().markBatchPendingCancelled()
      setSelectedIds(new Set())
      showToast(`已取消全部 ${activeTasks.length} 项传输任务`, 'info', 3000)
      return
    }
    const targetIds = filteredActiveEntries.map(t => t.taskId)
    await Promise.all(targetIds.map(id => window.api.download.cancel(id).catch(() => undefined)))
    setSelectedIds(new Set())
    showToast(`已取消 ${targetIds.length} 项任务`, 'info', 3000)
  }

  const handleCancelSelected = async () => {
    if (selectedActiveIds.length === 0) return
    const ids = [...selectedActiveIds]
    await Promise.all(ids.map(id => window.api.download.cancel(id).catch(() => undefined)))
    setSelectedIds(new Set())
    showToast(`已取消所选 ${ids.length} 项任务`, 'info', 3000)
  }

  const handlePauseSelected = async () => {
    const pausable = filteredActiveEntries
      .filter(t => selectedActiveIds.includes(t.taskId) && t.capabilities.canPause && t.aggregate.state !== 'paused')
      .map(t => t.taskId)
    if (pausable.length === 0) return
    await Promise.all(pausable.map(id => window.api.download.pause(id).catch(() => undefined)))
    showToast(`已暂停 ${pausable.length} 项任务`, 'info', 2500)
  }

  const handleResumeSelected = async () => {
    const paused = filteredActiveEntries
      .filter(t => selectedActiveIds.includes(t.taskId) && t.capabilities.canPause && t.aggregate.state === 'paused')
      .map(t => t.taskId)
    if (paused.length === 0) return
    await Promise.all(paused.map(id => window.api.download.resume(id).catch(() => undefined)))
    showToast(`已继续 ${paused.length} 项任务`, 'info', 2500)
  }

  const handleRetryAllFailed = () => {
    for (const task of failedTasks) {
      void window.api.download.resume(task.taskId)
    }
  }

  const handleCancelAllFailed = () => {
    for (const task of failedTasks) {
      void window.api.download.cancel(task.taskId).catch(() => undefined)
      removeProgressItem(task.taskId)
    }
  }

  const formatProgressCount = (task: { taskId: string; fileName: string; aggregate: { received: number; total: number } }) => {
    const { received, total } = task.aggregate
    const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0
    if (task.taskId.includes('_ppt_')) {
      return total > 0 ? `${received}/${total} 讲 (${pct}%)` : '准备中'
    }
    if (task.taskId.includes('_assign_')) {
      return total > 0 ? `${received}/${total} 项 (${pct}%)` : '归档中'
    }
    if (task.taskId.includes('_transcript_')) {
      return total > 0 ? `${received}/${total} 讲 (${pct}%)` : '导出中'
    }
    if (total > 0 && total <= 500 && !task.fileName?.match(/\.(mp4|m4a|zip|rar|7z|tar|gz|iso|dmg|exe|mkv|mov|flv|avi)$/i)) {
      return `${received}/${total} 项 (${pct}%)`
    }
    if (total <= 0) {
      return received > 0 ? formatBytes(received) : '准备中'
    }
    return `${formatBytes(received)} / ${formatBytes(total)} (${pct}%)`
  }

  const renderFileIcon = (filename: string, taskId?: string) => {
    let ext = filename.split('.').pop()?.toUpperCase() || ''
    if (!ext || ext === filename.toUpperCase() || ext.length > 5 || /^\d+$/.test(ext)) {
      if (taskId?.includes('_ppt_')) ext = 'PPT'
      else if (taskId?.includes('_assign_')) ext = '作业'
      else if (taskId?.includes('_transcript_')) ext = '字幕'
      else if (taskId?.includes('_video_') || taskId?.includes('_mvid_')) ext = 'MP4'
      else ext = '文件'
    }

    const isPpt = ext === 'PPT' || ext === 'PDF'
    const isMedia = ext === 'MP4' || ext === 'M4A' || ext === '字幕' || ext === '作业'
    const bgClass = isPpt
      ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20'
      : isMedia
        ? 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border border-violet-500/20'
        : 'bg-accent/10 text-accent border border-accent/20'

    return (
      <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg font-mono text-2xs font-bold ${bgClass}`}>
        {ext}
      </div>
    )
  }

  const pausableActiveExists = activeTasks.some(task => task.capabilities.canPause && task.aggregate.state !== 'paused')
  const resumablePausedExists = activeTasks.some(task => task.capabilities.canPause && task.aggregate.state === 'paused')
  const selectedPausableCount = filteredActiveEntries.filter(
    t => selectedActiveIds.includes(t.taskId) && t.capabilities.canPause && t.aggregate.state !== 'paused'
  ).length
  const selectedPausedCount = filteredActiveEntries.filter(
    t => selectedActiveIds.includes(t.taskId) && t.capabilities.canPause && t.aggregate.state === 'paused'
  ).length

  return (
    <div className="ui-page">
      {/* 顶部实时速率与操作看板（固定高度防位移） */}
      <div className="ui-toolbar justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          {/* 切换 Tab */}
          <div className="flex items-center gap-1 rounded-xl bg-surface-3 p-1 shadow-2xs">
            <button
              type="button"
              onClick={() => setActiveTab('active')}
              className={`rounded-lg px-3 py-1 text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'active' ? 'bg-surface-1 text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-2'
              }`}
            >
              正在传输 ({activeTasks.length}
              {recoverable.length > 0 ? ` + ${recoverable.length}` : ''})
            </button>
            {failedTasks.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('failed')}
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition-all cursor-pointer ${
                  activeTab === 'failed'
                    ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 shadow-2xs'
                    : 'text-rose-500 hover:text-rose-600'
                }`}
              >
                传输异常 ({failedTasks.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`rounded-lg px-3 py-1 text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'history' ? 'bg-surface-1 text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-2'
              }`}
            >
              已完成 ({history.length})
            </button>
          </div>

          {(speed.down > 0 || speed.up > 0) && (
            <div className="flex items-center gap-2 rounded-xl bg-surface-3 px-2.5 py-1 text-xs font-mono">
              {speed.down > 0 && <span className="text-text-1 font-semibold">↓ {formatBytes(speed.down)}/s</span>}
              {speed.up > 0 && <span className="text-sky-600 dark:text-sky-400 font-semibold">↑ {formatBytes(speed.up)}/s</span>}
            </div>
          )}
        </div>

        {/* 顶部右侧操作栏 */}
        <div className="ui-actions">
          {activeTab === 'active' && (
            <>
              <button
                type="button"
                disabled={!pausableActiveExists}
                title="暂停所有支持断点暂停的下载与转存任务"
                onClick={() => void window.api.download.pauseAll()}
                className="ui-button border border-bd bg-surface-1 font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
              >
                全部暂停
              </button>
              <button
                type="button"
                disabled={!resumablePausedExists}
                onClick={() => void window.api.download.resumeAll()}
                className="ui-button bg-accent font-medium text-white shadow-2xs transition-all hover:bg-accent-light cursor-pointer active:scale-[0.98]"
              >
                全部继续
              </button>
              <button
                type="button"
                disabled={filteredActiveEntries.length === 0}
                onClick={() => void handleCancelAllActive()}
                className="ui-button border border-rose/30 bg-rose/10 font-medium text-rose transition-all hover:bg-rose/20 shadow-2xs cursor-pointer active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                全部取消
              </button>
            </>
          )}

          {activeTab === 'failed' && (
            <>
              <button
                type="button"
                onClick={handleCancelAllFailed}
                className="ui-button border border-bd bg-surface-1 font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
              >
                全部移除
              </button>
              <button
                type="button"
                disabled={failedTasks.length === 0}
                onClick={handleRetryAllFailed}
                className="ui-button bg-accent font-medium text-white shadow-2xs transition-all hover:bg-accent-light cursor-pointer active:scale-[0.98]"
              >
                全部重试
              </button>
            </>
          )}

          {activeTab === 'history' && (
            <button
              type="button"
              disabled={history.length === 0}
              onClick={clearHistory}
              className="ui-button border border-bd bg-surface-1 font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              清空已完成
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleOpenDownloadFolder()}
            title={resolvedDownloadDir ? `打开下载目录：${resolvedDownloadDir}` : '打开本地默认下载目录'}
            className="ui-button border border-bd bg-surface-1 font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
          >
            打开下载目录
          </button>
        </div>
      </div>

      {/* 主体任务列表区 */}
      <div className={`ui-content ${selectedActiveIds.length > 0 && activeTab === 'active' ? 'pb-24' : ''}`}>
        {(saved.error || saved.data.storageError) && (
          <p className="mb-4 text-sm text-danger" role="alert">
            {saved.error || saved.data.storageError}
          </p>
        )}
        {activeTab === 'active' && <RecoverableTransfers tasks={recoverable} onChanged={saved.refresh} />}

        {/* 活跃任务类型筛选与本页全选栏（常驻固定高度） */}
        {activeTab === 'active' && activeTasks.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'all', label: '全部' },
                  { key: 'download', label: '课程下载' },
                  { key: 'upload', label: '云盘转存' },
                  { key: 'worker', label: '校内节点' }
                ] as const
              ).map(opt => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setKindFilter(opt.key)
                    setActivePage(0)
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition-all cursor-pointer ${
                    kindFilter === opt.key
                      ? 'bg-accent/15 text-accent border border-accent/30 font-semibold'
                      : 'bg-surface-2 text-text-3 border border-bd hover:text-text-1 hover:bg-surface-3'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {visibleActiveTasks.length > 0 && (
              <button
                type="button"
                onClick={toggleSelectVisiblePage}
                className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-colors cursor-pointer"
              >
                {allVisibleSelected ? '取消全选' : '全选本页'}
              </button>
            )}
          </div>
        )}

        {/* 正在传输空态 */}
        {activeTab === 'active' && activeTasks.length === 0 && recoverable.length === 0 && (
          <div className="flex h-64 flex-col items-center justify-center text-sm text-text-3">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 border border-bd text-text-3">
              <IconInbox size={22} />
            </div>
            <span>暂无正在进行的传输任务</span>
            {history.length > 0 ? (
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-surface-3 px-4 py-2 text-xs font-semibold text-accent hover:bg-surface-4 transition-all shadow-2xs cursor-pointer"
              >
                查看已完成记录 ({history.length} 项) ›
              </button>
            ) : (
              <span className="text-xs text-text-4 mt-1">在课程页面勾选课件或视频后即可开始下载或转存</span>
            )}
          </div>
        )}

        {/* 正在传输列表（精简两行结构） */}
        {activeTab === 'active' && visibleActiveTasks.length > 0 && (
          <div className="space-y-2">
            {visibleActiveTasks.map(task => {
              const agg = task.aggregate
              const pct = agg.total > 0 ? Math.min(100, Math.round((agg.received / agg.total) * 100)) : 0
              const isUploadingPhase = agg.phase === 'uploading' || task.manualUpload || task.capabilities.kind === 'cloud-stream'
              const isChecked = selectedActiveIds.includes(task.taskId)
              const shortCourse = simplifyCourseName(task.courseName, task.fileName)
              const destBadge = resolveDestinationBadge({
                storageMode: task.storageMode,
                kind: task.capabilities.kind,
                isBoth: task.isBoth,
                filePath: task.filePath,
                cloudPath: task.cloudPath
              })
              const statusText =
                agg.message ||
                (task.manualUpload
                  ? agg.state === 'pending'
                    ? '等待上传…'
                    : agg.state === 'paused'
                      ? '已暂停'
                      : '正在上传至交大云盘…'
                  : isUploadingPhase
                    ? agg.state === 'paused'
                      ? '转存已暂停'
                      : '正在转存到交大云盘…'
                    : agg.state === 'paused'
                      ? '已暂停'
                      : '正在下载…')

              return (
                <div
                  key={task.taskId}
                  onClick={() => toggleSelectTask(task.taskId)}
                  className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors cursor-pointer ${
                    isChecked
                      ? 'border-accent/40 bg-accent/5'
                      : 'border-bd bg-surface-2 hover:bg-surface-2/80'
                  }`}
                >
                  <span className="shrink-0" onClick={e => e.stopPropagation()}>
                    <ItemCheckbox checked={isChecked} onChange={() => toggleSelectTask(task.taskId)} />
                  </span>

                  {renderFileIcon(task.fileName, task.taskId)}

                  <div className="min-w-0 flex-1">
                    {/* 第一行：文件名 + 精简课程名 + 唯一去向徽章 + 右侧字节进度 */}
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate text-sm font-semibold text-text-1" title={task.fileName}>
                          {task.fileName}
                        </span>
                        {shortCourse && (
                          <span
                            className="hidden sm:inline-block shrink-0 max-w-[180px] truncate text-2xs text-text-3"
                            title={shortCourse}
                          >
                            {shortCourse}
                          </span>
                        )}
                        <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-2xs font-medium ${destBadge.cls}`}>
                          {destBadge.label}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono text-xs text-text-2 tabular-nums">
                        {formatProgressCount(task)}
                      </span>
                    </div>

                    {/* 第二行：纤细进度条 + 一行简明状态 */}
                    <div className="mt-1.5 flex items-center gap-3">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            agg.state === 'paused'
                              ? 'bg-amber-400/70'
                              : isUploadingPhase
                                ? 'bg-sky-500'
                                : 'bg-accent'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="max-w-[240px] truncate text-2xs text-text-3" title={statusText}>
                        {statusText}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0" onClick={e => e.stopPropagation()}>
                    {task.capabilities.canPause ? (
                      agg.state === 'paused' ? (
                        <button
                          type="button"
                          onClick={() => void window.api.download.resume(task.taskId)}
                          className="rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-white shadow-2xs hover:bg-accent-light transition-all cursor-pointer active:scale-[0.98]"
                        >
                          继续
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void window.api.download.pause(task.taskId)}
                          className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs active:scale-[0.98]"
                        >
                          暂停
                        </button>
                      )
                    ) : (
                      <span className="text-2xs text-text-3 px-1">远端执行中</span>
                    )}
                    <button
                      type="button"
                      onClick={() => void window.api.download.cancel(task.taskId)}
                      className="rounded-lg border border-rose/30 bg-rose/10 px-2.5 py-1 text-xs font-medium text-rose hover:bg-rose/20 transition-all cursor-pointer shadow-2xs active:scale-[0.98]"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )
            })}
            {activePages > 1 && (
              <div className="mt-4 flex justify-center items-center gap-3 text-xs">
                <button
                  type="button"
                  className="ui-button ui-button-secondary"
                  disabled={!currentActivePage}
                  onClick={() => setActivePage(currentActivePage - 1)}
                >
                  上一页
                </button>
                <span>
                  {currentActivePage + 1} / {activePages}
                </span>
                <button
                  type="button"
                  className="ui-button ui-button-secondary"
                  disabled={currentActivePage + 1 >= activePages}
                  onClick={() => setActivePage(currentActivePage + 1)}
                >
                  下一页
                </button>
              </div>
            )}
          </div>
        )}

        {/* 筛选后无匹配提示 */}
        {activeTab === 'active' && activeTasks.length > 0 && filteredActiveEntries.length === 0 && (
          <div className="flex h-40 flex-col items-center justify-center text-xs text-text-3">
            <span>当前筛选分类下暂无活跃任务</span>
          </div>
        )}

        {/* 传输异常列表 */}
        {activeTab === 'failed' && (
          <div className="space-y-2">
            {failedTasks.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center text-sm text-text-3">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <IconCheckCircle size={22} />
                </div>
                <span>没有传输失败的任务</span>
              </div>
            ) : (
              failedTasks.map(task => {
                const shortCourse = simplifyCourseName(task.courseName, task.fileName)
                return (
                  <div
                    key={task.taskId}
                    className="flex items-center gap-3 rounded-xl border border-rose-500/20 bg-rose-500/5 px-3.5 py-2.5"
                  >
                    {renderFileIcon(task.fileName, task.taskId)}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate text-sm font-semibold text-text-1" title={task.fileName}>
                            {task.fileName}
                          </span>
                          {shortCourse && (
                            <span className="hidden sm:inline-block shrink-0 max-w-[180px] truncate text-2xs text-text-3">
                              {shortCourse}
                            </span>
                          )}
                          {task.storageMode === 'server_local' && (
                            <span className="shrink-0 rounded-md bg-purple-500/10 text-purple-600 dark:text-purple-400 px-1.5 py-0.5 text-2xs font-medium border border-purple-500/20">
                              校内节点
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 px-2 py-0.5 text-2xs font-semibold">
                          失败
                        </span>
                      </div>

                      <div className="mt-0.5 text-xs text-rose-600 dark:text-rose-400 truncate">
                        {task.aggregate.message || '网络连接超时或目标服务异常'}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void window.api.download.resume(task.taskId)}
                        className="rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-white shadow-2xs hover:bg-accent-light transition-all cursor-pointer active:scale-[0.98]"
                      >
                        重试
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void window.api.download.cancel(task.taskId).catch(() => {})
                          removeProgressItem(task.taskId)
                        }}
                        className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs active:scale-[0.98]"
                      >
                        移除
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        )}

        {/* 已完成历史空态 */}
        {activeTab === 'history' && filteredHistory.length === 0 && (
          <div className="flex h-64 flex-col items-center justify-center text-sm text-text-3">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 border border-bd text-text-3">
              <IconClipboard size={22} />
            </div>
            <span>{searchQuery ? '当前搜索词下暂无已完成记录' : '暂无已完成记录'}</span>
          </div>
        )}

        {/* 已完成历史列表（紧凑单列清爽列表） */}
        {activeTab === 'history' && filteredHistory.length > 0 && (
          <div className="space-y-2">
            {filteredHistory.slice(currentHistoryPage * 50, currentHistoryPage * 50 + 50).map(item => {
              const shortCourse = simplifyCourseName(item.courseName, item.fileName)
              const destBadge = resolveDestinationBadge({
                storageMode: item.storageMode,
                kind: item.taskId.startsWith('cloudpan_up_') ? 'manual-upload' : undefined,
                filePath: item.filePath,
                cloudPath: item.cloudPath
              })
              const displayPath = item.storageMode === 'server_local'
                ? (item.filePath ? `校内节点保存路径：${item.filePath}` : item.cloudPath)
                : item.storageMode === 'cloudpan'
                  ? item.cloudPath
                  : item.filePath
                    ? (typeof getParentDirDisplay === 'function' ? getParentDirDisplay(item.filePath) : item.filePath)
                    : item.cloudPath
              const canShowLocalFolder = Boolean(item.filePath && item.storageMode !== 'cloudpan' && item.storageMode !== 'server_local')

              return (
                <div
                  key={item.taskId}
                  className="flex items-center gap-3 rounded-xl border border-bd bg-surface-2 px-3.5 py-2.5 shadow-2xs"
                >
                  {renderFileIcon(item.fileName, item.taskId)}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate text-sm font-semibold text-text-1" title={item.fileName}>
                        {item.fileName}
                      </span>
                      {shortCourse && (
                        <span
                          title={shortCourse}
                          className="hidden sm:inline-block shrink-0 max-w-[180px] truncate text-2xs text-text-3"
                        >
                          {shortCourse}
                        </span>
                      )}
                      <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-2xs font-medium ${destBadge.cls}`}>
                        {destBadge.label}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-2xs text-text-3 min-w-0">
                      <span className="font-mono shrink-0">{item.fileSize ? formatBytes(item.fileSize) : '已完成'}</span>
                      <span className="shrink-0">·</span>
                      <span className="font-mono shrink-0">{formatDate(item.completedAt)}</span>
                      {displayPath && (
                        <>
                          <span className="shrink-0">·</span>
                          <div className="truncate font-mono" title={item.filePath || item.cloudPath || ''}>
                            {displayPath}
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.storageMode === 'server_local' ? (
                      <button
                        type="button"
                        onClick={() => handleCopyServerPath(item.filePath || item.cloudPath || '')}
                        className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-xs font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
                        title={item.filePath || item.cloudPath || ''}
                      >
                        复制服务器路径
                      </button>
                    ) : canShowLocalFolder ? (
                      <button
                        type="button"
                        onClick={() => void handleShowInFolder(item.filePath!)}
                        className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-xs font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
                      >
                        在文件夹中显示
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => removeHistoryItem(item.taskId)}
                      className="p-1.5 text-xs text-text-4 hover:text-rose transition cursor-pointer"
                      title="移除记录"
                      aria-label="移除记录"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
        {activeTab === 'history' && historyPages > 1 && (
          <div className="mt-4 flex justify-center items-center gap-3 text-xs">
            <button
              type="button"
              className="ui-button ui-button-secondary"
              disabled={!currentHistoryPage}
              onClick={() => setHistoryPage(currentHistoryPage - 1)}
            >
              上一页
            </button>
            <span>
              {currentHistoryPage + 1} / {historyPages}
            </span>
            <button
              type="button"
              className="ui-button ui-button-secondary"
              disabled={currentHistoryPage + 1 >= historyPages}
              onClick={() => setHistoryPage(currentHistoryPage + 1)}
            >
              下一页
            </button>
          </div>
        )}
      </div>

      {/* 底部悬浮批量操作条（脱离文档流，绝不顶动列表） */}
      <FloatingDock
        open={activeTab === 'active' && selectedActiveIds.length > 0}
        role="toolbar"
        ariaLabel="传输任务批量操作"
        testId="transfer-selection-bar"
      >
        <div className="flex flex-nowrap items-center gap-2 rounded-2xl border border-bd bg-surface-1/95 px-3.5 py-2 shadow-2xl backdrop-blur-xl whitespace-nowrap">
          <span className="text-xs font-semibold text-text-1 tabular-nums">
            已选 {selectedActiveIds.length} 项
          </span>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="rounded-lg px-2 py-1 text-xs text-text-3 hover:bg-surface-3 hover:text-text-1 transition-colors cursor-pointer"
          >
            清空
          </button>
          <div className="h-4 w-px bg-bd-strong" />
          {selectedPausableCount > 0 && (
            <button
              type="button"
              onClick={() => void handlePauseSelected()}
              className="rounded-xl border border-bd bg-surface-2 px-3 py-1.5 text-xs font-medium text-text-1 hover:bg-surface-3 transition-colors cursor-pointer"
            >
              暂停所选
            </button>
          )}
          {selectedPausedCount > 0 && (
            <button
              type="button"
              onClick={() => void handleResumeSelected()}
              className="rounded-xl bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-light transition-colors cursor-pointer"
            >
              继续所选
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCancelSelected()}
            className="rounded-xl bg-rose px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110 transition-all cursor-pointer"
          >
            取消所选 ({selectedActiveIds.length})
          </button>
        </div>
      </FloatingDock>

      <Toast toast={toast} onClose={hideToast} />
    </div>
  )
}
