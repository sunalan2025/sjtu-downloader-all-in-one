import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import type {
  QoderQuotaBucket,
  QoderQuotaPool,
  QoderQuotaSnapshot,
  QoderServiceStatus
} from '../../shared/types'
import { pickPreferredLiveModel } from '../../shared/utils'
import { getAccountName, getStudentId } from '../auth'
import { sessionRequest } from '../canvas/safe-fetch'
import { getQoderPat, saveQoderPat } from '../credentials'
import { sjtuSession } from '../session'
import {
  getLocalProtocolProxyPort,
  setLocalProxyMcpEnabled,
  startLocalProtocolProxy,
  stopLocalProtocolProxy,
  updateLocalProtocolProxyUpstream
} from './local-proxy'

export const DEFAULT_QODER_PORT = 10081
export const MAX_QODER_PORT = 10099
const INTERNAL_QODER_PORT_START = 10181
const INTERNAL_QODER_PORT_END = 10299
export const PAT_CREATION_COOLDOWN_MS = 10 * 60 * 1000
const MANAGED_KEY_ID = 'sjtu-downloader-internal'

interface QoderApiKeyEntry {
  id: string
  key: string
  note?: string
  created_at?: number
}

interface QoderDataFile {
  host?: string
  port?: number
  pat?: string
  password?: string
  api_keys?: QoderApiKeyEntry[]
  log_retention_days?: number
  log_max_entries?: number
  chat_timeout_seconds?: number
  idle_timeout_seconds?: number
  [key: string]: unknown
}

interface QoderPrefsFile {
  enabled: boolean
  mcpEnabled?: boolean
  lastPatCreatedAtByAccount?: Record<string, number>
  quotaWarmupPatFingerprints?: string[]
  explicitlyLoggedOutByAccount?: Record<string, boolean>
}

let managedChild: ChildProcess | null = null
let managedPort: number | null = null
let managedInternalPort: number | null = null
let managedApiKey = ''
let managedAdminPassword = ''
let managedLastError: string | null = null
let lifecycleEpoch = 0
let startPromiseEpoch = 0
let startPromise: Promise<{ ok: boolean; baseUrl?: string; apiKey?: string; error?: string }> | null = null
let quotaWarmupPromise: Promise<{ ok: boolean; error?: string }> | null = null
let quotaFetchPromise: Promise<QoderQuotaSnapshot> | null = null
let invalidPatFingerprint: string | null = null
const failedWarmupUntilByFp = new Map<string, number>()
let authoringFlagGetter: () => boolean = () => false
const adminCookieByBase = new Map<string, string>()

export function setQoderAuthorizingGetter(getter: () => boolean): void {
  authoringFlagGetter = getter
}

/** 获取当前已登录 jAccount 的稳定账号标识（优先学号，其次用户名；未登录返回空字符串） */
export function resolveActiveSjtuAccountKey(): string {
  const sid = (getStudentId() || '').trim()
  if (sid) return sid.toLowerCase()
  const name = (getAccountName() || '').trim()
  if (name) return name.toLowerCase()
  return ''
}

/** 读取当前已登录 jAccount 对应的 Qoder 令牌（未登录时返回空，杜绝多账号串用） */
export async function getActiveQoderPat(): Promise<string> {
  const key = resolveActiveSjtuAccountKey()
  if (!key) return ''
  return getQoderPat(key)
}

/** 计算指定账号距离允许再次创建 Qoder 令牌还需等待的毫秒数（10 分钟冷却保护） */
export function getPatCreationCooldownRemainingMs(
  lastCreatedAt: number | undefined,
  nowMs = Date.now(),
  cooldownMs = PAT_CREATION_COOLDOWN_MS
): number {
  if (typeof lastCreatedAt !== 'number' || !Number.isFinite(lastCreatedAt) || lastCreatedAt <= 0) {
    return 0
  }
  const elapsed = nowMs - lastCreatedAt
  if (elapsed < 0 || elapsed >= cooldownMs) return 0
  return cooldownMs - elapsed
}

/** 校验 Qoder 个人访问令牌格式 */
export function isValidQoderPat(pat: string): boolean {
  const trimmed = pat.trim()
  return /^pt-[A-Za-z0-9_-]{12,}$/.test(trimmed)
}

/** 从 /v1/models 或 /admin/api/models 实时响应中提取去重后的模型清单（零硬编码） */
export function parseLiveQoderModels(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return []
  const obj = payload as { data?: unknown; models?: unknown }
  const rawList = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(obj.models)
      ? obj.models
      : []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    let id = ''
    if (typeof item === 'string') {
      id = item.trim()
    } else if (item && typeof item === 'object') {
      const rec = item as { id?: unknown; name?: unknown; model?: unknown }
      if (typeof rec.id === 'string') id = rec.id.trim()
      else if (typeof rec.model === 'string') id = rec.model.trim()
      else if (typeof rec.name === 'string') id = rec.name.trim()
    }
    if (id && !seen.has(id.toLowerCase())) {
      seen.add(id.toLowerCase())
      result.push(id)
    }
  }
  return result
}

export { pickPreferredLiveModel }

function formatResetTimestamp(
  resetMs: unknown,
  nowMs = Date.now()
): { iso: string | null; mmdd: string | null; label: string | null; days: number | null } {
  const num = typeof resetMs === 'number' ? resetMs : Number(resetMs)
  if (!Number.isFinite(num) || num <= 0) {
    return { iso: null, mmdd: null, label: null, days: null }
  }
  const d = new Date(num)
  if (Number.isNaN(d.getTime())) {
    return { iso: null, mmdd: null, label: null, days: null }
  }
  const cst = new Date(num + 8 * 3600 * 1000)
  const month = cst.getUTCMonth() + 1
  const day = cst.getUTCDate()
  const mm = String(month).padStart(2, '0')
  const dd = String(day).padStart(2, '0')
  const diffMs = num - nowMs
  const days = diffMs > 0 ? Math.ceil(diffMs / (24 * 3600 * 1000)) : 0
  return {
    iso: d.toISOString(),
    mmdd: `${mm}-${dd}`,
    label: `${month}月${day}日`,
    days
  }
}

