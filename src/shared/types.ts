import type { CloudDriveApi } from './cloud-drive'
// ─────────────────────────────────────────────────────────────
// 站点与 webview 相关常量
// ─────────────────────────────────────────────────────────────

/** sjtu 子域名共享的 Electron partition 标识，保证 cookie/localStorage 持久化 */
export const SJTU_PARTITION = 'persist:sjtu'
/** v.sjtu.edu.cn 站点 origin */
export const V_SJTU_ORIGIN = 'https://v.sjtu.edu.cn'

/** webview 内 localStorage 存 jwt 的 key，登录回跳后由 SPA 自己写入 */
export const VSJTU_JWT_LS_KEY = '_jy-application-resmgr-ui_SESSION_JWT_TOKEN'

// ─────────────────────────────────────────────────────────────
// v.sjtu 后端 API
// 所有请求都要带 jwt-token 头
// ─────────────────────────────────────────────────────────────

/** resmgr API 基础路径 */
export const V_SJTU_API_BASE = 'https://v.sjtu.edu.cn/jy-application-resmgr'

/** v.sjtu resmgr 各接口相对路径 */
export const V_SJTU_API = {
  /** POST: 我的旁听课程申请列表  body: { pageNo, pageSize } */
  auditCourseMy: '/audit-course/my',
  /** POST: 旁听课程的资源详情（课程基本信息 + videos 列表）  body: { resourceId } */
  auditCourseDetail: '/resmgr-resource/detail/auditCourse',
  /** GET: 用一节视频的 refId（=ivs 系统里的 courseId）取直链  query: courseId */
  vodInfoByCourseId: '/resmgr-ivs-res/vod-info-by-course-id',
  /** GET: 旁听课程单讲 PPT 切片列表  query: vodId (=refId) */
  pptSliceList: '/vod-analysis/query-ppt-slice-es',
  /** POST: 旁听课程单讲语音转写/逐字稿  body: { taskPlatform, resourceId, courseId, useOriginal } */
  transcriptDetail: '/transfer/translate/front/detail',
  /** GET: 旁听课程语音转写 AI+ 润色任务状态  query: courseId (=refId) */
  transcriptOptimizeTasks: '/course/ai/transcript/optimize/tasks',
  /** GET: 旁听课程单讲官方思维导图  path: /{refId} */
  textSummary: '/course/ai/textSummary',
  /** POST: 旁听课程单讲官方概要（可选合并）  body: { taskPlatform, resourceId, courseId } */
  summaryDetail: '/course/summary/front/detail'
} as const

// ─────────────────────────────────────────────────────────────
// 后端响应包装结构
// ─────────────────────────────────────────────────────────────

/** v.sjtu 后端统一的响应信封结构，所有 API 返回值都用此格式包装 */
export interface ApiEnvelope<T> {
  /** 业务状态码，"0" 表示成功 */
  code: string
  /** 响应数据，T 由具体接口决定 */
  data: T
  /** 错误或附加消息，成功时通常为 null */
  message: string | null
  /** HTTP 状态码 */
  status: number
  /** 是否成功 */
  success: boolean
  /** 服务端时间戳（毫秒） */
  timestamp: number
}

/** /audit-course/my 等使用的分页结构 */
export interface PageResult<T> {
  /** 当前页码（1-based） */
  currPage: number
  /** 每页条数 */
  pageSize: number
  /** 总记录数 */
  totalCount: number
  /** 总页数 */
  totalPage: number
  /** 当前页数据列表 */
  list: T[]
  records?: T[]
}

// ─────────────────────────────────────────────────────────────
// 业务模型
// ─────────────────────────────────────────────────────────────

/** /audit-course/my 一条记录 = 一次旁听申请（一门课可能有多次申请） */
export interface AuditCourseItem {
  /** 申请记录 id（不是 resource id） */
  id: number
  acteId: number
  /** 学期文本，例如 "YYYY-YYYY学年第N学期" */
  acteTerm: string
  /** 申请状态 0=申请中  1=已批准 */
  applyStatus: 0 | 1
  applyStatusLabel?: string
  subjId: number
  /** 课程名 */
  subjName: string
  /** 课程代码 */
  subjCode: string
  /** 任课教师 */
  teacName: string
  /** 开课院系 */
  orgaName?: string
  /** 该申请对应的可访问资源（一对一） */
  auditCourseResources: Array<{
    resourceId: number
    teclCode?: string
    courseName?: string
  }>
}

/** /resmgr-resource/detail/auditCourse 的 data — 课程详情 + 全部视频元信息 */
export interface AuditCourseDetail {
  id: number
  resourceName: string
  resourceCode?: string
  speaker?: string
  teclName?: string
  subjectOrg?: string
  videoSize?: number
  videos: AuditCourseVideo[]
}

/** 课程详情里的一节视频 */
export interface AuditCourseVideo {
  /** videoId */
  id: number
  /** 所属资源 id */
  resourceId: number
  /** 视频标题 */
  videoName: string
  /** ivs 系统里的 courseId，用来打 vod-info-by-course-id 取直链 */
  refId: number
  /** 排序序号 */
  sort: number
  /** 排序时间文本 */
  sortTime?: string
  /** 课程开始时间（时间戳毫秒） */
  courBeginTime?: number
  /** 课程结束时间（时间戳毫秒） */
  courEndTime?: number
  /** 课程审计状态：1=开放, 0=关闭（关闭并不影响旁听者下载） */
  courAuditStatus?: 0 | 1
  /** 发布状态 */
  releaseStatus?: 0 | 1
  /** IVS 发布状态 */
  ivsReleaseStatus?: 0 | 1
}


// ─────────────────────────────────────────────────────────────
// 应用层 DTO（renderer ↔ main 通信用）
// ─────────────────────────────────────────────────────────────

export interface AuthStatus {
  loggedIn: boolean
  /** 当前已登录用户的显示名（真实姓名）；登录但解析失败时为 undefined */
  accountName?: string
  /** 学号 / jAccount 登录名 */
  studentId?: string
  /** 登录检测的最后一次时间，ISO 字符串 */
  checkedAt?: string
  /** 凭据是否已失效/过期（用于 UI 重新认证引导） */
  expired?: boolean
  /** 凭据有效截止时间戳（毫秒） */
  expiresAt?: number
  /** 用户显示名及学号封装 */
  user?: { name: string; account: string }
}

/** 当前平台可用的更新安装器资产（GitHub release asset），用于应用内自动下载安装。
 *  无匹配（平台/架构无对应资产）时为 null，渲染端回退「前往下载」。 */
export interface UpdateAsset {
  /** release asset 直链（browser_download_url，302 到 CDN） */
  url: string
  /** 文件大小（bytes），asset 无 size 字段时为 null */
  size: number | null
  /** 资产文件名（用于落盘 + 校验） */
  fileName: string
  /** SHA-256 校验和（若 release 中包含 SHA256SUMS.txt 则自动提取，用于完整性校验） */
  sha256?: string | null
  /** SHA256SUMS.txt 清单资产的下载直链 */
  sha256Url?: string | null
}

/** 自动更新下载进度推送载荷（update:progress 事件） */
export interface UpdateProgress {
  /** 已下载字节 */
  loaded: number
  /** 总字节（content-length 缺失时为 null） */
  total: number | null
  /** 进度百分比 0-100；total 缺失时为 null */
  percent: number | null
}

