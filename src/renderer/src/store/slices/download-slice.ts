import type { StateCreator } from 'zustand'
import type {
  DownloadMode,
  FileConflictStrategy,
  DownloadProgress,
  DownloadHistoryItem
} from '@shared/types'
import { APP_DEFAULTS } from '@shared/config/defaults'
import { sanitizeLocalDestRootPreference } from '@shared/utils'
import type { AppState } from '../app'

// applyProgress 的批处理缓冲（模块级，便于 resetProgress / remove 同步清零）
let progressPending: Map<string, DownloadProgress> | null = null
let progressMicrotaskScheduled = false

export function resetProgressPendingBuffer(): void {
  progressPending = null
  progressMicrotaskScheduled = false
}

function purgePendingByBaseId(baseId: string): void {
  if (!progressPending) return
  progressPending.delete(baseId)
  progressPending.delete(baseId + '_cloud')
}

function purgeFinishedPending(): void {
  if (!progressPending) return
  for (const [tid, p] of progressPending.entries()) {
    if (p.state === 'done' || p.state === 'skipped' || p.state === 'cancelled') {
      progressPending.delete(tid)
    }
  }
}

const clampConcurrency = (n: number): number =>
  Math.max(1, Math.min(16, Math.floor(Number.isFinite(n) ? n : APP_DEFAULTS.concurrency) || APP_DEFAULTS.concurrency))

export type DownloadBatchOwner = 'canvas' | 'audited' | 'cnmooc' | 'cloudpan' | 'recovery' | null

export interface DownloadSlice {
  downloadMode: DownloadMode
  fileConflictStrategy: FileConflictStrategy
  localDestRoot: string
  cloudDestRoot: string
  cloudLinkedIds: Record<string, string>
  downloading: boolean
  downloadBatchOwner: DownloadBatchOwner
  progress: Record<string, DownloadProgress>
  batchTaskIds: string[]
  maxDownloadSpeedKBps: number
  concurrency: number
  downloadHistory: DownloadHistoryItem[]

  setDownloadMode: (m: DownloadMode) => void
  setFileConflictStrategy: (s: FileConflictStrategy) => void
  setLocalDestRoot: (p: string) => void
  setCloudDestRoot: (p: string) => void
  setCloudLinkedIds: (m: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>)) => void
  setDownloading: (b: boolean, owner?: DownloadBatchOwner) => void
  resetProgress: () => void
  clearCompletedProgress: () => void
  addBatchTaskIds: (ids: string[]) => void
  resetBatchTaskIds: () => void
  markBatchPendingCancelled: () => void
  applyProgress: (p: DownloadProgress) => void
  setMaxDownloadSpeedKBps: (n: number) => void
  addDownloadHistory: (item: DownloadHistoryItem) => void
  removeDownloadHistoryItem: (taskId: string) => void
  removeProgressItem: (taskId: string) => void
  clearDownloadHistory: () => void
  setConcurrency: (n: number) => void
}

