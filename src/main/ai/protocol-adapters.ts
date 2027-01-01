import { randomUUID } from 'node:crypto'

/** 根据实时模型列表把 Claude / 通用别名映射为可用的本地模型名 */
export function resolveMappedModel(requestedModel: string | undefined, availableModels: string[]): string {
  const trimmed = (requestedModel || '').trim()
  if (availableModels.length === 0) {
    return trimmed
  }
  const exact = availableModels.find(m => m.toLowerCase() === trimmed.toLowerCase())
  if (exact) return exact

  const lower = trimmed.toLowerCase()
  const pickFast = (): string =>
    availableModels.find(m => /qwen.*flash/i.test(m)) ||
    availableModels.find(m => /flash|mini|lite/i.test(m)) ||
    availableModels[0]
  const pickStrong = (): string =>
    availableModels.find(m => /qwen4|qwen3\.8-max|deepseek.*pro/i.test(m)) ||
    availableModels.find(m => /max|pro/i.test(m)) ||
    availableModels[0]

  if (!lower || lower.includes('haiku') || lower.includes('mini') || lower.includes('nano')) {
    return pickFast()
  }
  if (lower.includes('claude') || lower.includes('sonnet') || lower.includes('opus') || lower.startsWith('gpt-')) {
    return pickStrong()
  }
  return trimmed
}

function stripAnthropicBillingHeader(text: string): string {
  if (!text.startsWith('x-anthropic-billing-header:')) return text
  const idx = text.indexOf('\n')
  if (idx === -1) return ''
  return text.slice(idx + 1).replace(/^[\r\n]+/, '')
}

function splitAnthropicCacheUsage(
  totalPromptTokens: number,
  cachedTokens?: number | null
): { inputTokens: number; cacheReadInputTokens?: number } {
  const totalIn = Math.max(0, Math.floor(totalPromptTokens || 0))
  if (!cachedTokens || cachedTokens <= 0 || totalIn <= 0) {
    return { inputTokens: totalIn }
  }
  const cacheRead = Math.min(Math.floor(cachedTokens), Math.max(0, totalIn - 1))
  const uncached = Math.max(1, totalIn - cacheRead)
  return cacheRead > 0
    ? { inputTokens: uncached, cacheReadInputTokens: cacheRead }
    : { inputTokens: uncached }
}

/** 估算 Anthropic 请求体输入 Token 数（供 /v1/messages/count_tokens 与流式起点使用） */
export function estimateAnthropicInputTokens(body: Record<string, unknown>): number {
  let chars = 0
  const sys = body.system
  if (typeof sys === 'string') {
    chars += stripAnthropicBillingHeader(sys).length
  } else if (Array.isArray(sys)) {
    for (const part of sys) {
      if (typeof part === 'string') chars += stripAnthropicBillingHeader(part).length
      else if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        chars += stripAnthropicBillingHeader((part as { text: string }).text).length
      }
    }
  }
  const messages = Array.isArray(body.messages) ? body.messages : []
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue
    const content = (m as { content?: unknown }).content
    if (typeof content === 'string') {
      chars += content.length
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'text' && typeof b.text === 'string') chars += b.text.length
        else if (b.type === 'thinking' && typeof b.thinking === 'string') chars += b.thinking.length
        else if (b.type === 'tool_use' || b.type === 'tool_result') chars += JSON.stringify(b).length
        else if (b.type === 'image') chars += 1600
      }
    }
  }
  if (Array.isArray(body.tools) && body.tools.length > 0) {
    chars += JSON.stringify(body.tools).length
  }
  return Math.max(1, Math.floor(chars / 3.2))
}

