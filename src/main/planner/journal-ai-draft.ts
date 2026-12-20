import type { AiProviderPreset, DailyJournalEntry, ScheduleEvent, TodoItem } from '../../shared/types'
import { resolveAiRuntimeConfig } from '../ai/connection-resolver'
import { normalizeMarkdownLatex, normalizeOpenAiCompletionsUrl } from '../ai/summarizer'
import { getAiUsageLedger } from '../ai/usage-ledger'
import { estimateTextTokens } from '../ai/lecture-agent'

export interface DraftJournalReviewInput {
  dateKey: string
  courses: ScheduleEvent[]
  todos: TodoItem[]
  existingEntry?: DailyJournalEntry | null
  provider?: AiProviderPreset
  endpointUrl?: string
  model?: string
}

/**
 * 基于当日真实课程表、已完成/待办作业与既有感想，调用 AI 起草一份平实紧凑的「今日学习复盘」草稿（绝不直接覆写用户原文）
 */
export async function generateDailyJournalReviewDraft(
  input: DraftJournalReviewInput
): Promise<{ ok: boolean; draftMarkdown?: string; model?: string; error?: string }> {
  const conn = await resolveAiRuntimeConfig({
    provider: input.provider,
    endpointUrl: input.endpointUrl,
    model: input.model
  })
  if (!conn.ok || !conn.endpointUrl || !conn.model) {
    return { ok: false, error: conn.error || 'AI 服务尚未就绪' }
  }

  const coursesLines = input.courses.slice(0, 20).map(ev => {
    const time = ev.startTime.slice(11, 16)
    const loc = ev.location && ev.location !== '不排教室' ? ` @ ${ev.location}` : ''
    return `- ${time ? `${time} ` : ''}${ev.courseName || ev.title}${loc}`
  })

  const completedTodos = input.todos.filter(t => t.completed).slice(0, 15)
  const pendingTodos = input.todos.filter(t => !t.completed).slice(0, 15)

  const contextLines: string[] = [
    `日期：${input.dateKey}`,
    '',
    `当日课程/活动（${coursesLines.length} 项）：`,
    ...(coursesLines.length > 0 ? coursesLines : ['- 无排课/讲座']),
    '',
    `已完成待办/作业（${completedTodos.length} 项）：`,
    ...(completedTodos.length > 0
      ? completedTodos.map(t => `- [x] ${t.courseName ? `[${t.courseName}] ` : ''}${t.title}`)
      : ['- 暂无']),
    '',
    `待推进或临近任务（${pendingTodos.length} 项）：`,
    ...(pendingTodos.length > 0
      ? pendingTodos.map(t => `- [ ] ${t.courseName ? `[${t.courseName}] ` : ''}${t.title}${t.dueAt ? ` (${t.dueAt})` : ''}`)
      : ['- 暂无'])
  ]

  if (input.existingEntry?.content?.trim()) {
    contextLines.push('', '用户已记下的片段（仅供衔接补充，勿重复照抄）：', input.existingEntry.content.trim().slice(0, 1200))
  }

  const systemPrompt =
    '你是上海交通大学学生的学习日记助手。请根据用户提供的当天真实课程表、已完成作业与待办事项，起草一段简洁、真诚、可作为今日学习复盘追加段落的 Markdown 笔记。\n' +
    '要求：\n' +
    '1. 仅输出可直接追加进日记的 Markdown 正文（建议包含「### 今日学习复盘」小标题、2~4 条关键收获或推进清单、1~2 条明日提醒/未完待续问题），不要任何客套开场白或结束语。\n' +
    '2. 严禁编造输入中不存在的课程、分数或事件。\n' +
    '3. 行文平实自然，控制在 120~260 字以内，不要空喊口号。'

  const userContent = contextLines.join('\n')
  const url = normalizeOpenAiCompletionsUrl(conn.endpointUrl)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 45_000)

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(conn.apiKey ? { Authorization: `Bearer ${conn.apiKey}` } : {})
      },
      body: JSON.stringify({
        model: conn.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent }
        ],
        stream: false,
        max_tokens: 900,
        temperature: 0.4
      }),
      signal: controller.signal
    })

    const rawText = await resp.text()
    if (!resp.ok) {
      return { ok: false, error: `生成复盘草稿失败 (HTTP ${resp.status}): ${rawText.slice(0, 160)}` }
    }
    const parsed = JSON.parse(rawText) as {
      choices?: Array<{ message?: { content?: string } }>
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      error?: { message?: string }
    }
    const content = parsed.choices?.[0]?.message?.content?.trim() || ''
    if (!content) {
      return { ok: false, error: parsed.error?.message || '模型返回空内容，请稍后重试' }
    }

    const cleanDraft = normalizeMarkdownLatex(content)
    const promptTokens = parsed.usage?.prompt_tokens ?? estimateTextTokens(systemPrompt + userContent)
    const completionTokens = parsed.usage?.completion_tokens ?? estimateTextTokens(cleanDraft)
    void getAiUsageLedger()
      .recordUsage({
        source: 'copilot',
        model: conn.model,
        promptTokens,
        completionTokens,
        totalTokens: parsed.usage?.total_tokens ?? promptTokens + completionTokens,
        estimated: !parsed.usage?.total_tokens
      })
      .catch(() => undefined)

    return { ok: true, draftMarkdown: cleanDraft, model: conn.model }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: /abort/i.test(msg) ? '生成今日复盘超时，请稍后再试' : msg
    }
  } finally {
    clearTimeout(timer)
  }
}
