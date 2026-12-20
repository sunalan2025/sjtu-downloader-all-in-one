import type { DownloadMode, FileConflictStrategy, VideoQualityOption, VideoPerspective, PrivateWorkerStorageMode } from '../types'

export interface AppDefaultsConfig {
  concurrency: number
  maxDownloadSpeedKBps: number
  downloadMode: DownloadMode
  fileConflictStrategy: FileConflictStrategy
  windowCloseAction: 'tray' | 'taskbar' | 'quit'
  exitWhenDownloadingPolicy: 'prompt' | 'background' | 'pause_quit' | 'save_quit'
  videoQualityOption: VideoQualityOption
  videoPerspectivePreference: VideoPerspective
  defaultLocalDestRoot: string
  defaultCloudDestRoot: string
  defaultNamingTemplate: string
  courseViewMode: 'grid' | 'list' | 'column'
  privateWorker: {
    enabled: boolean
    endpointUrl: string
    authToken: string
    storageMode: PrivateWorkerStorageMode
    serverDownloadDir: string
  }
}

export const APP_DEFAULTS: AppDefaultsConfig = {
  concurrency: 3,
  maxDownloadSpeedKBps: 0,
  downloadMode: 'local',
  fileConflictStrategy: 'skip',
  windowCloseAction: 'tray',
  exitWhenDownloadingPolicy: 'prompt',
  videoQualityOption: 'origin',
  videoPerspectivePreference: 'teacher',
  defaultLocalDestRoot: '',
  defaultCloudDestRoot: '/SJTU课程备份',
  defaultNamingTemplate: '{term}/{course}/{category}/{fileName}',
  courseViewMode: 'grid',
  privateWorker: {
    enabled: false,
    endpointUrl: 'http://127.0.0.1:6880',
    authToken: '',
    storageMode: 'cloudpan',
    serverDownloadDir: '~/downloads'
  }
}

export const AI_CONTEXT_DEFAULTS = {
  /** 统一上下文窗口上限（128k tokens） */
  contextWindowTokens: 128_000,
  /** 自动触发上下文记忆整理阈值（约 78% 即 100k tokens） */
  compactTriggerTokens: 100_000,
  /** 自动触发记忆整理的未压缩消息条数兜底上限（约 20 轮对话） */
  compactTriggerMessages: 40,
  /** 自动整理记忆后原样保留的最近消息条数（最近 6 轮） */
  keepRecentMessages: 12,
  /** 单次回复最大输出 Token 上限 */
  maxOutputTokens: 8_192,
  /** 单次工具返回最大字符数上限 */
  maxToolOutputChars: 24_000,
  /** 记忆整理摘要输出最大 Token 上限 */
  compactSummaryMaxTokens: 2_048
} as const