/** 将 Anthropic Messages API 请求体转换为 OpenAI Chat Completions 请求体 */
export function anthropicToOpenAiPayload(
  body: Record<string, unknown>,
  availableModels: string[] = []
): Record<string, unknown> {
  const mappedModel = resolveMappedModel(
    typeof body.model === 'string' ? body.model : undefined,
    availableModels
  )
  const messages: Array<Record<string, unknown>> = []

  const sysVal = body.system
  if (typeof sysVal === 'string') {
    const clean = stripAnthropicBillingHeader(sysVal).trim()
    if (clean) messages.push({ role: 'system', content: clean })
  } else if (Array.isArray(sysVal)) {
    const parts: string[] = []
    for (const item of sysVal) {
      if (typeof item === 'string') parts.push(stripAnthropicBillingHeader(item))
      else if (item && typeof item === 'object' && (item as { type?: unknown }).type === 'text') {
        parts.push(stripAnthropicBillingHeader(String((item as { text?: unknown }).text || '')))
      }
    }
    const combined = parts.filter(Boolean).join('\n').trim()
    if (combined) messages.push({ role: 'system', content: combined })
  }

  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  const extractBase64ImagePart = (block: Record<string, unknown>): Record<string, unknown> | null => {
    if (block.type !== 'image') return null
    const src = (block.source && typeof block.source === 'object' ? block.source : {}) as Record<string, unknown>
    if (src.type !== 'base64') return null
    const mediaType = typeof src.media_type === 'string' ? src.media_type : 'image/png'
    const data = typeof src.data === 'string' ? src.data : ''
    return { type: 'image_url', image_url: { url: `data:${mediaType};base64,${data}` } }
  }

  for (const msg of rawMessages) {
    if (!msg || typeof msg !== 'object') continue
    const rec = msg as Record<string, unknown>
    const role = typeof rec.role === 'string' ? rec.role : 'user'
    const content = rec.content

    if (typeof content === 'string') {
      messages.push({ role, content })
      continue
    }
    if (!Array.isArray(content)) continue

    if (role === 'user') {
      const textParts: string[] = []
      const imageParts: Array<Record<string, unknown>> = []
      const toolResults: Array<Record<string, unknown>> = []

      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'text') {
          textParts.push(String(b.text || ''))
        } else if (b.type === 'image') {
          const imgPart = extractBase64ImagePart(b)
          if (imgPart) imageParts.push(imgPart)
        } else if (b.type === 'tool_result') {
          const c = b.content
          let cStr = ''
          if (Array.isArray(c)) {
            const trTextParts: string[] = []
            for (const x of c) {
              if (typeof x === 'string') {
                trTextParts.push(x)
              } else if (x && typeof x === 'object') {
                const xb = x as Record<string, unknown>
                if (xb.type === 'image') {
                  const imgPart = extractBase64ImagePart(xb)
                  if (imgPart) {
                    imageParts.push(imgPart)
                    trTextParts.push('[图片内容已附带于后续用户消息]')
                  }
                } else if ('text' in xb) {
                  trTextParts.push(String(xb.text || ''))
                } else {
                  trTextParts.push(JSON.stringify(xb))
                }
              }
            }
            cStr = trTextParts.join('\n')
          } else if (c && typeof c === 'object') {
            cStr = JSON.stringify(c)
          } else {
            cStr = String(c ?? '')
          }
          toolResults.push({
            role: 'tool',
            tool_call_id: b.tool_use_id,
            content: cStr
          })
        }
      }

      for (const tr of toolResults) messages.push(tr)

      if (imageParts.length > 0 || textParts.length > 1) {
        const parts: Array<Record<string, unknown>> = []
        if (textParts.length > 0) parts.push({ type: 'text', text: textParts.join('\n') })
        parts.push(...imageParts)
        messages.push({ role: 'user', content: parts })
      } else if (textParts.length === 1) {
        messages.push({ role: 'user', content: textParts[0] })
      } else if (toolResults.length === 0) {
        messages.push({ role: 'user', content: '' })
      }
    } else if (role === 'assistant') {
      const textParts: string[] = []
      const toolCalls: Array<Record<string, unknown>> = []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const b = block as Record<string, unknown>
        if (b.type === 'text') {
          textParts.push(String(b.text || ''))
        } else if (b.type === 'tool_use') {
          const inp = b.input
          const argsStr = typeof inp === 'string' ? inp : JSON.stringify(inp ?? {})
          toolCalls.push({
            id: typeof b.id === 'string' ? b.id : `call_${randomUUID().slice(0, 8)}`,
            type: 'function',
            function: {
              name: typeof b.name === 'string' ? b.name : '',
              arguments: argsStr
            }
          })
        }
      }
      const asst: Record<string, unknown> = {
        role: 'assistant',
        content: textParts.length > 0 ? textParts.join('\n') : null
      }
      if (toolCalls.length > 0) asst.tool_calls = toolCalls
      messages.push(asst)
    }
  }

  const isStream = Boolean(body.stream)
  const payload: Record<string, unknown> = {
    model: mappedModel,
    messages,
    stream: isStream
  }
  if (isStream) {
    payload.stream_options = { include_usage: true }
  }
  if (body.max_tokens !== undefined) payload.max_tokens = body.max_tokens
  if (body.temperature !== undefined) payload.temperature = body.temperature
  if (body.top_p !== undefined) payload.top_p = body.top_p

  if (Array.isArray(body.tools)) {
    payload.tools = body.tools
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .map(t => ({
        type: 'function',
        function: {
          name: String(t.name || ''),
          description: String(t.description || ''),
          parameters: t.input_schema || { type: 'object', properties: {} }
        }
      }))
  }

  const tc = body.tool_choice
  if (tc === 'auto' || (tc && typeof tc === 'object' && (tc as { type?: unknown }).type === 'auto')) {
    payload.tool_choice = 'auto'
  } else if (tc === 'any' || (tc && typeof tc === 'object' && (tc as { type?: unknown }).type === 'any')) {
    payload.tool_choice = 'required'
  } else if (tc && typeof tc === 'object' && (tc as { type?: unknown }).type === 'tool') {
    payload.tool_choice = {
      type: 'function',
      function: { name: String((tc as { name?: unknown }).name || '') }
    }
  }

  return payload
}