/** 新版本检查结果（主进程请求 GitHub releases/latest 后返回给渲染端） */
export interface UpdateCheckResult {
  /** 是否有比当前版本更新的版本 */
  hasUpdate: boolean
  /** 当前应用版本（app.getVersion()） */
  currentVersion: string
  /** GitHub 上最新正式版版本号（去 v 前缀），请求失败时为 null */
  latestVersion: string | null
  /** Release 页 URL，点击「前往下载」时打开 */
  releaseUrl: string | null
  /** Release notes 摘要（body 前 500 字），可能为 null */
  releaseNotes: string | null
  /** 当前平台匹配到的安装器资产；无匹配时为 null。供应用内自动下载安装使用 */
  asset: UpdateAsset | null
  /** 检查失败时的错误信息（用于调试，正常路径下不展示给用户） */
  error?: string
}

/** 列表展示用的简化课程 */
export interface Course {
  /** resourceId（用来打 audit-course-detail） */
  id: number
  /** 申请记录 id，便于做去重 key */
  applyId: number
  /** 课程显示名 */
  name: string
  /** 课程代码 */
  courseCode?: string
  /** 任课教师 */
  teacher?: string
  /** 学期文本 */
  term?: string
  /** 开课院系 */
  org?: string
}

/** 一节课 × 一路视角 = 一个下载任务（教师 angle=0 / PPT angle=3）。
 *  扫描阶段不调 vod-info，所以直链 URL 此时尚未解析；下载点击时再现拉。 */
export interface VideoTask {
  /** 跨进程稳定 id：`${courseId}_${videoId}_${angle}` */
  taskId: string
  courseId: number
  videoId: number
  /** ivs courseId，下载前用来拉 vod-info 取直链 */
  refId: number
  angle: 0 | 3
  viewLabel: '教师' | 'PPT'
  /** "第1讲" 形式 — 按 sortTime 重新编号后的稳定序号 */
  lectureLabel: string
  /** 这一讲对应的上课日期，"YYYY-MM-DD"；副标显示用 */
  lectureDate?: string
  /** 排序键：chronological position (1-based) */
  sort: number
  sortTime?: string
  /** 落盘文件名 `课程名-教师-学期-第几讲-视角.mp4`（main 端会再做合法字符 sanitize） */
  fileName: string
  // 冗余：直接拿到的课程级元信息，方便在列表显示
  courseName: string
  teacher: string
  term: string
}

// ─────────────────────────────────────────────────────────────
// 下载相关
// ─────────────────────────────────────────────────────────────

/** 下载模式 */
export type DownloadMode = 'local' | 'cloud' | 'both'

/** 同名文件冲突策略：skip=跳过已存在的同名文件，overwrite=先删除已存在文件再下载/上传 */
export type FileConflictStrategy = 'skip' | 'overwrite'

/** 下载任务规格：由 renderer 组装，传给 main 端调度下载/上传 */
export interface DownloadTaskSpec {
  /** Stable metadata shared by recovery, incremental backups and the resource library. */
  resourceVersion?: string
  resourceSize?: number
  backupCourse?: import('./backup').BackupCourse
  /** Main-process recovery only: preserve a verified partial file when resuming overwrite. */
  resumeFromPartial?: boolean
  /** Strong ETag or Last-Modified value used to validate HTTP Range recovery. */
  httpValidator?: string
  /** 前端生成的唯一 id，用于关联进度回调 */
  taskId: string
  url: string
  /** 课程名（main 会做 sanitize 并拼到 destRoot 之下） */
  courseName: string
  /** 学期名（如"2024-2025学年第1学期"），主进程用作上级文件夹 */
  term?: string
  fileName: string
  /** 交大云盘 UserToken；存在时走云盘上传而非本地下载 */
  cloudUserToken?: string
  /** 交大云盘目标保存根目录（如 '/SJTU课程备份' 或 '/'） */
  cloudDestRoot?: string
  /** vod-info 资源 id，用于按需解析直链（lazy resolution） */
  refId?: number
  /** 视角：0=教师, 3=PPT */
  angle?: number
  /** 是否为 HLS 视频流（.m3u8） */
  isHls?: boolean
  /** 是否需要提取为纯音频 (.m4a) */
  extractAudio?: boolean
  /** 资源分类（如 '课件资料' | '课堂视频' | 'PPT课件' | '课程作业'） */
  category?: string
  /** 分类内部相对子目录（如 Canvas 课件原始子文件夹或作业子文件夹） */
  subDir?: string
  /** 所属平台名称（如 'Canvas课程' | '旁听课程' | '好大学在线'），用于 {platform} 占位符 */
  platform?: string
  /** 任课教师姓名，用于 {teacher} 占位符 */
  teacher?: string
  /** 归档路径模板（如 '{term}/{course}/{category}/{fileName}'） */
  namingTemplate?: string
  /** 存储目标模式：中转服务器本地磁盘或转存至交大云盘 */
  storageMode?: PrivateWorkerStorageMode
  /** 任务来源（如 'canvas-files' | 'cloudpan' | 'cloudpan-upload' 等） */
  source?: string
  /** 原始文件 ID（用于恢复直链，避免依赖 taskId 字符串切分） */
  rawFileId?: number
  /** 课程 ID */
  courseId?: number
  /** 云盘远程路径（单文件或路径分段数组） */
  cloudRemotePath?: string | string[]
  /** 本地源文件路径（用于云盘手动上传或双备份「先落盘、后复传」阶段二直接读取本地成品上传） */
  localSourcePath?: string
  /** 显式指定的云盘完整目标路径（如 '2026/作业/a.pdf'；手动上传时优先使用） */
  cloudTargetPath?: string
  /** 双备份「先落盘、后复传」模式下，本地下载完成后自动触发云盘上传的附加配置 */
  deferredCloudUpload?: {
    cloudDestRoot?: string
    namingTemplate?: string
    conflictStrategy?: FileConflictStrategy
    /** 提交任务时云盘账号 token 的单向 SHA-256 指纹（用于切号防串号校验，绝不落盘明文 token） */
    expectedTokenHash?: string
  }
}

/** 下载/上传任务状态机 */
export type DownloadState =
  | 'pending'
  | 'downloading'
  | 'paused'
  | 'cancelled'
  | 'done'
  | 'error'
  | 'skipped'

/** 主进程推送到 renderer 的下载/上传进度条目 */
export interface DownloadProgress {
  taskId: string
  state: DownloadState
  received: number
  total: number
  /** 文件名（由 spec 传递，供 UI 稳定展示，避免从临时路径猜文件名） */
  fileName?: string
  /** 课程名（供 UI 分类与展示） */
  courseName?: string
  /** 落盘文件最终绝对路径（done/skipped 时有；仅云端模式下无此字段） */
  filePath?: string
  /** 云盘最终绝对路径（done/skipped 且涉及云盘/both 模式时有） */
  cloudPath?: string
  /** 错误或附加说明（error/skipped 时有；downloading 时也可携带阶段文案，如 HLS 阶段、both 模式上传提示） */
  message?: string
  /** received/total 的单位。默认 'bytes'（按字节格式化 + 计算速度）；
   *  'count' 表示 received/total 是计数（如 HLS 切片数），显示为纯文案 + 百分比、不计算速度。
   *  用于 HLS 模块视频进度（切片数而非字节数）。 */
  unit?: 'bytes' | 'count'
  /** 存储目标模式：中转服务器本地磁盘或转存至交大云盘 */
  storageMode?: PrivateWorkerStorageMode
  /** 传输任务来源类型（用于传输中心筛选与能力标识） */
  transferKind?: 'course-download' | 'cloud-stream' | 'manual-upload' | 'worker-relay'
  /** 断点续传与控制能力标识 */
  canPause?: boolean
  /** 恢复策略语义：range=本地断点续传, cos-multipart=云盘分片续传, remote-reattach=远端状态重连, restart=安全重传 */
  resumeMode?: 'range' | 'cos-multipart' | 'remote-reattach' | 'restart'
}

