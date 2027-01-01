import { contextBridge, ipcRenderer } from 'electron'
import type { CloudDriveApi } from '../shared/cloud-drive'
import type {
  AiProviderPreset,
  ApiEnvelope,
  AuditCourseDetail,
  McpAccessMode,
  QoderAuthorizeResult,
  QoderQuotaSnapshot,
  QoderServiceStatus,
  AuditCourseItem,
  AuthStatus,
  CanvasAnnouncementItem,
  CanvasAssignmentItem,
  CanvasAssignmentExportOptions,
  CanvasCourse,
  CanvasCourseGradeSummary,
  CanvasDiscussionItem,
  CanvasDownloadTaskSpec,
  CanvasFileItem,
  CanvasInboxConversation,
  CanvasLectureTextSummary,
  CanvasPageItem,
  CanvasQuizItem,
  CourseResourceSummary,
  CanvasLectureDownloadItem,
  CanvasLectureGroup,
  CanvasTeacherSelection,
  CanvasVideoSession,
  CloudPanSpaceInfo,
  CloudPanDirectoryListing,
  CnmoocChapter,
  CnmoocCourse,
  CnmoocResourceFilter,
  CnmoocSelectedItem,
  DownloadMode,
  FileConflictStrategy,
  DownloadProgress,
  DownloadTaskSpec,
  MaskedCredential,
  PageResult,
  TransferSpeed,
  UpdateCheckResult,
  UpdateProgress,
  VideoQualityOption,
  ScheduleFetchResult,
  ScheduleFetchProgressPayload,
  CampusActivityChannel,
  CampusActivityDiscoveryResult,
  CampusActivityItem,
  JiaowuScheduleResult,
  IcsExportOptions,
  ScheduleEvent,
  IcsExportResult,
  JournalMood,
  PersonalPlannerSnapshot,
  JournalExportOptions,
  JournalExportResult,
  PlannerCloudSyncResult,
  TodoItem,
  PrivateWorkerConfig,
  PrivateWorkerTestResult,
  PrivateWorkerTunnelConfig,
  PrivateWorkerTaskPayload,
  PrivateWorkerTaskResponse,
  SshTunnelStatus,
  SshDeployWorkerResult
} from '../shared/types'

import pkg from '../../package.json'
import type { BackupApi } from '../shared/backup'

