/**
 * 各课程浏览页面共享的下载状态 hooks
 *
 * 抽取下载进度订阅、主进程快照恢复以及批次下载完成检测等通用逻辑。
 */
import { useCallback, useEffect, useRef } from 'react'
import { useAppStore } from '../store/app'
import type { DownloadBatchOwner } from '../store/slices/download-slice'
import { useShallow } from 'zustand/shallow'
import { restoreDownloadSnapshot, computeBatchStats, isRestoredBatchActive, clearRestoredBatchActive } from '../download/progress'
import type { ActiveTab } from '@shared/types'
import {
  buildMergedTodoItems,
  formatTodoCountdown,
  pickPendingDueNotifications,
  todoNotifyKey
} from '../pages/schedule/todo-utils'

let lastScheduleRefreshAt = 0

export function resetScheduleRefreshThrottle(): void {
  lastScheduleRefreshAt = 0
}

// ─── useDownloadProgressSubscription ───────────────────────────

/**
 * 订阅主进程的下载进度事件，写入 store；
 * 并在组件挂载/重载时向主进程拉取全量快照，恢复正在传输与历史状态。
 */
export function useDownloadProgressSubscription(): void {
  const applyProgress = useAppStore(s => s.applyProgress)
  useEffect(() => {
    // 启动/重载时：拉取主进程全量任务快照，根治页面刷新后任务蒸发
    if (window.api?.download?.getSnapshot) {
      window.api.download
        .getSnapshot()
        .then(snapshot => {
          restoreDownloadSnapshot(snapshot)
        })
        .catch(err => {
          console.warn('[snapshot] 拉取主进程下载快照失败:', err)
        })
    }

    return window.api.download.onProgress(p => applyProgress(p))
  }, [applyProgress])
}

// ─── useDownloadCompletion ─────────────────────────────────────

/**
 * 当所有选中任务都到达终态时，自动将 downloading 置为 false，
 * 并弹出系统通知汇报成功/失败数量。
 * @param selectedTaskIds 选中的任务 ID 列表
 * @param activeCount 来自 useDownloadStats 的 active 计数
 * @param doneCount 来自 useDownloadStats 的 done（成功+跳过）计数
 * @param failedCount 来自 useDownloadStats 的 failed（error）计数
 * @param skipWhenEmpty 为 true 时，selected 为空直接 return（CanvasBrowser 场景：扫描阶段下载任务还没注册）
 */
export function useDownloadCompletion(
  selectedTaskIds: string[],
  activeCount: number,
  skipWhenEmpty = false,
  doneCount?: number,
  failedCount?: number,
  owner?: Exclude<DownloadBatchOwner, null>
): void {
  const { downloading, downloadBatchOwner, setDownloading } = useAppStore(
    useShallow(s => ({
      downloading: s.downloading,
      downloadBatchOwner: s.downloadBatchOwner,
      setDownloading: s.setDownloading
    }))
  )

  // 每个下载批次只通知一次：downloading 由 false→true 时重置标记
  const notifiedRef = useRef(false)
  useEffect(() => {
    if (downloading) notifiedRef.current = false
  }, [downloading])

  useEffect(() => {
    if (!downloading) return
    // Keep-Alive 多页签隔离：仅由发起本次批次的页面负责收尾与通知，避免隐藏页签提前置位或重复弹窗
    if (owner && downloadBatchOwner !== null && downloadBatchOwner !== owner) return
    if (skipWhenEmpty && selectedTaskIds.length === 0) return
    // [Bug Fix] 移除 selectedTaskIds.length === 0 的短路判断。
    // 用户可能先全选→开始下载→然后取消全选，此时 selectedTaskIds 为空
    // 但实际任务仍在运行。只根据 activeCount 判断是否真正完成。
    if (activeCount === 0) {
      setDownloading(false)
      // 下载全部收尾 → 系统通知汇报成功/失败数量（每个批次仅一次）
      if (!notifiedRef.current && (typeof doneCount === 'number' || typeof failedCount === 'number')) {
        notifiedRef.current = true
        const done = doneCount ?? 0
        const failed = failedCount ?? 0
        if (done === 0 && failed === 0) return  // 没有任何任务进入终态（如全部取消），不打扰
        const body = failed > 0
          ? `成功 ${done} 项，失败 ${failed} 项`
          : `全部 ${done} 项完成`
        window.api.notify('下载完成', body).catch(() => undefined)
      }
    }
  }, [downloading, downloadBatchOwner, owner, selectedTaskIds, activeCount, setDownloading, skipWhenEmpty, doneCount, failedCount])
}

// ─── useGlobalDownloadCompletion ───────────────────────────────

/**
 * [Bug Fix / 重载语义] 页面重载（Ctrl+R）后恢复的下载批次收尾器。
 *
 * 重载后页面级 useDownloadCompletion 因 selected 为空（扫描/勾选态不持久化）+
 * skipWhenEmpty 不会把 downloading 收回 false——进度环会永远显示"下载进行中"。
 * 本 hook 挂在 App 级（页面之外），只接管「快照恢复的批次」：
 * restoreDownloadSnapshot 置位 restoredBatchActive 标志，此处订阅 progress 变化、
 * 基于 batchTaskIds 统计 active，归零即收尾 + 通知 + 清标志。
 * 正常批次（页面 onDownload 发起）不置标志，仍由页面 hook 负责，避免双重通知。
 */