/** 实时传输速度（字节/秒），由主进程 1s 推送一次，EMA 平滑后 */
export interface TransferSpeed {
  /** 下行速度（CDN→本机下载字节/秒） */
  down: number
  /** 上行速度（本机→云盘上传字节/秒） */
  up: number
}

// ─────────────────────────────────────────────────────────────
// 交大云盘 (pan.sjtu.edu.cn) 相关
// ─────────────────────────────────────────────────────────────

/** 交大云盘 space credentials，用于获取上传权限 */
export interface CloudPanSpaceCred {
  accessToken: string
  expiresIn: number
  libraryId: string
  spaceId: string
  /** 0=成功 */
  status: number
  message?: string
}

/** COS 分片上传的请求头（每个分片需要不同的签名） */
export interface CloudPanUploadPart {
  headers: {
    authorization: string
    'x-amz-content-sha256': string
    'x-amz-date': string
  }
}

/** 交大云盘分片上传的启动响应 */
export interface CloudPanStartUploadResult {
  confirmKey: string
  domain: string
  expiration: string
  parts: Record<string, CloudPanUploadPart>
  path: string
  uploadId: string
  status: number
  message?: string
}

/** 分片上传完成后的确认响应 */
export interface CloudPanConfirmResult {
  name: string
  size: string
  type: string
  path: string[]
  status: number
  message?: string
}

/** 交大云盘个人空间容量信息 */
export interface CloudPanSpaceInfo {
  availableSpace: string
  capacity: string
  hasPersonalSpace: boolean
  size: string
}

/** 云盘文件/目录项 */
export interface CloudPanItem {
  name: string
  type: 'dir' | 'file'
  size?: number
  fileType?: string
  modificationTime: string
  creationTime?: string
  crc64?: string
}

/** 云盘全局跨目录搜索命中条目 */
export interface CloudPanGlobalSearchItem {
  name: string
  type: 'dir' | 'file'
  path: string[]
  size?: number
  modificationTime?: string
}

/** 云盘目录浏览列表 */
export interface CloudPanDirectoryListing {
  path: string[]
  currentDirName: string
  totalNum: number
  page: number
  pageSize: number
  contents: CloudPanItem[]
}

// ─────────────────────────────────────────────────────────────
// Canvas (oc.sjtu.edu.cn) 相关
// ─────────────────────────────────────────────────────────────

export const CANVAS_BASE_URL = 'https://oc.sjtu.edu.cn'
export const CANVAS_API_BASE = 'https://oc.sjtu.edu.cn/api/v1'
export const VSJTU_CANVAS_BASE = 'https://v.sjtu.edu.cn/jy-application-canvas-sjtu'

/** 好大学在线 (CNMOOC) 站点 origin */
export const CNMOOC_BASE_URL = 'https://cnmooc.sjtu.cn'
/** cnmooc 我的课程页（兼作登录态探测端点） */
export const CNMOOC_MY_COURSES_URL = 'https://cnmooc.sjtu.cn/portal/myCourseIndex/1.mooc'
/** cnmooc 静态资源域（课件 rsUrl 拼接前缀） */
export const CNMOOC_STATIC_BASE = 'https://static.cnmooc.sjtu.cn'

/** Canvas 课程 */
export interface CanvasCourse {
  courseId: number
  name: string
  courseCode: string
  term: string
  teachers: string[]
  enrollmentState: string
  url: string
}

export interface CanvasAnnouncementItem {
  id: number
  courseId: number
  courseName?: string
  title: string
  messageText: string
  postedAt: string
  authorName?: string
  htmlUrl?: string
  attachments?: Array<{ id: number; displayName: string; url: string; size?: number }>
}

export interface CanvasGradeItem {
  assignmentId: number
  name: string
  dueAt?: string
  pointsPossible?: number
  score?: number | null
  grade?: string | null
  submittedAt?: string
  workflowState?: string
  late?: boolean
  missing?: boolean
  comments?: Array<{ authorName?: string; comment: string; createdAt?: string }>
  htmlUrl?: string
}

export interface CanvasCourseGradeSummary {
  courseId: number
  courseName: string
  term?: string
  currentScore?: number | null
  finalScore?: number | null
  currentGrade?: string | null
  finalGrade?: string | null
  items?: CanvasGradeItem[]
}

export interface CanvasDiscussionItem {
  id: number
  courseId: number
  title: string
  messageText: string
  authorName?: string
  postedAt?: string
  lastReplyAt?: string
  replyCount: number
  pinned?: boolean
  locked?: boolean
  htmlUrl?: string
}

export interface CanvasQuizItem {
  id: number
  courseId: number
  title: string
  descriptionText?: string
  questionCount?: number
  pointsPossible?: number
  dueAt?: string
  unlockAt?: string
  lockAt?: string
  timeLimit?: number | null
  htmlUrl?: string
}

export interface CanvasPageItem {
  pageId?: number
  url: string
  title: string
  updatedAt?: string
  published?: boolean
  frontPage?: boolean
  bodyText?: string
  htmlUrl?: string
}

export interface CanvasInboxMessage {
  id: number
  authorId?: number
  authorName?: string
  createdAt?: string
  body: string
}

export interface CanvasInboxConversation {
  id: number
  subject: string
  lastMessage: string
  lastMessageAt?: string
  workflowState: 'unread' | 'read' | 'archived'
  messageCount: number
  contextName?: string
  participants: string[]
  starred?: boolean
  messages?: CanvasInboxMessage[]
}

/** Canvas 文件 */
export interface CanvasFileItem {
  updatedAt?: string
  fileId: number
  displayName: string
  filename: string
  url: string
  size: number
  folderId: number | null
  locked: boolean
}

/** Canvas 模块 */
export interface CanvasModule {
  id: number
  name: string
  items: CanvasModuleItem[]
}

export interface CanvasModuleItem {
  type: string
  contentId: number | null
  title: string
  pageUrl: string | null
  /** 模块项 id（ExternalTool LTI 跳转用：/courses/{cid}/modules/items/{id}） */
  id: number | null
  /** ExternalTool/ExternalUrl 的 external_url（v.sjtu playerPage 或 vshare play 页） */
  externalUrl: string | null
}

/** Canvas 课程资源扫描结果汇总 (scanCourse) (R2-F2) */
export interface CourseResourceSummary {
  /** 扫描是否成功（403 容错降级成功亦为 true） */
  ok: boolean
  /** 文件 Tab 是否可直接访问（403 时为 false） */
  filesTabAccessible: boolean
  /** 常规文件列表（若 403 则为空数组） */
  files: CanvasFileItem[]
  /** 文件夹映射树（若 403 则为空对象） */
  folderMap: Record<number, string>
  /** 从单元/模块中提取恢复的课件文件 */
  moduleFiles: CanvasFileItem[]
  /** 从教学大纲正文中提取恢复的课件文件 */
  syllabusFiles: CanvasFileItem[]
  /** 课程作业列表 (Assignments & Submissions) */
  assignments?: CanvasAssignmentItem[]
  /** 友好告警提示（例如 403 降级说明） */
  warning?: string
  /** 错误信息（致命失败如未登录/网络中断时提供） */
  error?: string
}

