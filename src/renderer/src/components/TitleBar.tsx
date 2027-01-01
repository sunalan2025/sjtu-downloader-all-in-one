import { useClickOutside } from '../hooks/useClickOutside'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import { useAppStore, type Theme } from '../store/app'
import { Segmented, type SegmentedOption } from './Segmented'
import { formatBytes, TriCheckbox } from './DownloadUI'
import { handleWindowAction } from './WindowConfirmModal'
import { IconCloud, IconDownload, IconLibrary, IconSettings } from './Icons'
import type { ActiveTab } from '@shared/types'
import { buildMergedTodoItems, getUrgentTodoCount } from '../pages/schedule/todo-utils'
import { aggregateTaskState } from '../download/progress'
import { UnifiedSearchBar } from './CommandPaletteModal'

/** 应用主题：直接设置 data-theme，瞬时切换（无过渡动画）。 */
function applyTheme(theme: Theme): void {
  const resolved = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme
  document.documentElement.setAttribute('data-theme', resolved)
  if (resolved === 'dark') {
    document.documentElement.classList.add('dark')
  } else {
    document.documentElement.classList.remove('dark')
  }
  window.api.setTheme(resolved).catch(() => undefined)
}

export { applyTheme }

const HEADER_CAPSULE_BASE_CLS =
  'group inline-flex h-8 shrink-0 items-center justify-center rounded-xl border px-2.5 text-xs font-medium transition-colors duration-150 shadow-2xs cursor-pointer active:scale-[0.98]'
const HEADER_CAPSULE_ACTIVE_CLS =
  'bg-accent text-white border-accent shadow-glow-sm'
const HEADER_CAPSULE_INACTIVE_CLS =
  'border-bd bg-surface-2 text-text-2 hover:bg-surface-1 hover:border-bd-strong hover:text-text-1'
const HEADER_EXPAND_WRAP_CLS =
  'grid grid-cols-[0fr] opacity-0 transition-[grid-template-columns,opacity,margin] duration-200 ease-out group-hover:ml-1.5 group-hover:grid-cols-[1fr] group-hover:opacity-100 group-focus-visible:ml-1.5 group-focus-visible:grid-cols-[1fr] group-focus-visible:opacity-100'