/** 非流式：将 OpenAI Chat Completion 响应转换为 Anthropic Messages 响应 */
export function openAiToAnthropicResponse(
  openaiJson: Record<string, unknown>,
  originalModel: string,
  estimatedInputTokens = 0
): Record<string, unknown> {
  const choices = Array.isArray(openaiJson.choices) ? openaiJson.choices : []
  const choice = (choices[0] && typeof choices[0] === 'object' ? choices[0] : {}) as Record<string, unknown>
  const message = (choice.message && typeof choice.message === 'object' ? choice.message : {}) as Record<string, unknown>
  const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : 'stop'

  const contentBlocks: Array<Record<string, unknown>> = []
  const text = typeof message.content === 'string' ? message.content : ''
  if (text) {
    contentBlocks.push({ type: 'text', text })
  }

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (const rawTc of toolCalls) {
    if (!rawTc || typeof rawTc !== 'object') continue
    const tc = rawTc as Record<string, unknown>
    const fn = (tc.function && typeof tc.function === 'object' ? tc.function : {}) as Record<string, unknown>
    const argsStr = typeof fn.arguments === 'string' ? fn.arguments : '{}'
    let inp: unknown
    try {
      inp = JSON.parse(argsStr)
    } catch {
      inp = { raw: argsStr }
    }
    contentBlocks.push({
      type: 'tool_use',
      id: typeof tc.id === 'string' ? tc.id : `call_${randomUUID().slice(0, 8)}`,
      name: typeof fn.name === 'string' ? fn.name : '',
      input: inp
    })
  }

  let stopReason = 'end_turn'
  if (finishReason === 'tool_calls' || finishReason === 'function_call' || (toolCalls.length > 0 && finishReason !== 'length')) {
    stopReason = 'tool_use'
  } else if (finishReason === 'length') {
    stopReason = 'max_tokens'
  }

  const usage = (openaiJson.usage && typeof openaiJson.usage === 'object' ? openaiJson.usage : {}) as Record<string, unknown>
  const rawPrompt = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : estimatedInputTokens
  const ptd = (usage.prompt_tokens_details && typeof usage.prompt_tokens_details === 'object' ? usage.prompt_tokens_details : {}) as Record<string, unknown>
  const rawCached = typeof ptd.cached_tokens === 'number' ? ptd.cached_tokens : null
  const split = splitAnthropicCacheUsage(rawPrompt, rawCached)

  let completionTokens = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0
  if (!completionTokens) {
    const outChars =
      text.length +
      (typeof message.reasoning_content === 'string' ? message.reasoning_content.length : 0) +
      (toolCalls.length > 0 ? JSON.stringify(toolCalls).length : 0)
    if (outChars > 0) completionTokens = Math.max(1, Math.floor(outChars / 3.2))
  }

  const respUsage: Record<string, unknown> = {
    input_tokens: split.inputTokens,
    output_tokens: completionTokens
  }
  if (split.cacheReadInputTokens) {
    respUsage.cache_read_input_tokens = split.cacheReadInputTokens
  }

  return {
    id: typeof openaiJson.id === 'string' ? openaiJson.id : `msg_${randomUUID().slice(0, 12)}`,
    type: 'message',
    role: 'assistant',
    content: contentBlocks,
    model: originalModel,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: respUsage
  }
}