/** Canvas 作业评论/评语 */
export interface CanvasAssignmentComment {
  authorName: string
  comment: string
  createdAt: string
  attachments?: CanvasAssignmentFile[]
}

/** Canvas 作业关联文件（题目附件或学生提交原件） */
export interface CanvasAssignmentFile {
  id: number
  name: string
  url: string
  size?: number
}

/** Canvas 课程作业及学生提交全量信息 */
export interface CanvasAssignmentItem {
  id: number
  name: string
  dueAt?: string
  pointsPossible?: number
  hasSubmission: boolean
  submittedAt?: string
  submissionScore?: number
  submissionGrade?: string
  submissionBody?: string
  htmlUrl?: string
  descriptionHtml?: string
  teacherAttachments: CanvasAssignmentFile[]
  submissionFiles: CanvasAssignmentFile[]
  comments: CanvasAssignmentComment[]
}

/** 课堂录播会话（支持新版 v.sjtu 与旧版 courses.sjtu） */
export interface CanvasVideoSession {
  videoId: string
  courId: number
  teacher: string
  classroom: string
  beginTime: string
  videoName: string
  endTime?: string
  legacyCourseId?: string
  source?: 'new' | 'legacy'
}

/** 课堂视频的一路流（教师 / PPT） */
export interface CanvasClassVideoInfo {
  channelNum: number
  url: string
  label: string
}

/** Canvas 下载任务的来源分类 */
export type CanvasTaskSource =
  | 'canvas-files'
  | 'canvas-class-video'
  | 'canvas-video'            // 旧版录播 (courses.sjtu.edu.cn) 直接 MP4 直链
  | 'canvas-module-video'      // Page iframe 嵌入的 v.sjtu 公开课分享页（HLS，走 downloadModuleVideoNow）
  | 'canvas-exttool-video'    // ExternalTool 模块项 → v.sjtu LTI → /file/{id} → S3 直链 MP4
  | 'canvas-exturl-video'     // ExternalUrl 模块项 → vshare /api/video/play/{uuid} → S3 直链 MP4
  | 'canvas-assignment'       // Canvas 课程作业与提交归档 (Assignments & Submissions)
  | 'cnmooc'                  // 好大学在线 (cnmooc.sjtu.cn)：下载时懒解析 play.mooc+detail.mooc 取直链

/** 扩展 DownloadTaskSpec，增加 Canvas 来源标记和路径信息 */
export interface CanvasDownloadTaskSpec extends DownloadTaskSpec {
  /** Canvas 任务来源分类 */
  source: CanvasTaskSource
  /** Canvas 课程 ID，用于关联 */
  canvasCourseId?: number
  /** 显式课程 ID */
  courseId?: number
  /** 显式原始文件 ID */
  rawFileId?: number
  /** 云盘远程路径（单文件或路径分段数组） */
  cloudRemotePath?: string | string[]
  /** 文件在 Canvas 上的相对路径（files 的文件夹层级） */
  canvasRelPath?: string
  /** 课堂视频懒解析所需（source='canvas-class-video' 时）。
   *  url 留空，由 resolveDirectUrl 在下载前调 fetchVodVideoInfos 解析。 */
  /** vod 系统 videoId */
  canvasVideoId?: string
  /** LTI token，解析直链用 */
  canvasVideoToken?: string
  /** 流序号：0=教师, 1=PPT（决定取 channels 的哪一路） */
  canvasStreamIdx?: number
  /** ExternalTool 模块项 ID（source='canvas-exttool-video'）：用于 LTI 跳转，
   *  loadURL `/courses/{cid}/modules/items/{itemId}` 提交隐藏表单拿 tokenId。
   *  token 是课程级的，任选一个 ExternalTool 模块项跳转即可服务全课所有 fileId。 */
  canvasModuleItemId?: number
  /** v.sjtu 视频 fileId（source='canvas-exttool-video'）：从 external_url 的 hash 解析。
   *  resolveDirectUrl 用课程级 token 调 GET /file/{fileId} 拿 S3 预签名 vodUrl。 */
  canvasFileId?: string
  /** vshare 视频 uuid（source='canvas-exturl-video'）：从 external_url 提取。
   *  resolveDirectUrl 调 vshare /api/video/play/{uuid} 拿 S3 预签名 playUrl。 */
  canvasVshareUuid?: string

  // ─── 好大学在线 (cnmooc.sjtu.cn) ───
  /** cnmooc 条目 itemId（source='cnmooc'）：下载前 POST play.mooc+detail.mooc 取直链用 */
  cnmoocItemId?: string
  /** cnmooc 条目 itemType（如 "10"）；30/50/60 是测验（扫描时已过滤） */
  cnmoocItemType?: string
  /** cnmooc 条目所属章节名（落盘子目录用） */
  cnmoocChapter?: string
  /** cnmooc 资源类型过滤：下载时懒解析直链后，不符合的标 skipped。
   *  all=不过滤，video=仅视频(flvUrl)，document=仅课件(rsUrl)。 */
  cnmoocResourceFilter?: 'all' | 'video' | 'document'
}

/** 教师筛选选项（多教师课程用） */
export interface CanvasTeacherSelection {
  teacher: string
  count: number
  selected: boolean
}

/** Canvas 课堂视频按讲次分组（每讲含教师+PPT 两路流，由 getVodVideoInfos 解出）。
 *  main 端 orchestrator.groupLectures 产出，renderer 侧 LectureGroup 与之同构。 */
export interface CanvasLectureGroup {
  lectureNum: number
  date: string
  teacher?: CanvasVideoSession
}

/** 下载课堂视频时传入的单讲入参：按用户实际勾选的角色携带 session。
 *  teacher 字段存在 = 要下教师路（streamIdx 0）；ppt 字段存在 = 要下 PPT 路（streamIdx 1）。
 *  与扫描结果的 CanvasLectureGroup 不同：后者每讲只描述 videoId，下载意图由本类型用可选字段
 *  表达「要哪几路」，避免下载时无脑产 2 路 spec 把未勾选的一路也下载。 */
export interface CanvasLectureDownloadItem {
  lectureNum: number
  teacher?: CanvasVideoSession
  ppt?: CanvasVideoSession
}

/** Canvas 课程作业与提交归档导出选项 */
export interface CanvasAssignmentExportOptions {
  exportMarkdown: boolean
  downloadAttachments: boolean
  downloadSubmissions: boolean
}

/** 单文件/条目即时直下载调度参数结构 */
export interface SingleDownloadPayload {
  id: string
  type: 'file' | 'video' | 'assignment'
  name: string
  courseId: number
  url?: string
  size?: number
}

/** 渲染端顶部 tab */
export type ActiveTab = 'canvas' | 'audited' | 'cnmooc' | 'schedule' | 'transfer' | 'settings' | 'cloudpan' | 'library'

// ─────────────────────────────────────────────────────────────
// 好大学在线 (cnmooc.sjtu.cn) 相关
// ─────────────────────────────────────────────────────────────

/** cnmooc 课程（courseId 即 portal session/openId） */
export interface CnmoocCourse {
  courseId: string
  name: string
}