function roundQuota(n: number): number {
  return Math.round(n * 100) / 100
}

/** 解析 qoder2api /admin/api/stats 响应为前端统一的多额度池结构 */
export function parseQoderQuotaResponse(payload: unknown, nowMs = Date.now()): QoderQuotaSnapshot {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: '配额响应格式无效' }
  }
  const data = payload as Record<string, unknown>
  const reset = formatResetTimestamp(data.next_reset_ms, nowMs)
  const rawAccount = data.account

  // 刚启动尚未产生对话时，qoder2api 的 stats.account 可能为空；此时切忌伪造 "0 / 0 · 0%"
  if (!rawAccount || typeof rawAccount !== 'object') {
    return {
      ok: true,
      pendingSync: true,
      pools: [],
      nextResetAt: reset.iso,
      nextResetMmdd: reset.mmdd,
      nextResetLabel: reset.label,
      nextResetDays: reset.days
    }
  }

  const account = rawAccount as Record<string, unknown>
  const rawUserQuota = (account.user_quota && typeof account.user_quota === 'object' ? account.user_quota : null) as Record<string, unknown> | null
  const rawAddOnQuota = (account.add_on_quota && typeof account.add_on_quota === 'object' ? account.add_on_quota : null) as Record<string, unknown> | null
  const rawOrgPkg = (account.org_resource_package && typeof account.org_resource_package === 'object' ? account.org_resource_package : null) as Record<string, unknown> | null

  const pools: QoderQuotaPool[] = []

  let userQuota: QoderQuotaBucket | undefined
  if (rawUserQuota) {
    const uTotal = Number(rawUserQuota.total) || 0
    const uUsed = Number(rawUserQuota.used) || 0
    const uRemaining =
      rawUserQuota.remaining !== undefined && rawUserQuota.remaining !== null
        ? Math.max(Number(rawUserQuota.remaining) || 0, 0)
        : Math.max(uTotal - uUsed, 0)
    const unit = typeof rawUserQuota.unit === 'string' && rawUserQuota.unit ? rawUserQuota.unit : 'credits'
    userQuota = {
      total: roundQuota(uTotal),
      used: roundQuota(uUsed),
      remaining: roundQuota(uRemaining),
      unit
    }
    if (uTotal > 0 || uRemaining > 0) {
      pools.push({
        id: 'user',
        label: '个人月度额度',
        total: userQuota.total,
        used: userQuota.used,
        remaining: userQuota.remaining,
        available: true,
        unit
      })
    }
  }

  let orgResourcePackage: QoderQuotaBucket | undefined
  if (rawOrgPkg) {
    const oCapRaw = Number(rawOrgPkg.cap)
    const uncapped = oCapRaw < 0
    const oTotal = Number.isFinite(oCapRaw) && oCapRaw > 0 ? oCapRaw : 0
    const oUsed = Number(rawOrgPkg.used) || 0
    const oRemaining =
      rawOrgPkg.remaining !== undefined && rawOrgPkg.remaining !== null
        ? Math.max(Number(rawOrgPkg.remaining) || 0, 0)
        : Math.max(oTotal - oUsed, 0)
    const orgAvailable = Boolean(rawOrgPkg.available) || oRemaining > 0
    const unit = typeof rawOrgPkg.unit === 'string' && rawOrgPkg.unit ? rawOrgPkg.unit : 'credits'
    orgResourcePackage = {
      total: roundQuota(oTotal > 0 ? oTotal : oRemaining + oUsed),
      used: roundQuota(oUsed),
      remaining: roundQuota(oRemaining),
      available: orgAvailable,
      unit
    }
    if (orgAvailable || oTotal > 0 || oRemaining > 0) {
      pools.push({
        id: 'org',
        label: '学校组织资源包',
        total: orgResourcePackage.total,
        used: orgResourcePackage.used,
        remaining: orgResourcePackage.remaining,
        uncapped,
        available: orgAvailable,
        unit
      })
    }
  }

  let addOnQuota: QoderQuotaBucket | undefined
  if (rawAddOnQuota) {
    const aTotal = Number(rawAddOnQuota.total) || 0
    const aUsed = Number(rawAddOnQuota.used) || 0
    const aRemaining =
      rawAddOnQuota.remaining !== undefined && rawAddOnQuota.remaining !== null
        ? Math.max(Number(rawAddOnQuota.remaining) || 0, 0)
        : Math.max(aTotal - aUsed, 0)
    const unit = typeof rawAddOnQuota.unit === 'string' && rawAddOnQuota.unit ? rawAddOnQuota.unit : 'credits'
    addOnQuota = {
      total: roundQuota(aTotal),
      used: roundQuota(aUsed),
      remaining: roundQuota(aRemaining),
      unit
    }
    if (aTotal > 0 || aRemaining > 0) {
      pools.push({
        id: 'addon',
        label: '加购 / 赠送额度',
        total: addOnQuota.total,
        used: addOnQuota.used,
        remaining: addOnQuota.remaining,
        available: true,
        unit
      })
    }
  }

  const combinedTotal = pools.reduce((sum, p) => sum + (p.available ? p.total : 0), 0)
  const combinedUsed = pools.reduce((sum, p) => sum + (p.available ? p.used : 0), 0)
  const combinedRemaining = pools.reduce((sum, p) => sum + (p.available ? p.remaining : 0), 0)

  const combinedQuota: QoderQuotaBucket = {
    total: roundQuota(combinedTotal),
    used: roundQuota(combinedUsed),
    remaining: roundQuota(combinedRemaining),
    unit: 'credits'
  }

  const plan =
    (typeof account.tag === 'string' && account.tag.trim()) ||
    (typeof account.plan === 'string' && account.plan.trim()) ||
    undefined
  const orgName = typeof account.org_name === 'string' && account.org_name.trim() ? account.org_name.trim() : null

  if (pools.length === 0 && !plan && !orgName) {
    return {
      ok: true,
      pendingSync: true,
      pools: [],
      nextResetAt: reset.iso,
      nextResetMmdd: reset.mmdd,
      nextResetLabel: reset.label,
      nextResetDays: reset.days
    }
  }

  return {
    ok: true,
    pendingSync: false,
    plan: plan || 'Qoder',
    orgName,
    quotaExceeded: Boolean(account.is_quota_exceeded),
    userQuota,
    addOnQuota,
    orgResourcePackage,
    combinedQuota,
    pools,
    nextResetAt: reset.iso,
    nextResetMmdd: reset.mmdd,
    nextResetLabel: reset.label,
    nextResetDays: reset.days
  }
}