/** 独立的传输状态胶囊组件：仅订阅汇总指标与实时速率，避免进度高频更新触发整条 TitleBar 重渲染 */
function TransferStatusCapsule({
  activeTab,
  recoverableCount,
  onOpenTransfer
}: {
  activeTab: ActiveTab
  recoverableCount: number
  onOpenTransfer?: () => void
}) {
  const [speed, setSpeed] = useState<{ down: number; up: number }>({ down: 0, up: 0 })

  useEffect(() => {
    return window.api.download.onTransferSpeed(s => {
      setSpeed(prev => (prev.down === s.down && prev.up === s.up ? prev : s))
    })
  }, [])

  const { activeCount, doneCount, overallPct } = useAppStore(
    useShallow(s => {
      let active = 0
      let done = 0
      let totalBytes = 0
      let receivedBytes = 0
      const seenBaseIds = new Set<string>()
      for (const p of Object.values(s.progress)) {
        if (p.taskId.includes('_scan_')) continue
        const isCloud = p.taskId.endsWith('_cloud')
        const baseId = isCloud ? p.taskId.slice(0, -'_cloud'.length) : p.taskId
        // 若本地记录存在则由本地条目聚合双端；仅当本地缺失（孤立云端任务）时单独计入
        if (isCloud && s.progress[baseId]) continue
        if (seenBaseIds.has(baseId)) continue
        seenBaseIds.add(baseId)
        const cloudId = isCloud ? p.taskId : s.cloudLinkedIds[p.taskId]
        const localEntry = isCloud ? undefined : p
        const cloudEntry = cloudId ? s.progress[cloudId] : undefined
        const agg = aggregateTaskState(localEntry, cloudEntry)
        if (!localEntry && cloudEntry) {
          if (cloudEntry.state === 'downloading' || cloudEntry.state === 'pending' || cloudEntry.state === 'paused') {
            active++
            if (cloudEntry.total > 0) {
              totalBytes += cloudEntry.total
              receivedBytes += cloudEntry.received
            }
          } else if (cloudEntry.state === 'done' || cloudEntry.state === 'skipped') {
            done++
          }
          continue
        }
        if (agg.state === 'downloading' || agg.state === 'pending' || agg.state === 'paused') {
          active++
          if (agg.total > 0) {
            totalBytes += agg.total
            receivedBytes += agg.received
          }
        } else if (agg.state === 'done' || agg.state === 'skipped') {
          done++
        }
      }
      const pct = active > 0 && totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0
      return { activeCount: active, doneCount: done, overallPct: pct }
    })
  )

  const speedText =
    speed.down > 1024
      ? ` · ↓ ${formatBytes(speed.down)}/s`
      : speed.up > 1024
        ? ` · ↑ ${formatBytes(speed.up)}/s`
        : ''

  return (
    <button
      type="button"
      onClick={onOpenTransfer}
      aria-label={`传输${activeCount > 0 ? `，${activeCount} 项任务进行中` : ''}`}
      data-testid="titlebar-transfer-btn"
      className={`${HEADER_CAPSULE_BASE_CLS} ${
        activeTab === 'transfer'
          ? HEADER_CAPSULE_ACTIVE_CLS
          : activeCount > 0
            ? 'border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 hover:border-accent/50'
            : HEADER_CAPSULE_INACTIVE_CLS
      }`}
      title={`传输：${recoverableCount ? `${recoverableCount} 项任务待恢复 · ` : ''}${activeCount > 0 ? `${activeCount} 项任务进行中` : '查看传输队列与历史'}`}
    >
      {activeCount > 0 ? (
        <>
          <span className="relative flex h-2 w-2 shrink-0 mr-1.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-accent" />
          </span>
          <IconDownload size={14} />
          <span
            className={`ml-1.5 rounded-full px-1.5 font-mono text-[10px] leading-4 tabular-nums ${
              activeTab === 'transfer' ? 'bg-white/20 text-white' : 'bg-accent/15 text-accent'
            }`}
          >
            {activeCount}
          </span>
          <span className={HEADER_EXPAND_WRAP_CLS}>
            <span className="overflow-hidden whitespace-nowrap tabular-nums">
              传输 ({activeCount} 项{speedText}
              {overallPct > 0 ? ` · ${overallPct}%` : ''})
            </span>
          </span>
        </>
      ) : (
        <>
          <IconDownload size={14} />
          <span className={HEADER_EXPAND_WRAP_CLS}>
            <span className="overflow-hidden whitespace-nowrap">传输</span>
          </span>
          {recoverableCount > 0 && (
            <span
              className={`ml-1.5 rounded-full px-1.5 font-mono text-[10px] leading-4 ${
                activeTab === 'transfer' ? 'bg-white/20 text-white' : 'bg-danger text-white'
              }`}
            >
              {recoverableCount}
            </span>
          )}
          {doneCount > 0 && (
            <span
              className={`ml-1.5 rounded-full px-1.5 font-mono text-[10px] leading-4 ${
                activeTab === 'transfer' ? 'bg-white/20 text-white' : 'bg-surface-3 text-text-3'
              }`}
            >
              {doneCount}
            </span>
          )}
        </>
      )}
    </button>
  )
}

