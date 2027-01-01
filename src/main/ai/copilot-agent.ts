import type {
  AiCopilotMessage,
  AiPendingApproval,
  AiTokenUsage,
  AiToolTrace,
  AiToolTraceGroup,
  AiUserQuestionPrompt,
  CopilotPreferencesPatch,
  CopilotRefreshTarget,
  FeedbackModalPrefill,
  PendingJumpTarget
} from '../../shared/types'
import {
  ApprovalGate,
  QuestionGate,
  executeCopilotToolCall,
  getAppToolDefinition,
  getCopilotOpenAiTools,
  type AppToolRuntimeDeps,
  type AppToolSchema
} from './app-tool-registry'
import {
  KEEP_RECENT_MESSAGES,
  compactLectureConversation,
  estimateTextTokens,
  selectActiveWindowMessages,
  shouldCompactSession
} from './lecture-agent'
import { AI_CONTEXT_DEFAULTS } from '../../shared/config/defaults'
import {
  isLoopbackHostname,
  isValidAiEndpointUrl,
  normalizeMarkdownLatex,
  normalizeOpenAiCompletionsUrl
} from './summarizer'

interface OpenAiToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

type WorkingMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OpenAiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

interface StreamChunkPayload {
  choices?: Array<{
    finish_reason?: string | null
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      tool_calls?: Array<{
        index: number
        id?: string
        type?: string
        function?: { name?: string; arguments?: string }
      }>
    }
    message?: {
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      tool_calls?: OpenAiToolCall[]
    }
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    prompt_cache_hit_tokens?: number
    prompt_tokens_details?: {
      cached_tokens?: number
    }
  }
  error?: { message?: string }
}

export const MAX_COPILOT_TOOL_STEPS = 50
const MAX_TOOL_STEPS = MAX_COPILOT_TOOL_STEPS
const MAX_CONSECUTIVE_STALL_STEPS = 3
const MAX_TOOL_PREVIEW_CHARS = 500
const COPILOT_MAX_TOKENS = AI_CONTEXT_DEFAULTS.maxOutputTokens
const STREAM_IDLE_TIMEOUT_MS = 45_000

/** 将内部工具名归类为面向用户的任务阶段分组 */
export function classifyToolTraceGroup(toolName: string): AiToolTraceGroup {
  switch (toolName) {
    case 'query_schedule':
    case 'query_history_schedule':
    case 'query_todos':
    case 'query_journal':
    case 'fetch_jiaowu_schedule':
    case 'discover_campus_activities':
      return 'schedule'
    case 'list_cloud_drive':
    case 'search_cloud_drive':
    case 'list_cloud_trash':
    case 'get_transfer_status':
      return 'cloud'
    case 'navigate_app':
    case 'ask_user_question':
    case 'open_feedback_form':
    case 'open_local_path':
    case 'open_cloud_web':
    case 'check_app_update':
    case 'refresh_courses_or_schedule':
      return 'nav'
    case 'queue_download':
    case 'control_transfer':
    case 'maintain_transfers':
    case 'export_markdown_note':
    case 'export_lecture_transcript':
    case 'create_or_update_todo':
    case 'remove_todo':
    case 'append_daily_journal':
    case 'manage_journal':
    case 'download_cloud_entries':
    case 'upload_local_to_cloud':
    case 'manage_cloud_drive':
    case 'manage_local_files':
    case 'manage_resource_subscription':
    case 'summarize_lecture_note':
    case 'export_schedule_or_journal':
    case 'sync_planner_to_cloud':
    case 'update_app_preferences':
      return 'action'
    case 'list_courses':
    case 'get_course_items':
    case 'read_course_document':
    case 'check_daily_course_resources':
    case 'search_lecture_content':
    case 'get_canvas_assignment_detail':
    case 'get_canvas_announcements':
    case 'get_canvas_grades':
    case 'get_canvas_inbox':
    case 'get_canvas_course_extras':
    case 'query_resource_library':
    case 'list_local_downloads':
    case 'get_app_settings':
    case 'get_app_context':
    default:
      return 'course'
  }
}

