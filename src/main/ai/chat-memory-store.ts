import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import type { AiChatMessage, AiLectureSession } from '../../shared/types'

const MAX_STORED_SESSIONS = 80
const MAX_MESSAGES_PER_SESSION = 60
const MAX_MESSAGE_CONTENT_CHARS = 100_000
const MAX_THINKING_CHARS = 40_000
const MAX_TOOL_TRACES_PER_MESSAGE = 50
const MAX_TOOL_PREVIEW_CHARS = 1_000

interface PersistedSessionsFile {
  version: 1
  sessions: Record<string, AiLectureSession>
}

function sanitizeMessage(raw: unknown): AiChatMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.role !== 'user' && r.role !== 'assistant') return null
  if (typeof r.id !== 'string' || !r.id) return null
  if (typeof r.content !== 'string') return null
  const msg: AiChatMessage = {
    id: r.id,
    role: r.role,
    content: r.content.slice(0, MAX_MESSAGE_CONTENT_CHARS),
    createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now()
  }
  if (typeof r.thinking === 'string' && r.thinking) msg.thinking = r.thinking.slice(0, MAX_THINKING_CHARS)
  if (typeof r.thinkingSec === 'number' && Number.isFinite(r.thinkingSec)) msg.thinkingSec = r.thinkingSec
  if (typeof r.model === 'string' && r.model) msg.model = r.model
  if (Array.isArray(r.toolTraces)) {
    const traces = r.toolTraces
      .slice(-MAX_TOOL_TRACES_PER_MESSAGE)
      .filter((t): t is NonNullable<AiChatMessage['toolTraces']>[number] => {
        if (!t || typeof t !== 'object') return false
        const o = t as Record<string, unknown>
        return (
          typeof o.id === 'string' &&
          typeof o.name === 'string' &&
          typeof o.label === 'string' &&
          (o.status === 'running' || o.status === 'done' || o.status === 'error')
        )
      })
      .map(t => ({
        ...t,
        status: t.status === 'running' ? ('done' as const) : t.status,
        ...(typeof t.outputPreview === 'string' ? { outputPreview: t.outputPreview.slice(0, MAX_TOOL_PREVIEW_CHARS) } : {})
      }))
    if (traces.length > 0) msg.toolTraces = traces
  }
  return msg
}

function sanitizeSession(raw: unknown): AiLectureSession | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.lectureKey !== 'string' || !r.lectureKey.trim()) return null
  const messages = Array.isArray(r.messages)
    ? r.messages.map(sanitizeMessage).filter((m): m is AiChatMessage => m !== null).slice(-MAX_MESSAGES_PER_SESSION)
    : []
  const session: AiLectureSession = {
    lectureKey: r.lectureKey,
    courseName: typeof r.courseName === 'string' ? r.courseName : '',
    lectureTitle: typeof r.lectureTitle === 'string' ? r.lectureTitle : '',
    messages,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now()
  }
  if (typeof r.compactedSummary === 'string' && r.compactedSummary.trim()) {
    session.compactedSummary = r.compactedSummary
  }
  if (typeof r.compactedUpToMessageId === 'string' && r.compactedUpToMessageId.trim()) {
    // 仅当该消息仍在可见列表中时保留分隔线锚点；若已被裁剪，摘要仍有效但锚点指向最旧一条前
    if (messages.some(m => m.id === r.compactedUpToMessageId)) {
      session.compactedUpToMessageId = r.compactedUpToMessageId
    }
  }
  if (typeof r.compactedCount === 'number' && Number.isFinite(r.compactedCount) && r.compactedCount > 0) {
    session.compactedCount = Math.floor(r.compactedCount)
  }
  return session
}

export class LectureChatMemoryStore {
  private readonly filePath: string
  private cache: Record<string, AiLectureSession> | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private async ensureLoaded(): Promise<Record<string, AiLectureSession>> {
    if (this.cache) return this.cache
    try {
      const raw = await fs.readFile(this.filePath, 'utf-8')
      const parsed = JSON.parse(raw) as Partial<PersistedSessionsFile>
      const out: Record<string, AiLectureSession> = {}
      if (parsed && parsed.sessions && typeof parsed.sessions === 'object') {
        for (const [k, v] of Object.entries(parsed.sessions)) {
          const clean = sanitizeSession(v)
          if (clean) out[k] = clean
        }
      }
      this.cache = out
    } catch {
      this.cache = {}
    }
    return this.cache
  }

