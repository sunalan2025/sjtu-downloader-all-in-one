import { app, safeStorage } from 'electron'
import { join, dirname } from 'node:path'
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from 'node:fs'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import type { StoredCredential, MaskedCredential } from '../shared/types'

// AES-256-GCM 兜底高熵独立秘钥管理（当运行环境无 safeStorage 时使用）
let _cachedFallbackKey: Buffer | null = null
let memoryWorkerTokenCache: string | null = null
let memoryAiKeyCache: string | null = null
let memoryQoderPatMapCache: Record<string, string> | null = null

export function _resetFallbackKeyForTesting(): void {
  _cachedFallbackKey = null
  memoryWorkerTokenCache = null
  memoryAiKeyCache = null
  memoryQoderPatMapCache = null
}

function getFallbackKey(): Buffer {
  if (_cachedFallbackKey) return _cachedFallbackKey
  try {
    if (app && typeof app.getPath === 'function') {
      const keyDir = join(app.getPath('userData'), 'credentials')
      mkdirSync(keyDir, { recursive: true })
      const keyPath = join(keyDir, '.fallback.key')
      try {
        const key = readFileSync(keyPath)
        if (key.length === 32) {
          _cachedFallbackKey = key
          return key
        }
      } catch {
        /* key does not exist yet or unreadable; generate and write below */
      }
      const newKey = randomBytes(32)
      writeFileSync(keyPath, newKey, { mode: 0o600 })
      _cachedFallbackKey = newKey
      return newKey
    }
  } catch {
    /* ignore and fallback to in-memory random bytes */
  }
  _cachedFallbackKey = randomBytes(32)
  return _cachedFallbackKey
}