/** 解析当前平台的内置 qoder2api 二进制路径 */
export function resolveQoderBinaryPath(): string | null {
  const fileName = process.platform === 'win32' ? 'qoder2api.exe' : 'qoder2api'
  const candidates: string[] = []
  try {
    if (app?.isPackaged && process.resourcesPath) {
      candidates.push(join(process.resourcesPath, 'qoder', fileName))
    }
    if (app && typeof app.getAppPath === 'function') {
      candidates.push(join(app.getAppPath(), 'resources', 'qoder', process.platform, fileName))
    }
  } catch {
    /* ignore in unit tests */
  }
  candidates.push(join(process.cwd(), 'resources', 'qoder', process.platform, fileName))

  for (const p of candidates) {
    if (existsSync(p)) {
      if (process.platform !== 'win32') {
        try {
          chmodSync(p, 0o755)
        } catch {
          /* ignore read-only mount */
        }
      }
      return p
    }
  }
  return null
}

function getQoderDir(): string {
  const base = app && typeof app.getPath === 'function' ? app.getPath('userData') : process.cwd()
  return join(base, 'qoder')
}

function getQoderDataPath(): string {
  return join(getQoderDir(), 'data.json')
}

function getQoderPrefsPath(): string {
  return join(getQoderDir(), 'prefs.json')
}

function readQoderPrefs(): QoderPrefsFile {
  try {
    const p = getQoderPrefsPath()
    if (!existsSync(p)) return { enabled: true }
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<QoderPrefsFile>
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      mcpEnabled: parsed.mcpEnabled === true,
      lastPatCreatedAtByAccount:
        parsed.lastPatCreatedAtByAccount && typeof parsed.lastPatCreatedAtByAccount === 'object'
          ? parsed.lastPatCreatedAtByAccount
          : {},
      quotaWarmupPatFingerprints: Array.isArray(parsed.quotaWarmupPatFingerprints)
        ? parsed.quotaWarmupPatFingerprints.filter((v): v is string => typeof v === 'string')
        : [],
      explicitlyLoggedOutByAccount:
        parsed.explicitlyLoggedOutByAccount && typeof parsed.explicitlyLoggedOutByAccount === 'object'
          ? parsed.explicitlyLoggedOutByAccount
          : {}
    }
  } catch {
    return { enabled: true }
  }
}

function writeQoderPrefs(next: QoderPrefsFile): void {
  try {
    const p = getQoderPrefsPath()
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
  } catch {
    /* ignore */
  }
}

/** 读取用户是否启用交大 Qoder 自动托管服务（默认开启） */
export function isQoderServiceEnabled(): boolean {
  return readQoderPrefs().enabled
}

/** 读取用户是否主动开放本机只读 MCP 工具接口（默认关闭） */
export function isQoderMcpEnabled(): boolean {
  return readQoderPrefs().mcpEnabled === true
}

/** 开启或关闭本机只读 MCP 接口（仅开放 L0 只读工具） */
export async function setQoderMcpEnabled(enabled: boolean): Promise<QoderServiceStatus> {
  const prefs = readQoderPrefs()
  prefs.mcpEnabled = Boolean(enabled)
  writeQoderPrefs(prefs)
  setLocalProxyMcpEnabled(Boolean(enabled))
  return getQoderServiceStatus()
}

/** 查询当前交大账号是否曾主动点击「退出授权」（主动退出后启动不再擅自后台静默重签） */
export function isQoderAccountExplicitlyLoggedOut(accountKey = resolveActiveSjtuAccountKey()): boolean {
  const key = (accountKey || '_default').trim().toLowerCase() || '_default'
  return Boolean(readQoderPrefs().explicitlyLoggedOutByAccount?.[key])
}

export function setQoderAccountExplicitlyLoggedOut(accountKey: string, loggedOut: boolean): void {
  const key = (accountKey || '_default').trim().toLowerCase() || '_default'
  const prefs = readQoderPrefs()
  const map = { ...(prefs.explicitlyLoggedOutByAccount || {}) }
  if (loggedOut) map[key] = true
  else delete map[key]
  prefs.explicitlyLoggedOutByAccount = map
  writeQoderPrefs(prefs)
}

function writeQoderServiceEnabled(enabled: boolean): void {
  const prefs = readQoderPrefs()
  prefs.enabled = enabled
  writeQoderPrefs(prefs)
}

/** 查询当前账号创建令牌冷却剩余时间（毫秒） */
export function checkQoderPatCreationCooldown(accountKey?: string): number {
  const key = (accountKey || resolveActiveSjtuAccountKey() || '_default').trim().toLowerCase()
  const prefs = readQoderPrefs()
  const lastTs = prefs.lastPatCreatedAtByAccount?.[key]
  return getPatCreationCooldownRemainingMs(lastTs)
}

/** 记录当前账号刚刚成功创建过一次令牌 */
export function recordQoderPatCreated(accountKey?: string, nowMs = Date.now()): void {
  const key = (accountKey || resolveActiveSjtuAccountKey() || '_default').trim().toLowerCase()
  const prefs = readQoderPrefs()
  prefs.lastPatCreatedAtByAccount = {
    ...(prefs.lastPatCreatedAtByAccount || {}),
    [key]: nowMs
  }
  writeQoderPrefs(prefs)
}