/** cnmooc 章节里的一个可下载条目 */
export interface CnmoocItem {
  itemId: string
  itemType: string
  title: string
}

/** cnmooc 小节 (Section) */
export interface CnmoocSection {
  sectionTitle: string
  items: CnmoocItem[]
}

/** cnmooc 两级章节树根节点 (Chapter) */
export interface CnmoocChapterNode {
  chapterTitle: string
  sections: CnmoocSection[]
}

/** cnmooc 章节（含若干条目） */
export interface CnmoocChapter {
  chapter: string
  items: CnmoocItem[]
  chapterTitle?: string
  sections?: CnmoocSection[]
}

/** cnmooc 已选中条目（带所属章节名，供 build-specs 拼落盘路径） */
export interface CnmoocSelectedItem extends CnmoocItem {
  chapter: string
}

/** cnmooc 资源类型过滤 */
export type CnmoocResourceFilter = 'all' | 'video' | 'document'

// ─────────────────────────────────────────────────────────────
// Canvas PPT 课件下载相关
// ─────────────────────────────────────────────────────────────

/** query-ppt-slice-es API 返回的单张 PPT 幻灯片。
 *  注意：服务端 code/hide/createSec 字段可能是字符串或数字，解析时统一用 String()/Number() 容错。 */
export interface PptSlice {
  /** 视频中的秒数（可能是字符串或数字） */
  createSec: string | number
  /** 是否隐藏：0=显示, 1=隐藏（可能是字符串或数字） */
  hide: number | string
  /** 图片文件名（S3 key），可能缺失 */
  key?: string
  /** 预签名图片 URL */
  pptImgUrl: string
  /** OCR 识别结果 */
  ocr?: Array<{ word: string }>
  /** 归一化后的整页 OCR 文本（用于 AI 总结融合） */
  ocrText?: string
}

/** PPT 下载请求参数 */
export interface PptDownloadOpts {
  /** vod 系统的 ivsVideoId（从 findVodVideoList 获取） */
  ivsVideoId: number
  /** 课程显示名（落盘路径用） */
  courseName: string
  /** 讲次显示名，如 "第41讲 2026-06-09 10:00" */
  lectureName: string
  /** 本地下载根目录；空串表示 cloud-only（PDF 仅作上传中间产物，落到系统临时目录，上传后清理） */
  destRoot: string
  /** 学期名（上级文件夹） */
  term?: string
  /** 同名冲突策略：skip（默认，本地已存在则跳过） / overwrite（覆盖）。
   *  仅对 destRoot 非空（local/both）的本地 PDF 生效；云端冲突由 runPptLecture 提前检查。 */
  conflictStrategy?: FileConflictStrategy
  /** 课堂视频会话信息（用于构建与视频一致的文件名） */
  videoSession?: {
    beginTime: string
    teacher: string
    classroom: string
  }
  privateWorker?: PrivateWorkerConfig
  /** 是否保留高清切片图片至同级切片文件夹（默认 false） */
  saveImages?: boolean
  /** 来源标识：Canvas 课程或旁听课程（默认 'canvas'） */
  source?: 'canvas' | 'vsjtu'
  /** 旁听课程 PPT 切片接口所需的 vodId（即视频条目中的 refId） */
  refId?: number
  /** 归档路径模板（控制本地与云盘的多级目录结构） */
  namingTemplate?: string
}

// ─────────────────────────────────────────────────────────────
// 下载历史与高级配置类型
// ─────────────────────────────────────────────────────────────

export type VideoQualityOption = 'origin' | 'audio_only'

/** 视频录播镜头机位偏好：双机位 / 仅教师 / 仅PPT / 纯音频 */
export type VideoPerspective = 'all' | 'teacher' | 'ppt' | 'audio'

export interface DownloadHistoryItem {
  taskId: string
  fileName: string
  filePath?: string
  cloudPath?: string
  courseName?: string
  fileSize?: number
  completedAt: number
  source?: string
  /** 存储目标模式：中转服务器本地磁盘、转存至交大云盘或本机下载 */
  storageMode?: PrivateWorkerStorageMode
}

// ─────────────────────────────────────────────────────────────
// Window API 契约（渲染进程与主进程 IPC）
// ─────────────────────────────────────────────────────────────

export interface CloudPanApi extends CloudDriveApi {
  getCachedToken: () => Promise<string | null>
  spaceInfo: () => Promise<{ ok: boolean; info?: CloudPanSpaceInfo; error?: string }>
  directLogin: () => Promise<{ ok: boolean; userToken?: string; error?: string }>
  logout: () => Promise<{ ok: boolean }>
  listDirectory: (dirPath?: string[], page?: number, pageSize?: number) => Promise<{ ok: boolean; data?: CloudPanDirectoryListing; error?: string }>
  createFolder: (dirPath: string[]) => Promise<{ ok: boolean; error?: string }>
  deleteItem: (targetPath: string[], isDir: boolean) => Promise<{ ok: boolean; error?: string }>
  renameItem: (oldPath: string[], newName: string, isDir: boolean) => Promise<{ ok: boolean; error?: string }>
  getDownloadUrl: (filePath: string[]) => Promise<{ ok: boolean; url?: string; error?: string }>
  uploadFiles: (targetDirPath: string[], folder?: boolean) => Promise<{ ok: boolean; count?: number; error?: string }>
  openInBrowser: (remotePath?: string[]) => Promise<{ ok: boolean; error?: string }>
}

export interface StoredCredential {
  id: string
  username: string
  label?: string
  encryptedPassword: string
  createdAt: number
  lastUsedAt: number
}

export interface MaskedCredential {
  id: string
  username: string
  label?: string
  maskedPassword: string
  createdAt: number
  lastUsedAt: number
}

// ─────────────────────────────────────────────────────────────
// 课表与日程管理 (calendar.sjtu.edu.cn / Canvas DDL)
// ─────────────────────────────────────────────────────────────

export type ScheduleViewMode = 'week' | 'semester' | 'todo' | 'journal'

/** 统一待办 / DDL 条目 */
export interface TodoItem {
  id: string
  title: string
  courseName?: string
  dueAt?: string // ISO / "YYYY-MM-DD HH:mm"
  source: 'canvas' | 'exam' | 'manual'
  completed: boolean
  completedAt?: number
  createdAt: number
  url?: string
  submitted?: boolean
  updatedAt?: number
}

/** 每日日记心情状态 */
export type JournalMood = 'fulfilled' | 'happy' | 'calm' | 'tired' | 'anxious'

/** 每日日记与学习感想记录 */
export interface DailyJournalEntry {
  dateKey: string // YYYY-MM-DD
  content: string
  mood?: JournalMood
  tags: string[]
  createdAt: number
  updatedAt: number
}

/** 个人待办与每日日记主进程统一持久化快照 */
export interface PersonalPlannerSnapshot {
  version: 1
  manualTodos: TodoItem[]
  todoCompletedIds: Record<string, boolean>
  journals: Record<string, DailyJournalEntry>
  updatedAt: number
  lastCloudSyncAt?: number
  /** 删除墓碑（可选，用于云盘增量同步防止已删条目复活） */
  deletedTodoIds?: Record<string, number>
  deletedJournalDates?: Record<string, number>
}

