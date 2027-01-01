import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import type {
  AiCopilotMessage,
  AiCopilotSession,
  AiCopilotSessionMeta,
  AiPendingApproval,
  AiUserQuestionPrompt
} from '../../shared/types'

const MAX_SESSIONS = 50
const MAX_MESSAGES_PER_SESSION = 60
const MAX_MESSAGE_CONTENT_CHARS = 100_000
const MAX_THINKING_CHARS = 40_000
const MAX_TOOL_TRACES_PER_MESSAGE = 50
const MAX_TOOL_PREVIEW_CHARS = 1_000

interface PersistedCopilotFile {
  version: 1
  sessions: Record<string, AiCopilotSession>
}

function deriveTitle(messages: AiCopilotMessage[], fallback?: string): string {
  if (fallback && fallback.trim() && fallback.trim() !== '新对话') {
    return fallback.trim().slice(0, 32)
  }
  const firstUser = messages.find(m => m.role === 'user' && m.content.trim())
  if (!firstUser) return '新对话'
  const clean = firstUser.content.replace(/\s+/g, ' ').trim()
  return clean.length > 26 ? `${clean.slice(0, 26)}…` : clean
}

function sanitizeApproval(raw: unknown): AiPendingApproval | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.approvalId !== 'string' || typeof o.toolName !== 'string' || typeof o.title !== 'string') {
    return null
  }
  const status =
    o.status === 'approved' || o.status === 'rejected' || o.status === 'expired' ? o.status : 'expired'
  return {
    approvalId: o.approvalId,
    toolName: o.toolName,
    title: o.title,
    summary: typeof o.summary === 'string' ? o.summary : '',
    details: Array.isArray(o.details) ? o.details.filter((d): d is string => typeof d === 'string').slice(0, 12) : [],
    ...(o.danger === true ? { danger: true } : {}),
    ...(typeof o.editableDir === 'string' && o.editableDir ? { editableDir: o.editableDir } : {}),
    ...(Array.isArray(o.queuedTaskIds)
      ? { queuedTaskIds: o.queuedTaskIds.filter((id): id is string => typeof id === 'string').slice(0, 30) }
      : {}),
    ...(o.rolledBack === true ? { rolledBack: true } : {}),
    createdAt: typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : Date.now(),
    status
  }
}

function sanitizeQuestion(raw: unknown): AiUserQuestionPrompt | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.questionId !== 'string' || typeof o.question !== 'string') return null
  const status = o.status === 'answered' ? 'answered' : 'canceled'
  return {
    questionId: o.questionId,
    question: o.question,
    options: Array.isArray(o.options) ? o.options.filter((s): s is string => typeof s === 'string').slice(0, 6) : [],
    allowCustom: o.allowCustom !== false,
    createdAt: typeof o.createdAt === 'number' && Number.isFinite(o.createdAt) ? o.createdAt : Date.now(),
    status,
    ...(typeof o.answer === 'string' && o.answer ? { answer: o.answer } : {})
  }
}