function readExistingManagedApiKey(): string {
  if (managedApiKey) return managedApiKey
  const dataPath = getQoderDataPath()
  if (!existsSync(dataPath)) return ''
  try {
    const parsed = JSON.parse(readFileSync(dataPath, 'utf8')) as QoderDataFile
    const entry = Array.isArray(parsed?.api_keys)
      ? parsed.api_keys.find(k => k && k.id === MANAGED_KEY_ID && typeof k.key === 'string' && k.key.trim())
      : null
    if (entry?.key) {
      managedApiKey = entry.key.trim()
      return managedApiKey
    }
  } catch {
    /* ignore */
  }
  return ''
}

function ensureManagedDataFile(
  pat: string,
  port: number,
  forceRotateKey = false
): {
  dataPath: string
  apiKey: string
  adminPassword: string
} {
  const dataPath = getQoderDataPath()
  mkdirSync(dirname(dataPath), { recursive: true })

  let data: QoderDataFile = {}
  if (existsSync(dataPath)) {
    try {
      const parsed = JSON.parse(readFileSync(dataPath, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object') {
        data = parsed as QoderDataFile
      }
    } catch {
      data = {}
    }
  }

  let password =
    typeof data.password === 'string' && data.password.trim() && data.password !== 'admin'
      ? data.password.trim()
      : randomBytes(16).toString('hex')
  if (managedAdminPassword) {
    password = managedAdminPassword
  }

  const keys = Array.isArray(data.api_keys)
    ? data.api_keys.filter(k => k && typeof k.key === 'string' && k.key.trim())
    : []
  let internalEntry = keys.find(k => k.id === MANAGED_KEY_ID)
  if (!internalEntry) {
    internalEntry = {
      id: MANAGED_KEY_ID,
      key: `sk-sjtu-qoder-${randomBytes(18).toString('hex')}`,
      note: 'SJTU Course Downloader local API key',
      created_at: Math.floor(Date.now() / 1000)
    }
    keys.unshift(internalEntry)
  } else if (forceRotateKey) {
    internalEntry.key = `sk-sjtu-qoder-${randomBytes(18).toString('hex')}`
    internalEntry.created_at = Math.floor(Date.now() / 1000)
  }

  data.host = '127.0.0.1'
  data.port = port
  data.pat = pat
  data.password = password
  data.api_keys = keys
  if (typeof data.log_retention_days !== 'number') data.log_retention_days = 7
  if (typeof data.log_max_entries !== 'number') data.log_max_entries = 200
  if (typeof data.chat_timeout_seconds !== 'number') data.chat_timeout_seconds = 120
  if (typeof data.idle_timeout_seconds !== 'number') data.idle_timeout_seconds = 300

  writeFileSync(dataPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  managedApiKey = internalEntry.key
  managedAdminPassword = password
  return { dataPath, apiKey: internalEntry.key, adminPassword: password }
}

function blankRuntimeDataFilePat(): void {
  const dataPath = getQoderDataPath()
  if (!existsSync(dataPath)) return
  try {
    const parsed = JSON.parse(readFileSync(dataPath, 'utf8')) as QoderDataFile
    if (parsed && typeof parsed === 'object') {
      parsed.pat = ''
      writeFileSync(dataPath, JSON.stringify(parsed, null, 2), { encoding: 'utf8', mode: 0o600 })
    }
  } catch {
    /* ignore */
  }
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer()
    server.unref()
    server.once('error', () => resolve(false))
    server.once('listening', () => {
      server.close(() => resolve(true))
    })
    server.listen(port, '127.0.0.1')
  })
}

async function findAvailablePort(startPort = DEFAULT_QODER_PORT, endPort = MAX_QODER_PORT): Promise<number | null> {
  for (let p = startPort; p <= endPort; p++) {
    if (await isPortAvailable(p)) return p
  }
  return null
}