/** 学习手账 / 每日日记导出选项 */
export interface JournalExportOptions {
  format: 'md' | 'zip'
  scope: 'day' | 'month' | 'all'
  dateKey?: string // scope === 'day'
  yearMonth?: string // scope === 'month', e.g. '2026-12'
  includeCoursesAndTodos: boolean
  scheduleEvents?: ScheduleEvent[]
}

export interface JournalExportResult {
  ok: boolean
  path?: string
  count?: number
  error?: string
  cancelled?: boolean
}

export interface PlannerCloudSyncResult {
  ok: boolean
  uploadedFiles: number
  mergedEntries: number
  remotePath?: string
  lastCloudSyncAt?: number
  snapshot?: PersonalPlannerSnapshot
  error?: string
}

/** 课堂音视频 AI 逐字稿片段 */
export interface TranscriptSegment {
  startTime: number // 毫秒
  endTime: number   // 毫秒
  text: string
}

/** Canvas 课堂实录官方时间区间（单位通常为毫秒，兼容秒） */
export interface CanvasTimeRange {
  start: number
  end: number
}

/** Canvas 课堂实录官方思维导图树节点 */
export interface CanvasMindmapNode {
  id: string
  label: string
  timeRanges?: CanvasTimeRange[]
  children?: CanvasMindmapNode[] | null
}

/** Canvas 课堂实录官方章节导航条目 */
export interface CanvasSummaryDocumentSkim {
  overview: string
  content: string
  timeRanges?: CanvasTimeRange[]
}

/** Canvas 课堂实录官方「概要与思维导图」完整结构 (/v1/course/ai/textSummary/{courseId}) */
export interface CanvasLectureTextSummary {
  courId: number
  id?: string
  mindmap?: {
    nodes: CanvasMindmapNode[]
  }
  summary?: {
    keyPoints: string[]
    fullOverview: string
    documentSkims: CanvasSummaryDocumentSkim[]
  }
}

export type AiProviderPreset = 'qoder' | 'custom'
export type AiSummaryStyle = 'study_guide' | 'detailed' | 'exam_cram'

export interface QoderQuotaBucket {
  total: number
  used: number
  remaining: number
  unit: string
  available?: boolean
}

export interface QoderQuotaPool {
  id: 'user' | 'org' | 'addon' | string
  label: string
  total: number
  used: number
  remaining: number
  uncapped?: boolean
  available: boolean
  unit: string
}

export interface QoderQuotaSnapshot {
  ok: boolean
  pendingSync?: boolean
  plan?: string
  orgName?: string | null
  quotaExceeded?: boolean
  userQuota?: QoderQuotaBucket
  addOnQuota?: QoderQuotaBucket
  orgResourcePackage?: QoderQuotaBucket
  combinedQuota?: QoderQuotaBucket
  pools?: QoderQuotaPool[]
  nextResetAt?: string | null
  nextResetMmdd?: string | null
  nextResetLabel?: string | null
  nextResetDays?: number | null
  error?: string
}

export type McpAccessMode = 'readonly' | 'full'

export interface QoderServiceStatus {
  enabled: boolean
  binaryAvailable: boolean
  running: boolean
  authorized: boolean
  authorizing: boolean
  baseUrl: string
  apiBaseUrl: string
  port: number | null
  apiKey: string
  mcpEnabled?: boolean
  mcpMode?: McpAccessMode
  mcpUrl?: string
  lastError?: string | null
}

export interface QoderAuthorizeResult {
  ok: boolean
  canceled?: boolean
  manualRequired?: boolean
  message?: string
  error?: string
  status?: QoderServiceStatus
  quota?: QoderQuotaSnapshot
  models?: string[]
}

export interface AiSummarizeStreamEvent {
  requestId: string
  type: 'status' | 'thinking' | 'delta' | 'done' | 'error'
  status?: string
  thinking?: string
  delta?: string
  markdown?: string
  error?: string
}

export type AiToolTraceGroup = 'course' | 'schedule' | 'cloud' | 'nav' | 'action'

export interface AiToolTrace {
  id: string
  name: string
  label: string
  status: 'running' | 'done' | 'error'
  /** 所属执行步骤序号（从 1 开始） */
  step?: number
  /** 面向用户的任务阶段归组 */
  group?: AiToolTraceGroup
  /** 精简参数目标摘要（如课程名、目录路径、检索词） */
  target?: string
  /** 工具返回结果预览（截断至 500 字，供按需展开） */
  outputPreview?: string
  /** 单次工具执行耗时（毫秒） */
  durationMs?: number
}

export interface AiChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  thinking?: string
  thinkingSec?: number
  toolTraces?: AiToolTrace[]
  model?: string
  createdAt: number
}

export interface AiLectureSession {
  lectureKey: string
  courseName: string
  lectureTitle: string
  messages: AiChatMessage[]
  compactedSummary?: string
  compactedUpToMessageId?: string
  compactedCount?: number
  updatedAt: number
}

export interface AiChatStreamEvent {
  requestId: string
  type: 'status' | 'thinking' | 'tool' | 'delta' | 'compacted' | 'done' | 'error'
  status?: string
  thinking?: string
  tool?: AiToolTrace
  delta?: string
  message?: AiChatMessage
  session?: AiLectureSession
  error?: string
}

export type AiUsageSource = 'copilot' | 'lecture' | 'batch_summary'

export interface AiTokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cachedTokens?: number
  estimated?: boolean
}

export interface AiUsageRecord {
  id: string
  ts: number
  source: AiUsageSource
  model: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated?: boolean
  toolCalls?: number
  sessionId?: string
}

export interface AiUsageSummary {
  todayTokens: number
  last7DaysTokens: number
  totalTokens: number
  totalPromptTokens: number
  totalCompletionTokens: number
  totalCalls: number
  byModel: Array<{
    model: string
    totalTokens: number
    calls: number
  }>
  bySource: Record<AiUsageSource, { totalTokens: number; calls: number }>
  recentRecords: AiUsageRecord[]
}

export type AiToolPermissionTier = 'L0_READ' | 'L0_NAV' | 'L1_CONFIRM'

export interface AiUserQuestionPrompt {
  questionId: string
  question: string
  options: string[]
  allowCustom?: boolean
  createdAt: number
  status: 'pending' | 'answered' | 'canceled'
  answer?: string
}

export interface AiPendingApproval {
  approvalId: string
  toolName: string
  title: string
  summary: string
  details: string[]
  /** 是否为高危确认操作（如移入回收站、云盘删改/移动、移除订阅），前端展示红色风险确认卡 */
  danger?: boolean
  editableDir?: string
  queuedTaskIds?: string[]
  rolledBack?: boolean
  createdAt: number
  status: 'pending' | 'approved' | 'rejected' | 'expired'
}

export interface AiCopilotMessage extends AiChatMessage {
  usage?: AiTokenUsage
  approvals?: AiPendingApproval[]
  questions?: AiUserQuestionPrompt[]
  /** 整轮执行总耗时（秒），用于折叠汇总行「已执行 X 秒」 */
  elapsedSec?: number
}

export interface AiCopilotSession {
  id: string
  title: string
  messages: AiCopilotMessage[]
  compactedSummary?: string
  compactedUpToMessageId?: string
  compactedCount?: number
  totalTokens: number
  cachedTokens?: number
  activeContextTokens?: number
  createdAt: number
  updatedAt: number
}

export interface AiCopilotSessionMeta {
  id: string
  title: string
  messageCount: number
  totalTokens: number
  createdAt: number
  updatedAt: number
  previewText?: string
}