function fallbackEncrypt(plain: string): string {
  const key = getFallbackKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  let encrypted = cipher.update(plain, 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const authTag = cipher.getAuthTag()
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`
}

function fallbackDecrypt(cipherText: string): string {
  const parts = cipherText.split(':')
  if (parts.length !== 3) {
    throw new Error('Invalid fallback cipher format')
  }
  const [ivHex, authTagHex, encryptedHex] = parts
  const key = getFallbackKey()
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(authTag)
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8')
  decrypted += decipher.final('utf8')
  return decrypted
}

export function encryptPassword(plain: string): string {
  if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
    try {
      const encBuf = safeStorage.encryptString(plain)
      return 'safe:' + encBuf.toString('base64')
    } catch {
      /* safeStorage 失败回退到 AES */
    }
  }
  return 'aes:' + fallbackEncrypt(plain)
}

export function decryptPassword(cipher: string): string {
  if (cipher.startsWith('safe:')) {
    if (safeStorage && typeof safeStorage.decryptString === 'function') {
      const buf = Buffer.from(cipher.slice(5), 'base64')
      return safeStorage.decryptString(buf)
    }
    throw new Error('safeStorage is not available to decrypt this credential')
  }
  if (cipher.startsWith('aes:')) {
    return fallbackDecrypt(cipher.slice(4))
  }
  // 兼容未带前缀的旧数据
  try {
    if (safeStorage && typeof safeStorage.decryptString === 'function') {
      const buf = Buffer.from(cipher, 'base64')
      return safeStorage.decryptString(buf)
    }
  } catch {
    /* ignore */
  }
  return fallbackDecrypt(cipher)
}

export const encryptSecret = encryptPassword
export const decryptSecret = decryptPassword

function getCredentialsFilePath(): string {
  return join(app.getPath('userData'), 'credentials', 'accounts.enc.json')
}

let memoryCredentialsCache: StoredCredential[] | null = null

function loadStoredCredentials(): StoredCredential[] {
  if (memoryCredentialsCache !== null) {
    return memoryCredentialsCache
  }
  const filePath = getCredentialsFilePath()
  if (!existsSync(filePath)) {
    memoryCredentialsCache = []
    return []
  }
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      memoryCredentialsCache = parsed
      return parsed
    }
  } catch (e) {
    console.error('[credentials] failed to parse credentials file:', e)
  }
  memoryCredentialsCache = []
  return []
}

function writeStoredCredentials(credentials: StoredCredential[]): void {
  const filePath = getCredentialsFilePath()
  const dir = dirname(filePath)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  const tmpPath = filePath + '.tmp'
  writeFileSync(tmpPath, JSON.stringify(credentials, null, 2), 'utf8')
  renameSync(tmpPath, filePath)
  memoryCredentialsCache = credentials
}

export async function listMaskedCredentials(): Promise<MaskedCredential[]> {
  const creds = loadStoredCredentials()
  return creds
    .map(c => ({
      id: c.id,
      username: c.username,
      label: c.label,
      maskedPassword: '••••••••',
      createdAt: c.createdAt,
      lastUsedAt: c.lastUsedAt
    }))
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
}

export async function saveCredential(
  username: string,
  password: string,
  label?: string
): Promise<{ ok: boolean; id?: string; error?: string }> {
  try {
    const creds = loadStoredCredentials()
    const now = Date.now()
    const encryptedPassword = encryptPassword(password)
    const existingIndex = creds.findIndex(c => c.username === username)

    let savedId: string
    if (existingIndex >= 0) {
      savedId = creds[existingIndex].id
      creds[existingIndex] = {
        ...creds[existingIndex],
        label: label !== undefined ? label : creds[existingIndex].label,
        encryptedPassword,
        lastUsedAt: now
      }
    } else {
      savedId = `cred_${now}_${Math.random().toString(36).slice(2, 8)}`
      creds.push({
        id: savedId,
        username,
        label,
        encryptedPassword,
        createdAt: now,
        lastUsedAt: now
      })
    }
    writeStoredCredentials(creds)
    return { ok: true, id: savedId }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to save credential' }
  }
}

export async function updateCredentialLabel(
  id: string,
  label?: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    const creds = loadStoredCredentials()
    const index = creds.findIndex(c => c.id === id)
    if (index === -1) {
      return { ok: false, error: 'Credential not found' }
    }
    creds[index].label = label
    writeStoredCredentials(creds)
    return { ok: true }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to update label' }
  }
}

export async function deleteCredential(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const creds = loadStoredCredentials()
    const filtered = creds.filter(c => c.id !== id)
    writeStoredCredentials(filtered)
    return { ok: true }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to delete credential' }
  }
}

export async function clearAllCredentials(): Promise<{ ok: boolean; error?: string }> {
  try {
    const filePath = getCredentialsFilePath()
    if (existsSync(filePath)) {
      unlinkSync(filePath)
    }
    memoryCredentialsCache = []
    const workerTokenPath = getWorkerTokenFilePath()
    if (existsSync(workerTokenPath)) {
      unlinkSync(workerTokenPath)
    }
    memoryWorkerTokenCache = ''
    const aiKeyPath = getAiKeyFilePath()
    if (existsSync(aiKeyPath)) {
      unlinkSync(aiKeyPath)
    }
    memoryAiKeyCache = ''
    const qoderPatPath = getLegacyQoderPatFilePath()
    if (existsSync(qoderPatPath)) {
      unlinkSync(qoderPatPath)
    }
    const qoderPatMapPath = getQoderPatMapFilePath()
    if (existsSync(qoderPatMapPath)) {
      unlinkSync(qoderPatMapPath)
    }
    memoryQoderPatMapCache = {}
    return { ok: true }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to clear credentials' }
  }
}

function getWorkerTokenFilePath(): string {
  return join(app.getPath('userData'), 'credentials', 'worker.enc.json')
}

function getAiKeyFilePath(): string {
  return join(app.getPath('userData'), 'credentials', 'ai.enc.json')
}

function getLegacyQoderPatFilePath(): string {
  return join(app.getPath('userData'), 'credentials', 'qoder-pat.enc.json')
}

function getQoderPatMapFilePath(): string {
  return join(app.getPath('userData'), 'credentials', 'qoder-pats.enc.json')
}

interface StoredQoderPatMapRecord {
  version: 1
  entries: Record<string, { encryptedToken: string; updatedAt: number }>
}

function normalizeQoderAccountKey(accountKey?: string | null): string {
  return (accountKey || '').trim().toLowerCase()
}

function loadQoderPatMapRaw(): Record<string, string> {
  if (memoryQoderPatMapCache !== null) return memoryQoderPatMapCache
  const map: Record<string, string> = {}
  const filePath = getQoderPatMapFilePath()
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredQoderPatMapRecord>
      if (parsed && parsed.entries && typeof parsed.entries === 'object') {
        for (const [k, rec] of Object.entries(parsed.entries)) {
          if (rec && typeof rec.encryptedToken === 'string' && rec.encryptedToken.trim()) {
            try {
              const plain = decryptSecret(rec.encryptedToken)
              if (plain.trim()) map[k] = plain.trim()
            } catch {
              /* skip corrupted entry */
            }
          }
        }
      }
    } catch (e) {
      console.error('[credentials] failed to parse qoder-pats map:', e)
    }
  }
  memoryQoderPatMapCache = map
  return map
}

function persistQoderPatMap(map: Record<string, string>): void {
  const filePath = getQoderPatMapFilePath()
  const entries: Record<string, { encryptedToken: string; updatedAt: number }> = {}
  const now = Date.now()
  for (const [k, plain] of Object.entries(map)) {
    if (plain.trim()) {
      entries[k] = { encryptedToken: encryptSecret(plain.trim()), updatedAt: now }
    }
  }
  if (Object.keys(entries).length === 0) {
    if (existsSync(filePath)) {
      try { unlinkSync(filePath) } catch { /* ignore */ }
    }
    memoryQoderPatMapCache = {}
    return
  }
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const record: StoredQoderPatMapRecord = { version: 1, entries }
  const tmpPath = `${filePath}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmpPath, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 })
  renameSync(tmpPath, filePath)
  memoryQoderPatMapCache = { ...map }
}