export function TitleBar({
  onOpenSettings,
  onOpenTransfer
}: {
  onOpenSettings?: () => void
  onOpenTransfer?: () => void
}) {
  const stage = useAppStore(s => s.stage)
  const activeTab = useAppStore(s => s.activeTab)
  const lastCourseTab = useAppStore(s => s.lastCourseTab)
  const setActiveTab = useAppStore(s => s.setActiveTab)
  const cloudUserToken = useAppStore(s => s.cloudUserToken)
  const cloudConnStatus = useAppStore(s => s.cloudConnStatus)
  const { scheduleEventsCache, manualTodos, todoCompletedIds } = useAppStore(
    useShallow(s => ({
      scheduleEventsCache: s.scheduleEventsCache,
      manualTodos: s.manualTodos,
      todoCompletedIds: s.todoCompletedIds
    }))
  )
  const urgentTodoCount = useMemo(() => {
    if (stage !== 'browser') return 0
    const merged = buildMergedTodoItems(scheduleEventsCache, manualTodos, todoCompletedIds)
    return getUrgentTodoCount(merged, 48)
  }, [stage, scheduleEventsCache, manualTodos, todoCompletedIds])

  const [recoverableCount, setRecoverableCount] = useState(0)
  const [updateCourseCount, setUpdateCourseCount] = useState(0)
  useEffect(() => {
    if (stage !== 'browser' || !window.api.backup) return
    let mounted = true
    const refresh = (): void => { void window.api.backup.status().then(s => { if (mounted) { setRecoverableCount(s.recoverableCount || 0); setUpdateCourseCount(s.updateCourseCount || 0) } }).catch(() => {}) }
    refresh()
    const unsubscribe = window.api.backup.onChanged(refresh)
    return () => { mounted = false; unsubscribe() }
  }, [stage])

  const isMac = window.api.platform === 'darwin'

  // 课程与学业日程内容源，与全局系统传输中心/设置严格解耦
  const tabOptions: SegmentedOption<string>[] = [
    { key: 'canvas', label: 'Canvas' },
    { key: 'audited', label: '旁听' },
    { key: 'cnmooc', label: 'CNMOOC' },
    {
      key: 'schedule',
      label: '日程',
      title:
        urgentTodoCount > 0
          ? `近 48 小时内有 ${urgentTodoCount} 项待办或考试临近截止`
          : undefined,
      badge:
        urgentTodoCount > 0 ? (
          <span className="rounded-full bg-accent/15 px-1.5 py-0.2 font-mono text-3xs font-semibold text-accent">
            {urgentTodoCount}
          </span>
        ) : undefined
    }
  ]

  const isDetailView = activeTab === 'settings' || activeTab === 'transfer' || activeTab === 'cloudpan' || activeTab === 'library'

  return (
    <div
      className={`drag-region relative z-40 flex h-14 select-none items-center border-b border-bd bg-surface-3 text-sm text-text-2 ${
        isMac ? 'pl-[80px] pr-4' : 'pl-4 pr-0'
      }`}
    >
      {stage === 'browser' && (
        isDetailView ? (
          <div className="no-drag flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setActiveTab(lastCourseTab || 'canvas')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-bd bg-surface-2 px-3 py-1.5 text-xs font-medium text-text-1 hover:border-bd-strong hover:bg-surface-1 transition-all shadow-2xs cursor-pointer"
              title="返回课程列表"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 12H5m7 7l-7-7 7-7" />
              </svg>
              <span>返回课程</span>
            </button>
            <span className="text-text-4 font-mono text-xs">/</span>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-1">
              {activeTab === 'library' ? (
                <>
                  <IconLibrary size={13} />
                  <span>资源库</span>
                </>
              ) : activeTab === 'transfer' ? (
                <>
                  <IconDownload size={13} />
                  <span>传输</span>
                </>
              ) : activeTab === 'cloudpan' ? (
                <>
                  <IconCloud size={13} />
                  <span>云盘</span>
                </>
              ) : (
                <>
                  <IconSettings size={13} />
                  <span>设置</span>
                </>
              )}
            </span>
          </div>
        ) : (
          <div className="no-drag flex h-full items-end">
            <Segmented 
              options={tabOptions} 
              value={activeTab} 
              onChange={(v) => {
                setActiveTab(v as any)
              }} 
              size="lg" 
              className="mb-2"
            />
          </div>
        )
      )}

      {stage === 'browser' ? (
        <UnifiedSearchBar />
      ) : (
        <div className="flex-1" />
      )}

      {stage === 'browser' && (
        <div className={`no-drag flex items-center gap-2 shrink-0 ${!isMac ? 'mr-1.5' : ''}`}>
          {/* 资源库快速入口（默认图标，悬停动画展开文字） */}
          <button
            type="button"
            aria-label={`资源库${updateCourseCount ? `，${updateCourseCount} 门收藏课程有待下载更新` : ''}`}
            data-testid="titlebar-library-btn"
            title={activeTab === 'library' ? '点击返回课程列表' : '资源库：收藏课程与待下载更新'}
            onClick={() => setActiveTab(activeTab === 'library' ? lastCourseTab || 'canvas' : 'library')}
            className={`${HEADER_CAPSULE_BASE_CLS} ${
              activeTab === 'library' ? HEADER_CAPSULE_ACTIVE_CLS : HEADER_CAPSULE_INACTIVE_CLS
            }`}
          >
            <IconLibrary size={14} />
            <span className={HEADER_EXPAND_WRAP_CLS}>
              <span className="overflow-hidden whitespace-nowrap">资源库</span>
            </span>
            {updateCourseCount > 0 && (
              <span
                className={`ml-1.5 rounded-full px-1.5 font-mono text-[10px] leading-4 ${
                  activeTab === 'library' ? 'bg-white/20 text-white' : 'bg-accent/15 text-accent'
                }`}
              >
                {updateCourseCount}
              </span>
            )}
          </button>

          {/* 交大云盘快速入口（默认图标+状态点，悬停动画展开文字） */}
          <button
            type="button"
            aria-label={cloudConnStatus === 'connecting' ? '云盘连接中' : '云盘'}
            data-testid="titlebar-cloudpan-btn"
            onClick={() => {
              if (!cloudUserToken) {
                setActiveTab('settings')
              } else if (activeTab === 'cloudpan') {
                setActiveTab(lastCourseTab || 'canvas')
              } else {
                setActiveTab('cloudpan')
              }
            }}
            className={`${HEADER_CAPSULE_BASE_CLS} ${
              activeTab === 'cloudpan'
                ? HEADER_CAPSULE_ACTIVE_CLS
                : cloudUserToken
                  ? HEADER_CAPSULE_INACTIVE_CLS
                  : 'border-bd bg-surface-2 text-text-3 hover:bg-surface-1 hover:border-bd-strong hover:text-text-2'
            }`}
            title={
              !cloudUserToken
                ? '交大云盘未连接，点击前往设置授权'
                : activeTab === 'cloudpan'
                  ? '点击返回课程列表'
                  : '交大云盘已连接，点击打开云盘资源管理器'
            }
          >
            {cloudConnStatus === 'connecting' ? (
              <>
                <span className="relative flex h-2 w-2 shrink-0 mr-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-info opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-info" />
                </span>
                <IconCloud size={14} />
                <span className={HEADER_EXPAND_WRAP_CLS}>
                  <span className="overflow-hidden whitespace-nowrap">云盘连接中...</span>
                </span>
              </>
            ) : cloudUserToken ? (
              <>
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-success mr-1.5" />
                <IconCloud size={14} />
                <span className={HEADER_EXPAND_WRAP_CLS}>
                  <span className="overflow-hidden whitespace-nowrap">云盘</span>
                </span>
              </>
            ) : (
              <>
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-surface-4 mr-1.5" />
                <IconCloud size={14} />
                <span className={HEADER_EXPAND_WRAP_CLS}>
                  <span className="overflow-hidden whitespace-nowrap">云盘</span>
                </span>
              </>
            )}
          </button>

          {/* 全局传输看板（默认图标+状态角标，悬停动画展开文字） */}
          <TransferStatusCapsule
            activeTab={activeTab}
            recoverableCount={recoverableCount}
            onOpenTransfer={onOpenTransfer}
          />

          <UpdateBadge />

          {/* 全局设置（默认图标，悬停动画展开文字） */}
          <button
            type="button"
            aria-label="设置"
            data-testid="titlebar-settings-btn"
            onClick={onOpenSettings}
            className={`${HEADER_CAPSULE_BASE_CLS} ${
              activeTab === 'settings' ? HEADER_CAPSULE_ACTIVE_CLS : HEADER_CAPSULE_INACTIVE_CLS
            }`}
            title={activeTab === 'settings' ? '点击返回课程列表' : '全局设置与偏好'}
          >
            <IconSettings size={14} />
            <span className={HEADER_EXPAND_WRAP_CLS}>
              <span className="overflow-hidden whitespace-nowrap">设置</span>
            </span>
          </button>
        </div>
      )}

      {/* Windows / Linux 右上角原生风格窗口控制三键 */}
      {!isMac && <WindowsCaptionButtons />}
    </div>
  )
}