/** 渲染端向主进程同步的安全只读上下文快照（严格脱敏，绝不含任何密钥/Cookie/密码） */
export interface AiCopilotAppSnapshot {
  activeTab: ActiveTab
  loggedIn: boolean
  accountName?: string
  studentId?: string
  cloudConnected: boolean
  cloudSpaceUsedBytes?: number
  cloudSpaceCapacityBytes?: number
  cloudDestRoot?: string
  localDestRoot?: string
  downloadMode?: DownloadMode
  theme?: 'dark' | 'light' | 'system'
  concurrency?: number
  maxDownloadSpeedKBps?: number
  ddlReminderEnabled?: boolean
  ddlReminderHoursBefore?: number
  aiProviderPreset?: AiProviderPreset
  aiModel?: string
  pptSaveImages?: boolean
  autoDownloadUpdate?: boolean
  fileConflictStrategy?: FileConflictStrategy
  canvasCourses: Array<{
    id: number | string
    name: string
    term?: string
    teacher?: string
  }>
  auditedCourses: Array<{
    resourceId: number
    name: string
    teacher?: string
    term?: string
  }>
  cnmoocCourses: Array<{
    courseId: string
    name: string
    teacher?: string
    term?: string
  }>
  scheduleEvents: Array<{
    id: string
    title: string
    type: ScheduleEvent['type']
    startTime: string
    endTime: string
    location?: string
    courseName?: string
    teacher?: string
    submissionStatus?: ScheduleEvent['submissionStatus']
  }>
  recentDownloads: Array<{
    taskId: string
    fileName: string
    courseName?: string
    status: string
    filePath?: string
  }>
  manualTodos?: TodoItem[]
  journalEntries?: Array<{
    dateKey: string
    mood?: JournalMood
    tags: string[]
    excerpt: string
    updatedAt: number
  }>
  updatedAt: number
}

export interface AiCopilotQueuedDownloadPayload {
  platform: 'canvas' | 'audited' | 'cnmooc'
  courseId?: number | string
  courseName: string
  items: Array<{
    id: string
    title: string
    url: string
    kind: 'file' | 'video' | 'ppt'
    fileName?: string
    size?: number
  }>
}

export interface FeedbackModalPrefill {
  type?: FeedbackType
  description?: string
  steps?: string
  contact?: string
}

export interface CopilotPreferencesPatch {
  theme?: 'dark' | 'light' | 'system'
  localDestRoot?: string
  cloudDestRoot?: string
  downloadMode?: DownloadMode
  concurrency?: number
  maxDownloadSpeedKBps?: number
  ddlReminderEnabled?: boolean
  ddlReminderHoursBefore?: number
  aiModel?: string
  pptSaveImages?: boolean
  autoDownloadUpdate?: boolean
  fileConflictStrategy?: FileConflictStrategy
}

export type CopilotRefreshTarget = 'canvas' | 'audited' | 'cnmooc' | 'schedule' | 'cloudpan' | 'library'

export interface AiCopilotStreamEvent {
  requestId: string
  sessionId: string
  type:
    | 'status'
    | 'thinking'
    | 'tool'
    | 'approval_required'
    | 'approval_resolved'
    | 'question_required'
    | 'question_resolved'
    | 'navigate'
    | 'feedback_prefill'
    | 'preferences_updated'
    | 'refresh_triggered'
    | 'delta'
    | 'compacted'
    | 'usage'
    | 'done'
    | 'error'
  status?: string
  thinking?: string
  tool?: AiToolTrace
  approval?: AiPendingApproval
  question?: AiUserQuestionPrompt
  jumpTarget?: PendingJumpTarget
  feedbackPrefill?: FeedbackModalPrefill
  preferencesPatch?: CopilotPreferencesPatch
  refreshTarget?: CopilotRefreshTarget
  delta?: string
  usage?: AiTokenUsage
  message?: AiCopilotMessage
  session?: AiCopilotSession
  error?: string
}

export type AppLogLevel = 'info' | 'warn' | 'error'

export interface AppLogEntry {
  ts: number
  level: AppLogLevel
  scope: string
  message: string
}

export type FeedbackType = 'bug' | 'feature' | 'auth' | 'ai' | 'other'

export interface FeedbackSubmitPayload {
  type: FeedbackType
  description: string
  steps?: string
  contact?: string
  attachLogs: boolean
  screenshotName?: string
  screenshotDataUrl?: string
}

export interface FeedbackSubmitResult {
  ok: boolean
  mode?: 'direct' | 'unconfigured'
  ticketId?: string
  message?: string
  error?: string
  fallbackAvailable?: boolean
  reportMarkdown?: string
}

/** 全局搜索跨页跳转定位目标 */
export interface PendingJumpTarget {
  tab: ActiveTab
  courseId?: number | string
  categoryId?: string
  cloudPath?: string
  query?: string
  settingsNav?: string
  scheduleViewMode?: ScheduleViewMode
  scheduleOverviewTab?: 'courses' | 'activities' | 'assignments'
  selectedDate?: string
  ts: number
}

/** 课表/日程事件 */
export interface ScheduleEvent {
  id: string
  title: string
  titleEn?: string
  location?: string
  startTime: string // "YYYY-MM-DD HH:mm" 或 ISO
  endTime: string   // "YYYY-MM-DD HH:mm" 或 ISO
  type: 'course' | 'activity' | 'assignment_ddl' | 'exam'
  courseName?: string
  teacher?: string
  weekInfo?: string
  description?: string
  allDay?: boolean
  // Canvas 作业专属状态
  submissionStatus?: 'submitted' | 'unsubmitted' | 'graded' | 'missing'
  score?: number | null
  pointsPossible?: number | null
  htmlUrl?: string
  isLockAtDeadline?: boolean // 标记该截止时间是否由 lock_at（锁定/关闭时间）继承而来（如大学物理等未设置 due_at 的课程）
  // 日历类别（如 "课程", "会议", "私人"）
  calendarName?: string
  // 教务排课与大课扩展
  xf?: string
  badge?: string
  jxbmc?: string
  isLabOrLongSession?: boolean
  courseType?: string
  // 考试专属字段 (学在交大 / 教务考试)
  examType?: string
  leftDay?: number
  conflictCourseTitle?: string
}

/** 课表学期周次信息 */
export interface ScheduleWeek {
  week: string       // "第五周"
  weekEn?: string     // "Week 5"
  title: string      // "秋季学期"
  titleEn?: string   // "Autumn Term"
  startTime: string  // "2026-10-12 00:00"
  endTime: string    // "2026-10-18 23:59"
}

/** iCalendar (.ics) 导出参数 */
export interface IcsExportOptions {
  includeCourses: boolean
  includeActivities?: boolean
  includeDdl: boolean
  includeExams?: boolean // 是否导出考试安排
  includePersonalTodos?: boolean // 是否包含个人待办
  includeJournalSummary?: boolean // 是否附带每日日记摘要
  personalTodos?: TodoItem[]
  journals?: Record<string, DailyJournalEntry>
  alarmMinutesBefore: number // 默认 20
  alarmDdlHoursBefore: number // 默认 24
  alarmExamHoursBefore?: number // 默认 24 (考前 24 小时预备)
  alarmExamMinutesBefore?: number // 默认 120 (考前 2 小时出发)
  targetFilePath?: string
}

export type SchedulePartialSource =
  | 'calendar'
  | 'courses'
  | 'exams'
  | 'assignments'
  | 'activities'