interface StoredWorkerTokenRecord {
  encryptedToken: string
  updatedAt: number
}

async function saveEncryptedTokenFile(
  filePath: string,
  setCache: (v: string) => void,
  token: string
): Promise<void> {
  const trimmed = typeof token === 'string' ? token.trim() : ''
  const dir = dirname(filePath)

  if (!trimmed) {
    if (existsSync(filePath)) {
      try {
        unlinkSync(filePath)
      } catch {
        /* ignore */
      }
    }
    setCache('')
    return
  }

  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }

  const encryptedToken = encryptSecret(trimmed)
  const record: StoredWorkerTokenRecord = {
    encryptedToken,
    updatedAt: Date.now()
  }

  const tmpPath = filePath + '.tmp'
  writeFileSync(tmpPath, JSON.stringify(record, null, 2), 'utf8')
  renameSync(tmpPath, filePath)
  setCache(trimmed)
}

async function loadEncryptedTokenFile(
  filePath: string,
  getCache: () => string | null,
  setCache: (v: string) => void
): Promise<string> {
  const cached = getCache()
  if (cached !== null) {
    return cached
  }

  if (!existsSync(filePath)) {
    setCache('')
    return ''
  }

  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<StoredWorkerTokenRecord>
    if (parsed && typeof parsed.encryptedToken === 'string' && parsed.encryptedToken.trim()) {
      const decrypted = decryptSecret(parsed.encryptedToken)
      setCache(decrypted)
      return decrypted
    }
  } catch (e) {
    console.error('[credentials] failed to parse or decrypt token file:', e)
  }

  setCache('')
  return ''
}

export async function saveWorkerAuthToken(token: string): Promise<void> {
  await saveEncryptedTokenFile(getWorkerTokenFilePath(), v => { memoryWorkerTokenCache = v }, token)
}

export async function getWorkerAuthToken(): Promise<string> {
  return loadEncryptedTokenFile(
    getWorkerTokenFilePath(),
    () => memoryWorkerTokenCache,
    v => { memoryWorkerTokenCache = v }
  )
}

const AI_KEY_ORIGIN_MISMATCH_PREFIX = '__SJTU_ORIGIN_BIND__'

export interface StoredAiKeyEnvelope {
  v: 1
  apiKey: string
  boundOrigin: string
}

export function normalizeAiKeyOrigin(endpointUrl?: string): string {
  const raw = (endpointUrl || '').trim()
  if (!raw) return ''
  try {
    const u = new URL(raw)
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.origin
    }
    return ''
  } catch {
    return ''
  }
}

function parseStoredAiKey(raw: string): { apiKey: string; boundOrigin: string; legacy: boolean } {
  const trimmed = (raw || '').trim()
  if (!trimmed) return { apiKey: '', boundOrigin: '', legacy: false }
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<StoredAiKeyEnvelope> & { marker?: string }
      if (typeof parsed.apiKey === 'string') {
        return {
          apiKey: parsed.apiKey.trim(),
          boundOrigin: typeof parsed.boundOrigin === 'string' ? normalizeAiKeyOrigin(parsed.boundOrigin) : '',
          legacy: false
        }
      }
    } catch {
      /* treat malformed JSON as legacy opaque key */
    }
  }
  return { apiKey: trimmed, boundOrigin: '', legacy: true }
}

export async function saveAiApiKey(apiKey: string, endpointUrl?: string): Promise<void> {
  const trimmedKey = apiKey.trim()
  if (!trimmedKey) {
    await saveEncryptedTokenFile(getAiKeyFilePath(), v => { memoryAiKeyCache = v }, '')
    return
  }
  const envelope: StoredAiKeyEnvelope = {
    v: 1,
    apiKey: trimmedKey,
    boundOrigin: normalizeAiKeyOrigin(endpointUrl)
  }
  await saveEncryptedTokenFile(
    getAiKeyFilePath(),
    v => { memoryAiKeyCache = v },
    `${AI_KEY_ORIGIN_MISMATCH_PREFIX ? '' : ''}${JSON.stringify(envelope)}`
  )
}

