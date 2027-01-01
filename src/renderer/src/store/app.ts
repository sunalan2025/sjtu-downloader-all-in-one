import { create } from 'zustand'
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware'
import { useShallow } from 'zustand/shallow'
import { createDeduplicatedStorage } from './dedup-storage'
import type {
  CanvasAssignmentExportOptions,
  DownloadProgress,
  VideoQualityOption
} from '@shared/types'
import { APP_DEFAULTS } from '@shared/config/defaults'
import { sanitizeLocalDestRootPreference } from '@shared/utils'
import { aggregateTaskState, computeBatchStats } from '../download/progress'

// 导入领域切片
import { createAuthSlice, type AuthSlice, type Stage } from './slices/auth-slice'
import {
  createSettingsSlice,
  type SettingsSlice,
  type Theme,
  type WindowCloseAction,
  type ExitWhenDownloadingPolicy,
  type CourseViewMode
} from './slices/settings-slice'
import { createCloudPanSlice, type CloudPanSlice } from './slices/cloudpan-slice'
import { createScheduleSlice, type ScheduleSlice } from './slices/schedule-slice'
import { createDownloadSlice, type DownloadSlice } from './slices/download-slice'
import {
  createCourseSlice,
  type CourseSlice,
  type ScanState,
  type LectureGroup
} from './slices/course-slice'

// 重新导出外部所需类型
export type {
  Stage,
  ScanState,
  Theme,
  WindowCloseAction,
  ExitWhenDownloadingPolicy,
  CourseViewMode,
  LectureGroup
}

/** 组合全局状态类型 */
export type AppState = AuthSlice &
  SettingsSlice &
  CloudPanSlice &
  ScheduleSlice &
  DownloadSlice &
  CourseSlice

/**
 * both 模式下，把云端进度合并到本地 taskId 对应的条目上；
 * 单任务组件（AngleCell / 课程行）直接订阅此 selector 即可拿到聚合后的状态。
 * 统一复用领域层 aggregateTaskState，避免重复状态机分叉（如云盘 paused 误标为 downloading）。
 */
export function useEffectiveProgress(taskId: string): DownloadProgress | undefined {
  const [local, cloud] = useAppStore(
    useShallow(s => {
      const cloudId = s.downloadMode === 'both' ? s.cloudLinkedIds[taskId] : undefined
      return [s.progress[taskId], cloudId ? s.progress[cloudId] : undefined]
    })
  )

  if (!cloud) return local

  const agg = aggregateTaskState(local, cloud)
  return {
    ...(local ?? {}),
    taskId,
    state: agg.state,
    received: agg.received,
    total: agg.total,
    message: agg.message
  }
}

/**
 * 顶层下载统计：统一委托领域层 computeBatchStats，避免未启动任务（state === undefined）被误计为活跃。
 */
export function useDownloadStats(
  taskIds: string[],
  isBothMode: boolean
): { done: number; failed: number; active: number } {
  return useAppStore(
    useShallow(s => {
      const stats = computeBatchStats(taskIds, s.progress, s.cloudLinkedIds, isBothMode)
      return { done: stats.done, failed: stats.failed, active: stats.active }
    })
  )
}

/**
 * 聚合切片式应用全局 Store
 */