async function probeQoderHttp(baseUrl: string, timeoutMs = 1500): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(`${baseUrl}/admin/api/auth`, {
      method: 'GET',
      signal: controller.signal
    })
    return resp.status === 200 || resp.status === 401
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function extractCookieHeader(resp: Response): string {
  const headersObj = resp.headers as Headers & { getSetCookie?: () => string[] }
  const rawList =
    typeof headersObj.getSetCookie === 'function'
      ? headersObj.getSetCookie()
      : resp.headers.get('set-cookie')
        ? [resp.headers.get('set-cookie') as string]
        : []
  return rawList
    .map(entry => entry.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ')
}

async function loginQoderAdmin(baseUrl: string, password: string): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const resp = await fetch(`${baseUrl}/admin/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
      signal: controller.signal
    })
    if (!resp.ok) return null
    const cookie = extractCookieHeader(resp)
    if (cookie) adminCookieByBase.set(baseUrl, cookie)
    return cookie || ''
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function fetchQoderAdminJson(
  baseUrl: string,
  path: string,
  password: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data?: unknown; error?: string }> {
  const attempt = async (cookie: string | null): Promise<Response> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const headers: Record<string, string> = {
        ...(init?.headers as Record<string, string> | undefined)
      }
      if (cookie) headers.Cookie = cookie
      return await fetch(`${baseUrl}${path}`, {
        ...init,
        headers,
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }
  }

  try {
    let cookie: string | null = adminCookieByBase.get(baseUrl) ?? null
    if (!cookie) {
      cookie = await loginQoderAdmin(baseUrl, password)
    }
    let resp = await attempt(cookie)
    if (resp.status === 401) {
      cookie = await loginQoderAdmin(baseUrl, password)
      if (cookie === null) {
        return { ok: false, status: 401, error: '本地服务鉴权失败，请稍后重试' }
      }
      resp = await attempt(cookie)
    }
    const text = await resp.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!resp.ok) {
      const msg =
        data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `HTTP ${resp.status}`
      return { ok: false, status: resp.status, data, error: msg }
    }
    return { ok: true, status: resp.status, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

/** 启动内置托管 Qoder 本地服务（对外网关默认 127.0.0.1:10081，内部核心进程私有环回端口） */
export async function ensureManagedQoderRunning(): Promise<{
  ok: boolean
  baseUrl?: string
  apiKey?: string
  error?: string
}> {
  const entryEpoch = lifecycleEpoch
  if (
    managedChild &&
    !managedChild.killed &&
    managedChild.exitCode === null &&
    managedPort &&
    managedInternalPort
  ) {
    const internalBaseUrl = `http://127.0.0.1:${managedInternalPort}`
    const publicBaseUrl = `http://127.0.0.1:${managedPort}`
    if (await probeQoderHttp(internalBaseUrl, 1200)) {
      if (lifecycleEpoch !== entryEpoch) {
        await stopManagedQoderService()
        return { ok: false, error: 'Qoder 服务已被停止或注销，已清理运行实例' }
      }
      if (getLocalProtocolProxyPort() !== managedPort) {
        const proxyRes = await startLocalProtocolProxy({
          port: managedPort,
          upstreamBaseUrl: internalBaseUrl,
          apiKey: managedApiKey
        })
        if (!proxyRes.ok) {
          return { ok: false, error: proxyRes.error || '本地协议转换网关启动失败' }
        }
        if (lifecycleEpoch !== entryEpoch) {
          await stopManagedQoderService()
          return { ok: false, error: 'Qoder 服务已被停止或注销，已清理运行实例' }
        }
      }
      return { ok: true, baseUrl: publicBaseUrl, apiKey: managedApiKey }
    }
  }
  if (!startPromise) {
    const myEpoch = lifecycleEpoch
    startPromiseEpoch = myEpoch
    startPromise = (async () => {
    const binPath = resolveQoderBinaryPath()
    if (!binPath) {
      managedLastError = '当前系统暂未内置交大 Qoder 运行组件，请切换「自定义接口」使用'
      return { ok: false, error: managedLastError }
    }

    const pat = await getActiveQoderPat()
    if (lifecycleEpoch !== myEpoch) {
      return { ok: false, error: 'Qoder 服务已被停止或注销，取消启动' }
    }
    if (!pat) {
      managedLastError = '当前交大账号尚未关联 Qoder 授权'
      return { ok: false, error: managedLastError }
    }

    const publicPort = await findAvailablePort(DEFAULT_QODER_PORT, MAX_QODER_PORT)
    if (lifecycleEpoch !== myEpoch) {
      return { ok: false, error: 'Qoder 服务已被停止或注销，取消启动' }
    }
    if (!publicPort) {
      managedLastError = `本机端口 ${DEFAULT_QODER_PORT}-${MAX_QODER_PORT} 均被占用，请释放端口后重试`
      return { ok: false, error: managedLastError }
    }

    const internalPort = await findAvailablePort(INTERNAL_QODER_PORT_START, INTERNAL_QODER_PORT_END)
    if (lifecycleEpoch !== myEpoch) {
      return { ok: false, error: 'Qoder 服务已被停止或注销，取消启动' }
    }
    if (!internalPort) {
      managedLastError = `本机内部端口 ${INTERNAL_QODER_PORT_START}-${INTERNAL_QODER_PORT_END} 均被占用，请释放后重试`
      return { ok: false, error: managedLastError }
    }

    await stopManagedQoderService()
    if (lifecycleEpoch !== myEpoch) {
      return { ok: false, error: 'Qoder 服务已被停止或注销，取消启动' }
    }

    const { dataPath, apiKey } = ensureManagedDataFile(pat, internalPort)
    if (lifecycleEpoch !== myEpoch) {
      blankRuntimeDataFilePat()
      return { ok: false, error: 'Qoder 服务已被停止或注销，取消启动' }
    }

    const child = spawn(binPath, [], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        QODER_HOST: '127.0.0.1',
        QODER_PORT: String(internalPort),
        QODER_DATA_PATH: dataPath,
        TZ: 'Asia/Shanghai'
      }
    })

    if (lifecycleEpoch !== myEpoch) {
      try {
        if (child.exitCode === null) child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
      blankRuntimeDataFilePat()
      return { ok: false, error: 'Qoder 服务已被停止或注销，取消启动' }
    }

    managedChild = child
    managedPort = publicPort
    managedInternalPort = internalPort
    managedLastError = null

    let stderrBuf = ''
    child.stderr?.on('data', chunk => {
      stderrBuf = (stderrBuf + String(chunk)).slice(-500)
    })
    child.once('exit', code => {
      if (managedChild === child) {
        managedChild = null
        managedPort = null
        managedInternalPort = null
        void stopLocalProtocolProxy()
        if (code && code !== 0) {
          managedLastError = `本地交大 AI 服务异常退出 (code ${code})`
        }
      }
    })

    const internalBaseUrl = `http://127.0.0.1:${internalPort}`
    const publicBaseUrl = `http://127.0.0.1:${publicPort}`
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      if (!managedChild || managedChild.exitCode !== null) {
        managedLastError = stderrBuf.trim() || '本地交大 AI 服务启动后意外退出'
        return { ok: false, error: managedLastError }
      }
      if (await probeQoderHttp(internalBaseUrl, 800)) {
        setLocalProxyMcpEnabled(isQoderMcpEnabled())
        const proxyRes = await startLocalProtocolProxy({
          port: publicPort,
          upstreamBaseUrl: internalBaseUrl,
          apiKey
        })
        if (!proxyRes.ok) {
          await stopManagedQoderService()
          managedLastError = proxyRes.error || '本地多协议网关启动失败'
          return { ok: false, error: managedLastError }
        }
        return { ok: true, baseUrl: publicBaseUrl, apiKey }
      }
      if (lifecycleEpoch !== startPromiseEpoch) {
        await stopManagedQoderService()
        return { ok: false, error: 'Qoder 服务已被停止或注销，取消启动' }
      }
      await new Promise(r => setTimeout(r, 200))
    }

    await stopManagedQoderService()
    managedLastError = '本地交大 AI 服务启动超时，请稍后重试'
    return { ok: false, error: managedLastError }
  })()
  }

  try {
    const res = await startPromise
    if (res.ok && lifecycleEpoch !== startPromiseEpoch) {
      await stopManagedQoderService()
      return { ok: false, error: 'Qoder 服务已被停止或注销，已清理运行实例' }
    }
    return res
  } finally {
    startPromise = null
  }
}