export async function getAiApiKey(): Promise<string> {
  const raw = await loadEncryptedTokenFile(
    getAiKeyFilePath(),
    () => memoryAiKeyCache,
    v => { memoryAiKeyCache = v }
  )
  return parseStoredAiKey(raw).apiKey
}

export async function getAiApiKeyForEndpoint(
  endpointUrl?: string
): Promise<{ apiKey: string; boundOrigin: string; originMismatch: boolean }> {
  const raw = await loadEncryptedTokenFile(
    getAiKeyFilePath(),
    () => memoryAiKeyCache,
    v => { memoryAiKeyCache = v }
  )
  const parsed = parseStoredAiKey(raw)
  if (!parsed.apiKey) {
    return { apiKey: '', boundOrigin: '', originMismatch: false }
  }
  const targetOrigin = normalizeAiKeyOrigin(endpointUrl)
  if (!parsed.boundOrigin || (targetOrigin && parsed.boundOrigin !== targetOrigin)) {
    return { apiKey: '', boundOrigin: parsed.boundOrigin, originMismatch: true }
  }
  if (!targetOrigin && parsed.boundOrigin) {
    return { apiKey: '', boundOrigin: parsed.boundOrigin, originMismatch: true }
  }
  return { apiKey: parsed.apiKey, boundOrigin: parsed.boundOrigin, originMismatch: false }
}

export async function getAiApiKeyStatus(
  endpointUrl?: string
): Promise<{ hasKey: boolean; boundOrigin?: string; originMismatch?: boolean }> {
  const res = await getAiApiKeyForEndpoint(endpointUrl)
  return {
    hasKey: Boolean(res.apiKey),
    ...(res.boundOrigin ? { boundOrigin: res.boundOrigin } : {}),
    ...(res.originMismatch ? { originMismatch: true } : {})
  }
}

export async function saveQoderPat(pat: string, accountKey?: string | null): Promise<void> {
  const key = normalizeQoderAccountKey(accountKey) || '_default'
  const map = { ...loadQoderPatMapRaw() }
  const trimmed = typeof pat === 'string' ? pat.trim() : ''
  if (!trimmed) {
    delete map[key]
  } else {
    map[key] = trimmed
  }
  persistQoderPatMap(map)
  // 清理已迁移的旧版单文件，避免多账号串用
  const legacyPath = getLegacyQoderPatFilePath()
  if (existsSync(legacyPath)) {
    try { unlinkSync(legacyPath) } catch { /* ignore */ }
  }
}

export async function getQoderPat(accountKey?: string | null): Promise<string> {
  const key = normalizeQoderAccountKey(accountKey)
  if (!key) return ''
  const map = loadQoderPatMapRaw()
  if (map[key]) return map[key]

  // 一次性向后兼容迁移：仅当新版按账号库尚为空且存在旧版单文件时迁移给当前登录账号
  const legacyPath = getLegacyQoderPatFilePath()
  if (Object.keys(map).length === 0 && existsSync(legacyPath)) {
    try {
      const parsed = JSON.parse(readFileSync(legacyPath, 'utf8')) as Partial<StoredWorkerTokenRecord>
      if (parsed && typeof parsed.encryptedToken === 'string' && parsed.encryptedToken.trim()) {
        const plain = decryptSecret(parsed.encryptedToken).trim()
        if (plain) {
          await saveQoderPat(plain, key)
          return plain
        }
      }
    } catch {
      /* ignore corrupted legacy file */
    }
  }
  return ''
}

export async function getCredentialForFill(
  id?: string
): Promise<{ ok: boolean; username?: string; password?: string; error?: string }> {
  try {
    const creds = loadStoredCredentials()
    if (creds.length === 0) {
      return { ok: false, error: 'No credentials stored' }
    }
    let target = id ? creds.find(c => c.id === id) : null
    if (!target) {
      // 默认按最近一次使用排序
      target = [...creds].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]
    }
    if (!target) {
      return { ok: false, error: 'Credential not found' }
    }
    // 更新 lastUsedAt
    target.lastUsedAt = Date.now()
    writeStoredCredentials(creds)

    const plainPassword = decryptPassword(target.encryptedPassword)
    return { ok: true, username: target.username, password: plainPassword }
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to decrypt credential' }
  }
}