  private async persist(): Promise<void> {
    const sessions = this.cache || {}
    // LRU 裁剪：只保留最近活跃的 80 讲
    const entries = Object.entries(sessions).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
    const trimmed: Record<string, AiLectureSession> = {}
    for (const [k, v] of entries.slice(0, MAX_STORED_SESSIONS)) {
      trimmed[k] = v
    }
    this.cache = trimmed

    const payload: PersistedSessionsFile = {
      version: 1,
      sessions: trimmed
    }

    const doWrite = async (): Promise<void> => {
      const dir = path.dirname(this.filePath)
      await fs.mkdir(dir, { recursive: true })
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
      try {
        await fs.writeFile(tmpPath, JSON.stringify(payload), 'utf-8')
        await fs.rename(tmpPath, this.filePath)
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => undefined)
        throw err
      }
    }

    this.writeChain = this.writeChain.then(doWrite, doWrite)
    await this.writeChain
  }

  async getSession(lectureKey: string): Promise<AiLectureSession | null> {
    if (!lectureKey.trim()) return null
    const map = await this.ensureLoaded()
    const existing = map[lectureKey]
    if (!existing) return null
    return {
      ...existing,
      messages: existing.messages.map(m => ({
        ...m,
        ...(m.toolTraces ? { toolTraces: m.toolTraces.map(t => ({ ...t })) } : {})
      }))
    }
  }

  async saveSession(session: AiLectureSession): Promise<AiLectureSession> {
    const map = await this.ensureLoaded()
    const clean = sanitizeSession({
      ...session,
      messages: session.messages.slice(-MAX_MESSAGES_PER_SESSION),
      updatedAt: Date.now()
    })
    if (!clean) {
      throw new Error('无效的课堂对话会话数据')
    }
    map[clean.lectureKey] = clean
    await this.persist()
    return clean
  }

  async clearSession(lectureKey: string): Promise<void> {
    if (!lectureKey.trim()) return
    const map = await this.ensureLoaded()
    if (!(lectureKey in map)) return
    delete map[lectureKey]
    await this.persist()
  }

  /** 将讲次对话回滚到指定消息之前（移除该消息及后续轮次，并同步维护压缩记忆一致性） */
  async rollbackToMessage(
    lectureKey: string,
    messageId: string
  ): Promise<{ ok: boolean; session?: AiLectureSession; restoredPrompt?: string; error?: string }> {
    const map = await this.ensureLoaded()
    const existing = map[lectureKey.trim()]
    if (!existing) return { ok: false, error: '未找到该讲次的对话记录' }
    const idx = existing.messages.findIndex(m => m.id === messageId)
    if (idx < 0) return { ok: false, error: '未找到目标消息节点' }

    const target = existing.messages[idx]
    const kept = existing.messages.slice(0, idx)
    const keepCompaction = Boolean(
      existing.compactedUpToMessageId && kept.some(m => m.id === existing.compactedUpToMessageId)
    )
    const saved = await this.saveSession({
      ...existing,
      messages: kept,
      compactedSummary: keepCompaction ? existing.compactedSummary : undefined,
      compactedUpToMessageId: keepCompaction ? existing.compactedUpToMessageId : undefined,
      compactedCount: keepCompaction ? existing.compactedCount : undefined,
      updatedAt: Date.now()
    })
    return {
      ok: true,
      session: saved,
      restoredPrompt: target.role === 'user' ? target.content : ''
    }
  }
}

let defaultStore: LectureChatMemoryStore | null = null

export function getLectureChatMemoryStore(): LectureChatMemoryStore {
  if (!defaultStore) {
    const userDataDir = app.getPath('userData')
    defaultStore = new LectureChatMemoryStore(path.join(userDataDir, 'ai-lecture-sessions.json'))
  }
  return defaultStore
}