export function useGlobalDownloadCompletion(): void {
  const downloading = useAppStore(s => s.downloading)
  const batchTaskIds = useAppStore(s => s.batchTaskIds)
  const setDownloading = useAppStore(s => s.setDownloading)

  // progress 变化驱动重查（订阅整个 map 的引用变化——applyProgress 批处理已合并，
  // 每 flush 一次仅一次重渲染）
  const progress = useAppStore(s => s.progress)

  useEffect(() => {
    if (!downloading || !isRestoredBatchActive()) return
    const store = useAppStore.getState()
    if (store.downloadBatchOwner && store.downloadBatchOwner !== 'recovery') {
      clearRestoredBatchActive()
      return
    }
    const ids = store.batchTaskIds
    if (ids.length === 0) {
      // 无批次集（如全部已被移除）→ 直接收尾
      clearRestoredBatchActive()
      setDownloading(false)
      return
    }
    const stats = computeBatchStats(
      ids,
      store.progress,
      store.cloudLinkedIds,
      store.downloadMode === 'both'
    )
    if (stats.active > 0) return
    clearRestoredBatchActive()
    setDownloading(false)
    const done = stats.done
    const failed = stats.failed
    if (done === 0 && failed === 0) return  // 全取消不打扰
    const body = failed > 0 ? `成功 ${done} 项，失败 ${failed} 项` : `全部 ${done} 项完成`
    window.api.notify('下载完成', body).catch(() => undefined)
  }, [downloading, batchTaskIds, progress, setDownloading])
}

// ─── useRelogin ───────────────────────────────────────────────

/**
 * 统一的运行中重新登录入口（不清空正在进行的本地下载任务）：
 * 将认证状态标记为过期、清空旧扫描错误态并直接切回登录页续期。
 */
export function useRelogin(): () => void {
  const { setAuth, resetScanResults, setStage } = useAppStore(
    useShallow(s => ({
      setAuth: s.setAuth,
      resetScanResults: s.resetScanResults,
      setStage: s.setStage
    }))
  )

  return useCallback(() => {
    setAuth({ loggedIn: false, expired: true })
    resetScanResults()
    setStage('login')
  }, [setAuth, resetScanResults, setStage])
}

// ─── usePendingCourseJump ─────────────────────────────────────

/**
 * 响应全局快捷搜索（Ctrl+K）发起的跨课程目录跳转定位。
 */
export function usePendingCourseJump(
  tab: ActiveTab,
  onNavigateCourse: (courseId: number | string) => void
): void {
  const pendingJumpTarget = useAppStore(s => s.pendingJumpTarget)
  const setPendingJumpTarget = useAppStore(s => s.setPendingJumpTarget)

  useEffect(() => {
    if (!pendingJumpTarget || pendingJumpTarget.tab !== tab) return
    if (pendingJumpTarget.courseId !== undefined) {
      onNavigateCourse(pendingJumpTarget.courseId)
    }
    if (!pendingJumpTarget.query) {
      setPendingJumpTarget(null)
    }
  }, [pendingJumpTarget, tab, onNavigateCourse, setPendingJumpTarget])
}

// ─── useTodoDeadlineNotifier ──────────────────────────────────

/**
 * 在浏览器主阶段按周期检测未完成且临期的 DDL / 考试 / 个人待办，并发送系统桌面提醒。
 */
export function useTodoDeadlineNotifier(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    let mounted = true

    const checkAndNotify = async (): Promise<void> => {
      const state = useAppStore.getState()
      if (!state.ddlReminderEnabled) return
      const now = Date.now()
      const shouldRefresh = state.scheduleEventsCache.length === 0 || (now - lastScheduleRefreshAt > 10 * 60 * 1000)
      if (shouldRefresh && window.api?.schedule?.fetchEvents) {
        try {
          const res = await window.api.schedule.fetchEvents()
          if (mounted && res.ok && res.events) {
            lastScheduleRefreshAt = Date.now()
            state.setScheduleEventsCache(res.events)
          }
        } catch { /* ignore */ }
      }

      if (!mounted) return
      const fresh = useAppStore.getState()
      if (!fresh.ddlReminderEnabled) return

      const merged = buildMergedTodoItems(
        fresh.scheduleEventsCache,
        fresh.manualTodos,
        fresh.todoCompletedIds
      )
      const pending = pickPendingDueNotifications(
        merged,
        fresh.notifiedTodoKeys,
        fresh.ddlReminderHoursBefore
      )
      if (pending.length === 0) return

      const toMark: string[] = []
      for (const item of pending.slice(0, 3)) {
        const countdown = formatTodoCountdown(item.dueAt)
        const title = `待办即将截止（${countdown.label}）`
        const body = item.courseName ? `${item.courseName} · ${item.title}` : item.title
        await window.api?.notify?.(title, body).catch(() => undefined)
        toMark.push(todoNotifyKey(item))
      }
      if (toMark.length > 0 && mounted) {
        fresh.markTodosNotified(toMark)
      }
    }

    void checkAndNotify()
    const timer = setInterval(() => {
      void checkAndNotify()
    }, 10 * 60 * 1000)

    return () => {
      mounted = false
      clearInterval(timer)
    }
  }, [enabled])
}