function sanitizeMessage(raw: unknown): AiCopilotMessage | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.role !== 'user' && r.role !== 'assistant') return null
  if (typeof r.id !== 'string' || !r.id || typeof r.content !== 'string') return null
  const msg: AiCopilotMessage = {
    id: r.id,
    role: r.role,
    content: r.content.slice(0, MAX_MESSAGE_CONTENT_CHARS),
    createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now()
  }
  if (typeof r.thinking === 'string' && r.thinking) msg.thinking = r.thinking.slice(0, MAX_THINKING_CHARS)
  if (typeof r.thinkingSec === 'number' && Number.isFinite(r.thinkingSec)) msg.thinkingSec = r.thinkingSec
  if (typeof r.elapsedSec === 'number' && Number.isFinite(r.elapsedSec)) msg.elapsedSec = r.elapsedSec
  if (typeof r.model === 'string' && r.model) msg.model = r.model
  if (Array.isArray(r.toolTraces)) {
    const traces = r.toolTraces
      .slice(-MAX_TOOL_TRACES_PER_MESSAGE)
      .filter((t): t is NonNullable<AiCopilotMessage['toolTraces']>[number] => {
        if (!t || typeof t !== 'object') return false
        const o = t as Record<string, unknown>
        return typeof o.id === 'string' && typeof o.name === 'string' && typeof o.label === 'string'
      })
      .map(t => ({
        ...t,
        status: t.status === 'error' ? ('error' as const) : ('done' as const),
        ...(typeof t.outputPreview === 'string' ? { outputPreview: t.outputPreview.slice(0, MAX_TOOL_PREVIEW_CHARS) } : {})
      }))
    if (traces.length > 0) msg.toolTraces = traces
  }
  if (r.usage && typeof r.usage === 'object') {
    const u = r.usage as Record<string, unknown>
    const promptTokens = Math.max(0, Math.floor(Number(u.promptTokens) || 0))
    const completionTokens = Math.max(0, Math.floor(Number(u.completionTokens) || 0))
    const totalTokens = Math.max(promptTokens + completionTokens, Math.floor(Number(u.totalTokens) || 0))
    const cachedTokens = Math.max(0, Math.floor(Number(u.cachedTokens) || 0))
    if (totalTokens > 0) {
      msg.usage = {
        promptTokens,
        completionTokens,
        totalTokens,
        ...(cachedTokens > 0 ? { cachedTokens } : {}),
        ...(u.estimated ? { estimated: true } : {})
      }
    }
  }
  if (Array.isArray(r.approvals)) {
    const list = r.approvals.map(sanitizeApproval).filter((a): a is AiPendingApproval => a !== null)
    if (list.length > 0) msg.approvals = list
  }
  if (Array.isArray(r.questions)) {
    const list = r.questions.map(sanitizeQuestion).filter((q): q is AiUserQuestionPrompt => q !== null)
    if (list.length > 0) msg.questions = list
  }
  return msg
}

function sanitizeSession(raw: unknown): AiCopilotSession | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id.trim()) return null
  const messages = Array.isArray(r.messages)
    ? r.messages.map(sanitizeMessage).filter((m): m is AiCopilotMessage => m !== null).slice(-MAX_MESSAGES_PER_SESSION)
    : []
  const now = Date.now()
  const session: AiCopilotSession = {
    id: r.id.trim(),
    title: deriveTitle(messages, typeof r.title === 'string' ? r.title : undefined),
    messages,
    totalTokens: Math.max(0, Math.floor(Number(r.totalTokens) || 0)),
    createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : now
  }
  if (typeof r.compactedSummary === 'string' && r.compactedSummary.trim()) {
    session.compactedSummary = r.compactedSummary
  }
  if (typeof r.compactedUpToMessageId === 'string' && messages.some(m => m.id === r.compactedUpToMessageId)) {
    session.compactedUpToMessageId = r.compactedUpToMessageId
  }
  if (typeof r.compactedCount === 'number' && Number.isFinite(r.compactedCount) && r.compactedCount > 0) {
    session.compactedCount = Math.floor(r.compactedCount)
  }
  if (typeof r.cachedTokens === 'number' && Number.isFinite(r.cachedTokens) && r.cachedTokens > 0) {
    session.cachedTokens = Math.floor(r.cachedTokens)
  }
  if (typeof r.activeContextTokens === 'number' && Number.isFinite(r.activeContextTokens) && r.activeContextTokens >= 0) {
    session.activeContextTokens = Math.floor(r.activeContextTokens)
  }
  return session
}