function extractToolTargetSummary(toolName: string, args: Record<string, unknown>): string | undefined {
  const pick = (k: string): string => (typeof args[k] === 'string' ? args[k].trim() : '')
  switch (toolName) {
    case 'list_courses':
      return pick('query') || pick('platform') || undefined
    case 'get_course_items':
    case 'get_canvas_assignment_detail':
    case 'get_canvas_announcements':
    case 'get_canvas_grades':
    case 'get_canvas_course_extras':
      return pick('date') || pick('query') || (args.course_id ? `课程 #${String(args.course_id)}` : undefined)
    case 'get_canvas_inbox':
      return pick('query') || pick('scope') || undefined
    case 'read_course_document':
      return pick('rel_path') || pick('file_name') || pick('file_id') || undefined
    case 'check_daily_course_resources':
      return pick('date') || '今日'
    case 'search_lecture_content':
      return pick('query') || undefined
    case 'query_schedule':
      return pick('query') || pick('type') || undefined
    case 'query_history_schedule':
      return pick('start_date') ? `${pick('start_date')}~${pick('end_date')}` : pick('query') || undefined
    case 'discover_campus_activities':
      return pick('keyword') || pick('channel') || undefined
    case 'fetch_jiaowu_schedule':
      return pick('xnm') ? `${pick('xnm')}-${pick('xqm') || '全部'}` : undefined
    case 'query_todos':
      return pick('query') || pick('source') || undefined
    case 'query_journal':
      return pick('query') || pick('tag') || pick('start_date') || undefined
    case 'query_resource_library':
      return pick('query') || undefined
    case 'create_or_update_todo':
      return pick('title') || undefined
    case 'remove_todo':
      return pick('id') || undefined
    case 'append_daily_journal':
    case 'manage_journal':
      return pick('date_key') || pick('action') || undefined
    case 'upload_local_to_cloud':
      return pick('cloud_dest_dir') || undefined
    case 'maintain_transfers':
      return pick('action') || undefined
    case 'list_cloud_drive':
    case 'open_cloud_web':
      return pick('path') || '/'
    case 'search_cloud_drive':
      return pick('keyword') || undefined
    case 'list_local_downloads':
      return pick('sub_dir') || pick('query') || undefined
    case 'open_local_path':
    case 'manage_local_files':
      return pick('rel_path') || undefined
    case 'manage_cloud_drive':
      return pick('target_path') || pick('trash_id') || pick('action') || undefined
    case 'manage_resource_subscription':
      return pick('course_name') || pick('id') || pick('action') || undefined
    case 'summarize_lecture_note':
      return pick('lecture_title') || pick('course_name') || undefined
    case 'export_schedule_or_journal':
      return pick('target') || undefined
    case 'refresh_courses_or_schedule':
      return pick('target') || undefined
    case 'navigate_app':
      return pick('tab') || undefined
    case 'open_feedback_form':
      return pick('type') || undefined
    case 'queue_download':
      return pick('course_name') || undefined
    case 'export_markdown_note':
      return pick('file_name') || undefined
    case 'export_lecture_transcript':
      return pick('course_name') || pick('date') || undefined
    default:
      return undefined
  }
}

function buildToolOutputPreview(raw: string): string | undefined {
  const cleaned = String(raw || '').trim()
  if (!cleaned) return undefined
  if (cleaned.length <= MAX_TOOL_PREVIEW_CHARS) return cleaned
  return `${cleaned.slice(0, MAX_TOOL_PREVIEW_CHARS)}…`
}

/** 长循环内防护：当工作上下文接近 128k 阈值时，裁剪较早的工具输出，保留首条 system、当前 user 与最近 6 条消息 */
function trimWorkingToolOutputsIfNeeded(messages: WorkingMessage[]): void {
  const threshold = AI_CONTEXT_DEFAULTS.compactTriggerTokens
  if (estimateWorkingMessagesTokens(messages) <= threshold) return
  const preserveTail = 6
  const endIdx = Math.max(2, messages.length - preserveTail)
  for (let i = 1; i < endIdx; i++) {
    const msg = messages[i]
    if (msg.role === 'tool' && msg.content.length > 600) {
      msg.content = `${msg.content.slice(0, 600)}\n…（较早步骤的详细输出已自动精简以释放上下文空间）`
    }
  }
}

/** 清洗模型偶发泄漏到正文中的底层 DSML / XML 工具调用标记 */
export function stripLeakedToolMarkup(text: string): string {
  if (!text) return ''
  return text
    .replace(/<\s*[|｜]\s*DSML\s*[|｜][^>]*>[\s\S]*?<\s*\/\s*[|｜]\s*DSML\s*[|｜][^>]*>/gi, '')
    .replace(/<\s*\/?\s*[|｜]\s*DSML\s*[|｜][^>]*>/gi, '')
    .replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractUsageFromPayload(raw?: StreamChunkPayload['usage']): AiTokenUsage | undefined {
  if (!raw) return undefined
  const pt = Math.max(0, Math.floor(raw.prompt_tokens || 0))
  const ct = Math.max(0, Math.floor(raw.completion_tokens || 0))
  const tt = Math.max(pt + ct, Math.floor(raw.total_tokens || 0))
  if (tt <= 0) return undefined
  const cachedRaw = raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? 0
  const cachedTokens = Math.max(0, Math.floor(cachedRaw || 0))
  return {
    promptTokens: pt,
    completionTokens: ct,
    totalTokens: tt,
    ...(cachedTokens > 0 ? { cachedTokens } : {})
  }
}

function cleanLogValue(val: unknown): string {
  return String(val ?? '')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 140)
}

function linkAbortSignals(
  externalSignal: AbortSignal | undefined,
  internalController: AbortController
): () => void {
  if (!externalSignal) return () => undefined
  if (externalSignal.aborted) {
    internalController.abort(externalSignal.reason)
    return () => undefined
  }
  const onAbort = (): void => internalController.abort(externalSignal.reason)
  externalSignal.addEventListener('abort', onAbort, { once: true })
  return () => externalSignal.removeEventListener('abort', onAbort)
}

function isToolUnsupportedError(status: number, errMsg: string): boolean {
  if (status < 400 || status >= 500) return false
  return /tool|function_call|functions|unsupported|not\s+support|unrecognized.*tools|invalid.*tools/i.test(errMsg)
}

function isStreamOptionsUnsupportedError(status: number, errMsg: string): boolean {
  if (status < 400 || status >= 500) return false
  return /stream_options|include_usage/i.test(errMsg)
}