/** 通用订阅器：注册 ipcRenderer 监听并返回取消订阅函数 */
const subscribe = <T>(channel: string, cb: (p: T) => void): (() => void) => {
  const listener = (_: unknown, p: T): void => cb(p)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/** 暴露给 renderer 进程的完整 API 表面，通过 contextBridge 挂载到 window.api */
const api = {
  backup: {
    status: () => ipcRenderer.invoke('backup:status'),
    snapshot: scope => ipcRenderer.invoke('backup:snapshot', scope),
    courses: source => ipcRenderer.invoke('backup:courses', source),
    saveSubscription: input => ipcRenderer.invoke('backup:save-subscription', input),
    removeSubscription: id => ipcRenderer.invoke('backup:remove-subscription', id),
    checkSubscription: id => ipcRenderer.invoke('backup:check', id),
    fillMissing: id => ipcRenderer.invoke('backup:fill', id),
    recover: ids => ipcRenderer.invoke('backup:recover', ids),
    cancelRecovery: ids => ipcRenderer.invoke('backup:cancel-recovery', ids),
    onChanged: cb => subscribe('backup:changed', cb)
  } satisfies BackupApi,
  /** 应用当前版本号（直接从 package.json 读取，与安装包和 GitHub Release 对齐） */
  version: pkg.version,
  /** 主进程平台标识（darwin/win32/linux），renderer 据此做平台分支（如 macOS 用原生交通灯） */
  platform: process.platform,
  /** 切换标题栏按钮主题（深色/浅色） */
  setTheme: (theme: 'dark' | 'light'): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('app:set-theme', theme),
  /** 弹出系统目录选择对话框，返回选择的路径或 null */
  selectFolder: (): Promise<string | null> => ipcRenderer.invoke('app:select-folder'),
  /** 启动清理：清掉上次会话残留的临时/半下载文件（cloud-only 临时根 + tmpdir + localDestRoot 的 .part/.ts） */
  cleanupStaleDownloads: (localDestRoot: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('app:cleanup-stale-downloads', localDestRoot),
  /** 弹出系统通知（标题 + 正文）；点击通知聚焦主窗口 */
  notify: (title: string, body: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('app:notify', { title, body }),
  /** 检查是否有新版本（主进程官网主源 + GitHub 兜底，支持 force 跳过缓存） */
  checkUpdate: (opts?: { force?: boolean }): Promise<UpdateCheckResult> =>
    ipcRenderer.invoke('app:check-update', opts),
  /** 在系统默认浏览器打开外部 URL（主进程校验 HTTP/HTTPS 合法性） */
  openExternal: (url: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('app:open-external', url),
  /** 在系统资源管理器中打开/高亮指定文件或文件夹 */
  showInFolder: (
    fullPath: string
  ): Promise<{ ok: boolean; fallbackOpened?: boolean; message?: string; error?: string }> =>
    ipcRenderer.invoke('app:show-in-folder', fullPath),
  /** 用系统默认关联应用打开指定文件或文件夹 */
  openPath: (fullPath?: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('app:open-path', fullPath),
  /** 获取系统默认下载目录路径（Downloads/SJTU课程） */
  getDefaultDownloadsDir: (): Promise<string> => ipcRenderer.invoke('app:get-default-downloads-dir'),
  /** 校验本机候选媒体路径并生成安全 sjtu-media:// 回放地址 */
  resolvePlayableMedia: (candidates: string[]): Promise<{ ok: boolean; mediaUrl?: string; filePath?: string; error?: string }> =>
    ipcRenderer.invoke('app:resolve-playable-media', candidates),
  /** 弹出保存对话框并将 Markdown / 文本写盘 */
  saveTextFile: (defaultName: string, content: string): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }> =>
    ipcRenderer.invoke('app:save-text-file', { defaultName, content }),
  /** AI 课堂总结、交大 Qoder 自动托管与自定义接口（密钥仅存主进程加密保险库） */
  ai: {
    getKeyStatus: (
      endpointUrl?: string
    ): Promise<{ hasKey: boolean; boundOrigin?: string; originMismatch?: boolean }> =>
      ipcRenderer.invoke('ai:get-key-status', endpointUrl),
    saveApiKey: (
      payload: string | { apiKey: string; endpointUrl?: string }
    ): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('ai:save-api-key', payload),
    qoderStatus: (): Promise<QoderServiceStatus> => ipcRenderer.invoke('ai:qoder-status'),
    qoderSetEnabled: (enabled: boolean): Promise<QoderServiceStatus> =>
      ipcRenderer.invoke('ai:qoder-set-enabled', enabled),
    qoderSetMcpEnabled: (enabled: boolean): Promise<QoderServiceStatus> =>
      ipcRenderer.invoke('ai:qoder-set-mcp-enabled', enabled),
    qoderSetMcpMode: (mode: McpAccessMode): Promise<QoderServiceStatus> =>
      ipcRenderer.invoke('ai:qoder-set-mcp-mode', mode),
    qoderAuthorize: (opts?: { showWindow?: boolean }): Promise<QoderAuthorizeResult> =>
      ipcRenderer.invoke('ai:qoder-authorize', opts),
    qoderRotateKey: (): Promise<{
      ok: boolean
      apiKey?: string
      status?: QoderServiceStatus
      error?: string
    }> => ipcRenderer.invoke('ai:qoder-rotate-key'),
    qoderLogout: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('ai:qoder-logout'),
    qoderModels: (): Promise<{ ok: boolean; models: string[]; error?: string }> =>
      ipcRenderer.invoke('ai:qoder-models'),
    qoderQuota: (): Promise<QoderQuotaSnapshot> => ipcRenderer.invoke('ai:qoder-quota'),
    testConnection: (payload: {
      provider?: AiProviderPreset
      endpointUrl?: string
      model?: string
      apiKey?: string
    }): Promise<{ ok: boolean; latencyMs?: number; error?: string }> =>
      ipcRenderer.invoke('ai:test-connection', payload),
    summarizeLecture: (payload: {
      requestId?: string
      provider?: AiProviderPreset
      endpointUrl?: string
      model?: string
      courseName: string
      lectureTitle: string
      canvasCourseId?: number | string
      videoCourseId?: number | string
      ivsVideoId?: string
      transcriptItems?: Array<{ startTime: number; endTime: number; text: string }>
      auditedResourceId?: number
      auditedRefId?: number
      auditedVideoId?: number
      documentFile?: { url: string; fileName: string }
      customNotes?: string
      summaryStyle?: import('../shared/types').AiSummaryStyle
      customSystemPrompt?: string
    }): Promise<{ ok: boolean; markdown?: string; error?: string }> =>
      ipcRenderer.invoke('ai:summarize-lecture', payload),
    summarizeToFile: (payload: {
      requestId?: string
      provider?: AiProviderPreset
      endpointUrl?: string
      model?: string
      courseName: string
      term?: string
      lectureTitle: string
      fileBaseName?: string
      destRoot?: string
      cloudUserToken?: string
      cloudDestRoot?: string
      downloadMode?: 'local' | 'cloud' | 'both'
      canvasCourseId?: number | string
      videoCourseId?: number | string
      ivsVideoId?: string
      auditedResourceId?: number
      auditedRefId?: number
      auditedVideoId?: number
      documentFile?: { url: string; fileName: string }
      customNotes?: string
      summaryStyle?: import('../shared/types').AiSummaryStyle
      customSystemPrompt?: string
    }): Promise<{ ok: boolean; filePath?: string; cloudPath?: string; markdown?: string; error?: string }> =>
      ipcRenderer.invoke('ai:summarize-to-file', payload),
    extractDocumentPreview: (payload: {
      url: string
      fileName: string
    }): Promise<{ ok: boolean; text?: string; pageCount?: number; scannedPdf?: boolean; error?: string }> =>
      ipcRenderer.invoke('ai:extract-document-preview', payload),
    cancelSummarize: (requestId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ai:cancel-summarize', requestId),
    onSummarizeStream: (cb: (ev: import('../shared/types').AiSummarizeStreamEvent) => void): (() => void) =>
      subscribe('ai:summarize-stream', cb),
    loadChatSession: (lectureKey: string): Promise<import('../shared/types').AiLectureSession | null> =>
      ipcRenderer.invoke('ai:chat-load-session', lectureKey),
    clearChatSession: (lectureKey: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ai:chat-clear-session', lectureKey),
    rollbackChatSession: (payload: {
      lectureKey: string
      messageId: string
    }): Promise<{
      ok: boolean
      session?: import('../shared/types').AiLectureSession
      restoredPrompt?: string
      error?: string
    }> => ipcRenderer.invoke('ai:chat-rollback', payload),
    sendChatMessage: (payload: {
      requestId?: string
      lectureKey: string
      userMessage: string
      provider?: AiProviderPreset
      endpointUrl?: string
      model?: string
      courseName: string
      lectureTitle: string
      canvasCourseId?: number | string
      videoCourseId?: number | string
      ivsVideoId?: string
      transcriptItems?: Array<{ startTime: number; endTime: number; text: string }>
      officialSummary?: import('../shared/types').CanvasLectureTextSummary | null
      auditedResourceId?: number
      auditedRefId?: number
      auditedVideoId?: number
      documentFile?: { url: string; fileName: string }
      summaryStyle?: import('../shared/types').AiSummaryStyle
      customSystemPrompt?: string
    }): Promise<{
      ok: boolean
      session?: import('../shared/types').AiLectureSession
      message?: import('../shared/types').AiChatMessage
      error?: string
    }> => ipcRenderer.invoke('ai:chat-send', payload),
    cancelChat: (requestId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ai:chat-cancel', requestId),
    onChatStream: (cb: (ev: import('../shared/types').AiChatStreamEvent) => void): (() => void) =>
      subscribe('ai:chat-stream', cb),
    copilotSyncContext: (
      snapshot: Partial<import('../shared/types').AiCopilotAppSnapshot>
    ): Promise<{ ok: boolean }> => ipcRenderer.invoke('ai:copilot-sync-context', snapshot),
    copilotListSessions: (): Promise<import('../shared/types').AiCopilotSessionMeta[]> =>
      ipcRenderer.invoke('ai:copilot-list-sessions'),
    copilotLoadSession: (
      sessionId: string
    ): Promise<import('../shared/types').AiCopilotSession | null> =>
      ipcRenderer.invoke('ai:copilot-load-session', sessionId),
    copilotCreateSession: (): Promise<import('../shared/types').AiCopilotSession | null> =>
      ipcRenderer.invoke('ai:copilot-create-session'),
    copilotDeleteSession: (sessionId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ai:copilot-delete-session', sessionId),
    copilotRollback: (payload: {
      sessionId: string
      messageId: string
    }): Promise<{
      ok: boolean
      session?: import('../shared/types').AiCopilotSession
      restoredPrompt?: string
      error?: string
    }> => ipcRenderer.invoke('ai:copilot-rollback', payload),
    copilotRollbackTasks: (payload: {
      sessionId?: string
      approvalId?: string
      taskIds: string[]
    }): Promise<{
      ok: boolean
      canceledCount: number
      skippedDoneCount: number
      session?: import('../shared/types').AiCopilotSession | null
      error?: string
    }> => ipcRenderer.invoke('ai:copilot-rollback-tasks', payload),
    copilotSendMessage: (payload: {
      requestId?: string
      sessionId?: string
      userMessage: string
      provider?: AiProviderPreset
      endpointUrl?: string
      model?: string
      customSystemPrompt?: string
    }): Promise<{
      ok: boolean
      session?: import('../shared/types').AiCopilotSession
      message?: import('../shared/types').AiCopilotMessage
      error?: string
    }> => ipcRenderer.invoke('ai:copilot-send', payload),
    copilotCancel: (requestId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('ai:copilot-cancel', requestId),
    copilotResolveApproval: (payload: {
      approvalId: string
      approved: boolean
      overrides?: { localDestDir?: string }
    }): Promise<{ ok: boolean }> => ipcRenderer.invoke('ai:copilot-resolve-approval', payload),
    copilotResolveQuestion: (payload: {
      questionId: string
      answer: string | null
    }): Promise<{ ok: boolean }> => ipcRenderer.invoke('ai:copilot-resolve-question', payload),
    copilotCompactSession: (payload: {
      sessionId: string
      provider?: AiProviderPreset
      endpointUrl?: string
      model?: string
    }): Promise<{
      ok: boolean
      session?: import('../shared/types').AiCopilotSession
      error?: string
    }> => ipcRenderer.invoke('ai:copilot-compact-session', payload),
    onCopilotStream: (
      cb: (ev: import('../shared/types').AiCopilotStreamEvent) => void
    ): (() => void) => subscribe('ai:copilot-stream', cb),
    usageSummary: (): Promise<import('../shared/types').AiUsageSummary | null> =>
      ipcRenderer.invoke('ai:usage-summary'),
    usageClear: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('ai:usage-clear')
  },
  feedback: {
    reportRendererLog: (payload: {
      level?: import('../shared/types').AppLogLevel
      scope?: string
      message: string
    }): Promise<{ ok: boolean }> => ipcRenderer.invoke('app:report-renderer-log', payload),
    getSanitizedLogs: (
      limit?: number
    ): Promise<{ ok: boolean; logsText: string; hasDirectEndpoint: boolean; logsDir: string }> =>
      ipcRenderer.invoke('app:get-sanitized-logs', limit),
    openLogsDir: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('app:open-logs-dir'),
    submit: (
      payload: import('../shared/types').FeedbackSubmitPayload
    ): Promise<import('../shared/types').FeedbackSubmitResult> =>
      ipcRenderer.invoke('app:submit-feedback', payload),
    exportReport: (
      payload: import('../shared/types').FeedbackSubmitPayload
    ): Promise<{ ok: boolean; filePath?: string; error?: string }> =>
      ipcRenderer.invoke('app:export-feedback-report', payload),
    openGithubIssue: (
      payload: import('../shared/types').FeedbackSubmitPayload
    ): Promise<{ ok: boolean; reportMarkdown?: string; error?: string }> =>
      ipcRenderer.invoke('app:open-feedback-issue', payload)
  },
  // ─── 应用内自动更新（asset 取 check-update 缓存；下载到 temp → spawn 安装器 → quit 释放文件锁） ───
  /** 下载当前平台安装包到临时目录（进度经 onUpdateProgress 推送） */
  downloadUpdate: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('app:download-update'),
  /** 安装已下载的更新：spawn 安装器并退出当前进程，安装器静默覆盖并启动新版本 */
  installUpdate: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('app:install-update'),
  /** 取消下载并清理临时文件 */
  cancelUpdate: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('app:cancel-update'),
  /** 下载进度推送（loaded/total/percent） */
  onUpdateProgress: (cb: (p: UpdateProgress) => void): (() => void) => subscribe('update:progress', cb),
  /** 下载完成，可安装 */
  onUpdateReady: (cb: () => void): (() => void) => subscribe('update:ready', () => cb()),
  /** 下载失败 / 取消 */
  onUpdateFailed: (cb: (e: { error: string }) => void): (() => void) => subscribe('update:failed', cb),
  // ─── 自定义标题栏窗口控制（Mac 交通灯按钮） ───
  window: {
    /** 隐藏到系统托盘（最小化按钮/确认窗"最小化"选项） */
    minimize: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:minimize'),
    /** 最小化到任务栏 */
    minimizeToTaskbar: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:minimize-to-taskbar'),
    /** 直接退出（无下载时关闭按钮） */
    quit: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:quit'),
    /** 取消所有下载并退出（确认窗"取消下载并退出"） */
    cancelAndQuit: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:cancel-and-quit'),
    pauseAndQuit: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:pause-and-quit'),
    /** 查询是否有进行中任务（决定是否弹确认窗） */
    hasOngoingTasks: (): Promise<{ ongoing: boolean }> => ipcRenderer.invoke('window:has-ongoing-tasks'),
    /** 最大化/还原切换 */
    toggleMaximize: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:toggle-maximize'),
    /** 查询当前是否最大化 */
    isMaximized: (): Promise<{ maximized: boolean }> => ipcRenderer.invoke('window:is-maximized'),
    /** 订阅关闭请求（Alt+F4/任务栏关闭触发，renderer 弹确认窗），返回取消订阅函数 */
    onCloseRequested: (cb: () => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('window:close-requested', listener)
      return (): void => { ipcRenderer.removeListener('window:close-requested', listener) }
    }
  },
  auth: {
    /** 检查当前 v.sjtu 登录状态 */
    status: (force?: boolean): Promise<AuthStatus> => ipcRenderer.invoke('auth:status', force),
    /** 登出并清除 sjtu session 的 cookies/localStorage */
    logout: (): Promise<AuthStatus> => ipcRenderer.invoke('auth:logout'),
    /** 将 v.sjtu SPA 写入 localStorage 的 jwt-token 与用户信息传给 main 进程缓存 */
    setJwtToken: (
      token: string | null,
      userInfo?: { name?: string; studentId?: string }
    ): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('auth:set-jwt-token', token, userInfo),
    /** 使用 OAuth2 授权 Code 直接换取交大视频 JWT Token */
    exchangeCode: (code: string): Promise<{ success: boolean; token?: string | null }> =>
      ipcRenderer.invoke('auth:exchange-code', code),
    /** 调用极客协会验证码识别服务自动识别验证码 */
    solveCaptcha: (dataUrl: string): Promise<{ ok: boolean; code?: string; error?: string }> =>
      ipcRenderer.invoke('auth:solve-captcha', dataUrl),
    /** 订阅主进程异步补全或刷新后的最新认证用户信息 */
    onUpdated: (cb: (auth: AuthStatus) => void): (() => void) => subscribe('auth:updated', cb)
  },
  vsjtu: {
    /** 分页扫描旁听课程申请列表 */
    scanAudit: (
      pageNo = 1,
      pageSize = 100
    ): Promise<ApiEnvelope<PageResult<AuditCourseItem>>> =>
      ipcRenderer.invoke('vsjtu:scan-audit', pageNo, pageSize),
    /** 按 resourceId 获取一门旁听课程的详情（含视频列表） */
    auditCourseDetail: (resourceId: number): Promise<ApiEnvelope<AuditCourseDetail>> =>
      ipcRenderer.invoke('vsjtu:audit-course-detail', resourceId)
  },
  download: {
    /** 提交一批下载任务，支持 local/cloud/both 三种模式及私有中转代传 */
    start: (destRoot: string, tasks: DownloadTaskSpec[], options?: { mode?: DownloadMode; localDestRoot?: string; conflictStrategy?: FileConflictStrategy; namingTemplate?: string; cloudDestRoot?: string; privateWorker?: PrivateWorkerConfig }): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('download:start', destRoot, tasks, options),
    /** 暂停单个任务（本地+云端同时尝试） */
    pause: (taskId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('download:pause', taskId),
    /** 取消单个任务（本地+云端同时尝试） */
    cancel: (taskId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('download:cancel', taskId),
    /** 恢复单个任务（本地+云端同时尝试） */
    resume: (taskId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('download:resume', taskId),
    /** 暂停所有任务 */
    pauseAll: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('download:pause-all'),
    /** 取消所有任务 */
    cancelAll: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('download:cancel-all'),
    /** 恢复所有任务 */
    resumeAll: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('download:resume-all'),
    /** 设置并发数；传 0 使用默认并发 */
    setConcurrency: (n: number): Promise<{ ok: boolean; concurrency: number; auto?: boolean }> =>
      ipcRenderer.invoke('download:set-concurrency', n),
    /** 设置全局下载限速 (KB/s，0 = 不限速) */
    setSpeedLimit: (limitKBps: number): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('download:set-speed-limit', limitKBps),
    /** 获取主进程最新下载进度快照（渲染端重载或初始化时拉取） */
    getSnapshot: (): Promise<DownloadProgress[]> =>
      ipcRenderer.invoke('download:get-snapshot'),
    /** 清除主进程中已完成或已取消的历史快照 */
    clearFinishedSnapshots: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('download:clear-finished-snapshots'),
    /** 删除单条历史快照（含其 _cloud 镜像）；与渲染端删除单条历史记录联动 */
    deleteSnapshot: (taskId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('download:delete-snapshot', taskId),
    /** 订阅下载进度变化事件，返回取消订阅函数 */
    onProgress: (cb: (p: DownloadProgress) => void) => subscribe<DownloadProgress>('download:progress', cb),
    /** 订阅实时传输速度事件（下行/上行 bytes/s，1s 推送），返回取消订阅函数 */
    onTransferSpeed: (cb: (s: TransferSpeed) => void) => subscribe<TransferSpeed>('transfer:speed', cb)
  },
  cloudpan: {
    listTrash: ((page) => ipcRenderer.invoke('cloudpan:list-trash', page)) as CloudDriveApi['listTrash'],
    restoreTrash: ((id) => ipcRenderer.invoke('cloudpan:restore-trash', id)) as CloudDriveApi['restoreTrash'],
    purgeTrash: ((id) => ipcRenderer.invoke('cloudpan:purge-trash', id)) as CloudDriveApi['purgeTrash'],
    operate: ((request) => ipcRenderer.invoke('cloudpan:operate', request)) as CloudDriveApi['operate'],
    queryTasks: ((ids) => ipcRenderer.invoke('cloudpan:query-tasks', ids)) as CloudDriveApi['queryTasks'],
    downloadEntries: ((entries, targetDir, useSubfolder) =>
      ipcRenderer.invoke('cloudpan:download-entries', entries, targetDir, useSubfolder)) as CloudDriveApi['downloadEntries'],
    /** 获取 main 进程缓存的 USER_TOKEN */
    getCachedToken: (): Promise<string | null> =>
      ipcRenderer.invoke('cloudpan:get-cached-token'),
    /** [2.2] 查询 main 进程缓存的 USER_TOKEN 对应的云盘空间容量信息 */
    spaceInfo: (): Promise<{ ok: boolean; info?: CloudPanSpaceInfo; error?: string }> =>
      ipcRenderer.invoke('cloudpan:space-info'),
    /** 利用已有 jAccount session 完成云盘 SSO 登录 */
    directLogin: (): Promise<{ ok: boolean; userToken?: string; error?: string }> =>
      ipcRenderer.invoke('cloudpan:direct-login'),
    /** 清除云盘缓存的 USER_TOKEN */
    logout: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('cloudpan:logout'),
    /** 列出交大云盘目录内容 */
    listDirectory: (
      dirPath?: string[],
      page?: number,
      pageSize?: number
    ): Promise<{ ok: boolean; data?: CloudPanDirectoryListing; error?: string }> =>
      ipcRenderer.invoke('cloudpan:list-dir', dirPath, page, pageSize),
    /** 交大云盘个人空间全局跨目录文件名搜索 */
    searchGlobal: (
      keyword: string,
      limit?: number
    ): Promise<{ ok: boolean; data?: { items: import('../shared/types').CloudPanGlobalSearchItem[]; hasMore: boolean }; error?: string }> =>
      ipcRenderer.invoke('cloudpan:search-global', keyword, limit),
    /** 在交大云盘中创建文件夹 */
    createFolder: (dirPath: string[]): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('cloudpan:create-dir', dirPath),
    /** 删除交大云盘中的文件或文件夹 */
    deleteItem: (targetPath: string[], isDir: boolean): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('cloudpan:delete-item', targetPath, isDir),
    /** 重命名交大云盘中的文件或文件夹 */
    renameItem: (oldPath: string[], newName: string, isDir: boolean): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('cloudpan:rename-item', oldPath, newName, isDir),
    /** 获取交大云盘文件的下载直链 */
    getDownloadUrl: (filePath: string[]): Promise<{ ok: boolean; url?: string; error?: string }> =>
      ipcRenderer.invoke('cloudpan:get-download-url', filePath),
    /** 调起本地文件选择框并将选中文件上传到交大云盘 */
    uploadFiles: (targetDirPath: string[], folder?: boolean): Promise<{ ok: boolean; count?: number; error?: string }> =>
      ipcRenderer.invoke('cloudpan:upload-files', targetDirPath, folder),
    /** 在系统默认浏览器中打开交大云盘网页版 */
    openInBrowser: (remotePath?: string[]): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('cloudpan:open-web', remotePath)
  },
  // ─── Canvas (oc.sjtu.edu.cn) ───
  canvas: {
    /** 列出当前用户所有 Canvas 课程 */
    listCourses: (): Promise<{ ok: boolean; courses?: CanvasCourse[]; error?: string }> =>
      ipcRenderer.invoke('canvas:list-courses'),
    listAnnouncements: (
      courseIds: number[],
      opts?: { startDate?: string; endDate?: string; forceRefresh?: boolean }
    ): Promise<{ ok: boolean; items: CanvasAnnouncementItem[]; error?: string }> =>
      ipcRenderer.invoke('canvas:list-announcements', courseIds, opts),
    getGrades: (
      courseId?: number,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; grades: CanvasCourseGradeSummary[]; error?: string }> =>
      ipcRenderer.invoke('canvas:get-grades', courseId, opts),
    listDiscussions: (
      courseId: number,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; items: CanvasDiscussionItem[]; error?: string }> =>
      ipcRenderer.invoke('canvas:list-discussions', courseId, opts),
    listQuizzes: (
      courseId: number,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; items: CanvasQuizItem[]; error?: string }> =>
      ipcRenderer.invoke('canvas:list-quizzes', courseId, opts),
    listPages: (
      courseId: number,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; items: CanvasPageItem[]; error?: string }> =>
      ipcRenderer.invoke('canvas:list-pages', courseId, opts),
    getPage: (
      courseId: number,
      pageUrl: string,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; page?: CanvasPageItem; error?: string }> =>
      ipcRenderer.invoke('canvas:get-page', courseId, pageUrl, opts),
    listInbox: (opts?: {
      scope?: 'inbox' | 'unread' | 'starred' | 'sent' | 'archived'
      limit?: number
      forceRefresh?: boolean
    }): Promise<{ ok: boolean; conversations: CanvasInboxConversation[]; unreadCount: number; error?: string }> =>
      ipcRenderer.invoke('canvas:list-inbox', opts),
    getConversation: (
      conversationId: number,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; conversation?: CanvasInboxConversation; error?: string }> =>
      ipcRenderer.invoke('canvas:get-conversation', conversationId, opts),
    getSyllabus: (
      courseId: number,
      opts?: { forceRefresh?: boolean }
    ): Promise<{ ok: boolean; text: string; htmlUrl: string; error?: string }> =>
      ipcRenderer.invoke('canvas:get-syllabus', courseId, opts),
    /** 扫描一门 Canvas 课程的文件和模块结构 (R2-F2) */
    scanCourse: (courseId: number): Promise<CourseResourceSummary> =>
      ipcRenderer.invoke('canvas:scan-course', courseId),
    /** 根据已扫描的文件列表构建 DownloadTaskSpec 数组 */
    buildDownloadSpecs: (
      courseName: string,
      courseId: number,
      files: CanvasFileItem[],
      folderMap: Record<number, string>,
      destRoot: string,
      term?: string
    ): Promise<{ ok: boolean; specs?: CanvasDownloadTaskSpec[]; error?: string }> =>
      ipcRenderer.invoke('canvas:build-download-specs', courseName, courseId, files, folderMap, destRoot, term),
    /** 扫描课程的课堂视频录播会话，返回教师筛选和讲次分组 */
    classVideoScan: (courseId: number): Promise<{
      ok: boolean
      sessions?: CanvasVideoSession[]
      teachers?: CanvasTeacherSelection[]
      lectures?: CanvasLectureGroup[]
      token?: string
      canvasCourseId?: string
      legacyCourseId?: string
        warning?: string
      error?: string
    }> =>
      ipcRenderer.invoke('canvas:class-video-scan', courseId),
    /** 为课堂视频生成下载 spec（按教师筛选 + LTI token 解析） */
    classVideoDownload: (
      courseName: string,
      courseId: number,
      sessions: CanvasVideoSession[],
      selectedTeachers: string[],
      token: string,
      canvasCourseId: string,
      destRoot: string,
      conflictStrategy?: FileConflictStrategy,
      term?: string,
      namingTemplate?: string
    ): Promise<{ ok: boolean; specs?: CanvasDownloadTaskSpec[]; error?: string }> =>
      ipcRenderer.invoke('canvas:class-video-download', courseName, courseId, sessions, selectedTeachers, token, canvasCourseId, destRoot, conflictStrategy, term, namingTemplate),
    /** 扫描课程模块中的视频（三类来源：Page iframe HLS / ExternalTool 直接MP4 / ExternalUrl 直接MP4） */
    moduleVideoScan: (courseId: number): Promise<{
      ok: boolean
      tasks?: Array<{ moduleName: string; pageTitle: string; iframeUrl: string }>
      extTools?: Array<{ moduleItemId: number; fileId: string; title: string }>
      extUrls?: Array<{ uuid: string; title: string }>
      error?: string
    }> =>
      ipcRenderer.invoke('canvas:module-video-scan', courseId),
    /** 为 ExternalTool/ExternalUrl 模块视频生成下载 spec（直接 MP4 / 纯音频 .m4a，走 download:start） */
    moduleVideoDownload: (
      courseName: string,
      courseId: number,
      extTools: Array<{ moduleItemId: number; fileId: string; title: string }>,
      extUrls: Array<{ uuid: string; title: string }>,
      destRoot: string,
      conflictStrategy?: FileConflictStrategy,
      term?: string,
      namingTemplate?: string,
      qualityOption?: number | string
    ): Promise<{ ok: boolean; specs?: CanvasDownloadTaskSpec[]; error?: string }> =>
      ipcRenderer.invoke('canvas:module-video-download', courseName, courseId, extTools, extUrls, destRoot, conflictStrategy, term, namingTemplate, qualityOption),
    /** 立即下载单个模块内嵌视频（不经 queue，同步返回落盘路径）。
     *  cloudUserToken 存在时，下载完 mp4 后上传到云盘。
     *  skipped=true：本地已复用 / 云盘已存在，未产生新内容（与 PPT 课件一致）。 */
    downloadModuleVideoNow: (
      courseName: string,
      iframeUrl: string,
      baseName: string,
      destRoot: string,
      taskId: string,
      cloudUserToken?: string,
      conflictStrategy?: FileConflictStrategy,
      qualityOption?: number | string,
      term?: string,
      cloudDestRoot?: string,
      namingTemplate?: string
    ): Promise<{ ok: boolean; skipped?: boolean; path?: string; format?: string; cloudPath?: string; error?: string }> =>
      ipcRenderer.invoke('canvas:download-module-video-now', courseName, iframeUrl, baseName, destRoot, taskId, cloudUserToken, conflictStrategy, qualityOption, term, cloudDestRoot, namingTemplate),
    /** 下载指定讲次列表（按 lectureItems 按需解析流直链） */
    downloadLectures: (
      courseName: string,
      courseId: number,
      lectureItems: CanvasLectureDownloadItem[],
      token: string,
      destRoot: string,
      conflictStrategy?: FileConflictStrategy,
      term?: string,
      qualityOption?: VideoQualityOption,
      namingTemplate?: string
    ): Promise<{ ok: boolean; specs?: CanvasDownloadTaskSpec[]; error?: string }> =>
      ipcRenderer.invoke('canvas:download-lectures', courseName, courseId, lectureItems, token, destRoot, conflictStrategy, term, qualityOption, namingTemplate),
    onScanProgress: (cb: (p: { courseId: number; phase: string; message: string }) => void) => subscribe<{ courseId: number; phase: string; message: string }>('canvas:scan-progress', cb),
    onHlsProgress: (cb: (p: { taskId: string; baseName: string; phase: string; segmentsDone: number; segmentsTotal: number; bytesWritten: number; message?: string }) => void) => subscribe<{ taskId: string; baseName: string; phase: string; segmentsDone: number; segmentsTotal: number; bytesWritten: number; message?: string }>('canvas:hls-progress', cb),
    /** 批量下载与归档课程作业 (Assignments & Submissions) */
    downloadAssignments: (opts: {
      taskId?: string
      courseId: number
      courseName: string
      assignments: CanvasAssignmentItem[]
      destRoot: string
      term?: string
      conflictStrategy?: FileConflictStrategy
      options?: CanvasAssignmentExportOptions
      cloudUserToken?: string
      cloudDestRoot?: string
      namingTemplate?: string
    }): Promise<{
      ok: boolean
      results?: Array<{ assignmentName: string; ok: boolean; path?: string; cloudPath?: string; error?: string }>
      error?: string
    }> =>
      ipcRenderer.invoke('canvas:assignment-download-batch', opts),
    /** 订阅作业归档进度事件 */
    onAssignmentProgress: (cb: (p: { taskId?: string; current: number; total: number; phase: string; assignmentName?: string }) => void) =>
      subscribe<{ taskId?: string; current: number; total: number; phase: string; assignmentName?: string }>('canvas:assignment-progress', cb),
    /** 在线获取单讲课堂视频 AI 语音逐字稿（不落盘，支持 Canvas 与旁听双源） */
    fetchTranscript: (
      courseId?: string | number,
      token?: string,
      canvasCourseId?: string | number,
      auditedOpts?: { source?: 'canvas' | 'vsjtu'; auditedResourceId?: number; auditedRefId?: number; auditedVideoId?: number }
    ): Promise<{
      ok: boolean
      items?: Array<{ startTime: number; endTime: number; text: string }>
      error?: string
    }> => ipcRenderer.invoke('canvas:fetch-transcript', { courseId, token, canvasCourseId, ...auditedOpts }),
    /** 在线获取单讲课堂实录官方概要与思维导图（支持 Canvas 与旁听双源） */
    fetchTextSummary: (
      courseId?: string | number,
      token?: string,
      canvasCourseId?: string | number,
      auditedOpts?: { source?: 'canvas' | 'vsjtu'; auditedResourceId?: number; auditedRefId?: number; auditedVideoId?: number }
    ): Promise<{
      ok: boolean
      data?: CanvasLectureTextSummary | null
      error?: string
    }> => ipcRenderer.invoke('canvas:fetch-text-summary', { courseId, token, canvasCourseId, ...auditedOpts }),
    /** 在线获取单讲 PPT 幻灯片切片列表（供弹窗左侧在线翻页预览） */
    fetchPptSlices: (opts: {
      source: 'canvas' | 'vsjtu'
      canvasCourseId?: string | number
      videoCourseId?: string | number
      ivsVideoId?: string | number
      auditedRefId?: number
    }): Promise<{
      ok: boolean
      slices?: Array<{ index: number; url: string; createSec: number }>
      error?: string
    }> => ipcRenderer.invoke('canvas:fetch-ppt-slices', opts),
    /** 通过主进程带 Referer 与交大会话代理获取单张 PPT 切片的 data URL（防防盗链与 HTTP CSP 裂图） */
    fetchPptImageDataUrl: (url: string): Promise<{
      ok: boolean
      dataUrl?: string
      error?: string
    }> => ipcRenderer.invoke('canvas:fetch-ppt-image-data-url', url),
    /** 导出单讲 Canvas 官方 AI 概要 Word 文档 (.docx) */
    exportSummaryDocx: (courseId: string | number, defaultName?: string, token?: string, canvasCourseId?: string | number): Promise<{
      ok: boolean
      path?: string
      canceled?: boolean
      error?: string
    }> => ipcRenderer.invoke('canvas:export-summary-docx', { courseId, defaultName, token, canvasCourseId }),
    /** 导出单讲课堂实录 AI 语音逐字稿与字幕 (.srt / .md) */
    downloadTranscript: (opts: {
      courseName: string
      term?: string
      lectureName: string
      videoBaseName: string
      videoSession?: { beginTime: string; teacher: string; classroom: string }
      destRoot: string
      courseId: string | number
      namingTemplate?: string
      exportSrt?: boolean
      exportMarkdown?: boolean
      includeOfficialSummary?: boolean
    }): Promise<{ ok: boolean; srtPath?: string; mdPath?: string; count?: number; error?: string }> =>
      ipcRenderer.invoke('canvas:transcript-download', opts),
    /** 批量导出多讲课堂实录 AI 语音逐字稿与字幕（支持 Canvas 与旁听双源） */
    downloadTranscriptBatch: (opts: {
      source?: 'canvas' | 'vsjtu'
      taskId?: string
      courseName: string
      term?: string
      destRoot: string
      namingTemplate?: string
      lectures: Array<{
        lectureName: string
        videoBaseName: string
        courseId?: string | number
        resourceId?: number
        refId?: number
        videoId?: number
        category?: string
        videoSession?: { beginTime: string; teacher: string; classroom: string }
      }>
      exportSrt?: boolean
      exportMarkdown?: boolean
      includeOfficialSummary?: boolean
    }): Promise<{
      ok: boolean
      results?: Array<{ lectureName: string; ok: boolean; srtPath?: string; mdPath?: string; count?: number; error?: string }>
      error?: string
    }> =>
      ipcRenderer.invoke('canvas:transcript-download-batch', opts),
    /** 订阅逐字稿导出进度事件 */
    onTranscriptProgress: (cb: (p: { taskId?: string; current: number; total: number; phase: string }) => void) =>
      subscribe<{ taskId?: string; current: number; total: number; phase: string }>('canvas:transcript-progress', cb)
  },
  // ─── 好大学在线 (cnmooc.sjtu.cn) ───
  cnmooc: {
    /** 查询好大学在线登录状态（含课程列表，未登录不报错） */
    status: (): Promise<{ ok: boolean; loggedIn?: boolean; courses?: CnmoocCourse[]; error?: string }> =>
      ipcRenderer.invoke('cnmooc:status'),
    /** 显式触发 jAccount SSO 登录（前端「连接好大学在线」按钮） */
    login: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('cnmooc:login'),
    /** 扫描好大学在线「正在学习」课程列表（自动 SSO） */
    scan: (): Promise<{ ok: boolean; courses?: CnmoocCourse[]; error?: string }> =>
      ipcRenderer.invoke('cnmooc:scan'),
    /** 扫描一门课的章节结构（仅 HTML 解析，不预探直链） */
    scanCourse: (courseId: string): Promise<{ ok: boolean; chapters?: CnmoocChapter[]; error?: string }> =>
      ipcRenderer.invoke('cnmooc:scan-course', courseId),
    /** 为选中的条目构建下载 spec（占位 url，下载时懒解析直链并按类型过滤） */
    buildSpecs: (
      courseName: string,
      courseId: string,
      items: CnmoocSelectedItem[],
      resourceFilter: CnmoocResourceFilter
    ): Promise<{ ok: boolean; specs?: CanvasDownloadTaskSpec[]; error?: string }> =>
      ipcRenderer.invoke('cnmooc:build-specs', courseName, courseId, items, resourceFilter),
    /** 订阅扫描进度事件，返回取消订阅函数 */
    onScanProgress: (cb: (p: { courseId: string; phase: string; message: string }) => void) => subscribe<{ courseId: string; phase: string; message: string }>('cnmooc:scan-progress', cb)
  },
  // ─── Canvas PPT 课件下载 ───
  ppt: {
    /** 下载单讲 PPT 课件图片并合并为 PDF（cloudUserToken 存在时上传云盘）。
     *  taskId 存在时进度通过 canvas:ppt-progress 推送（用于 UI 进度条）。
     *  destRoot 空 = cloud-only（PDF 仅作上传中间产物，上传后清理）。 */
    download: (opts: {
      ltiToken?: string
      taskId?: string
      /** vod 系统的 videoId（加密串，非数值）。主进程用 resolveIvsVideoId 解析成 PPT API 需要的数值型 ivsVideoId。 */
      ivsVideoId: string
      refId?: number
      source?: 'canvas' | 'vsjtu'
      courseName: string
      lectureName: string
      destRoot: string
      cloudUserToken?: string
      conflictStrategy?: FileConflictStrategy
      term?: string
      videoSession?: { beginTime: string; teacher: string; classroom: string }
      saveImages?: boolean
      cloudDestRoot?: string
      privateWorker?: PrivateWorkerConfig
      namingTemplate?: string
    }): Promise<{ ok: boolean; skipped?: boolean; path?: string; cloudPath?: string; error?: string }> =>
      ipcRenderer.invoke('canvas:ppt-download', opts),
    /** 批量下载多讲 PPT 课件（可选转存云盘）。进度事件 canvas:ppt-progress 带 taskId，
     *  current/total 为讲次级（X/Y 讲），单讲内图片进度折进 phase。 */
    downloadBatch: (opts: {
      ltiToken?: string
      taskId?: string
      source?: 'canvas' | 'vsjtu'
      lectures: Array<{ ivsVideoId: string; refId?: number; lectureName: string; videoSession?: { beginTime: string; teacher: string; classroom: string } }>
      courseName: string
      destRoot: string
      cloudUserToken?: string
      conflictStrategy?: FileConflictStrategy
      term?: string
      saveImages?: boolean
      cloudDestRoot?: string
      privateWorker?: PrivateWorkerConfig
      namingTemplate?: string
    }): Promise<{ ok: boolean; results?: Array<{ lectureName: string; ok: boolean; skipped?: boolean; path?: string; cloudPath?: string; error?: string }>; error?: string }> =>
      ipcRenderer.invoke('canvas:ppt-download-batch', opts),
    /** 订阅 PPT 下载进度事件（含 taskId，用于映射到 UI 进度条） */
    onProgress: (cb: (p: { taskId?: string; ivsVideoId: number; current: number; total: number; phase: string; lectureName?: string }) => void) =>
      subscribe<{ taskId?: string; ivsVideoId: number; current: number; total: number; phase: string; lectureName?: string }>('canvas:ppt-progress', cb)
  },
  credentials: {
    list: (): Promise<MaskedCredential[]> => ipcRenderer.invoke('credentials:list'),
    save: (username: string, password: string, label?: string): Promise<{ ok: boolean; id?: string; error?: string }> =>
      ipcRenderer.invoke('credentials:save', { username, password, label }),
    updateLabel: (id: string, label?: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('credentials:update-label', { id, label }),
    delete: (id: string): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('credentials:delete', id),
    clearAll: (): Promise<{ ok: boolean; error?: string }> =>
      ipcRenderer.invoke('credentials:clear-all'),
    getFillData: (id?: string): Promise<{ ok: boolean; username?: string; password?: string; error?: string }> =>
      ipcRenderer.invoke('credentials:get-fill-data', id),
    getWorkerToken: (): Promise<string> => ipcRenderer.invoke('credentials:get-worker-token'),
    saveWorkerToken: (token: string): Promise<void> =>
      ipcRenderer.invoke('credentials:save-worker-token', token)
  },
  schedule: {
    fetchEvents: (options?: { startDate?: string; endDate?: string; requestId?: string }): Promise<ScheduleFetchResult> =>
      ipcRenderer.invoke('schedule:fetch-events', options),
    onEventsProgress: (cb: (payload: ScheduleFetchProgressPayload) => void): (() => void) =>
      subscribe('schedule:events-progress', cb),
    fetchJiaowu: (xnm?: string, xqm?: string): Promise<JiaowuScheduleResult> =>
      ipcRenderer.invoke('schedule:fetch-jiaowu', xnm, xqm),
    exportIcs: (options: IcsExportOptions, events: ScheduleEvent[]): Promise<IcsExportResult> =>
      ipcRenderer.invoke('schedule:export-ics', options, events),
    discoverActivities: (opts?: {
      channel?: CampusActivityChannel
      categoryId?: number
      keyword?: string
      onlyAvailable?: boolean
      page?: number
      perPage?: number
      forceRefresh?: boolean
    }): Promise<CampusActivityDiscoveryResult> =>
      ipcRenderer.invoke('schedule:discover-activities', opts),
    listCollectedActivities: (opts?: {
      forceRefresh?: boolean
    }): Promise<{ ok: boolean; items: CampusActivityItem[]; error?: string }> =>
      ipcRenderer.invoke('schedule:list-collected-activities', opts)
  },
  planner: {
    load: (): Promise<{ ok: boolean; snapshot: PersonalPlannerSnapshot; error?: string }> =>
      ipcRenderer.invoke('planner:load'),
    migrateFromRenderer: (legacy: {
      manualTodos?: TodoItem[]
      todoCompletedIds?: Record<string, boolean>
    }): Promise<{ ok: boolean; snapshot: PersonalPlannerSnapshot; migrated: boolean }> =>
      ipcRenderer.invoke('planner:migrate-from-renderer', legacy),
    upsertJournal: (input: {
      dateKey: string
      content: string
      mood?: JournalMood | null
      tags?: string[]
    }): Promise<{ ok: boolean; snapshot?: PersonalPlannerSnapshot; error?: string }> =>
      ipcRenderer.invoke('planner:upsert-journal', input),
    appendJournal: (input: {
      dateKey: string
      snippet: string
      mood?: JournalMood
      tags?: string[]
    }): Promise<{ ok: boolean; snapshot?: PersonalPlannerSnapshot; error?: string }> =>
      ipcRenderer.invoke('planner:append-journal', input),
    deleteJournal: (dateKey: string): Promise<{ ok: boolean; snapshot?: PersonalPlannerSnapshot; error?: string }> =>
      ipcRenderer.invoke('planner:delete-journal', dateKey),
    addTodo: (input: {
      id?: string
      title: string
      dueAt?: string
      courseName?: string
      completed?: boolean
    }): Promise<{ ok: boolean; snapshot?: PersonalPlannerSnapshot; todo?: TodoItem; error?: string }> =>
      ipcRenderer.invoke('planner:add-todo', input),
    toggleTodo: (
      id: string,
      completed?: boolean
    ): Promise<{ ok: boolean; snapshot: PersonalPlannerSnapshot }> =>
      ipcRenderer.invoke('planner:toggle-todo', { id, completed }),
    removeTodo: (id: string): Promise<{ ok: boolean; snapshot: PersonalPlannerSnapshot }> =>
      ipcRenderer.invoke('planner:remove-todo', id),
    exportJournals: (options: JournalExportOptions): Promise<JournalExportResult> =>
      ipcRenderer.invoke('planner:export-journals', options),
    syncCloud: (opts?: {
      cloudDestRoot?: string
      scheduleEvents?: ScheduleEvent[]
    }): Promise<PlannerCloudSyncResult> => ipcRenderer.invoke('planner:sync-cloud', opts),
    draftJournalReview: (payload: {
      dateKey: string
      courses: ScheduleEvent[]
      todos: TodoItem[]
      provider?: AiProviderPreset
      endpointUrl?: string
      model?: string
    }): Promise<{ ok: boolean; draftMarkdown?: string; model?: string; error?: string }> =>
      ipcRenderer.invoke('planner:draft-journal-review', payload),
    onChanged: (cb: (snapshot: PersonalPlannerSnapshot) => void): (() => void) =>
      subscribe('planner:changed', cb)
  },
  /** 测试校内私有中转服务的连通性与健康状态 */
  testPrivateWorker: (
    url: string,
    token?: string,
    tunnel?: PrivateWorkerTunnelConfig
  ): Promise<PrivateWorkerTestResult> =>
    ipcRenderer.invoke('private-worker:test', { url, token, tunnel }),
  /** 向校内私有中转服务派发代传任务 */
  dispatchPrivateWorkerTask: (
    url: string,
    task: PrivateWorkerTaskPayload,
    token?: string
  ): Promise<PrivateWorkerTaskResponse> =>
    ipcRenderer.invoke('private-worker:dispatch-task', { url, task, token }),
  /** 获取开发环境内置测试节点就绪状态 */
  getDevWorkerInfo: (): Promise<{ isDev: boolean; devWorkerUrl: string | null }> =>
    ipcRenderer.invoke('private-worker:get-dev-info'),
  /** 启动校内私有中转服务 SSH 隧道 */
  startSshTunnel: (
    config: PrivateWorkerTunnelConfig
  ): Promise<{ success: boolean; pid?: number; error?: string }> =>
    ipcRenderer.invoke('ssh-tunnel:start', config),
  /** 停止校内私有中转服务 SSH 隧道 */
  stopSshTunnel: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('ssh-tunnel:stop'),
  /** 获取当前 SSH 隧道运行状态 */
  getSshTunnelStatus: (): Promise<SshTunnelStatus> =>
    ipcRenderer.invoke('ssh-tunnel:status'),
  /** 通过 SSH 一键在远端校内主机部署并拉起加速节点 */
  deployWorkerViaSsh: (config: PrivateWorkerTunnelConfig): Promise<SshDeployWorkerResult> =>
    ipcRenderer.invoke('ssh-worker:deploy', config)
}


try {
  contextBridge.exposeInMainWorld('api', api)
} catch (err) {
  console.error('[preload] contextBridge failed:', err)
}

export type ExposedApi = typeof api
