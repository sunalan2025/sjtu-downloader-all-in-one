import { useState, useMemo, useEffect, useRef } from 'react'
import { useAppStore } from '../store/app'
import { formatBytes } from '../components/DownloadUI'
import { formatDate, getParentDirDisplay, inferTransferCapabilities, sanitizeLocalDestRootPreference, type TransferKind } from '../../../shared/utils'
import { aggregateTaskState } from '../download/progress'
import type { TransferSpeed } from '@shared/types'
import { useLibrarySnapshot } from '../features/resource-library/useLibrarySnapshot'
import { RecoverableTransfers } from '../features/transfers/RecoverableTransfers'
import { IconCheckCircle, IconClipboard, IconCloud, IconInbox, IconServer } from '../components/Icons'
import { useToast } from '../hooks/useToast'
import { Toast } from '../components/Toast'

type KindFilter = 'all' | 'download' | 'upload' | 'worker'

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

  // 兼容服务端渲染(SSR / Vitest renderToStaticMarkup) 直接读取 Zustand 最新状态
  const snapshot = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null
  const history = snapshot?.downloadHistory ?? storeHistory
  const localDestRoot = snapshot?.localDestRoot ?? storeLocalDestRoot
  const progress = snapshot?.progress ?? storeProgress
  const cloudLinkedIds = snapshot?.cloudLinkedIds ?? storeCloudLinkedIds
  const downloadMode = snapshot?.downloadMode ?? storeDownloadMode
  const canvasCourses = snapshot?.canvasCourses ?? storeCanvasCourses

  const syncedTaskIdsRef = useRef<Set<string>>(new Set())

  const [speed, setSpeed] = useState<TransferSpeed>({ down: 0, up: 0 })
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [activePage, setActivePage] = useState(0)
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
        fileName = courseName ? `${courseName} · 课堂讲义 (PPT/PDF)` : '课堂讲义 (PPT/PDF)'
      } else if (id.includes('_assign_') || id.includes('_assignment_')) {
        fileName = courseName ? `${courseName} · 课程作业归档` : '课程作业归档'
      } else if (id.includes('_transcript_')) {
        fileName = courseName ? `${courseName} · 课堂逐字稿与字幕` : '课堂逐字稿与字幕'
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
                kindLabel: id.startsWith('cloudpan_up_') ? '云盘上传' : '课程下载',
                canPause: true,
                resumeMode: 'range' as const,
                resumeLabel: '本地断点续传'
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
    if (kindFilter === 'all') return activeTasks
    if (kindFilter === 'download') {
      return activeTasks.filter(t => t.capabilities.kind === 'course-download')
    }
    if (kindFilter === 'upload') {
      return activeTasks.filter(
        t => t.capabilities.kind === 'manual-upload' || t.capabilities.kind === 'cloud-stream' || t.aggregate.phase === 'uploading'
      )
    }
    return activeTasks.filter(t => t.capabilities.kind === 'worker-relay')
  }, [activeTasks, kindFilter])

  const failedTasks = useMemo(
    () =>
      bucketedTasks.failedEntries.map(({ taskId, local, cloud, aggregate }) => {
        const { courseName, fileName } = resolveTaskDisplay(taskId, local, cloud)
        return {
          taskId,
          fileName,
          courseName,
          storageMode: local.storageMode || cloud?.storageMode,
          aggregate
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bucketedTasks.failedEntries, courseNameById]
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
  const [historyPage, setHistoryPage] = useState(0)
  const historyPages = Math.max(1, Math.ceil(history.length / 50))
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
    }
  }

  const handleRetryAllFailed = () => {
    for (const task of failedTasks) {
      void window.api.download.resume(task.taskId)
    }
  }

  const handleCancelAllFailed = () => {
    for (const task of failedTasks) {
      void window.api.download.cancel(task.taskId).catch(() => {})
      removeProgressItem(task.taskId)
    }
  }

  const formatProgressCount = (task: { taskId: string; fileName: string; aggregate: { received: number; total: number } }) => {
    const { received, total } = task.aggregate
    const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0
    if (task.taskId.includes('_ppt_')) {
      return `第 ${received} / ${total} 讲 (${pct}%)`
    }
    if (task.taskId.includes('_assign_')) {
      return `已完成 ${received} / ${total} 项 (${pct}%)`
    }
    if (task.taskId.includes('_transcript_')) {
      return `第 ${received} / ${total} 讲 (${pct}%)`
    }
    if (total > 0 && total <= 500 && !task.fileName?.match(/\.(mp4|zip|rar|7z|tar|gz|iso|dmg|exe|mkv|mov|flv|avi)$/i)) {
      return `已完成 ${received} / ${total} 项 (${pct}%)`
    }
    return `${formatBytes(received)} / ${formatBytes(total)} (${pct}%)`
  }

  const renderFileIcon = (filename: string, taskId?: string) => {
    let ext = filename.split('.').pop()?.toUpperCase() || ''
    if (!ext || ext === filename.toUpperCase() || ext.length > 5 || /^\d+$/.test(ext)) {
      if (taskId?.includes('_ppt_')) ext = 'PPT'
      else if (taskId?.includes('_assign_')) ext = '作业'
      else if (taskId?.includes('_transcript_')) ext = 'AI'
      else if (taskId?.includes('_video_') || taskId?.includes('_mvid_')) ext = 'MP4'
      else ext = '文件'
    }

    const isPpt = ext === 'PPT' || ext === 'PDF'
    const isMedia = ext === 'MP4' || ext === 'AI' || ext === '作业'
    const bgClass = isPpt
      ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20'
      : isMedia
        ? 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border border-violet-500/20'
        : 'bg-accent/10 text-accent border border-accent/20'

    return (
      <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl font-mono text-xs font-bold shadow-2xs ${bgClass}`}>
        {ext}
      </div>
    )
  }

  const pausableActiveExists = activeTasks.some(task => task.capabilities.canPause && task.aggregate.state !== 'paused')
  const resumablePausedExists = activeTasks.some(task => task.capabilities.canPause && task.aggregate.state === 'paused')

  return (
    <div className="ui-page">
      {/* 顶部实时速率与操作看板 */}
      <div className="ui-toolbar justify-between">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 rounded-xl bg-surface-3 px-3 py-1.5 shadow-sm">
            <span className="text-xs text-text-3">活跃传输</span>
            <span className="font-mono text-sm font-bold text-accent">{activeTasks.length}</span>
          </div>

          <div className="flex items-center gap-2 rounded-xl bg-surface-3 px-3 py-1.5 shadow-sm">
            <span className="text-xs text-text-3">下载速度</span>
            <span className="font-mono text-sm font-bold text-text-1">{speed.down > 0 ? `${formatBytes(speed.down)}/s` : '0 B/s'}</span>
          </div>

          {speed.up > 0 && (
            <div className="flex items-center gap-2 rounded-xl bg-surface-3 px-3 py-1.5 shadow-sm">
              <span className="text-xs text-text-3">上传速度</span>
              <span className="font-mono text-sm font-bold text-sky-600 dark:text-sky-400">{`${formatBytes(speed.up)}/s`}</span>
            </div>
          )}

          <div className="h-4 w-px bg-bd" />

          {/* 切换 Tab */}
          <div className="flex items-center gap-1 rounded-xl bg-surface-3 p-1 shadow-2xs">
            <button
              type="button"
              onClick={() => setActiveTab('active')}
              className={`rounded-lg px-3.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'active' ? 'bg-surface-1 text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-2'
              }`}
            >
              正在传输 ({activeTasks.length}
              {recoverable.length > 0 ? ` + ${recoverable.length} 待恢复` : ''})
            </button>
            {failedTasks.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('failed')}
                className={`rounded-lg px-3.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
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
              className={`rounded-lg px-3.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'history' ? 'bg-surface-1 text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-2'
              }`}
            >
              已完成历史 ({history.length})
            </button>
          </div>
        </div>

        {/* 顶部右侧操作栏 */}
        <div className="ui-actions">
          {activeTab === 'active' && (
            <>
              <button
                type="button"
                disabled={!pausableActiveExists}
                title="暂停所有支持断点暂停的本地下载与云盘上传任务"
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
              onClick={clearHistory}
              className="ui-button border border-bd bg-surface-1 font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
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
      <div className="ui-content">
        {(saved.error || saved.data.storageError) && (
          <p className="mb-4 text-sm text-danger" role="alert">
            {saved.error || saved.data.storageError}
          </p>
        )}
        {activeTab === 'active' && <RecoverableTransfers tasks={recoverable} onChanged={saved.refresh} />}

        {/* 活跃任务类型筛选胶囊 */}
        {activeTab === 'active' && activeTasks.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: '全部任务' },
                { key: 'download', label: '课程下载' },
                { key: 'upload', label: '云盘上传' },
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
              <span className="text-xs text-text-4 mt-1">在课程页面勾选课件或视频后点击「立即下载」即可开始传输</span>
            )}
          </div>
        )}

        {/* 正在传输列表 */}
        {activeTab === 'active' && visibleActiveTasks.length > 0 && (
          <div className="space-y-3">
            {visibleActiveTasks.map(task => {
              const agg = task.aggregate
              const pct = agg.total > 0 ? Math.min(100, Math.round((agg.received / agg.total) * 100)) : 0
              const isUploadingPhase = agg.phase === 'uploading' || task.manualUpload || task.capabilities.kind === 'cloud-stream'
              return (
                <div key={task.taskId} className="flex items-center gap-4 rounded-2xl border border-bd bg-surface-2 p-4 shadow-card">
                  {renderFileIcon(task.fileName, task.taskId)}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between mb-1.5">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="truncate text-sm font-semibold text-text-1" title={task.fileName}>
                          {task.fileName}
                        </span>
                        {task.courseName && (
                          <span className="shrink-0 rounded-md bg-surface-3 px-2 py-0.5 text-2xs text-text-2 font-medium border border-bd/60">
                            {task.courseName}
                          </span>
                        )}
                        {(task.storageMode === 'server_local' || task.capabilities.kind === 'worker-relay') && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-purple-500/10 text-purple-600 dark:text-purple-400 px-1.5 py-0.5 text-2xs font-medium border border-purple-500/20">
                            <IconServer size={11} />
                            <span>校内节点</span>
                          </span>
                        )}
                        {task.isBoth && (
                          <span className="shrink-0 rounded-md bg-sky-500/10 text-sky-600 dark:text-sky-400 px-1.5 py-0.5 text-2xs font-medium border border-sky-500/20">
                            本地+云盘
                          </span>
                        )}
                        {isUploadingPhase && task.capabilities.kind !== 'worker-relay' && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 px-1.5 py-0.5 text-2xs font-medium border border-amber-500/20">
                            <IconCloud size={11} />
                            <span>{agg.state === 'paused' ? '上传已暂停' : '上传中'}</span>
                          </span>
                        )}
                        <span className="shrink-0 rounded-md bg-surface-3/80 px-1.5 py-0.5 text-2xs text-text-3 border border-bd/40">
                          {task.capabilities.resumeLabel}
                        </span>
                      </div>
                      <span className="ml-3 shrink-0 font-mono text-xs font-medium text-text-2">{formatProgressCount(task)}</span>
                    </div>

                    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-3">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          agg.state === 'paused'
                            ? 'bg-amber-400/70'
                            : isUploadingPhase
                              ? 'bg-amber-500'
                              : 'bg-accent'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    <div className="mt-1.5 flex items-center justify-between text-xs text-text-2">
                      <span className="truncate font-medium">
                        {agg.message ||
                          (task.manualUpload
                            ? agg.state === 'pending'
                              ? '等待上传…'
                              : agg.state === 'paused'
                                ? '已暂停，支持分片断点续传'
                                : '正在上传至交大云盘…'
                            : agg.phase === 'uploading'
                              ? agg.state === 'paused'
                                ? '本地完成 · 云端上传已暂停'
                                : '正在上传至交大云盘…'
                              : '正在下载…')}
                      </span>
                      {agg.phase === 'uploading' && task.isBoth && (
                        <span className="shrink-0 text-amber-600 dark:text-amber-400 font-semibold text-2xs ml-2">本地已就绪</span>
                      )}
                    </div>
                    {task.filePath && (
                      <div
                        className="mt-1 truncate font-mono text-2xs text-text-3"
                        title={`保存位置：${task.filePath}`}
                      >
                        保存位置：{typeof getParentDirDisplay === 'function' ? getParentDirDisplay(task.filePath) : task.filePath}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {task.capabilities.canPause ? (
                      agg.state === 'paused' ? (
                        <button
                          type="button"
                          onClick={() => void window.api.download.resume(task.taskId)}
                          className="rounded-xl bg-accent px-3 py-1 text-xs font-medium text-white shadow-2xs hover:bg-accent-light transition-all cursor-pointer active:scale-[0.98]"
                        >
                          继续
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void window.api.download.pause(task.taskId)}
                          className="rounded-xl border border-bd bg-surface-1 px-3 py-1 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs active:scale-[0.98]"
                        >
                          暂停
                        </button>
                      )
                    ) : (
                      <span className="text-2xs text-text-3">远端执行中</span>
                    )}
                    <button
                      type="button"
                      onClick={() => void window.api.download.cancel(task.taskId)}
                      className="rounded-xl border border-rose/30 bg-rose/10 px-3 py-1 text-xs font-medium text-rose hover:bg-rose/20 transition-all cursor-pointer shadow-2xs active:scale-[0.98]"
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
          <div className="space-y-3">
            {failedTasks.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center text-sm text-text-3">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                  <IconCheckCircle size={22} />
                </div>
                <span>没有传输失败的任务</span>
              </div>
            ) : (
              failedTasks.map(task => (
                <div
                  key={task.taskId}
                  className="flex items-center gap-4 rounded-2xl border border-rose-500/20 bg-rose-500/5 p-4 shadow-card"
                >
                  {renderFileIcon(task.fileName, task.taskId)}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="truncate text-sm font-semibold text-text-1" title={task.fileName}>
                          {task.fileName}
                        </span>
                        {task.courseName && (
                          <span className="shrink-0 rounded-md bg-surface-3 px-2 py-0.5 text-2xs text-text-2 font-medium border border-bd/60">
                            {task.courseName}
                          </span>
                        )}
                        {task.storageMode === 'server_local' && (
                          <span className="shrink-0 rounded-md bg-purple-500/10 text-purple-600 dark:text-purple-400 px-1.5 py-0.5 text-2xs font-medium border border-purple-500/20">
                            校内节点
                          </span>
                        )}
                      </div>
                      <span className="ml-3 shrink-0 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 px-2 py-0.5 text-2xs font-semibold">
                        传输失败
                      </span>
                    </div>

                    <div className="text-xs text-rose-600 dark:text-rose-400 truncate">
                      {task.aggregate.message || '网络连接超时或目标服务异常'}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void window.api.download.resume(task.taskId)}
                      className="rounded-xl bg-accent px-3 py-1 text-xs font-medium text-white shadow-2xs hover:bg-accent-light transition-all cursor-pointer active:scale-[0.98]"
                    >
                      重试
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void window.api.download.cancel(task.taskId).catch(() => {})
                        removeProgressItem(task.taskId)
                      }}
                      className="rounded-xl border border-bd bg-surface-1 px-3 py-1 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs active:scale-[0.98]"
                    >
                      移除
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* 已完成历史空态 */}
        {activeTab === 'history' && history.length === 0 && (
          <div className="flex h-64 flex-col items-center justify-center text-sm text-text-3">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 border border-bd text-text-3">
              <IconClipboard size={22} />
            </div>
            <span>暂无已下载历史记录</span>
          </div>
        )}

        {/* 已完成历史列表 */}
        {activeTab === 'history' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {history.slice(currentHistoryPage * 50, currentHistoryPage * 50 + 50).map(item => (
              <div key={item.taskId} className="flex items-center gap-3.5 rounded-2xl border border-bd bg-surface-2 p-4 shadow-card">
                {renderFileIcon(item.fileName, item.taskId)}

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 min-w-0 mb-1">
                    <span className="w-full truncate text-sm font-semibold text-text-1" title={item.fileName}>
                      {item.fileName}
                    </span>
                    {item.courseName && (
                      <span title={item.courseName} className="min-w-0 max-w-full truncate rounded-md bg-surface-3 px-2 py-0.5 text-2xs text-text-2 font-medium border border-bd/60">
                        {item.courseName}
                      </span>
                    )}
                    {item.storageMode === 'server_local' ? (
                      <span className="shrink-0 rounded-md bg-purple-500/10 text-purple-600 dark:text-purple-400 px-1.5 py-0.5 text-2xs font-medium border border-purple-500/20">
                        校内节点
                      </span>
                    ) : item.storageMode === 'cloudpan' || (item.cloudPath && !item.filePath) ? (
                      <span className="shrink-0 rounded-md bg-sky-500/10 text-sky-600 dark:text-sky-400 px-1.5 py-0.5 text-2xs font-medium border border-sky-500/20">
                        交大云盘
                      </span>
                    ) : (
                      <span className="shrink-0 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 text-2xs font-medium border border-emerald-500/20">
                        本机保存
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs text-text-3 font-mono">
                    <span>{item.fileSize ? formatBytes(item.fileSize) : '传输完成'}</span>
                    <span>·</span>
                    <span>{formatDate(item.completedAt)}</span>
                  </div>
                  {(item.filePath || item.cloudPath) && (
                    <div
                      className="mt-1 truncate font-mono text-2xs text-text-3"
                      title={`保存位置：${item.filePath || item.cloudPath}`}
                    >
                      保存位置：
                      {item.filePath
                        ? typeof getParentDirDisplay === 'function'
                          ? getParentDirDisplay(item.filePath)
                          : item.filePath
                        : item.cloudPath}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {item.storageMode === 'server_local' ? (
                    <button
                      type="button"
                      onClick={() => handleCopyServerPath(item.filePath || item.cloudPath || '')}
                      className="ui-button border border-bd bg-surface-1 font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
                      title={item.filePath || item.cloudPath || ''}
                    >
                      复制服务器路径
                    </button>
                  ) : item.filePath ? (
                    <button
                      type="button"
                      onClick={() => void handleShowInFolder(item.filePath!)}
                      className="ui-button border border-bd bg-surface-1 font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 shadow-2xs cursor-pointer active:scale-[0.98]"
                    >
                      在文件夹中显示
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => removeHistoryItem(item.taskId)}
                    className="p-1.5 text-xs text-text-4 hover:text-rose transition cursor-pointer"
                    title="移除记录"
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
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
      <Toast toast={toast} onClose={hideToast} />
    </div>
  )
}