export function buildCopilotSystemPrompt(
  deps: AppToolRuntimeDeps,
  compactedSummary?: string,
  customSystemPrompt?: string
): string {
  const snap = deps.getSnapshot()
  const nowStr = new Date().toLocaleString('zh-CN', { hour12: false })
  const baseRole = customSystemPrompt?.trim()
    ? customSystemPrompt.trim()
    : '你是上海交通大学课程下载器内置的全功能「AI 助手」，能够安全查询与自动化操作应用各模块：包括 Canvas/旁听/CNMOOC 课程、课件与作业详情、教务实时课表与日程待办、每日日记与手账导出、资料库自动订阅与查漏补缺、课堂 AI 总结笔记生成、交大云盘全管理（搜索/下载/新建目录/重命名/移动/回收站还原与移入）、课程下载目录整理与回收站清理、应用外观及非敏感设置调节、以及脱敏诊断反馈起草。'

  const contextLines = [
    `- 当前时间：${nowStr}`,
    `- 当前所在页面：${snap.activeTab}`,
    `- 登录状态：${snap.loggedIn ? `已登录（${snap.accountName || '交大用户'}）` : '未登录'}`,
    `- 当前配置概览：主题=${snap.theme === 'light' ? '浅色' : '深色'}｜下载目录=${snap.localDestRoot || '系统默认下载目录/SJTU课程'}｜下载去向=${snap.downloadMode || 'local'}`,
    `- 已缓存数据：Canvas ${snap.canvasCourses.length} 门｜旁听 ${snap.auditedCourses.length} 门｜CNMOOC ${snap.cnmoocCourses.length} 门｜日程 ${snap.scheduleEvents.length} 条｜个人待办 ${(snap.manualTodos || []).length} 条｜每日日记 ${(snap.journalEntries || []).length} 篇｜云盘${snap.cloudConnected ? '已连接' : '未连接'}`
  ]

  const guardrails = [
    '安全与交互铁律：',
    '- L0 只读工具与页面导航/定位工具可直接按需调用；不要用完全相同的参数重复调用同一个工具。',
    '- 所有写入、文件删改、目录调整、资料库订阅变更、生成总结笔记、导出、云盘操作与设置修改工具，均需经用户点击确认卡批准后才会实际执行；涉及移入回收站、文件移动或移除订阅的高危动作会自动弹出红色高危确认卡。',
    '- 删除操作一律仅移入系统回收站或云盘回收站，绝不彻底粉碎；本地文件整理严格限定在课程下载目录内部，设置课程下载目录时绝不可与系统盘根目录、Windows/Program Files、AppData 或桌面/下载根目录重合。',
    '- 当用户向你描述应用 Bug、报错或功能建议并希望反馈时，可先调用 `get_sanitized_logs` 排查近期脱敏运行日志，再调用 `open_feedback_form` 自动归纳问题类型、现象描述与复现步骤并弹出预填好的反馈窗口。',
    '- 当需求有多个候选对象或歧义（如多门同名课程、下载全部还是部分讲义、目录待定）时，优先调用 `ask_user_question` 弹出清晰选项卡片让用户点选，而不是盲猜。',
    '- 若用户拒绝或取消了某项审批，请尊重用户决定，不要反复再次触发同一操作。',
    '- 绝不索取、读取或输出密码、Cookie、JWT Token、API Key，也不得尝试执行终端或系统脚本命令；无法通过工具确认的事实请如实告知。',
    '- 效率与查询策略：当用户询问「今天/某天的课视频和字幕有了吗、有没有下载/备份」时，优先只调用一次 `check_daily_course_resources`（一次并发核查线上、逐字稿/导图/PPT、本地、云盘、传输中心与资源库），不要再拆成十几次重复的 `get_course_items`、`search_cloud_drive` 或目录遍历。查询单门课资源时优先指定 `kind`（`video` / `file` / `assignment`）跳过无关扫描，不要用不同关键词反复调用 `get_course_items`（主进程已分路缓存 5 分钟；仅在用户明确要求刷新最新上线状态时传 `force_refresh: true`）。查询某讲次逐字稿时，`search_lecture_content` 默认只拉取逐字稿与概要并支持 `start_index`/`count` 翻页（仅当需要 PPT 文字时在 `sections` 中加入 `ppt`）。需要查看历史学期课表、往期考试或已结课作业时直接调用 `query_history_schedule`；阅读课件 PDF/Word/TXT 正文直接调用 `read_course_document`。',
    '- 下载与导出规范：`queue_download` 已支持 Canvas 课件、课堂视频、单元视频、PPT 课件 PDF、作业归档、官方概要 Word、旁听视频/PPT 与好大学在线课程；如需导出完整 `.srt` 外挂字幕与完整 `.md` 逐字稿笔记，仍必须调用 `export_lecture_transcript`（严禁把 `search_lecture_content` 的节选塞进 `export_markdown_note`）。',
    '- 回复格式规范：面向用户严禁输出 `vod_*`、`file_*`、`asg_*`、`ENOENT`、`404` 等内部标识或系统错误码。核查某天课程资源时，用「简明结论 + 表格（课程 / 时间 / 录播讲数与时段 / 逐字稿·导图·PPT 数量 / 本地与云盘状态）+ 当日截止作业提醒（明确标注已提交/未提交/已评分）+ 明确的下一步下载选项」回复，直接、干净、不啰嗦排障过程。',
    '- 所有数学与物理公式一律使用标准 Markdown LaTeX：行内 `$...$`，独立块 `$$...$$`；回答简洁、直接、结构清晰，严禁输出任何原始 XML/DSML 工具调用标记。'
  ].join('\n')

  const parts = [baseRole, `当前应用状态：\n${contextLines.join('\n')}`, guardrails]
  if (compactedSummary?.trim()) {
    parts.push(`【较早对话记忆摘要（已自动压缩，请保持上下文连续）】\n${compactedSummary.trim()}`)
  }
  return parts.join('\n\n')
}