/** 停止本应用拉起的本地 Qoder 服务 */
export async function stopManagedQoderService(): Promise<void> {
  const child = managedChild
  const prevInternalPort = managedInternalPort
  managedChild = null
  managedPort = null
  managedInternalPort = null
  await stopLocalProtocolProxy()
  if (prevInternalPort) {
    adminCookieByBase.delete(`http://127.0.0.1:${prevInternalPort}`)
  }
  if (!child || child.killed || child.exitCode !== null) return
  try {
    child.kill('SIGTERM')
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill('SIGKILL')
        } catch {
          /* ignore */
        }
        resolve()
      }, 1500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  } catch {
    /* ignore */
  }
}

/** 总开关：开启或关闭交大 AI 服务与本地端口 */
export async function setQoderServiceEnabled(enabled: boolean): Promise<QoderServiceStatus> {
  writeQoderServiceEnabled(enabled)
  if (!enabled) {
    lifecycleEpoch += 1
    await stopManagedQoderService()
    managedLastError = null
    return getQoderServiceStatus()
  }
  const pat = await getActiveQoderPat()
  if (pat) {
    await ensureManagedQoderRunning()
  }
  return getQoderServiceStatus()
}

/** 重置本机外部调用密钥并重启本地服务使旧密钥立即失效 */
export async function rotateQoderLocalApiKey(): Promise<{
  ok: boolean
  apiKey?: string
  status?: QoderServiceStatus
  error?: string
}> {
  const pat = await getActiveQoderPat()
  const wasRunning = Boolean(managedChild && !managedChild.killed && managedChild.exitCode === null)
  const internalPort = managedInternalPort || INTERNAL_QODER_PORT_START
  const { apiKey } = ensureManagedDataFile(pat, internalPort, true)
  if (wasRunning) {
    updateLocalProtocolProxyUpstream(`http://127.0.0.1:${internalPort}`, apiKey)
    await stopManagedQoderService()
    const started = await ensureManagedQoderRunning()
    if (!started.ok) {
      return { ok: false, error: started.error }
    }
  }
  const status = await getQoderServiceStatus()
  return { ok: true, apiKey, status }
}

/** 将新的 PAT 按当前交大账号加密保存，并实时同步到本地 Qoder 服务 */
export async function applyQoderPat(pat: string): Promise<{ ok: boolean; error?: string }> {
  const trimmed = pat.trim()
  if (!isValidQoderPat(trimmed)) {
    return { ok: false, error: '获取到的交大 Qoder 凭证格式异常，请重新授权' }
  }
  const accountKey = resolveActiveSjtuAccountKey() || '_default'
  await saveQoderPat(trimmed, accountKey)
  recordQoderPatCreated(accountKey)
  setQoderAccountExplicitlyLoggedOut(accountKey, false)
  writeQoderServiceEnabled(true)
  invalidPatFingerprint = null
  failedWarmupUntilByFp.delete(patFingerprint(trimmed))
  managedLastError = null

  if (managedChild && !managedChild.killed && managedChild.exitCode === null && managedInternalPort) {
    const internalBaseUrl = `http://127.0.0.1:${managedInternalPort}`
    const res = await fetchQoderAdminJson(internalBaseUrl, '/admin/api/pat', managedAdminPassword, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pat: trimmed })
    })
    if (!res.ok) {
      ensureManagedDataFile(trimmed, managedInternalPort)
      await stopManagedQoderService()
      const started = await ensureManagedQoderRunning()
      if (!started.ok) return { ok: false, error: started.error }
    }
    return { ok: true }
  }

  const started = await ensureManagedQoderRunning()
  return started.ok ? { ok: true } : { ok: false, error: started.error }
}

/**
 * 退出 jAccount 时调用：立即停止本地服务并清空运行时 data.json 中的令牌（彻底隔离多用户），
 * 但保留加密保险库中按交大账号归档的令牌，同一账号再次登录直接复用、绝不重复建令牌。
 */
export async function suspendQoderForLogout(): Promise<void> {
  lifecycleEpoch += 1
  await stopManagedQoderService()
  adminCookieByBase.clear()
  managedLastError = null
  invalidPatFingerprint = null
  blankRuntimeDataFilePat()
}

/** 用户主动点击「退出授权」时调用：停止本地服务并删除当前交大账号保存的加密令牌 */
export async function clearQoderAuthData(): Promise<void> {
  lifecycleEpoch += 1
  const accountKey = resolveActiveSjtuAccountKey()
  await stopManagedQoderService()
  if (accountKey) {
    await saveQoderPat('', accountKey)
    setQoderAccountExplicitlyLoggedOut(accountKey, true)
  }
  adminCookieByBase.clear()
  managedLastError = null
  invalidPatFingerprint = null
  blankRuntimeDataFilePat()
}

/** 获取当前交大 Qoder 运行态摘要（只读） */
export async function getQoderServiceStatus(): Promise<QoderServiceStatus> {
  const enabled = isQoderServiceEnabled()
  const binaryAvailable = Boolean(resolveQoderBinaryPath())
  const authorized = Boolean(await getActiveQoderPat())
  const running = Boolean(managedChild && !managedChild.killed && managedChild.exitCode === null && managedPort)
  const port = running ? managedPort : null
  const baseUrl = `http://127.0.0.1:${port ?? DEFAULT_QODER_PORT}`
  const apiKey = readExistingManagedApiKey()

  return {
    enabled,
    binaryAvailable,
    running,
    authorized,
    authorizing: authoringFlagGetter(),
    baseUrl,
    apiBaseUrl: `${baseUrl}/v1`,
    port,
    apiKey,
    mcpEnabled: isQoderMcpEnabled(),
    mcpUrl: `${baseUrl}/mcp`,
    lastError: managedLastError
  }
}