export class CopilotSessionStore {
  private readonly filePath: string
  private cache: Record<string, AiCopilotSession> | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private async ensureLoaded(): Promise<Record<string, AiCopilotSession>> {
    if (this.cache) return this.cache
    try {
      const raw = await fs.readFile(this.filePath, 'utf-8')
      const parsed = JSON.parse(raw) as Partial<PersistedCopilotFile>
      const out: Record<string, AiCopilotSession> = {}
      if (parsed?.sessions && typeof parsed.sessions === 'object') {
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
    const entries = Object.entries(this.cache || {}).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
    const trimmed: Record<string, AiCopilotSession> = {}
    for (const [k, v] of entries.slice(0, MAX_SESSIONS)) {
      trimmed[k] = v
    }
    this.cache = trimmed
    const payload: PersistedCopilotFile = { version: 1, sessions: trimmed }

    const doWrite = async (): Promise<void> => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
      try {
        await fs.writeFile(tmp, JSON.stringify(payload), 'utf-8')
        await fs.rename(tmp, this.filePath)
      } catch (err) {
        await fs.unlink(tmp).catch(() => undefined)
        throw err
      }
    }
    this.writeChain = this.writeChain.then(doWrite, doWrite)
    await this.writeChain
  }

  async listSessions(): Promise<AiCopilotSessionMeta[]> {
    const map = await this.ensureLoaded()
    return Object.values(map)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(s => {
        const lastMsg = s.messages[s.messages.length - 1]
        const preview = lastMsg ? lastMsg.content.replace(/\s+/g, ' ').trim().slice(0, 48) : ''
        return {
          id: s.id,
          title: s.title,
          messageCount: s.messages.length,
          totalTokens: s.totalTokens,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          ...(preview ? { previewText: preview } : {})
        }
      })
  }

  async getSession(sessionId: string): Promise<AiCopilotSession | null> {
    if (!sessionId.trim()) return null
    const map = await this.ensureLoaded()
    const found = map[sessionId.trim()]
    if (!found) return null
    return {
      ...found,
      messages: found.messages.map(m => ({ ...m }))
    }
  }

  async createSession(title = '新对话'): Promise<AiCopilotSession> {
    const map = await this.ensureLoaded()
    const now = Date.now()
    const session: AiCopilotSession = {
      id: `cp_${now}_${Math.random().toString(36).slice(2, 7)}`,
      title: title.trim() || '新对话',
      messages: [],
      totalTokens: 0,
      createdAt: now,
      updatedAt: now
    }
    map[session.id] = session
    await this.persist()
    return session
  }

  async saveSession(session: AiCopilotSession): Promise<AiCopilotSession> {
    const map = await this.ensureLoaded()
    const clean = sanitizeSession({
      ...session,
      title: deriveTitle(session.messages, session.title),
      messages: session.messages.slice(-MAX_MESSAGES_PER_SESSION),
      updatedAt: Date.now()
    })
    if (!clean) throw new Error('无效的助手会话数据')
    map[clean.id] = clean
    await this.persist()
    return clean
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (!sessionId.trim()) return
    const map = await this.ensureLoaded()
    if (!(sessionId.trim() in map)) return
    delete map[sessionId.trim()]
    await this.persist()
  }

  /** 将会话安全回滚到指定消息之前（移除该消息及后续所有轮次，并维护压缩记忆一致性） */
  async rollbackToMessage(
    sessionId: string,
    messageId: string
  ): Promise<{ ok: boolean; session?: AiCopilotSession; restoredPrompt?: string; error?: string }> {
    const map = await this.ensureLoaded()
    const existing = map[sessionId.trim()]
    if (!existing) return { ok: false, error: '未找到指定会话' }
    const idx = existing.messages.findIndex(m => m.id === messageId)
    if (idx < 0) return { ok: false, error: '未找到目标消息节点' }

    const target = existing.messages[idx]
    const kept = existing.messages.slice(0, idx)
    const keepCompaction = Boolean(
      existing.compactedUpToMessageId && kept.some(m => m.id === existing.compactedUpToMessageId)
    )
    const nextSession: AiCopilotSession = {
      ...existing,
      messages: kept,
      compactedSummary: keepCompaction ? existing.compactedSummary : undefined,
      compactedUpToMessageId: keepCompaction ? existing.compactedUpToMessageId : undefined,
      compactedCount: keepCompaction ? existing.compactedCount : undefined,
      activeContextTokens: undefined,
      updatedAt: Date.now()
    }
    const saved = await this.saveSession(nextSession)
    return {
      ok: true,
      session: saved,
      restoredPrompt: target.role === 'user' ? target.content : ''
    }
  }

  /** 标记某次下载审批卡的任务已被撤回 */
  async markApprovalRolledBack(sessionId: string, approvalId: string): Promise<AiCopilotSession | null> {
    const map = await this.ensureLoaded()
    const existing = map[sessionId.trim()]
    if (!existing) return null
    let touched = false
    const messages = existing.messages.map(m => {
      if (!m.approvals?.length) return m
      const nextApprovals = m.approvals.map(a => {
        if (a.approvalId !== approvalId) return a
        touched = true
        return { ...a, rolledBack: true }
      })
      return { ...m, approvals: nextApprovals }
    })
    if (!touched) return existing
    return this.saveSession({ ...existing, messages })
  }

  async clearAll(): Promise<void> {
    this.cache = {}
    await this.persist()
  }
}

let defaultStore: CopilotSessionStore | null = null

export function getCopilotSessionStore(): CopilotSessionStore {
  if (!defaultStore) {
    defaultStore = new CopilotSessionStore(path.join(app.getPath('userData'), 'ai-copilot-sessions.json'))
  }
  return defaultStore
}