// ─── Windows / Linux 原生风格窗口控制三键 ─────────────────────

/** Windows / Linux 原生风格窗口控制三键：最小化 [-]、最大化/还原 [□/❐]、关闭 [×]
 *  放置在标题栏最右侧，高度占满 h-full，关闭键 hover 呈现标准红底高亮 (#E81123)。 */
function WindowsCaptionButtons() {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let mounted = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const sync = (): void => {
      void window.api.window
        .isMaximized()
        .then(r => {
          if (mounted) setMaximized(r.maximized)
        })
        .catch(() => undefined)
    }
    const onResize = (): void => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        sync()
      }, 120)
    }
    sync()
    window.addEventListener('resize', onResize)
    return () => {
      mounted = false
      if (timer !== null) clearTimeout(timer)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  return (
    <div className="no-drag mr-2.5 flex items-center gap-1" role="group" aria-label="窗口控制">
      {/* 最小化 */}
      <button
        type="button"
        title="最小化"
        aria-label="最小化"
        onClick={() => void handleWindowAction('minimize')}
        className="flex h-8 w-9 items-center justify-center rounded-lg text-text-3 transition-all hover:bg-surface-2 hover:text-text-1 active:scale-95 active:bg-surface-4 cursor-pointer"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="M2.5 6h7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>

      {/* 最大化 / 还原 */}
      <button
        type="button"
        title={maximized ? '向下还原' : '最大化'}
        aria-label={maximized ? '向下还原' : '最大化'}
        onClick={() => void window.api.window.toggleMaximize()}
        className="flex h-8 w-9 items-center justify-center rounded-lg text-text-3 transition-all hover:bg-surface-2 hover:text-text-1 active:scale-95 active:bg-surface-4 cursor-pointer"
      >
        {maximized ? (
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="3.5" width="6.5" height="6.5" rx="1.4" />
            <path d="M4 3.5V2.8A1.3 1.3 0 0 1 5.3 1.5h3.9A1.3 1.3 0 0 1 10.5 2.8v3.9A1.3 1.3 0 0 1 9.2 8H8.5" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2.25" y="2.25" width="7.5" height="7.5" rx="1.6" />
          </svg>
        )}
      </button>

      {/* 关闭 */}
      <button
        type="button"
        title="关闭"
        aria-label="关闭"
        onClick={() => void handleWindowAction('close')}
        className="flex h-8 w-9 items-center justify-center rounded-lg text-text-3 transition-all hover:bg-rose-500 hover:text-white active:scale-95 active:bg-rose-600 cursor-pointer"
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M3 3l6 6M9 3l-6 6" />
        </svg>
      </button>
    </div>
  )
}