function formatAnthropicSse(eventType: string, data: Record<string, unknown>): string {
  return `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`
}

/** 流式状态机：将 OpenAI SSE chunk 转换为 Anthropic Messages SSE 事件流 */
export class OpenAiToAnthropicStreamTransformer {
  private readonly msgId = `msg_${randomUUID().slice(0, 12)}`
  private readonly originalModel: string
  private nextContentIndex = 0
  private currentTextIndex: number | null = null
  private activeTools = new Map<number, { anthropicIndex: number; id: string; name: string; started: boolean }>()
  private finalStopReason = 'end_turn'
  private finalInputTokens: number
  private upstreamOutputTokens: number | null = null
  private cacheReadTokens: number | null = null
  private outputChars = 0
  private buffer = ''
  private startedEmitted = false
  private finished = false

  constructor(originalModel: string, estimatedInputTokens = 100) {
    this.originalModel = originalModel
    this.finalInputTokens = Math.max(1, Math.floor(estimatedInputTokens || 1))
  }

  start(): string {
    if (this.startedEmitted) return ''
    this.startedEmitted = true
    return formatAnthropicSse('message_start', {
      type: 'message_start',
      message: {
        id: this.msgId,
        type: 'message',
        role: 'assistant',
        content: [],
        model: this.originalModel,
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: this.finalInputTokens,
          output_tokens: 0
        }
      }
    })
  }

  push(chunkText: string): string {
    let out = this.startedEmitted ? '' : this.start()
    this.buffer += chunkText.replace(/\r\n/g, '\n')
    let idx: number
    while ((idx = this.buffer.indexOf('\n\n')) !== -1) {
      const block = this.buffer.slice(0, idx)
      this.buffer = this.buffer.slice(idx + 2)
      out += this.processLines(block.split('\n'))
    }
    return out
  }

  finish(): string {
    if (this.finished) return ''
    this.finished = true
    let out = this.startedEmitted ? '' : this.start()
    if (this.buffer.trim()) {
      out += this.processLines(this.buffer.split('\n'))
      this.buffer = ''
    }
    if (this.currentTextIndex !== null) {
      out += formatAnthropicSse('content_block_stop', {
        type: 'content_block_stop',
        index: this.currentTextIndex
      })
      this.currentTextIndex = null
    }
    for (const t of this.activeTools.values()) {
      if (!t.started && t.name) {
        t.started = true
        out += formatAnthropicSse('content_block_start', {
          type: 'content_block_start',
          index: t.anthropicIndex,
          content_block: { type: 'tool_use', id: t.id, name: t.name }
        })
      }
      if (t.started) {
        out += formatAnthropicSse('content_block_stop', {
          type: 'content_block_stop',
          index: t.anthropicIndex
        })
      }
    }
    const finalOutputTokens =
      this.upstreamOutputTokens !== null
        ? this.upstreamOutputTokens
        : Math.max(1, Math.floor(this.outputChars / 3.2))
    const split = splitAnthropicCacheUsage(this.finalInputTokens, this.cacheReadTokens)
    const usage: Record<string, unknown> = {
      input_tokens: split.inputTokens,
      output_tokens: finalOutputTokens
    }
    if (split.cacheReadInputTokens) usage.cache_read_input_tokens = split.cacheReadInputTokens

    out += formatAnthropicSse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: this.finalStopReason, stop_sequence: null },
      usage
    })
    out += formatAnthropicSse('message_stop', { type: 'message_stop' })
    return out
  }

  private processLines(lines: string[]): string {
    let out = ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const dataStr = line.slice(5).trim()
      if (!dataStr || dataStr === '[DONE]') continue
      let chunk: Record<string, unknown>
      try {
        chunk = JSON.parse(dataStr) as Record<string, unknown>
      } catch {
        continue
      }

      const usage = chunk.usage
      if (usage && typeof usage === 'object') {
        const u = usage as Record<string, unknown>
        if (typeof u.prompt_tokens === 'number') this.finalInputTokens = Math.max(1, Math.floor(u.prompt_tokens))
        if (typeof u.completion_tokens === 'number') this.upstreamOutputTokens = Math.max(1, Math.floor(u.completion_tokens))
        const ptd = u.prompt_tokens_details
        if (ptd && typeof ptd === 'object' && typeof (ptd as { cached_tokens?: unknown }).cached_tokens === 'number') {
          this.cacheReadTokens = (ptd as { cached_tokens: number }).cached_tokens
        }
      }

      const choices = Array.isArray(chunk.choices) ? chunk.choices : []
      if (choices.length === 0) continue
      const ch = (choices[0] && typeof choices[0] === 'object' ? choices[0] : {}) as Record<string, unknown>
      const delta = (ch.delta && typeof ch.delta === 'object' ? ch.delta : {}) as Record<string, unknown>
      const finishReason = typeof ch.finish_reason === 'string' ? ch.finish_reason : null

      if (typeof delta.reasoning_content === 'string') {
        this.outputChars += delta.reasoning_content.length
      }

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        this.outputChars += delta.content.length
        if (this.currentTextIndex === null) {
          this.currentTextIndex = this.nextContentIndex++
          out += formatAnthropicSse('content_block_start', {
            type: 'content_block_start',
            index: this.currentTextIndex,
            content_block: { type: 'text', text: '' }
          })
        }
        out += formatAnthropicSse('content_block_delta', {
          type: 'content_block_delta',
          index: this.currentTextIndex,
          delta: { type: 'text_delta', text: delta.content }
        })
      }

      const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : []
      for (const rawTc of toolCalls) {
        if (!rawTc || typeof rawTc !== 'object') continue
        const tc = rawTc as Record<string, unknown>
        const tcIdx = typeof tc.index === 'number' ? tc.index : 0
        if (!this.activeTools.has(tcIdx)) {
          if (this.currentTextIndex !== null) {
            out += formatAnthropicSse('content_block_stop', {
              type: 'content_block_stop',
              index: this.currentTextIndex
            })
            this.currentTextIndex = null
          }
          this.activeTools.set(tcIdx, {
            anthropicIndex: this.nextContentIndex++,
            id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${randomUUID().slice(0, 8)}`,
            name: '',
            started: false
          })
        }
        const tInfo = this.activeTools.get(tcIdx)!
        const fn = (tc.function && typeof tc.function === 'object' ? tc.function : {}) as Record<string, unknown>
        if (typeof fn.name === 'string' && fn.name) {
          if (!tInfo.started) {
            tInfo.name += fn.name
            this.outputChars += fn.name.length
          }
        }
        if (typeof tc.id === 'string' && tc.id) tInfo.id = tc.id
        if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
          this.outputChars += fn.arguments.length
          if (!tInfo.started) {
            tInfo.started = true
            out += formatAnthropicSse('content_block_start', {
              type: 'content_block_start',
              index: tInfo.anthropicIndex,
              content_block: { type: 'tool_use', id: tInfo.id, name: tInfo.name || 'tool' }
            })
          }
          out += formatAnthropicSse('content_block_delta', {
            type: 'content_block_delta',
            index: tInfo.anthropicIndex,
            delta: { type: 'input_json_delta', partial_json: fn.arguments }
          })
        }
      }

      if (finishReason) {
        if (finishReason === 'length') {
          this.finalStopReason = 'max_tokens'
        } else if (finishReason === 'tool_calls' || finishReason === 'function_call' || this.activeTools.size > 0) {
          this.finalStopReason = 'tool_use'
        } else {
          this.finalStopReason = 'end_turn'
        }
      }
    }
    return out
  }
}

/** 将 OpenAI Responses API (/v1/responses) 请求体转换为 OpenAI Chat Completions 请求体 */
export function responsesToOpenAiPayload(
  body: Record<string, unknown>,
  availableModels: string[] = []
): Record<string, unknown> {
  const mappedModel = resolveMappedModel(
    typeof body.model === 'string' ? body.model : undefined,
    availableModels
  )
  const messages: Array<Record<string, unknown>> = []

  if (typeof body.instructions === 'string' && body.instructions.trim()) {
    messages.push({ role: 'system', content: body.instructions.trim() })
  }

  const input = body.input
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input })
  } else if (Array.isArray(input)) {
    for (const rawItem of input) {
      if (typeof rawItem === 'string') {
        messages.push({ role: 'user', content: rawItem })
        continue
      }
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const itemType = typeof item.type === 'string' ? item.type : 'message'

      if (itemType === 'function_call') {
        messages.push({
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: String(item.call_id || item.id || `call_${randomUUID().slice(0, 8)}`),
              type: 'function',
              function: {
                name: String(item.name || ''),
                arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {})
              }
            }
          ]
        })
        continue
      }

      if (itemType === 'function_call_output') {
        messages.push({
          role: 'tool',
          tool_call_id: String(item.call_id || ''),
          content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '')
        })
        continue
      }

      const role = typeof item.role === 'string' ? item.role : 'user'
      const content = item.content
      if (typeof content === 'string') {
        messages.push({ role, content })
      } else if (Array.isArray(content)) {
        const parts: Array<Record<string, unknown>> = []
        const textOnly: string[] = []
        let hasImage = false
        for (const rawPart of content) {
          if (typeof rawPart === 'string') {
            textOnly.push(rawPart)
            parts.push({ type: 'text', text: rawPart })
            continue
          }
          if (!rawPart || typeof rawPart !== 'object') continue
          const part = rawPart as Record<string, unknown>
          if (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') {
            const t = String(part.text || '')
            textOnly.push(t)
            parts.push({ type: 'text', text: t })
          } else if (part.type === 'input_image' && typeof part.image_url === 'string') {
            hasImage = true
            parts.push({ type: 'image_url', image_url: { url: part.image_url } })
          }
        }
        messages.push({
          role,
          content: hasImage ? parts : textOnly.join('\n')
        })
      }
    }
  }

  const isStream = Boolean(body.stream)
  const payload: Record<string, unknown> = {
    model: mappedModel,
    messages,
    stream: isStream
  }
  if (isStream) payload.stream_options = { include_usage: true }
  if (body.max_output_tokens !== undefined) payload.max_tokens = body.max_output_tokens
  if (body.max_tokens !== undefined) payload.max_tokens = body.max_tokens
  if (body.temperature !== undefined) payload.temperature = body.temperature
  if (body.top_p !== undefined) payload.top_p = body.top_p

  if (Array.isArray(body.tools)) {
    const tools: Array<Record<string, unknown>> = []
    for (const rawTool of body.tools) {
      if (!rawTool || typeof rawTool !== 'object') continue
      const t = rawTool as Record<string, unknown>
      if (t.type === 'function') {
        if (t.function && typeof t.function === 'object') {
          tools.push(t)
        } else if (typeof t.name === 'string') {
          tools.push({
            type: 'function',
            function: {
              name: t.name,
              description: String(t.description || ''),
              parameters: t.parameters || { type: 'object', properties: {} }
            }
          })
        }
      }
    }
    if (tools.length > 0) payload.tools = tools
  }

  if (body.tool_choice !== undefined) {
    const tc = body.tool_choice
    if (typeof tc === 'string') {
      payload.tool_choice = tc
    } else if (tc && typeof tc === 'object') {
      const rec = tc as Record<string, unknown>
      if (rec.type === 'function' && typeof rec.name === 'string') {
        payload.tool_choice = { type: 'function', function: { name: rec.name } }
      } else {
        payload.tool_choice = tc
      }
    }
  }

  return payload
}

/** 非流式：将 OpenAI Chat Completion 响应转换为 OpenAI Responses API 对象 */
export function openAiToResponsesResult(
  openaiJson: Record<string, unknown>,
  originalModel: string
): Record<string, unknown> {
  const responseId = `resp_${randomUUID().slice(0, 16)}`
  const choices = Array.isArray(openaiJson.choices) ? openaiJson.choices : []
  const choice = (choices[0] && typeof choices[0] === 'object' ? choices[0] : {}) as Record<string, unknown>
  const message = (choice.message && typeof choice.message === 'object' ? choice.message : {}) as Record<string, unknown>

  const output: Array<Record<string, unknown>> = []
  const text = typeof message.content === 'string' ? message.content : ''
  if (text) {
    output.push({
      id: `msg_${randomUUID().slice(0, 12)}`,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [
        {
          type: 'output_text',
          text,
          annotations: []
        }
      ]
    })
  }

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (const rawTc of toolCalls) {
    if (!rawTc || typeof rawTc !== 'object') continue
    const tc = rawTc as Record<string, unknown>
    const fn = (tc.function && typeof tc.function === 'object' ? tc.function : {}) as Record<string, unknown>
    output.push({
      id: `fc_${randomUUID().slice(0, 12)}`,
      type: 'function_call',
      status: 'completed',
      call_id: typeof tc.id === 'string' ? tc.id : `call_${randomUUID().slice(0, 8)}`,
      name: typeof fn.name === 'string' ? fn.name : '',
      arguments: typeof fn.arguments === 'string' ? fn.arguments : '{}'
    })
  }

  const rawUsage = (openaiJson.usage && typeof openaiJson.usage === 'object' ? openaiJson.usage : {}) as Record<string, unknown>
  const inputTokens = typeof rawUsage.prompt_tokens === 'number' ? rawUsage.prompt_tokens : 0
  const outputTokens = typeof rawUsage.completion_tokens === 'number' ? rawUsage.completion_tokens : 0

  return {
    id: responseId,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status: 'completed',
    model: originalModel,
    output,
    output_text: text,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens
    }
  }
}

function formatResponsesSse(eventType: string, data: Record<string, unknown>): string {
  return `event: ${eventType}\ndata: ${JSON.stringify({ type: eventType, ...data })}\n\n`
}

/** 流式状态机：将 OpenAI Chat SSE chunk 转换为 OpenAI Responses API SSE 事件流 */
export class OpenAiToResponsesStreamTransformer {
  private readonly responseId = `resp_${randomUUID().slice(0, 16)}`
  private readonly msgItemId = `msg_${randomUUID().slice(0, 12)}`
  private readonly originalModel: string
  private readonly createdAt = Math.floor(Date.now() / 1000)
  private textAcc = ''
  private msgStarted = false
  private msgOutputIndex = 0
  private nextOutputIndex = 0
  private activeTools = new Map<number, { itemId: string; outputIndex: number; callId: string; name: string; args: string; started: boolean }>()
  private inputTokens = 0
  private outputTokens = 0
  private buffer = ''
  private startedEmitted = false
  private finished = false

  constructor(originalModel: string) {
    this.originalModel = originalModel
  }

  start(): string {
    if (this.startedEmitted) return ''
    this.startedEmitted = true
    return formatResponsesSse('response.created', {
      response: {
        id: this.responseId,
        object: 'response',
        created_at: this.createdAt,
        status: 'in_progress',
        model: this.originalModel,
        output: []
      }
    })
  }

  push(chunkText: string): string {
    let out = this.startedEmitted ? '' : this.start()
    this.buffer += chunkText.replace(/\r\n/g, '\n')
    let idx: number
    while ((idx = this.buffer.indexOf('\n\n')) !== -1) {
      const block = this.buffer.slice(0, idx)
      this.buffer = this.buffer.slice(idx + 2)
      out += this.processLines(block.split('\n'))
    }
    return out
  }

  finish(): string {
    if (this.finished) return ''
    this.finished = true
    let out = this.startedEmitted ? '' : this.start()
    if (this.buffer.trim()) {
      out += this.processLines(this.buffer.split('\n'))
      this.buffer = ''
    }

    const finalOutput: Array<Record<string, unknown>> = []

    if (this.msgStarted) {
      out += formatResponsesSse('response.output_text.done', {
        item_id: this.msgItemId,
        output_index: this.msgOutputIndex,
        content_index: 0,
        text: this.textAcc
      })
      const msgItem = {
        id: this.msgItemId,
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: this.textAcc, annotations: [] }]
      }
      out += formatResponsesSse('response.output_item.done', {
        output_index: this.msgOutputIndex,
        item: msgItem
      })
      finalOutput.push(msgItem)
    }

    for (const t of this.activeTools.values()) {
      if (!t.started && (t.name || t.args)) {
        t.started = true
        out += formatResponsesSse('response.output_item.added', {
          output_index: t.outputIndex,
          item: {
            id: t.itemId,
            type: 'function_call',
            status: 'in_progress',
            call_id: t.callId,
            name: t.name || 'tool',
            arguments: ''
          }
        })
      }
      if (!t.started) continue
      out += formatResponsesSse('response.function_call_arguments.done', {
        item_id: t.itemId,
        output_index: t.outputIndex,
        arguments: t.args
      })
      const fcItem = {
        id: t.itemId,
        type: 'function_call',
        status: 'completed',
        call_id: t.callId,
        name: t.name,
        arguments: t.args
      }
      out += formatResponsesSse('response.output_item.done', {
        output_index: t.outputIndex,
        item: fcItem
      })
      finalOutput.push(fcItem)
    }

    out += formatResponsesSse('response.completed', {
      response: {
        id: this.responseId,
        object: 'response',
        created_at: this.createdAt,
        status: 'completed',
        model: this.originalModel,
        output: finalOutput,
        output_text: this.textAcc,
        usage: {
          input_tokens: this.inputTokens,
          output_tokens: this.outputTokens,
          total_tokens: this.inputTokens + this.outputTokens
        }
      }
    })
    return out
  }

  private processLines(lines: string[]): string {
    let out = ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const dataStr = line.slice(5).trim()
      if (!dataStr || dataStr === '[DONE]') continue
      let chunk: Record<string, unknown>
      try {
        chunk = JSON.parse(dataStr) as Record<string, unknown>
      } catch {
        continue
      }

      const usage = chunk.usage
      if (usage && typeof usage === 'object') {
        const u = usage as Record<string, unknown>
        if (typeof u.prompt_tokens === 'number') this.inputTokens = u.prompt_tokens
        if (typeof u.completion_tokens === 'number') this.outputTokens = u.completion_tokens
      }

      const choices = Array.isArray(chunk.choices) ? chunk.choices : []
      if (choices.length === 0) continue
      const ch = (choices[0] && typeof choices[0] === 'object' ? choices[0] : {}) as Record<string, unknown>
      const delta = (ch.delta && typeof ch.delta === 'object' ? ch.delta : {}) as Record<string, unknown>

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        if (!this.msgStarted) {
          this.msgStarted = true
          this.msgOutputIndex = this.nextOutputIndex++
          out += formatResponsesSse('response.output_item.added', {
            output_index: this.msgOutputIndex,
            item: {
              id: this.msgItemId,
              type: 'message',
              status: 'in_progress',
              role: 'assistant',
              content: []
            }
          })
          out += formatResponsesSse('response.content_part.added', {
            item_id: this.msgItemId,
            output_index: this.msgOutputIndex,
            content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] }
          })
        }
        this.textAcc += delta.content
        out += formatResponsesSse('response.output_text.delta', {
          item_id: this.msgItemId,
          output_index: this.msgOutputIndex,
          content_index: 0,
          delta: delta.content
        })
      }

      const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : []
      for (const rawTc of toolCalls) {
        if (!rawTc || typeof rawTc !== 'object') continue
        const tc = rawTc as Record<string, unknown>
        const tcIdx = typeof tc.index === 'number' ? tc.index : 0
        const fn = (tc.function && typeof tc.function === 'object' ? tc.function : {}) as Record<string, unknown>

        if (!this.activeTools.has(tcIdx)) {
          this.activeTools.set(tcIdx, {
            itemId: `fc_${randomUUID().slice(0, 12)}`,
            outputIndex: this.nextOutputIndex++,
            callId: typeof tc.id === 'string' && tc.id ? tc.id : `call_${randomUUID().slice(0, 8)}`,
            name: '',
            args: '',
            started: false
          })
        }
        const tInfo = this.activeTools.get(tcIdx)!
        if (typeof tc.id === 'string' && tc.id) tInfo.callId = tc.id
        if (typeof fn.name === 'string' && fn.name && !tInfo.started) {
          tInfo.name += fn.name
        }

        if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
          if (!tInfo.started) {
            tInfo.started = true
            out += formatResponsesSse('response.output_item.added', {
              output_index: tInfo.outputIndex,
              item: {
                id: tInfo.itemId,
                type: 'function_call',
                status: 'in_progress',
                call_id: tInfo.callId,
                name: tInfo.name || 'tool',
                arguments: ''
              }
            })
          }
          tInfo.args += fn.arguments
          out += formatResponsesSse('response.function_call_arguments.delta', {
            item_id: tInfo.itemId,
            output_index: tInfo.outputIndex,
            delta: fn.arguments
          })
        }
      }
    }
    return out
  }
}
