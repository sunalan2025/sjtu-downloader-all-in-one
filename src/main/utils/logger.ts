import { app } from 'electron'
import { appendFile, appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { AppLogEntry, AppLogLevel } from '../../shared/types'

const MAX_MEMORY_ENTRIES = 600
const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024 // 2MB 自动轮转
const FLUSH_INTERVAL_MS = 100

const memoryEntries: AppLogEntry[] = []
const pendingDiskLines: string[] = []
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushingDisk = false
let cachedLogFileSize: number | null = null
let loggerInstalled = false
let logFilePathCache: string | null = null
let rawConsoleLog: typeof console.log = console.log.bind(console)
let rawConsoleWarn: typeof console.warn = console.warn.bind(console)
let rawConsoleError: typeof console.error = console.error.bind(console)

/**
 * 严格日志脱敏：在落盘与导出诊断报告前彻底擦除任何令牌、密钥、Cookie、密码与本机用户名路径。
 */
export function redactSensitiveText(input: string): string {
  if (!input) return ''
  return input
    // Authorization Bearer / x-api-key
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/((?:x-api-key|api[_-]?key|authorization)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi, '$1[REDACTED]')
    // Qoder PAT (pt-...) / OpenAI-like sk-...
    .replace(/\bpt-[A-Za-z0-9_-]{8,}\b/g, 'pt-[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, 'sk-[REDACTED]')
    // JWT 三段令牌
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_JWT]')
    // HTTP Cookie / Set-Cookie 整段请求头脱敏
    .replace(/((?:set-)?cookie\s*:\s*)[^\r\n"']+/gi, '$1[REDACTED]')
    // URL 或 JSON 中的 token / password / cookie 参数
    .replace(/((?:user_token|access_token|refresh_token|id_token|token|password|passwd|pwd|secret|cookie)\s*[:=]\s*["']?)[^&\s"',;}{]{4,}/gi, '$1[REDACTED]')
    // Windows / macOS / Linux 本机用户名路径脱敏
    .replace(/([A-Za-z]:\\Users\\)[^\\/\s"']+/g, '$1[USER]')
    .replace(/(\/Users\/|\/home\/)[^/\s"']+/g, '$1[USER]')
}

function formatClockTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  const ms = String(d.getMilliseconds()).padStart(3, '0')
  return `${hh}:${mm}:${ss}.${ms}`
}

function stringifyArgs(args: unknown[]): string {
  return args
    .map(arg => {
      if (typeof arg === 'string') return arg
      if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`
      try {
        return JSON.stringify(arg)
      } catch {
        return String(arg)
      }
    })
    .join(' ')
    .replace(/\r?\n/g, ' | ')
    .slice(0, 2000)
}

function detectScope(message: string): string {
  const m = message.match(/^\[([a-zA-Z0-9:_-]{2,28})\]/)
  return m ? m[1] : 'app'
}

export function getAppLogsDirectory(): string {
  try {
    return join(app.getPath('userData'), 'logs')
  } catch {
    return join(process.cwd(), 'logs')
  }
}

function resolveLogFilePath(): string {
  if (!logFilePathCache) {
    const dir = getAppLogsDirectory()
    mkdirSync(dir, { recursive: true })
    logFilePathCache = join(dir, 'app.log')
  }
  return logFilePathCache
}

function rotateIfNeeded(filePath: string, incomingBytes = 0): void {
  try {
    if (cachedLogFileSize === null) {
      cachedLogFileSize = existsSync(filePath) ? statSync(filePath).size : 0
    }
    if (cachedLogFileSize + incomingBytes < MAX_LOG_FILE_BYTES) return
    const backup = `${filePath}.1`
    if (existsSync(backup)) {
      try {
        unlinkSync(backup)
      } catch {
        /* ignore */
      }
    }
    if (existsSync(filePath)) {
      renameSync(filePath, backup)
    }
    cachedLogFileSize = 0
  } catch {
    /* ignore */
  }
}

function scheduleDiskFlush(): void {
  if (flushTimer || flushingDisk) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    if (pendingDiskLines.length === 0 || flushingDisk) return
    const batch = pendingDiskLines.splice(0, pendingDiskLines.length).join('')
    const byteLen = Buffer.byteLength(batch, 'utf8')
    flushingDisk = true
    try {
      const filePath = resolveLogFilePath()
      rotateIfNeeded(filePath, byteLen)
      cachedLogFileSize = (cachedLogFileSize ?? 0) + byteLen
      appendFile(filePath, batch, 'utf8', () => {
        flushingDisk = false
        if (pendingDiskLines.length > 0) scheduleDiskFlush()
      })
    } catch {
      flushingDisk = false
      /* 单元测试或只读环境静默忽略磁盘写入失败 */
    }
  }, FLUSH_INTERVAL_MS)
  flushTimer.unref?.()
}

/** 崩溃或应用退出前同步落盘所有缓冲日志，避免丢失最后关键记录 */
export function flushLogsSync(): void {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (pendingDiskLines.length === 0) return
  const batch = pendingDiskLines.splice(0, pendingDiskLines.length).join('')
  const byteLen = Buffer.byteLength(batch, 'utf8')
  try {
    const filePath = resolveLogFilePath()
    rotateIfNeeded(filePath, byteLen)
    appendFileSync(filePath, batch, 'utf8')
    cachedLogFileSize = (cachedLogFileSize ?? 0) + byteLen
  } catch {
    /* 单元测试或只读环境静默忽略磁盘写入失败 */
  }
}

export function appendLogEntry(
  level: AppLogLevel,
  scope: string,
  rawMessage: string,
  opts: { writeToDisk?: boolean } = {}
): AppLogEntry {
  const ts = Date.now()
  const safeMessage = redactSensitiveText(rawMessage).slice(0, 2000)
  const entry: AppLogEntry = {
    ts,
    level,
    scope: scope || 'app',
    message: safeMessage
  }
  memoryEntries.push(entry)
  if (memoryEntries.length > MAX_MEMORY_ENTRIES) {
    memoryEntries.splice(0, memoryEntries.length - MAX_MEMORY_ENTRIES)
  }

  if (opts.writeToDisk !== false) {
    const line = `[${new Date(ts).toISOString()}] [${level.toUpperCase()}] [${entry.scope}] ${entry.message}\n`
    pendingDiskLines.push(line)
    if (level === 'error' && pendingDiskLines.length >= 20) {
      flushLogsSync()
    } else {
      scheduleDiskFlush()
    }
  }
  return entry
}

/** 结构化业务操作日志（在 npm run dev 终端实时打印并写入脱敏诊断缓冲） */
export function logAppOperation(
  scope: string,
  action: string,
  detail?: Record<string, unknown>,
  level: AppLogLevel = 'info'
): void {
  const detailText =
    detail && Object.keys(detail).length > 0
      ? ` ${Object.entries(detail)
          .filter(([, v]) => v !== undefined && v !== '')
          .map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
          .join(' ')}`
      : ''
  const msg = `[${scope}] ${action}${detailText}`
  if (level === 'error') console.error(msg)
  else if (level === 'warn') console.warn(msg)
  else console.log(msg)
}

/**
 * 安装全局主进程日志拦截器：
 * 1. 给 npm run dev 控制台输出加上清晰时间戳；
 * 2. 将所有 console.log/warn/error 与未捕获异常统一脱敏写入环形内存与本地滚动日志。
 */
export function installGlobalLogger(opts?: { registerProcessHandlers?: boolean }): void {
  if (loggerInstalled) return
  loggerInstalled = true

  rawConsoleLog = console.log.bind(console)
  rawConsoleWarn = console.warn.bind(console)
  rawConsoleError = console.error.bind(console)

  const wrap = (level: AppLogLevel, original: (...args: unknown[]) => void) => {
    return (...args: unknown[]): void => {
      const text = stringifyArgs(args)
      const scope = detectScope(text)
      const entry = appendLogEntry(level, scope, text)
      const prefix = `[${formatClockTime(entry.ts)}] [${level.toUpperCase()}]`
      original(prefix, ...args)
    }
  }

  console.log = wrap('info', rawConsoleLog)
  console.warn = wrap('warn', rawConsoleWarn)
  console.error = wrap('error', rawConsoleError)

  if (opts?.registerProcessHandlers !== false) {
    process.on('uncaughtException', err => {
      appendLogEntry('error', 'uncaught', err?.stack || String(err))
      flushLogsSync()
      rawConsoleError(`[${formatClockTime(Date.now())}] [ERROR] [uncaught]`, err)
    })

    process.on('unhandledRejection', reason => {
      const msg = reason instanceof Error ? reason.stack || reason.message : String(reason)
      appendLogEntry('error', 'rejection', msg)
      flushLogsSync()
      rawConsoleError(`[${formatClockTime(Date.now())}] [ERROR] [rejection]`, reason)
    })
  }
}

export function getRecentSanitizedLogs(limit = 200): AppLogEntry[] {
  const safeLimit = Math.min(MAX_MEMORY_ENTRIES, Math.max(1, limit))
  return memoryEntries.slice(-safeLimit)
}

export function formatSanitizedLogsText(limit = 200): string {
  const entries = getRecentSanitizedLogs(limit)
  if (entries.length === 0) return '（当前会话暂无运行日志记录）'
  return entries
    .map(e => `[${formatClockTime(e.ts)}] [${e.level.toUpperCase()}] [${e.scope}] ${e.message}`)
    .join('\n')
}

export function clearMemoryLogsForTest(): void {
  memoryEntries.length = 0
}