export interface ScheduleFetchResult {
  ok: boolean
  events: ScheduleEvent[]
  weeks?: ScheduleWeek[]
  currentWeek?: string
  semesterTitle?: string
  partial?: boolean
  partialSources?: SchedulePartialSource[]
  error?: string
}

export type CampusActivityChannel = 'academic' | 'dekt' | 'xsjj'

export interface CampusActivityCategory {
  id: number
  name: string
  channel?: CampusActivityChannel
}

export interface CampusActivityItem {
  id: number | string
  title: string
  channel: CampusActivityChannel
  categoryName?: string
  sponsor?: string
  presenter?: string
  location?: string
  startTime?: string
  endTime?: string
  signupStartTime?: string
  signupEndTime?: string
  quota?: number | null
  signedUpCount?: number | null
  remainingQuota?: number | null
  admissionMode?: string
  canApply?: boolean
  statusText?: string
  htmlUrl: string
}

export interface CampusActivityDiscoveryResult {
  ok: boolean
  channel: CampusActivityChannel
  categories: CampusActivityCategory[]
  items: CampusActivityItem[]
  total?: number
  page: number
  partial?: boolean
  error?: string
}

export interface ScheduleFetchProgressPayload {
  requestId: string
  stage: 'fast' | 'courses' | 'assignments' | 'exams' | 'activities' | 'done'
  events?: ScheduleEvent[]
  weeks?: ScheduleWeek[]
  currentWeek?: string
  semesterTitle?: string
  partial?: boolean
  partialSources?: SchedulePartialSource[]
}

/** 持久化在本地的当前学期轻量课表快照（支持进入日程页秒开，后台无感增量刷新） */
export interface ScheduleSnapshot {
  events: ScheduleEvent[]
  weeks: ScheduleWeek[]
  currentWeek?: string
  semesterTitle?: string
  savedAt: number
}

/** 交大教学信息服务网 (i.sjtu.edu.cn) 返回的官方排课条目 */
export interface JiaowuCourseItem {
  kcmc: string      // 课程名称 (如 "高等数学")
  jc: string        // 节次 (如 "1-2节", "11-14节")
  xqj: string       // 星期 (1-7)
  xqjmc: string     // 星期名称 (如 "星期一")
  zcd: string       // 上课周次 (如 "1-16周", "1-15周(单)", "第12周")
  cdmc: string      // 教室地点 (如 "东中院1-101")
  xm: string        // 任课教师 (如 "张老师,李老师")
  xf?: string       // 学分 (如 "4", "3.0")
  jxbmc?: string    // 教学班名称 (如 "(2026-2027-1)-MATH1001-01")
  kcbj?: string     // 课程标记 (如 "主修")
  kclbmc?: string   // 课程类别 (如 "通识类教育课程")
  kch?: string      // 课程代码 (如 "MATH1001")
}

/** 教务系统课表查询结果 */
export interface JiaowuScheduleResult {
  ok: boolean
  xnm: string       // 学年起始年份 (如 "2026", "2025")
  xqm: string       // 学期代码 ("3"=第1学期秋季, "12"=第2学期春季, "16"=第3学期夏季小学期)
  termTitle: string // 友好显示名称 (如 "2026-2027学年 第1学期 (秋季)")
  courses: JiaowuCourseItem[]
  studentName?: string
  studentId?: string
  studentGrade?: string // 年级代码/入学年份 (如 "2025")
  error?: string
}

export interface IcsExportResult {
  ok: boolean
  path?: string
  count?: number
  skippedCount?: number
  error?: string
  cancelled?: boolean
}

/** 校内私有中转服务存储目标模式 */
export type PrivateWorkerStorageMode = 'cloudpan' | 'server_local'

/** 校内私有中转服务 SSH 隧道自动转发配置 */
export interface PrivateWorkerTunnelConfig {
  /** 是否启用 SSH 隧道自动转发 */
  enabled: boolean
  /** SSH 主机别名或地址，如 lab-gpu、sjtu-server 或 10.x.x.x */
  host: string
  /** 远端中转服务监听端口，默认 6880 */
  remotePort: number
  /** 本地绑定转发端口，默认 6880 */
  localPort: number
}

/** 校内私有中转服务配置 */
export interface PrivateWorkerConfig {
  /** 是否启用私有中转代传 */
  enabled: boolean
  /** 服务节点地址，如 http://127.0.0.1:6880 */
  endpointUrl: string
  /** 访问授权密钥 (Token)，选填 */
  authToken?: string
  /** 存储目标模式：转存至交大云盘 (JBox) 或保存在中转服务器本地磁盘 */
  storageMode?: PrivateWorkerStorageMode
  /** 当模式为保存在中转服务器本地磁盘时的目标根目录，默认 ~/downloads */
  serverDownloadDir?: string
  /** 可选的 SSH 隧道自动托管配置 */
  tunnel?: PrivateWorkerTunnelConfig
}

/** 校内私有中转服务任务派发载荷 */
export interface PrivateWorkerTaskPayload {
  taskId: string
  url: string
  fileName: string
  destPath: string
  cloudUserToken?: string
  conflictStrategy?: 'skip' | 'overwrite'
  fileSize?: number
  storageMode?: PrivateWorkerStorageMode
  serverDownloadDir?: string
  courseName?: string
  categoryName?: string
  /** 可选的多切片（如 PPT 幻灯片图片列表），支持由中转机直接批量拉取并自动编译为完整 PDF */
  slices?: Array<{ url: string; createSec?: number; fileName?: string }>
  /** 是否保留原始切片图片文件 */
  saveImages?: boolean
}

/** 校内私有中转服务任务派发响应 */
export interface PrivateWorkerTaskResponse {
  ok: boolean
  taskId?: string
  storageMode?: PrivateWorkerStorageMode
  targetPath?: string
  message?: string
  error?: string
  status?: string
  receivedBytes?: number
}

/** 校内私有中转服务任务查询记录 */
export interface PrivateWorkerTaskRecord {
  taskId: string
  fileName?: string
  storageMode?: PrivateWorkerStorageMode
  status: 'queued' | 'downloading' | 'uploading' | 'completed' | 'failed' | 'error' | 'skipped' | 'cancelled'
  receivedBytes?: number
  totalBytes?: number
  speed?: number
  targetPath?: string
  error?: string
}

/** 校内私有中转服务任务查询响应 */
export interface PrivateWorkerTaskQueryResponse {
  ok: boolean
  task?: PrivateWorkerTaskRecord
  error?: string
}

/** 校内私有中转服务批量任务查询响应 */
export interface PrivateWorkerBatchQueryResponse {
  ok: boolean
  tasks?: Record<string, PrivateWorkerTaskRecord>
  error?: string
}

/** 通过 SSH 一键部署远端节点结果 */
export interface SshDeployWorkerResult {
  success: boolean
  endpointUrl?: string
  authToken?: string
  remoteNodeVersion?: string
  latencyMs?: number
  pid?: number
  fallbackDockerCommand?: string
  error?: string
}

/** SSH 隧道实时运行状态 */
export interface SshTunnelStatus {
  running: boolean
  pid?: number
  host?: string
  localPort?: number
  remotePort?: number
  error?: string
}

/** 私有中转服务连接测试结果 */
export interface PrivateWorkerTestResult {
  success: boolean
  latencyMs?: number
  version?: string
  serverName?: string
  error?: string
}