/** 新版本提醒徽章：启动检查 + 每 4 小时后台静默复查，状态收口到全局 Store 与设置页同步。
 *  autoDownloadUpdate 开启时自动后台下载，就绪后弹一次系统通知并显示「重启更新」（不自动强关打断使用）。 */
const UPDATE_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000

function UpdateBadge() {
  const {
    info,
    phase,
    progress,
    error,
    autoDownloadUpdate,
    setAutoDownloadUpdate,
    setUpdateRuntime
  } = useAppStore(
    useShallow(s => ({
      info: s.updateInfo,
      phase: s.updatePhase,
      progress: s.updateProgress,
      error: s.updateError,
      autoDownloadUpdate: s.autoDownloadUpdate,
      setAutoDownloadUpdate: s.setAutoDownloadUpdate,
      setUpdateRuntime: s.setUpdateRuntime
    }))
  )
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const notifiedVersionRef = useRef<string | null>(null)

  const startDownload = (): void => {
    setUpdateRuntime({
      updateProgress: null,
      updateError: null,
      updatePhase: 'downloading'
    })
    void window.api.downloadUpdate().then(res => {
      if (res && !res.ok && res.error) {
        setUpdateRuntime({ updatePhase: 'failed', updateError: res.error })
      }
    }).catch(err => {
      setUpdateRuntime({
        updatePhase: 'failed',
        updateError: err instanceof Error ? err.message : '下载启动失败'
      })
    })
  }

  useEffect(() => {
    let cancelled = false
    const runCheck = (force = false): void => {
      void window.api.checkUpdate(force ? { force: true } : undefined).then(r => {
        if (cancelled) return
        const st = useAppStore.getState()
        // 后台自动复查若暂时失败，保留已有有效新版提示，不冲掉已检测到的版本
        if (r.error && st.updateInfo?.hasUpdate) return
        setUpdateRuntime({ updateInfo: r })
        if (r.hasUpdate && r.asset && st.autoDownloadUpdate && st.updatePhase === 'idle') {
          startDownload()
        }
      }).catch(() => undefined)
    }

    runCheck(false)
    const timer = window.setInterval(() => runCheck(true), UPDATE_POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 订阅主进程下载事件驱动共享状态机
  useEffect(() => {
    const offP = window.api.onUpdateProgress(p => {
      setUpdateRuntime({ updateProgress: p, updatePhase: 'downloading' })
    })
    const offR = window.api.onUpdateReady(() => {
      setUpdateRuntime({ updatePhase: 'ready', updateProgress: null, updateError: null })
      const ver = useAppStore.getState().updateInfo?.latestVersion
      if (ver && notifiedVersionRef.current !== ver) {
        notifiedVersionRef.current = ver
        void window.api.notify('新版本已就绪', `v${ver} 已下载完成，点击顶栏「重启更新」即可安装`).catch(() => undefined)
      }
    })
    const offF = window.api.onUpdateFailed(e => {
      setUpdateRuntime({ updatePhase: 'failed', updateError: e.error })
    })
    return () => { offP(); offR(); offF() }
  }, [setUpdateRuntime])

  useClickOutside(ref, () => setOpen(false), { enabled: open })

  if (!info?.hasUpdate || !info.latestVersion) return null

  const hasAsset = !!info.asset
  const badgeText =
    phase === 'downloading'
      ? (progress?.percent ? `下载 ${Math.round(progress.percent)}%` : '下载中…')
      : phase === 'ready' ? '重启更新'
        : phase === 'failed' ? '更新失败'
          : `新版 v${info.latestVersion}`

  return (
    <div className="relative no-drag" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1 rounded-full bg-accent-15 px-2 py-0.5 text-2xs font-medium text-accent-light ring-1 ring-accent-25 transition-all hover:bg-accent-20"
        title={`检测到新版本 v${info.latestVersion}（当前 v${info.currentVersion}），点击查看`}
      >
        <span className="relative inline-block h-1.5 w-1.5 rounded-full bg-accent">
          <span className="absolute inset-0 animate-pulse rounded-full bg-accent opacity-60" />
        </span>
        {badgeText}
      </button>
      {open && (
        <div className="animate-fadeIn absolute right-0 top-full z-50 mt-2 w-72 rounded-xl border border-bd-strong bg-surface-1 p-4 text-xs leading-relaxed text-text-2 shadow-2xl">
          <div className="mb-1 text-sm font-semibold text-text-1">发现新版本</div>
          <div className="mb-2 text-text-3">
            v{info.currentVersion} → <span className="font-medium text-accent-light">v{info.latestVersion}</span>
          </div>

          {/* idle / failed：显示 release notes */}
          {(phase === 'idle' || phase === 'failed') && info.releaseNotes && (
            <div className="mb-3 max-h-32 overflow-y-auto rounded-lg bg-surface-3 p-2 text-2xs text-text-3">
              <pre className="whitespace-pre-wrap font-sans">{info.releaseNotes}</pre>
            </div>
          )}

          {/* failed 错误文案 */}
          {phase === 'failed' && error && (
            <div className="mb-3 rounded-lg bg-surface-3 p-2 text-2xs text-text-3">{error}</div>
          )}

          {/* downloading 进度条 */}
          {phase === 'downloading' && (
            <div className="mb-3">
              <div className="mb-1 flex items-center justify-between text-2xs text-text-3">
                <span>正在下载更新…</span>
                <span className="font-mono">
                  {progress?.percent ? `${Math.round(progress.percent)}%` : ''}
                  {progress?.total
                    ? ` · ${formatBytes(progress.loaded)}/${formatBytes(progress.total)}`
                    : progress?.loaded ? ` · ${formatBytes(progress.loaded)}` : ''}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-300"
                  style={{ width: `${progress?.percent ?? 0}%` }}
                />
              </div>
            </div>
          )}

          {/* idle：下载更新 + 自动下载开关 + 前往下载兜底 */}
          {phase === 'idle' && (
            <>
              <button
                type="button"
                onClick={startDownload}
                disabled={!hasAsset}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-semibold text-white shadow-glow-sm transition-all hover:bg-accent-light active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {hasAsset ? '下载更新' : '当前平台暂不支持自动更新'}
              </button>
              {hasAsset && (
                <label className="mt-2 flex items-center gap-2 text-2xs text-text-3 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoDownloadUpdate}
                    onChange={e => {
                      setAutoDownloadUpdate(e.target.checked)
                      if (e.target.checked) startDownload()
                    }}
                    className="sr-only"
                  />
                  <TriCheckbox state={autoDownloadUpdate ? 'all' : 'none'} />
                  <span>以后检测到新版后台自动下载</span>
                </label>
              )}
              <button
                type="button"
                onClick={() => {
                  if (!info.releaseUrl) return
                  void window.api.openExternal(info.releaseUrl).then(res => {
                    if (res && !res.ok) {
                      setUpdateRuntime({ updatePhase: 'failed', updateError: '打开外部链接失败' })
                    }
                  }).catch(err => {
                    setUpdateRuntime({
                      updatePhase: 'failed',
                      updateError: err instanceof Error ? err.message : '打开外部链接失败'
                    })
                  })
                }}
                className="mt-2 inline-flex h-7 w-full items-center justify-center gap-1.5 text-2xs text-text-4 transition-colors hover:text-text-2"
              >
                前往发布页手动下载
              </button>
            </>
          )}

          {/* downloading：取消 */}
          {phase === 'downloading' && (
            <button
              type="button"
              onClick={() => {
                void window.api.cancelUpdate().then(() => {
                  setUpdateRuntime({ updatePhase: 'idle', updateProgress: null })
                }).catch(err => {
                  setUpdateRuntime({
                    updatePhase: 'failed',
                    updateError: err instanceof Error ? err.message : '取消下载失败'
                  })
                })
              }}
              className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl border border-bd bg-surface-2 px-3 text-xs font-medium text-text-2 transition-all hover:bg-surface-3"
            >
              取消下载
            </button>
          )}

          {/* ready：安装并重启（主进程 spawn 安装器后 app.quit） */}
          {phase === 'ready' && (
            <button
              type="button"
              onClick={() => {
                void window.api.installUpdate().then(res => {
                  if (res && !res.ok && res.error) {
                    setUpdateRuntime({ updatePhase: 'failed', updateError: res.error })
                  }
                }).catch(err => {
                  setUpdateRuntime({
                    updatePhase: 'failed',
                    updateError: err instanceof Error ? err.message : '安装更新失败'
                  })
                })
              }}
              className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-semibold text-white shadow-glow-sm transition-all hover:bg-accent-light active:scale-[0.98]"
            >
              安装并重启
            </button>
          )}

          {/* failed：重试 + 前往下载兜底 */}
          {phase === 'failed' && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={startDownload}
                disabled={!hasAsset}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-semibold text-white shadow-glow-sm transition-all hover:bg-accent-light active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
              >
                重试下载
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!info.releaseUrl) return
                  void window.api.openExternal(info.releaseUrl).then(res => {
                    if (res && !res.ok) {
                      setUpdateRuntime({ updatePhase: 'failed', updateError: '打开外部链接失败' })
                    }
                  }).catch(err => {
                    setUpdateRuntime({
                      updatePhase: 'failed',
                      updateError: err instanceof Error ? err.message : '打开外部链接失败'
                    })
                  })
                }}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-bd bg-surface-2 px-3 text-xs font-medium text-text-2 transition-all hover:bg-surface-3"
              >
                前往下载
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}