async function callCopilotStreamStep(opts: {
  endpointUrl: string
  model: string
  apiKey: string
  messages: WorkingMessage[]
  tools?: AppToolSchema[]
  includeStreamUsage?: boolean
  maxTokensOverride?: number
  signal?: AbortSignal
  onThinking?: (chunk: string) => void
  onDelta?: (chunk: string) => void
}): Promise<{
  ok: boolean
  content: string
  thinking: string
  toolCalls: OpenAiToolCall[]
  finishReason: string | null
  usage?: AiTokenUsage
  httpStatus?: number
  error?: string
}> {
  const targetUrl = normalizeOpenAiCompletionsUrl(opts.endpointUrl)
  if (!targetUrl || !isValidAiEndpointUrl(targetUrl)) {
    return { ok: false, content: '', thinking: '', toolCalls: [], finishReason: null, error: '接口地址无效' }
  }
  const trimmedKey = opts.apiKey.trim()
  let isLoopbackTarget = false
  try {
    isLoopbackTarget = isLoopbackHostname(new URL(targetUrl).hostname)
  } catch {
    isLoopbackTarget = false
  }
  if (!trimmedKey && !isLoopbackTarget) {
    return { ok: false, content: '', thinking: '', toolCalls: [], finishReason: null, error: '请先配置并保存访问密钥' }
  }

  const controller = new AbortController()
  const unlink = linkAbortSignals(opts.signal, controller)
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const resetTimer = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, STREAM_IDLE_TIMEOUT_MS)
  }
  resetTimer()

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream'
    }
    if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`

    const bodyObj: Record<string, unknown> = {
      model: opts.model.trim(),
      messages: opts.messages,
      max_tokens: opts.maxTokensOverride ?? COPILOT_MAX_TOKENS,
      temperature: 0.3,
      stream: true
    }
    if (opts.includeStreamUsage !== false) {
      bodyObj.stream_options = { include_usage: true }
    }
    if (opts.tools && opts.tools.length > 0) {
      bodyObj.tools = opts.tools
      bodyObj.tool_choice = 'auto'
    }

    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyObj),
      signal: controller.signal
    })

    if (!resp.ok) {
      const rawText = await resp.text()
      let apiErr = rawText.slice(0, 220)
      try {
        const parsed = JSON.parse(rawText) as StreamChunkPayload
        if (parsed?.error?.message) apiErr = parsed.error.message
      } catch {
        /* ignore */
      }
      return {
        ok: false,
        content: '',
        thinking: '',
        toolCalls: [],
        finishReason: null,
        httpStatus: resp.status,
        error: `模型接口返回 HTTP ${resp.status}: ${apiErr || '请求失败'}`
      }
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase()
    const isSse = Boolean(resp.body) && !contentType.includes('application/json')

    if (!isSse) {
      const rawText = await resp.text()
      const parsed = JSON.parse(rawText) as StreamChunkPayload
      const choice = parsed?.choices?.[0]
      const thinking = choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? ''
      const content = choice?.message?.content ?? ''
      const toolCalls = Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : []
      if (thinking) opts.onThinking?.(thinking)
      if (content) opts.onDelta?.(content)
      const usage = extractUsageFromPayload(parsed?.usage)
      return {
        ok: true,
        content,
        thinking,
        toolCalls,
        finishReason: choice?.finish_reason ?? null,
        usage
      }
    }

    const reader = resp.body!.getReader()
    const decoder = new TextDecoder('utf-8')
    let lineBuffer = ''
    let fullContent = ''
    let fullThinking = ''
    let finishReason: string | null = null
    let usage: AiTokenUsage | undefined
    const toolMap = new Map<number, { id: string; name: string; arguments: string }>()

    const processLine = (rawLine: string): boolean => {
      const line = rawLine.trim()
      if (!line || line.startsWith(':') || !line.startsWith('data:')) return false
      const payloadStr = line.slice(5).trim()
      if (payloadStr === '[DONE]') return true
      try {
        const chunk = JSON.parse(payloadStr) as StreamChunkPayload
        if (chunk.error?.message) throw new Error(chunk.error.message)

        const parsedUsage = extractUsageFromPayload(chunk.usage)
        if (parsedUsage) {
          usage = parsedUsage
        }

        const choice = chunk.choices?.[0]
        if (!choice) return false
        if (choice.finish_reason) finishReason = choice.finish_reason

        const reasoningPiece =
          choice.delta?.reasoning_content ??
          choice.delta?.reasoning ??
          choice.message?.reasoning_content ??
          choice.message?.reasoning ??
          ''
        if (reasoningPiece) {
          fullThinking += reasoningPiece
          opts.onThinking?.(reasoningPiece)
        }

        const deltaToolCalls = choice.delta?.tool_calls
        if (Array.isArray(deltaToolCalls)) {
          for (const tc of deltaToolCalls) {
            const idx = typeof tc.index === 'number' ? tc.index : 0
            const cur = toolMap.get(idx) || {
              id: tc.id || `call_${idx}_${Date.now()}`,
              name: '',
              arguments: ''
            }
            if (tc.id) cur.id = tc.id
            if (tc.function?.name) cur.name += tc.function.name
            if (tc.function?.arguments) cur.arguments += tc.function.arguments
            toolMap.set(idx, cur)
          }
        }

        const piece = choice.delta?.content ?? choice.message?.content ?? ''
        if (piece) {
          fullContent += piece
          opts.onDelta?.(piece)
        }
      } catch (err) {
        if (err instanceof SyntaxError) return false
        throw err
      }
      return false
    }

    let streamEnded = false
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) {
          streamEnded = true
          break
        }
        resetTimer()
        lineBuffer += decoder.decode(value, { stream: true })
        let nl = lineBuffer.indexOf('\n')
        while (nl >= 0) {
          const line = lineBuffer.slice(0, nl)
          lineBuffer = lineBuffer.slice(nl + 1)
          if (processLine(line)) {
            streamEnded = true
            await reader.cancel().catch(() => undefined)
            lineBuffer = ''
            break
          }
          nl = lineBuffer.indexOf('\n')
        }
        if (streamEnded) break
      }
      lineBuffer += decoder.decode()
      if (lineBuffer.trim()) {
        for (const rem of lineBuffer.split(/\r?\n/)) {
          if (processLine(rem)) break
        }
      }
    } finally {
      if (!streamEnded) {
        await reader.cancel().catch(() => undefined)
      }
      reader.releaseLock()
    }

    const toolCalls: OpenAiToolCall[] = Array.from(toolMap.entries())
      .sort((a, b) => a[0] - b[0])
      .filter(([, tc]) => tc.name.trim().length > 0)
      .map(([, tc]) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name.trim(), arguments: tc.arguments || '{}' }
      }))

    return {
      ok: true,
      content: fullContent,
      thinking: fullThinking,
      toolCalls,
      finishReason,
      usage
    }
  } catch (err) {
    if (opts.signal?.aborted) {
      return { ok: false, content: '', thinking: '', toolCalls: [], finishReason: null, error: '已取消生成' }
    }
    if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
      return { ok: false, content: '', thinking: '', toolCalls: [], finishReason: null, error: '模型响应超时，请稍后重试' }
    }
    return {
      ok: false,
      content: '',
      thinking: '',
      toolCalls: [],
      finishReason: null,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (timer) clearTimeout(timer)
    unlink()
  }
}

function estimateWorkingMessagesTokens(messages: WorkingMessage[]): number {
  let sum = 0
  for (const m of messages) {
    if (typeof m.content === 'string') sum += estimateTextTokens(m.content)
    sum += 12
  }
  return sum
}

/** 运行一轮主页 Copilot Agent 对话（L0 自动只读 + L1 审批闸门 + 自动上下文压缩 + Token 计量） */
export async function runCopilotAgentTurn(opts: {
  endpointUrl: string
  model: string
  apiKey: string
  deps: AppToolRuntimeDeps
  approvalGate: ApprovalGate
  questionGate?: QuestionGate
  history: AiCopilotMessage[]
  userMessage: string
  compactedSummary?: string
  compactedUpToMessageId?: string
  customSystemPrompt?: string
  signal?: AbortSignal
  onStatus?: (status: string) => void
  onThinking?: (chunk: string) => void
  onToolTrace?: (trace: AiToolTrace) => void
  onApprovalRequired?: (approval: AiPendingApproval) => void
  onApprovalResolved?: (approval: AiPendingApproval) => void
  onQuestionRequired?: (prompt: AiUserQuestionPrompt) => void
  onQuestionResolved?: (prompt: AiUserQuestionPrompt) => void
  onNavigate?: (target: PendingJumpTarget) => void
  onFeedbackPrefill?: (prefill: FeedbackModalPrefill) => void
  onPreferencesUpdated?: (patch: CopilotPreferencesPatch) => void
  onRefreshTriggered?: (target: CopilotRefreshTarget) => void
  onDelta?: (chunk: string) => void
  onCompacted?: (summary: string, upToMessageId: string) => void
}): Promise<{
  ok: boolean
  content?: string
  thinking?: string
  thinkingSec?: number
  elapsedSec?: number
  toolTraces: AiToolTrace[]
  approvals: AiPendingApproval[]
  questions: AiUserQuestionPrompt[]
  usage: AiTokenUsage
  compactedSummary?: string
  compactedUpToMessageId?: string
  compactedJustNow?: boolean
  error?: string
}> {
  let activeCompactedSummary = opts.compactedSummary
  let activeCompactedUpToId = opts.compactedUpToMessageId
  let compactedJustNow = false

  // 1. 长对话自动压缩（复用 Pi / Hermes Compaction 策略）
  if (shouldCompactSession(opts.history, activeCompactedUpToId)) {
    opts.onStatus?.('正在整理较早对话记忆…')
    const compacted = await compactLectureConversation({
      endpointUrl: opts.endpointUrl,
      model: opts.model,
      apiKey: opts.apiKey,
      messages: opts.history,
      existingSummary: activeCompactedSummary,
      existingUpToMessageId: activeCompactedUpToId,
      signal: opts.signal
    })
    if (compacted.ok && compacted.summary && compacted.upToMessageId) {
      activeCompactedSummary = compacted.summary
      activeCompactedUpToId = compacted.upToMessageId
      compactedJustNow = true
      opts.onCompacted?.(compacted.summary, compacted.upToMessageId)
    }
  }

  const activeWindow = selectActiveWindowMessages(opts.history, activeCompactedUpToId)
  const workingMessages: WorkingMessage[] = [
    {
      role: 'system',
      content: buildCopilotSystemPrompt(opts.deps, activeCompactedSummary, opts.customSystemPrompt)
    },
    ...activeWindow.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: opts.userMessage }
  ]

  const tools = getCopilotOpenAiTools()
  let useTools = true
  let includeStreamUsage = true
  const startedAt = Date.now()
  console.log(
    `[copilot] 开始对话 model=${cleanLogValue(opts.model)} history=${opts.history.length} activeWindow=${activeWindow.length} compacted=${Boolean(activeCompactedSummary)}`
  )
  let firstContentAt: number | null = null
  let totalThinking = ''
  const toolTraces: AiToolTrace[] = []
  const approvals: AiPendingApproval[] = []
  const questions: AiUserQuestionPrompt[] = []
  let accPromptTokens = 0
  let accCompletionTokens = 0
  let accCachedTokens = 0
  let anyEstimated = false
  const seenToolInvocations = new Set<string>()
  let consecutiveStallSteps = 0
  let loopBroken = false

  const buildAccumulatedUsage = (): AiTokenUsage => ({
    promptTokens: accPromptTokens,
    completionTokens: accCompletionTokens,
    totalTokens: accPromptTokens + accCompletionTokens,
    ...(accCachedTokens > 0 ? { cachedTokens: accCachedTokens } : {}),
    ...(anyEstimated ? { estimated: true } : {})
  })

  for (let step = 0; step <= MAX_TOOL_STEPS; step++) {
    trimWorkingToolOutputsIfNeeded(workingMessages)
    const allowToolsThisStep = useTools && !loopBroken && step < MAX_TOOL_STEPS
    if (!allowToolsThisStep && (step === MAX_TOOL_STEPS || loopBroken)) {
      workingMessages.push({
        role: 'system',
        content: loopBroken
          ? '连续多次工具调用未获得新进展，请立即基于目前查到的信息用简洁中文回复用户或说明限制，严禁继续输出任何工具调用标签或 DSML 代码。'
          : '本轮工具调用步数已达上限，请直接用简洁中文总结目前查到的结果或提示用户下一步，严禁输出任何工具调用标签或 DSML 代码。'
      })
    }
    const stepRes = await callCopilotStreamStep({
      endpointUrl: opts.endpointUrl,
      model: opts.model,
      apiKey: opts.apiKey,
      messages: workingMessages,
      tools: allowToolsThisStep ? tools : undefined,
      includeStreamUsage,
      signal: opts.signal,
      onThinking: chunk => {
        totalThinking += chunk
        opts.onThinking?.(chunk)
      },
      onDelta: chunk => {
        if (firstContentAt === null) firstContentAt = Date.now()
        // 避免把正在流式吐出的裸 DSML 标记渲染到界面
        if (/DSML\s*[|｜]/i.test(chunk)) return
        opts.onDelta?.(chunk)
      }
    })

    if (!stepRes.ok) {
      if (includeStreamUsage && isStreamOptionsUnsupportedError(stepRes.httpStatus || 0, stepRes.error || '')) {
        includeStreamUsage = false
        step -= 1
        continue
      }
      if (allowToolsThisStep && step === 0 && isToolUnsupportedError(stepRes.httpStatus || 0, stepRes.error || '')) {
        console.warn(`[copilot] 当前模型不支持 tools，降级为纯对话模式: ${cleanLogValue(stepRes.error)}`)
        useTools = false
        step -= 1
        continue
      }
      return {
        ok: false,
        toolTraces,
        approvals,
        questions,
        usage: buildAccumulatedUsage(),
        compactedSummary: activeCompactedSummary,
        compactedUpToMessageId: activeCompactedUpToId,
        compactedJustNow,
        error: stepRes.error || 'AI 助手响应失败'
      }
    }

    if (stepRes.usage && stepRes.usage.totalTokens > 0) {
      accPromptTokens += stepRes.usage.promptTokens
      accCompletionTokens += stepRes.usage.completionTokens
      if (stepRes.usage.cachedTokens) accCachedTokens += stepRes.usage.cachedTokens
    } else {
      anyEstimated = true
      accPromptTokens += estimateWorkingMessagesTokens(workingMessages)
      accCompletionTokens += estimateTextTokens(stepRes.content + stepRes.thinking)
    }

    if (stepRes.toolCalls.length > 0 && allowToolsThisStep) {
      workingMessages.push({
        role: 'assistant',
        content: stripLeakedToolMarkup(stepRes.content) || null,
        tool_calls: stepRes.toolCalls
      })

      let stepHadFreshSuccess = false
      const preparedCalls: Array<{
        tc: OpenAiToolCall
        parsedArgs: Record<string, unknown>
        traceId: string
        group: AiToolTraceGroup
        target?: string
        isParallelRead: boolean
        dedupMessage?: string
      }> = []

      for (const tc of stepRes.toolCalls) {
        let parsedArgs: Record<string, unknown> = {}
        try {
          const raw = JSON.parse(tc.function.arguments || '{}') as unknown
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            parsedArgs = raw as Record<string, unknown>
          }
        } catch {
          parsedArgs = {}
        }

        const dedupKey = `${tc.function.name}:${JSON.stringify(parsedArgs)}`
        if (
          seenToolInvocations.has(dedupKey) &&
          tc.function.name !== 'queue_download' &&
          tc.function.name !== 'control_transfer' &&
          tc.function.name !== 'ask_user_question' &&
          tc.function.name !== 'get_transfer_status'
        ) {
          preparedCalls.push({
            tc,
            parsedArgs,
            traceId: '',
            group: 'course',
            isParallelRead: false,
            dedupMessage:
              '本轮已使用完全相同的参数查询过该工具，请直接复用前文返回的数据，或直接调用 queue_download 发起审批 / 用自然语言回答用户。'
          })
          continue
        }
        seenToolInvocations.add(dedupKey)

        const traceId = tc.id || `tool_${Date.now()}_${toolTraces.length + preparedCalls.length}`
        const group = classifyToolTraceGroup(tc.function.name)
        const target = extractToolTargetSummary(tc.function.name, parsedArgs)
        const def = getAppToolDefinition(tc.function.name)
        const runningLabel = def ? def.label(parsedArgs) : `正在执行 ${tc.function.name}`
        opts.onToolTrace?.({
          id: traceId,
          name: tc.function.name,
          label: runningLabel,
          status: 'running',
          step: step + 1,
          group,
          ...(target ? { target } : {})
        })

        preparedCalls.push({
          tc,
          parsedArgs,
          traceId,
          group,
          target,
          isParallelRead: def?.tier === 'L0_READ'
        })
      }

      const executeSinglePrepared = async (
        entry: (typeof preparedCalls)[number]
      ): Promise<{
        entry: (typeof preparedCalls)[number]
        exec: Awaited<ReturnType<typeof executeCopilotToolCall>>
        durationMs: number
      }> => {
        const toolStartAt = Date.now()
        const exec = await executeCopilotToolCall({
          name: entry.tc.function.name,
          args: entry.parsedArgs,
          deps: opts.deps,
          approvalGate: opts.approvalGate,
          questionGate: opts.questionGate,
          signal: opts.signal,
          onNavigate: opts.onNavigate,
          onFeedbackPrefill: opts.onFeedbackPrefill,
          onPreferencesUpdated: opts.onPreferencesUpdated,
          onRefreshTriggered: opts.onRefreshTriggered,
          onApprovalRequired: opts.onApprovalRequired,
          onApprovalResolved: opts.onApprovalResolved,
          onQuestionRequired: opts.onQuestionRequired,
          onQuestionResolved: opts.onQuestionResolved
        })
        return { entry, exec, durationMs: Math.max(0, Date.now() - toolStartAt) }
      }

      // 并发执行同轮内彼此独立的 L0_READ 只读工具（上限 4），L0_NAV / L1_CONFIRM 保持顺序执行
      const resultsByIndex = new Array<Awaited<ReturnType<typeof executeSinglePrepared>> | undefined>(
        preparedCalls.length
      )
      const parallelIndices = preparedCalls
        .map((entry, idx) => (!entry.dedupMessage && entry.isParallelRead ? idx : -1))
        .filter(idx => idx >= 0)

      if (parallelIndices.length > 0) {
        const PARALLEL_READ_CONCURRENCY = 4
        let cursor = 0
        await Promise.all(
          Array.from({ length: Math.min(PARALLEL_READ_CONCURRENCY, parallelIndices.length) }, async () => {
            while (cursor < parallelIndices.length) {
              const targetIdx = parallelIndices[cursor++]
              resultsByIndex[targetIdx] = await executeSinglePrepared(preparedCalls[targetIdx])
            }
          })
        )
      }

      for (let idx = 0; idx < preparedCalls.length; idx++) {
        const entry = preparedCalls[idx]
        if (entry.dedupMessage) {
          workingMessages.push({
            role: 'tool',
            tool_call_id: entry.tc.id,
            content: entry.dedupMessage
          })
          continue
        }
        const outcome = resultsByIndex[idx] ?? (await executeSinglePrepared(entry))
        const { exec, durationMs } = outcome

        if (exec.ok) {
          stepHadFreshSuccess = true
        }
        if (exec.approval) {
          approvals.push(exec.approval)
        }
        if (exec.question) {
          questions.push(exec.question)
        }

        const outputPreview = buildToolOutputPreview(exec.output)
        const doneTrace: AiToolTrace = {
          id: entry.traceId,
          name: entry.tc.function.name,
          label: exec.label,
          status: exec.ok ? 'done' : 'error',
          step: step + 1,
          group: entry.group,
          ...(entry.target ? { target: entry.target } : {}),
          ...(outputPreview ? { outputPreview } : {}),
          durationMs
        }
        toolTraces.push(doneTrace)
        opts.onToolTrace?.(doneTrace)

        console.log(
          `[copilot] tool=${cleanLogValue(entry.tc.function.name)} ok=${exec.ok} dur=${durationMs}ms label="${cleanLogValue(exec.label)}"`
        )

        workingMessages.push({
          role: 'tool',
          tool_call_id: entry.tc.id,
          content: exec.output
        })
      }

      if (stepHadFreshSuccess) {
        consecutiveStallSteps = 0
      } else {
        consecutiveStallSteps += 1
        if (consecutiveStallSteps >= MAX_CONSECUTIVE_STALL_STEPS) {
          loopBroken = true
          console.warn(`[copilot] 连续 ${consecutiveStallSteps} 步重复或失败，触发智能熔断并要求收尾总结`)
        }
      }
      continue
    }

    const cleanedContent = stripLeakedToolMarkup(stepRes.content)
    const finalContent = normalizeMarkdownLatex(cleanedContent)
    const usage = buildAccumulatedUsage()

    if (!finalContent) {
      // 如果模型刚才只吐出了裸 DSML 标记导致清洗后为空，自动给出友好兜底而不是报空错或漏乱码
      if (/DSML\s*[|｜]/i.test(stepRes.content) && step < MAX_TOOL_STEPS) {
        workingMessages.push({
          role: 'system',
          content: '请不要输出任何 DSML 或 XML 标记，直接用自然语言回答用户。'
        })
        continue
      }
      return {
        ok: false,
        toolTraces,
        approvals,
        questions,
        usage,
        compactedSummary: activeCompactedSummary,
        compactedUpToMessageId: activeCompactedUpToId,
        compactedJustNow,
        error: '模型返回内容为空或格式异常，请重试或切换其他模型'
      }
    }

    const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
    const thinkingSec =
      totalThinking.length > 0 && firstContentAt !== null
        ? Math.max(1, Math.round((firstContentAt - startedAt) / 1000))
        : undefined

    console.log(
      `[copilot] 本轮完成 total=${Date.now() - startedAt}ms steps=${step + 1} tools=${toolTraces.length} approvals=${approvals.length} questions=${questions.length} tokens=${usage.totalTokens}${usage.cachedTokens ? `(cache=${usage.cachedTokens})` : ''}${usage.estimated ? '(est)' : ''}`
    )

    return {
      ok: true,
      content: finalContent,
      thinking: totalThinking || undefined,
      thinkingSec,
      elapsedSec,
      toolTraces,
      approvals,
      questions,
      usage,
      compactedSummary: activeCompactedSummary,
      compactedUpToMessageId: activeCompactedUpToId,
      compactedJustNow
    }
  }

  return {
    ok: false,
    toolTraces,
    approvals,
    questions,
    usage: buildAccumulatedUsage(),
    compactedSummary: activeCompactedSummary,
    compactedUpToMessageId: activeCompactedUpToId,
    compactedJustNow,
    error: '工具调用步数超出上限，请简化问题后重试'
  }
}

/** 供用户从右下角上下文浮层手动触发一次对话记忆整理 */
export async function compactCopilotSessionNow(opts: {
  endpointUrl: string
  model: string
  apiKey: string
  messages: AiCopilotMessage[]
  existingSummary?: string
  existingUpToMessageId?: string
  signal?: AbortSignal
}): Promise<{ ok: boolean; summary?: string; upToMessageId?: string; error?: string }> {
  const active = selectActiveWindowMessages(opts.messages, opts.existingUpToMessageId)
  if (active.length <= 2) {
    return { ok: false, error: '当前活动上下文较短，暂无需整理记忆' }
  }
  const toCompact = active.slice(0, Math.max(1, active.length - 2))
  const syntheticRecent = active.slice(toCompact.length)
  // 若活动消息足够长，复用标准 compactLectureConversation；若较短（3–KEEP_RECENT_MESSAGES 条），保留最后 2 条压缩其余
  if (active.length > KEEP_RECENT_MESSAGES) {
    const r = await compactLectureConversation({
      endpointUrl: opts.endpointUrl,
      model: opts.model,
      apiKey: opts.apiKey,
      messages: opts.messages,
      existingSummary: opts.existingSummary,
      existingUpToMessageId: opts.existingUpToMessageId,
      signal: opts.signal
    })
    return r.ok ? r : { ok: false, error: '记忆整理失败，请稍后重试' }
  }
  const transcript = toCompact
    .map(m => `${m.role === 'user' ? '同学' : '助手'}：${m.content.slice(0, 2000)}`)
    .join('\n\n')
  const prompt = opts.existingSummary?.trim()
    ? `【已有记忆】\n${opts.existingSummary.trim()}\n\n【新增待整理对话】\n${transcript}`
    : transcript
  const res = await callCopilotStreamStep({
    endpointUrl: opts.endpointUrl,
    model: opts.model,
    apiKey: opts.apiKey,
    includeStreamUsage: false,
    maxTokensOverride: AI_CONTEXT_DEFAULTS.compactSummaryMaxTokens,
    signal: opts.signal,
    messages: [
      {
        role: 'system',
        content: '请将以下对话提炼为精炼的中文记忆摘要（不超过 500 字），保留关键课程、偏好、已查结论与待办。只输出摘要正文。'
      },
      { role: 'user', content: prompt }
    ]
  })
  const clean = normalizeMarkdownLatex(stripLeakedToolMarkup(res.content))
  if (!res.ok || !clean || syntheticRecent.length === 0) {
    return { ok: false, error: res.error || '记忆整理失败' }
  }
  return {
    ok: true,
    summary: clean,
    upToMessageId: toCompact[toCompact.length - 1].id
  }
}