export const useAppStore = create<AppState>()(
  persist(
    (...a) => ({
      ...createAuthSlice(...a),
      ...createSettingsSlice(...a),
      ...createCloudPanSlice(...a),
      ...createScheduleSlice(...a),
      ...createDownloadSlice(...a),
      ...createCourseSlice(...a)
    }),
    {
      name: 'sjtu-course-downloader',
      version: 6,
      migrate: (persistedState: unknown, version: number) => {
        const state = (persistedState ?? {}) as Record<string, unknown>
        if (version < 3 && state) {
          state.theme = 'system'
        }
        if (version < 4 && state) {
          state.localDestRoot = sanitizeLocalDestRootPreference(state.localDestRoot)
          if (state.namingTemplate === '{course}/{category}/{title}.{ext}') {
            state.namingTemplate = '{course}/{category}/{fileName}'
          }
        }
        if (version < 5 && state) {
          if (
            state.namingTemplate === '{course}/{category}/{fileName}' ||
            state.namingTemplate === '{course}/{category}/{title}.{ext}'
          ) {
            state.namingTemplate = APP_DEFAULTS.defaultNamingTemplate
          }
          if (state.videoQualityOption === '1080p' || state.videoQualityOption === '720p') {
            state.videoQualityOption = APP_DEFAULTS.videoQualityOption
          }
          delete state.hlsTranscodeMaxHeight
        }
        if (version < 6 && state) {
          const preset = state.aiProviderPreset as string | undefined
          const model = typeof state.aiModel === 'string' ? state.aiModel.trim() : ''
          // 将旧版本自动落盘的默认模型重置为空，由实时模型列表平滑切换至 DeepSeek-Flash
          if ((!preset || preset === 'qoder') && /^qwen3\.[78]-flash$/i.test(model)) {
            state.aiModel = ''
          }
        }
        if (state && (state.activeTab === 'settings' || state.activeTab === 'transfer' || state.activeTab === 'cloudpan' || state.activeTab === 'library')) {
          state.activeTab = (state.lastCourseTab as string) || 'canvas'
        }
        if (state && Array.isArray(state.downloadHistory) && state.downloadHistory.length > 300) {
          state.downloadHistory = state.downloadHistory.slice(0, 300)
        }
        return state
      },
      merge: (persistedState: unknown, currentState: AppState) => {
        const persisted = (persistedState ?? {}) as Partial<AppState>
        const activeTab =
          persisted.activeTab === 'settings' || persisted.activeTab === 'transfer' || persisted.activeTab === 'cloudpan' || persisted.activeTab === 'library'
            ? persisted.lastCourseTab || currentState.lastCourseTab || 'canvas'
            : (persisted.activeTab ?? currentState.activeTab)
        const canvasExportSrt = typeof persisted.canvasExportSrt === 'boolean'
          ? persisted.canvasExportSrt
          : (typeof persisted.canvasExportAiTranscript === 'boolean' ? persisted.canvasExportAiTranscript : currentState.canvasExportSrt)
        const canvasExportMarkdown = typeof persisted.canvasExportMarkdown === 'boolean'
          ? persisted.canvasExportMarkdown
          : (typeof persisted.canvasExportAiTranscript === 'boolean' ? persisted.canvasExportAiTranscript : currentState.canvasExportMarkdown)
        const canvasAssignmentOptions: CanvasAssignmentExportOptions = {
          ...currentState.canvasAssignmentOptions,
          ...(persisted.canvasAssignmentOptions ?? {})
        }
        const localDestRoot = sanitizeLocalDestRootPreference(persisted.localDestRoot ?? currentState.localDestRoot)
        const rawQuality = persisted.videoQualityOption as string | undefined
        const videoQualityOption: VideoQualityOption = rawQuality === 'audio_only'
          ? 'audio_only'
          : APP_DEFAULTS.videoQualityOption
        const rawAiPreset = persisted.aiProviderPreset as string | undefined
        const aiProviderPreset = rawAiPreset === 'custom' ? 'custom' : 'qoder'
        const aiModel =
          rawAiPreset && rawAiPreset !== 'qoder' && rawAiPreset !== 'custom'
            ? ''
            : (persisted.aiModel ?? currentState.aiModel)
        const aiEndpointUrl =
          rawAiPreset === 'custom'
            ? (persisted.aiEndpointUrl ?? '')
            : (rawAiPreset === 'qoder' ? (persisted.aiEndpointUrl ?? '') : '')
        return {
          ...currentState,
          ...persisted,
          localDestRoot,
          videoQualityOption,
          aiProviderPreset,
          aiEndpointUrl,
          aiModel,
          cloudDestRoot: persisted.cloudDestRoot ?? currentState.cloudDestRoot,
          canvasExportSrt,
          canvasExportMarkdown,
          canvasExportAiTranscript: canvasExportSrt || canvasExportMarkdown,
          canvasAssignmentOptions,
          activeTab
        }
      },
      onRehydrateStorage: () => state => {
        if (state && (state.activeTab === 'settings' || state.activeTab === 'transfer' || state.activeTab === 'cloudpan' || state.activeTab === 'library')) {
          state.activeTab = state.lastCourseTab || 'canvas'
        }
        if (state && typeof state.concurrency === 'number') {
          window?.api?.download?.setConcurrency?.(state.concurrency).catch(() => undefined)
        }
        if (state && typeof state.maxDownloadSpeedKBps === 'number') {
          window?.api?.download?.setSpeedLimit?.(state.maxDownloadSpeedKBps).catch(() => undefined)
        }
      },
      storage: (() => {
        const backing = (() => {
          if (typeof window !== 'undefined' && typeof window.document !== 'undefined') {
            try {
              if (typeof localStorage !== 'undefined') return createDeduplicatedStorage(localStorage)
            } catch { /* ignore */ }
          }
          return createDeduplicatedStorage({
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {}
          })
        })()
        const lastSnapshotByKey = new Map<string, { version?: number; state: Record<string, unknown> }>()
        const shallowStateEqual = (
          prev: Record<string, unknown>,
          next: Record<string, unknown>
        ): boolean => {
          const prevKeys = Object.keys(prev)
          const nextKeys = Object.keys(next)
          if (prevKeys.length !== nextKeys.length) return false
          for (const k of nextKeys) {
            if (!Object.is(prev[k], next[k])) return false
          }
          return true
        }
        const persistStorage: PersistStorage<unknown> = {
          getItem: name => {
            const raw = backing.getItem(name)
            if (typeof raw !== 'string') return null
            try {
              const parsed = JSON.parse(raw) as StorageValue<unknown>
              if (parsed && typeof parsed.state === 'object' && parsed.state !== null) {
                lastSnapshotByKey.set(name, {
                  version: parsed.version,
                  state: parsed.state as Record<string, unknown>
                })
              }
              return parsed
            } catch {
              return null
            }
          },
          setItem: (name, value) => {
            const prev = lastSnapshotByKey.get(name)
            const nextState =
              value && typeof value.state === 'object' && value.state !== null
                ? (value.state as Record<string, unknown>)
                : null
            if (prev && nextState && prev.version === value.version && shallowStateEqual(prev.state, nextState)) {
              return
            }
            if (nextState) {
              lastSnapshotByKey.set(name, { version: value.version, state: nextState })
            }
            backing.setItem(name, JSON.stringify(value))
          },
          removeItem: name => {
            lastSnapshotByKey.delete(name)
            backing.removeItem(name)
          }
        }
        return persistStorage
      })(),
      partialize: state => ({
        theme: state.theme,
        calendarArtworkEnabled: state.calendarArtworkEnabled,
        activeTab: (state.activeTab === 'settings' || state.activeTab === 'transfer' || state.activeTab === 'cloudpan' || state.activeTab === 'library')
          ? (state.lastCourseTab || 'canvas')
          : state.activeTab,
        concurrency: state.concurrency,
        downloadMode: state.downloadMode,
        fileConflictStrategy: state.fileConflictStrategy,
        localDestRoot: state.localDestRoot,
        cloudDestRoot: state.cloudDestRoot,
        cnmoocResourceFilter: state.cnmoocResourceFilter,
        autoDownloadUpdate: state.autoDownloadUpdate,
        maxDownloadSpeedKBps: state.maxDownloadSpeedKBps,
        namingTemplate: state.namingTemplate,
        videoQualityOption: state.videoQualityOption,
        videoPerspectivePreference: state.videoPerspectivePreference,
        autoExportPptPdf: state.autoExportPptPdf,
        downloadHistory: state.downloadHistory,
        courseViewMode: state.courseViewMode,
        canvasGroupByTerm: state.canvasGroupByTerm,
        canvasSelectedTerm: state.canvasSelectedTerm,
        canvasCourseCategorySelections: state.canvasCourseCategorySelections,
        scheduleSelectedSemesterKey: state.scheduleSelectedSemesterKey,
        scheduleViewMode: state.scheduleViewMode,
        scheduleLayerFilter: state.scheduleLayerFilter,
        scheduleExpandNoonSlot: state.scheduleExpandNoonSlot,
        scheduleSnapshot: state.scheduleSnapshot,
        todoCompletedIds: state.todoCompletedIds,
        manualTodos: state.manualTodos,
        ddlReminderEnabled: state.ddlReminderEnabled,
        ddlReminderHoursBefore: state.ddlReminderHoursBefore,
        notifiedTodoKeys: state.notifiedTodoKeys,
        lastCourseTab: state.lastCourseTab,
        windowCloseAction: state.windowCloseAction,
        exitWhenDownloading: state.exitWhenDownloading,
        hasCompletedInitialSetup: state.hasCompletedInitialSetup,
        lastSetupVersion: state.lastSetupVersion,
        pptSaveImages: state.pptSaveImages,
        canvasExportAiTranscript: state.canvasExportAiTranscript,
        canvasExportSrt: state.canvasExportSrt,
        canvasExportMarkdown: state.canvasExportMarkdown,
        aiProviderPreset: state.aiProviderPreset,
        aiEndpointUrl: state.aiEndpointUrl,
        aiModel: state.aiModel,
        aiSummaryStyle: state.aiSummaryStyle,
        aiCustomSystemPrompt: state.aiCustomSystemPrompt,
        aiAppendSummaryToNotes: state.aiAppendSummaryToNotes,
        autoAiSummaryForAudited: state.autoAiSummaryForAudited,
        canvasAssignmentOptions: state.canvasAssignmentOptions,
        privateWorkerConfig:
          state.privateWorkerConfig && state.privateWorkerConfig.authToken !== ''
            ? { ...state.privateWorkerConfig, authToken: '' }
            : state.privateWorkerConfig
      })
    }
  )
)