/** 解析当前交大 Qoder 运行连接（若未关闭总开关则按需自动启动） */
export async function resolveQoderRuntimeConnection(): Promise<{
  ok: boolean
  endpointUrl?: string
  baseUrl?: string
  adminBaseUrl?: string
  apiKey?: string
  error?: string
}> {
  if (!isQoderServiceEnabled()) {
    return { ok: false, error: '交大 AI 服务当前已关闭，请前往「设置 → AI 服务」打开开关' }
  }
  const pat = await getActiveQoderPat()
  if (!pat) {
    return { ok: false, error: '尚未关联交大账号，请先前往「设置 → AI 服务」完成授权' }
  }
  const started = await ensureManagedQoderRunning()
  if (!started.ok || !started.baseUrl || !started.apiKey) {
    return { ok: false, error: started.error || '本地交大 AI 服务启动失败' }
  }
  return {
    ok: true,
    baseUrl: started.baseUrl,
    endpointUrl: `${started.baseUrl}/v1`,
    adminBaseUrl: managedInternalPort ? `http://127.0.0.1:${managedInternalPort}` : started.baseUrl,
    apiKey: started.apiKey
  }
}

/** 实时拉取 Qoder 可用模型列表（优先 /v1/models，兜底 /admin/api/models，绝不返回写死列表） */
export async function fetchQoderModels(): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const conn = await resolveQoderRuntimeConnection()
  if (!conn.ok || !conn.baseUrl) {
    return { ok: false, models: [], error: conn.error }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const headers: Record<string, string> = {}
    if (conn.apiKey) headers.Authorization = `Bearer ${conn.apiKey}`
    const resp = await fetch(`${conn.baseUrl}/v1/models`, {
      method: 'GET',
      headers,
      signal: controller.signal
    })
    if (resp.ok) {
      const json = (await resp.json()) as unknown
      const models = parseLiveQoderModels(json)
      if (models.length > 0) {
        return { ok: true, models }
      }
    }
  } catch {
    /* fallback to admin models endpoint below */
  } finally {
    clearTimeout(timer)
  }

  const adminRes = await fetchQoderAdminJson(
    conn.adminBaseUrl || conn.baseUrl,
    '/admin/api/models',
    managedAdminPassword
  )
  if (adminRes.ok) {
    const models = parseLiveQoderModels(adminRes.data)
    return { ok: true, models }
  }
  return {
    ok: false,
    models: [],
    error: adminRes.error || '暂时无法获取模型列表，请稍后刷新'
  }
}

async function fetchQoderWebQuotaFallback(): Promise<QoderQuotaSnapshot | null> {
  try {
    const ses = sjtuSession()
    if (!ses) return null
    const fetchJson = async (url: string): Promise<Record<string, unknown> | null> => {
      try {
        const resp = await sessionRequest(
          ses,
          url,
          {
            method: 'GET',
            redirect: 'manual',
            headers: { Accept: 'application/json' }
          },
          2500
        )
        if (!resp.ok) return null
        return (await resp.json().catch(() => null)) as Record<string, unknown> | null
      } catch {
        return null
      }
    }

    const userPlan = await fetchJson('https://qoder.cn/api/v1/me/userplan')
    if (!userPlan) return null

    const [joinedOrg, sharedCredits] = await Promise.all([
      fetchJson('https://qoder.cn/api/v2/me/joinedOrganization'),
      fetchJson('https://qoder.cn/api/v1/me/organization-shared-usages/big_model_credits')
    ])

    const orgInfo =
      (joinedOrg?.organization as Record<string, unknown> | undefined) ||
      (Array.isArray(joinedOrg?.organizations)
        ? (joinedOrg.organizations[0] as Record<string, unknown> | undefined)
        : undefined) ||
      joinedOrg
    const orgId =
      (typeof orgInfo?.id === 'string' && orgInfo.id) ||
      (typeof orgInfo?.organization_id === 'string' && orgInfo.organization_id) ||
      ''
    const orgPlan = orgId ? await fetchJson(`https://qoder.cn/api/v1/organizations/${encodeURIComponent(orgId)}/plan`) : null

    const rawUserQuota = (userPlan.user_quota || userPlan.userQuota || userPlan) as Record<string, unknown>
    const rawAddOn = (userPlan.add_on_quota || userPlan.addOnQuota) as Record<string, unknown> | undefined
    const rawOrgPkg = (sharedCredits || orgPlan?.org_resource_package || orgPlan) as Record<string, unknown> | undefined

    const syntheticAccount: Record<string, unknown> = {
      tag: (orgPlan?.tag as string) || (userPlan.tag as string) || (orgId ? 'Teams' : 'Qoder'),
      plan: (orgPlan?.plan as string) || (userPlan.plan as string),
      org_name: (orgInfo?.name as string) || (orgInfo?.organization_name as string) || null,
      user_quota:
        rawUserQuota && (rawUserQuota.total !== undefined || rawUserQuota.remaining !== undefined)
          ? rawUserQuota
          : undefined,
      add_on_quota: rawAddOn,
      org_resource_package:
        rawOrgPkg && (rawOrgPkg.remaining !== undefined || rawOrgPkg.cap !== undefined || rawOrgPkg.available !== undefined)
          ? rawOrgPkg
          : undefined
    }
    const parsed = parseQoderQuotaResponse({
      next_reset_ms: userPlan.next_reset_ms || userPlan.reset_at,
      account: syntheticAccount
    })
    return parsed.ok && !parsed.pendingSync && (parsed.pools?.length ?? 0) > 0 ? parsed : null
  } catch {
    return null
  }
}

function patFingerprint(pat: string): string {
  return createHash('sha256').update(pat.trim()).digest('hex').slice(0, 12)
}

export function hasPatQuotaWarmupRun(pat: string, fingerprints: string[]): boolean {
  if (!pat.trim()) return true
  return fingerprints.includes(patFingerprint(pat))
}

export function isCurrentQoderPatInvalid(pat: string): boolean {
  if (!pat.trim()) return true
  return invalidPatFingerprint === patFingerprint(pat)
}

function isPatAuthInvalidMessage(status: number, bodyText: string): boolean {
  if (status === 401) return true
  return /HTTP\s*401|personal token is invalid|invalid personal token|token.*expired|unauthorized/i.test(bodyText)
}