export const createDownloadSlice: StateCreator<AppState, [], [], DownloadSlice> = set => ({
  downloadMode: APP_DEFAULTS.downloadMode,
  fileConflictStrategy: APP_DEFAULTS.fileConflictStrategy,
  localDestRoot: APP_DEFAULTS.defaultLocalDestRoot,
  cloudDestRoot: APP_DEFAULTS.defaultCloudDestRoot,
  cloudLinkedIds: {},
  downloading: false,
  downloadBatchOwner: null,
  progress: {},
  batchTaskIds: [],
  maxDownloadSpeedKBps: APP_DEFAULTS.maxDownloadSpeedKBps,
  concurrency: APP_DEFAULTS.concurrency,
  downloadHistory: [],

  setDownloadMode: downloadMode => set({ downloadMode }),
  setFileConflictStrategy: fileConflictStrategy => set({ fileConflictStrategy }),
  setLocalDestRoot: localDestRoot => set({ localDestRoot: sanitizeLocalDestRootPreference(localDestRoot) }),
  setCloudDestRoot: cloudDestRoot => set({ cloudDestRoot }),
  setCloudLinkedIds: m =>
    set(state => ({ cloudLinkedIds: typeof m === 'function' ? m(state.cloudLinkedIds) : m })),
  setDownloading: (downloading, owner) =>
    set(state => ({
      downloading,
      downloadBatchOwner: !downloading ? null : owner !== undefined ? owner : state.downloadBatchOwner
    })),

  resetProgress: () => {
    resetProgressPendingBuffer()
    set({ progress: {}, batchTaskIds: [] })
  },

  clearCompletedProgress: () => {
    resetProgressPendingBuffer()
    set(state => {
      const nextProg: Record<string, DownloadProgress> = {}
      for (const [id, p] of Object.entries(state.progress)) {
        if (p.state === 'downloading' || p.state === 'pending' || p.state === 'paused') {
          nextProg[id] = p
        }
      }
      const nextBatchTaskIds = state.batchTaskIds.filter(id => {
        const p = state.progress[id]
        return p && (p.state === 'downloading' || p.state === 'pending' || p.state === 'paused')
      })
      return { progress: nextProg, batchTaskIds: nextBatchTaskIds }
    })
  },

  addBatchTaskIds: ids =>
    set(state => {
      if (ids.length === 0) return {}
      const acc = new Set(state.batchTaskIds)
      let changed = false
      for (const id of ids) {
        if (!acc.has(id)) {
          acc.add(id)
          changed = true
        }
      }
      return changed ? { batchTaskIds: [...acc] } : {}
    }),

  resetBatchTaskIds: () => set({ batchTaskIds: [] }),

  markBatchPendingCancelled: () =>
    set(state => {
      let changed = false
      const next = { ...state.progress }
      const cancelIfPending = (tid: string): void => {
        const cur = next[tid]
        const st = cur?.state
        if (st !== 'done' && st !== 'skipped' && st !== 'error' && st !== 'cancelled') {
          next[tid] = {
            ...cur,
            taskId: tid,
            state: 'cancelled',
            received: cur?.received ?? 0,
            total: cur?.total ?? 0,
            message: '已取消'
          }
          changed = true
        }
      }
      for (const tid of state.batchTaskIds) {
        cancelIfPending(tid)
        const cloudId = state.cloudLinkedIds[tid]
        if (cloudId && next[cloudId]) {
          cancelIfPending(cloudId)
        }
      }
      return changed ? { progress: next } : {}
    }),

  applyProgress: (p: DownloadProgress) => {
    if (!progressPending) progressPending = new Map()
    progressPending.set(p.taskId, p)

    const flush = (): void => {
      const batch = progressPending
      progressPending = null
      progressMicrotaskScheduled = false
      if (!batch || batch.size === 0) return
      set(state => {
        const next = { ...state.progress }
        let historyUpdated = false
        let nextHistory = state.downloadHistory
        for (const [tid, prog] of batch) {
          const prev = next[tid]
          // 防御性终态保护：若先前任务已处于终态 (done / skipped / error / cancelled)，
          // 且新到的进度事件是普通非终态 (downloading / pending)，严禁回退状态，防止异步乱序覆盖！
          const isPrevSuccess = prev?.state === 'done' || prev?.state === 'skipped'
          const isPrevAborted = prev?.state === 'error' || prev?.state === 'cancelled'
          const isNewTerminal = prog.state === 'done' || prog.state === 'skipped' || prog.state === 'error' || prog.state === 'cancelled'
          // done/skipped 不被普通进度回退；error/cancelled 允许通过 pending 重新入队重试，但不被迟到 downloading 包覆盖
          const blockStale =
            (isPrevSuccess && !isNewTerminal && prog.state !== 'pending') ||
            (isPrevAborted && prog.state === 'downloading')
          const targetState = blockStale ? prev.state : (prog.state || prev?.state)

          next[tid] = {
            ...prev,
            ...prog,
            state: targetState,
            fileName: prog.fileName || prev?.fileName,
            courseName: prog.courseName || prev?.courseName,
            filePath: prog.filePath || prev?.filePath,
            cloudPath: prog.cloudPath || prev?.cloudPath,
            storageMode: prog.storageMode || prev?.storageMode
          }
          const isFinished = targetState === 'done' || targetState === 'skipped'
          if (isFinished && !tid.includes('_scan_')) {
            const baseId = tid.replace(/_cloud$/, '')
            const mergedFilePath = prog.filePath || prev?.filePath
            const mergedCloudPath = prog.cloudPath || prev?.cloudPath
            const mergedFileName = prog.fileName || prev?.fileName
            const mergedCourseName = prog.courseName || prev?.courseName
            const mergedStorageMode = prog.storageMode || prev?.storageMode

            const existingIndex = nextHistory.findIndex(h => {
              const hBaseId = h.taskId.replace(/_cloud$/, '')
              if (hBaseId === baseId) return true
              const localMatch = !!(mergedFilePath && h.filePath === mergedFilePath)
              const cloudMatch = !!(mergedCloudPath && h.cloudPath === mergedCloudPath)
              return localMatch || cloudMatch
            })
            if (existingIndex >= 0) {
              if (!historyUpdated) {
                nextHistory = [...nextHistory]
                historyUpdated = true
              }
              const existing = nextHistory[existingIndex]
              nextHistory[existingIndex] = {
                ...existing,
                filePath: mergedFilePath || existing.filePath,
                cloudPath: mergedCloudPath || existing.cloudPath,
                fileName: mergedFileName || existing.fileName,
                courseName: mergedCourseName || existing.courseName,
                storageMode: mergedStorageMode || existing.storageMode,
                fileSize:
                  prog.total && prog.total > 0
                    ? prog.total
                    : prog.received && prog.received > 0
                      ? prog.received
                      : prev?.total && prev.total > 0
                        ? prev.total
                        : existing.fileSize
              }
            } else {
              if (!historyUpdated) {
                nextHistory = [...nextHistory]
                historyUpdated = true
              }
              const displayPath = mergedFilePath || mergedCloudPath || tid
              let fileName = mergedFileName || displayPath.split(/[/\\]/).pop() || tid
              if (!fileName || /^\d+$/.test(fileName) || fileName === tid) {
                if (tid.includes('_ppt_')) {
                  fileName = mergedCourseName ? `${mergedCourseName} · 课堂讲义 (PPT/PDF)` : '课堂讲义 (PPT/PDF)'
                } else if (tid.includes('_assign_') || tid.includes('_assignment_')) {
                  fileName = mergedCourseName ? `${mergedCourseName} · 课程作业归档` : '课程作业归档'
                } else if (tid.includes('_transcript_')) {
                  fileName = mergedCourseName ? `${mergedCourseName} · 课堂逐字稿与字幕` : '课堂逐字稿与字幕'
                } else {
                  fileName = tid.split('_').pop() || tid
                }
              }
              const fileSize =
                prog.total && prog.total > 0
                  ? prog.total
                  : prog.received && prog.received > 0
                    ? prog.received
                    : prev?.total && prev.total > 0
                      ? prev.total
                      : undefined
              nextHistory.unshift({
                taskId: baseId,
                fileName,
                filePath: mergedFilePath,
                cloudPath: mergedCloudPath,
                courseName: mergedCourseName,
                storageMode: mergedStorageMode,
                fileSize,
                completedAt: Date.now()
              })
            }
          }
        }
        const cappedHistory = historyUpdated ? nextHistory.slice(0, 300) : nextHistory
        return historyUpdated ? { progress: next, downloadHistory: cappedHistory } : { progress: next }
      })
    }

    // 同 tick 批处理合并（保留 microtask 冲刷契约，persist 层通过浅引用对比彻底跳过无变更的 JSON.stringify/写盘）
    if (!progressMicrotaskScheduled) {
      progressMicrotaskScheduled = true
      queueMicrotask(flush)
    }
  },

  setMaxDownloadSpeedKBps: n => {
    const val = Math.max(0, n)
    set({ maxDownloadSpeedKBps: val })
    window?.api?.download?.setSpeedLimit?.(val).catch(() => undefined)
  },

  addDownloadHistory: item =>
    set(state => {
      const baseId = item.taskId.replace(/_cloud$/, '')
      const alreadyExists = state.downloadHistory.some(h => {
        const hBaseId = h.taskId.replace(/_cloud$/, '')
        if (hBaseId === baseId) return true
        const localMatch = !!(item.filePath && h.filePath === item.filePath)
        const cloudMatch = !!(item.cloudPath && h.cloudPath === item.cloudPath)
        return localMatch || cloudMatch
      })
      if (alreadyExists) return {}
      return { downloadHistory: [{ ...item, taskId: baseId }, ...state.downloadHistory].slice(0, 300) }
    }),

  removeDownloadHistoryItem: taskId => {
    const baseId = taskId.replace(/_cloud$/, '')
    purgePendingByBaseId(baseId)
    set(state => {
      const nextProg = { ...state.progress }
      for (const id of [baseId, baseId + '_cloud']) {
        const p = nextProg[id]
        if (p && (p.state === 'done' || p.state === 'skipped' || p.state === 'cancelled')) {
          delete nextProg[id]
        }
      }
      return {
        downloadHistory: state.downloadHistory.filter(h => h.taskId.replace(/_cloud$/, '') !== baseId),
        progress: nextProg
      }
    })
    if (typeof window !== 'undefined' && window.api?.download?.deleteSnapshot) {
      void window.api.download.deleteSnapshot(baseId).catch(() => {})
    }
  },

  clearDownloadHistory: () => {
    purgeFinishedPending()
    set(state => {
      const nextProg = { ...state.progress }
      for (const [tid, p] of Object.entries(nextProg)) {
        if (p.state === 'done' || p.state === 'skipped' || p.state === 'cancelled') {
          delete nextProg[tid]
        }
      }
      return { downloadHistory: [], progress: nextProg }
    })
    if (typeof window !== 'undefined' && window.api?.download?.clearFinishedSnapshots) {
      void window.api.download.clearFinishedSnapshots().catch(() => {})
    }
  },

  removeProgressItem: taskId => {
    const baseId = taskId.replace(/_cloud$/, '')
    purgePendingByBaseId(baseId)
    set(state => {
      const nextProg = { ...state.progress }
      for (const id of [baseId, baseId + '_cloud']) {
        const p = nextProg[id]
        if (p && (p.state === 'done' || p.state === 'skipped' || p.state === 'cancelled' || p.state === 'error')) {
          delete nextProg[id]
        }
      }
      return { progress: nextProg }
    })
    if (typeof window !== 'undefined' && window.api?.download?.deleteSnapshot) {
      void window.api.download.deleteSnapshot(baseId).catch(() => {})
    }
  },

  setConcurrency: n => {
    const val = n === 0 ? 0 : clampConcurrency(n)
    set({ concurrency: val })
    window?.api?.download?.setConcurrency?.(val).catch(() => undefined)
  }
})