async function runMinimalQuotaHandshake(
  baseUrl: string,
  apiKey: string,
  pat: string
): Promise<{ ok: boolean; error?: string }> {
  const fp = patFingerprint(pat)
  if (invalidPatFingerprint === fp) {
    return {
      ok: false,
      error: '当前交大 Qoder 个人令牌已失效，请点击「检测并修复授权」重新登录获取'
    }
  }
  const prefs = readQoderPrefs()
  const existing = prefs.quotaWarmupPatFingerprints || []
  if (existing.includes(fp)) return { ok: true }
  const blockedUntil = failedWarmupUntilByFp.get(fp) || 0
  if (blockedUntil > Date.now()) {
    return { ok: false, error: '额度同步刚尝试失败，请稍后再点刷新或「测试连接」' }
  }
  if (quotaWarmupPromise) {
    return quotaWarmupPromise
  }

  quotaWarmupPromise = (async (): Promise<{ ok: boolean; error?: string }> => {
    try {
      const modelsRes = await fetchQoderModels()
      const model = pickPreferredLiveModel(modelsRes.models)
      if (!model) {
        const err = modelsRes.error || '未能获取可用模型以同步额度'
        console.warn('[qoder] 额度握手跳过:', err)
        return { ok: false, error: err }
      }

      console.log(`[qoder] 正在执行极简额度同步握手（模型: ${model}）`)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15_000)
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`
        const resp = await fetch(`${baseUrl}/v1/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'ok' }],
            max_tokens: 1,
            temperature: 0
          }),
          signal: controller.signal
        })
        if (!resp.ok) {
          const text = await resp.text().catch(() => '')
          if (isPatAuthInvalidMessage(resp.status, text)) {
            invalidPatFingerprint = fp
            managedLastError = '交大 Qoder 个人令牌已失效或被吊销，请点击「检测并修复授权」重新获取'
            console.warn('[qoder] 检测到个人令牌已失效 (HTTP 401):', text.slice(0, 120))
            return { ok: false, error: managedLastError }
          }
          failedWarmupUntilByFp.set(fp, Date.now() + 60_000)
          const err = `同步额度请求失败 (HTTP ${resp.status})${text ? `: ${text.slice(0, 80)}` : ''}`
          console.warn('[qoder] 额度握手失败:', err)
          return { ok: false, error: err }
        }
        // 成功收到响应后再登记指纹，避免网络瞬断导致永久跳过
        const nextPrefs = readQoderPrefs()
        const list = nextPrefs.quotaWarmupPatFingerprints || []
        if (!list.includes(fp)) {
          nextPrefs.quotaWarmupPatFingerprints = [...list.slice(-9), fp]
          writeQoderPrefs(nextPrefs)
        }
        failedWarmupUntilByFp.delete(fp)
        console.log('[qoder] 额度握手成功，已同步账号配额状态')
        return { ok: true }
      } finally {
        clearTimeout(timer)
      }
    } catch (err) {
      failedWarmupUntilByFp.set(fp, Date.now() + 60_000)
      const msg = err instanceof Error ? err.message : '同步额度连接超时'
      console.warn('[qoder] 额度握手异常:', msg)
      return {
        ok: false,
        error: msg
      }
    }
  })()

  try {
    return await quotaWarmupPromise
  } finally {
    quotaWarmupPromise = null
  }
}

/** 获取交大 Teams 实时额度快照（优先 /admin/api/stats，未同步时只读网页兜底，必要时执行一次性 1-token 极简握手） */
export async function fetchQoderQuota(): Promise<QoderQuotaSnapshot> {
  if (quotaFetchPromise) return quotaFetchPromise
  quotaFetchPromise = (async (): Promise<QoderQuotaSnapshot> => {
    const conn = await resolveQoderRuntimeConnection()
    if (!conn.ok || !conn.baseUrl) {
      return { ok: false, error: conn.error || '交大 AI 服务尚未就绪' }
    }
    const adminBase = conn.adminBaseUrl || conn.baseUrl
    const res = await fetchQoderAdminJson(adminBase, '/admin/api/stats', managedAdminPassword)
    if (!res.ok) {
      return { ok: false, error: res.error || '查询额度失败' }
    }
    const parsed = parseQoderQuotaResponse(res.data)
    if (parsed.ok && parsed.pendingSync) {
      const webQuota = await fetchQoderWebQuotaFallback()
      if (webQuota) {
        return {
          ...webQuota,
          nextResetAt: webQuota.nextResetAt || parsed.nextResetAt,
          nextResetMmdd: webQuota.nextResetMmdd || parsed.nextResetMmdd,
          nextResetLabel: webQuota.nextResetLabel || parsed.nextResetLabel,
          nextResetDays: webQuota.nextResetDays ?? parsed.nextResetDays
        }
      }

      const pat = await getActiveQoderPat()
      if (pat && isCurrentQoderPatInvalid(pat)) {
        return {
          ...parsed,
          error: '当前交大 Qoder 个人令牌已失效或被吊销，请点击「检测并修复授权」重新获取'
        }
      }
      const prefs = readQoderPrefs()
      if (pat && !hasPatQuotaWarmupRun(pat, prefs.quotaWarmupPatFingerprints || [])) {
        const handshake = await runMinimalQuotaHandshake(conn.baseUrl, conn.apiKey || '', pat)
        let latestParsed: QoderQuotaSnapshot = parsed
        for (let attempt = 0; attempt < 4; attempt++) {
          await new Promise(r => setTimeout(r, 350))
          const after = await fetchQoderAdminJson(adminBase, '/admin/api/stats', managedAdminPassword)
          if (after.ok) {
            const next = parseQoderQuotaResponse(after.data)
            latestParsed = next
            if (next.ok && !next.pendingSync) {
              return next
            }
          }
        }
        if (!handshake.ok) {
          return {
            ...latestParsed,
            error: handshake.error || '自动同步额度失败，请尝试点击「检测并修复授权」或「测试连接」'
          }
        }
        return latestParsed
      }
    }
    return parsed
  })()

  try {
    return await quotaFetchPromise
  } finally {
    quotaFetchPromise = null
  }
}
