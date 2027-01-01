import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import {
  anthropicToOpenAiPayload,
  estimateAnthropicInputTokens,
  openAiToAnthropicResponse,
  OpenAiToAnthropicStreamTransformer,
  openAiToResponsesResult,
  OpenAiToResponsesStreamTransformer,
  responsesToOpenAiPayload
} from './protocol-adapters'
import type { McpAccessMode } from '../../shared/types'
import {
  getRegisteredMcpToolRuntimeDeps,
  getRegisteredMcpUiCallbacks,
  handleMcpJsonRpcPayload,
  type JsonRpcRequest
} from './mcp-server'

let proxyServer: Server | null = null
let proxyPort: number | null = null
let proxyUpstreamBaseUrl = ''
let proxyApiKey = ''
let proxyMcpEnabled = false
let proxyMcpMode: McpAccessMode = 'readonly'
let cachedUpstreamModels: { models: string[]; ts: number } = { models: [], ts: 0 }

export function setLocalProxyMcpEnabled(enabled: boolean): void {
  proxyMcpEnabled = Boolean(enabled)
}

export function isLocalProxyMcpEnabled(): boolean {
  return proxyMcpEnabled
}

export function setLocalProxyMcpMode(mode: McpAccessMode): void {
  proxyMcpMode = mode === 'full' ? 'full' : 'readonly'
}

export function getLocalProxyMcpMode(): McpAccessMode {
  return proxyMcpMode
}

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

/**
 * DNS Rebinding 与跨站请求防护：
 * 仅放行指向环回地址（127.0.0.1 / localhost / [::1]）的 Host 头；
 * 若携带浏览器 Origin 头，同样必须为本机环回来源（CLI/桌面客户端通常不带 Origin，默认放行）。
 */
export function isAllowedLocalProxyRequestHeaders(
  headers: IncomingMessage['headers']
): { ok: boolean; reason?: string } {
  const rawHost = typeof headers.host === 'string' ? headers.host.trim() : ''
  if (rawHost && !LOOPBACK_HOST_RE.test(rawHost)) {
    return { ok: false, reason: `拒绝非本机 Host 请求：${rawHost}` }
  }
  const rawOrigin = typeof headers.origin === 'string' ? headers.origin.trim() : ''
  if (rawOrigin) {
    if (rawOrigin.toLowerCase() === 'null') {
      return { ok: false, reason: '拒绝匿名沙箱来源 (Origin: null)' }
    }
    try {
      const parsed = new URL(rawOrigin)
      const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
      const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:'
      const isLoopback = h === '127.0.0.1' || h === 'localhost' || h === '::1'
      if (!isHttp || !isLoopback) {
        return { ok: false, reason: `拒绝跨站来源 Origin：${rawOrigin}` }
      }
    } catch {
      return { ok: false, reason: `拒绝非法来源 Origin：${rawOrigin}` }
    }
  }
  return { ok: true }
}

function extractClientKey(req: IncomingMessage): string {
  const auth = req.headers.authorization
  if (typeof auth === 'string' && auth.trim()) {
    const m = auth.trim().match(/^Bearer\s+(.+)$/i)
    return (m ? m[1] : auth).trim()
  }
  const xKey = req.headers['x-api-key']
  if (typeof xKey === 'string' && xKey.trim()) return xKey.trim()
  return ''
}

function isAuthorizedKey(provided: string, expected: string): boolean {
  if (!expected || !provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > 16 * 1024 * 1024) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        if (!raw) {
          resolve({})
          return
        }
        const parsed = JSON.parse(raw) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('JSON body must be an object'))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  if (res.headersSent) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders
  })
  res.end(JSON.stringify(payload))
}

async function getLiveUpstreamModels(): Promise<string[]> {
  if (!proxyUpstreamBaseUrl) return []
  if (cachedUpstreamModels.models.length > 0 && Date.now() - cachedUpstreamModels.ts < 60_000) {
    return cachedUpstreamModels.models
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5_000)
  try {
    const headers: Record<string, string> = {}
    if (proxyApiKey) headers.Authorization = `Bearer ${proxyApiKey}`
    const resp = await fetch(`${proxyUpstreamBaseUrl}/v1/models`, { headers, signal: controller.signal })
    if (!resp.ok) return cachedUpstreamModels.models
    const json = (await resp.json().catch(() => null)) as { data?: Array<{ id?: unknown }> } | null
    const list = Array.isArray(json?.data)
      ? json.data.map(i => (typeof i?.id === 'string' ? i.id.trim() : '')).filter(Boolean)
      : []
    if (list.length > 0) {
      cachedUpstreamModels = { models: list, ts: Date.now() }
    }
    return list
  } catch {
    return cachedUpstreamModels.models
  } finally {
    clearTimeout(timer)
  }
}

const PROXY_NON_STREAM_TIMEOUT_MS = 120_000

function createRequestAbortScope(
  req: IncomingMessage,
  res: ServerResponse,
  timeoutMs?: number
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const abortNow = (): void => {
    if (!controller.signal.aborted) controller.abort()
  }
  const onReqAborted = (): void => abortNow()
  const onReqClose = (): void => {
    if (!req.complete) abortNow()
  }
  const onResClose = (): void => {
    if (!res.writableEnded) abortNow()
  }
  req.on('aborted', onReqAborted)
  req.on('close', onReqClose)
  res.on('close', onResClose)
  const timer = timeoutMs ? setTimeout(abortNow, timeoutMs) : null
  return {
    signal: controller.signal,
    dispose: () => {
      if (timer) clearTimeout(timer)
      req.off('aborted', onReqAborted)
      req.off('close', onReqClose)
      res.off('close', onResClose)
    }
  }
}

async function writeChunkWithBackpressure(
  res: ServerResponse,
  chunk: string | Uint8Array,
  signal: AbortSignal
): Promise<boolean> {
  if (signal.aborted || res.destroyed || res.writableEnded) return false
  const ok = res.write(chunk)
  if (ok) return true
  await new Promise<void>(resolve => {
    const onDone = (): void => {
      res.off('drain', onDone)
      res.off('close', onDone)
      res.off('error', onDone)
      signal.removeEventListener('abort', onDone)
      resolve()
    }
    res.on('drain', onDone)
    res.on('close', onDone)
    res.on('error', onDone)
    signal.addEventListener('abort', onDone, { once: true })
  })
  return !signal.aborted && !res.destroyed && !res.writableEnded
}

async function handleModelsRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const scope = createRequestAbortScope(req, res, 30_000)
  try {
    const headers: Record<string, string> = {}
    if (proxyApiKey) headers.Authorization = `Bearer ${proxyApiKey}`
    const upstreamResp = await fetch(`${proxyUpstreamBaseUrl}/v1/models`, { headers, signal: scope.signal })
    const text = await upstreamResp.text()
    if (scope.signal.aborted || res.destroyed || res.writableEnded) return
    res.writeHead(upstreamResp.status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(text)
  } finally {
    scope.dispose()
  }
}

async function forwardOpenAiPassthrough(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJsonBody(req)
  const isRequestedStream = Boolean(body.stream)
  const scope = createRequestAbortScope(req, res, isRequestedStream ? undefined : PROXY_NON_STREAM_TIMEOUT_MS)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (proxyApiKey) headers.Authorization = `Bearer ${proxyApiKey}`

  try {
    const upstreamResp = await fetch(`${proxyUpstreamBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: scope.signal
    })

    if (!upstreamResp.ok) {
      const errText = await upstreamResp.text()
      if (scope.signal.aborted || res.destroyed || res.writableEnded) return
      res.writeHead(upstreamResp.status, {
        'Content-Type': upstreamResp.headers.get('content-type') || 'application/json; charset=utf-8'
      })
      res.end(errText)
      return
    }

    const isStream = isRequestedStream && Boolean(upstreamResp.body)
    if (!isStream) {
      const text = await upstreamResp.text()
      if (scope.signal.aborted || res.destroyed || res.writableEnded) return
      res.writeHead(upstreamResp.status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(text)
      return
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })

    const reader = upstreamResp.body!.getReader()
    try {
      while (!scope.signal.aborted) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && !(await writeChunkWithBackpressure(res, value, scope.signal))) {
          await reader.cancel().catch(() => undefined)
          break
        }
      }
    } catch (err) {
      if (!scope.signal.aborted) throw err
    } finally {
      if (scope.signal.aborted) {
        await reader.cancel().catch(() => undefined)
      }
      reader.releaseLock()
      if (!res.writableEnded && !res.destroyed) res.end()
    }
  } finally {
    scope.dispose()
  }
}

async function handleAnthropicMessages(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJsonBody(req)
  const originalModel = typeof body.model === 'string' && body.model ? body.model : 'claude-3-7-sonnet'
  const estimatedInputTokens = estimateAnthropicInputTokens(body)
  const models = await getLiveUpstreamModels()
  const openaiPayload = anthropicToOpenAiPayload(body, models)
  const isStream = Boolean(openaiPayload.stream)
  const scope = createRequestAbortScope(req, res, isStream ? undefined : PROXY_NON_STREAM_TIMEOUT_MS)

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (proxyApiKey) headers.Authorization = `Bearer ${proxyApiKey}`

  try {
    const upstreamResp = await fetch(`${proxyUpstreamBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(openaiPayload),
      signal: scope.signal
    })

    if (!upstreamResp.ok) {
      const errText = await upstreamResp.text()
      if (scope.signal.aborted || res.destroyed || res.writableEnded) return
      sendJson(
        res,
        upstreamResp.status,
        { type: 'error', error: { type: 'api_error', message: errText.slice(0, 500) } },
        { 'anthropic-version': '2023-06-01' }
      )
      return
    }

    if (!isStream || !upstreamResp.body) {
      const openaiJson = (await upstreamResp.json()) as Record<string, unknown>
      if (scope.signal.aborted || res.destroyed || res.writableEnded) return
      const anthropicJson = openAiToAnthropicResponse(openaiJson, originalModel, estimatedInputTokens)
      sendJson(res, 200, anthropicJson, { 'anthropic-version': '2023-06-01' })
      return
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'anthropic-version': '2023-06-01'
    })

    const transformer = new OpenAiToAnthropicStreamTransformer(originalModel, estimatedInputTokens)
    if (!(await writeChunkWithBackpressure(res, transformer.start(), scope.signal))) {
      await upstreamResp.body.cancel().catch(() => undefined)
      return
    }
    const decoder = new TextDecoder()
    const reader = upstreamResp.body.getReader()
    try {
      while (!scope.signal.aborted) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          const out = transformer.push(decoder.decode(value, { stream: true }))
          if (out && !(await writeChunkWithBackpressure(res, out, scope.signal))) {
            await reader.cancel().catch(() => undefined)
            break
          }
        }
      }
      if (!scope.signal.aborted) {
        const tail = transformer.finish()
        if (tail) await writeChunkWithBackpressure(res, tail, scope.signal)
      }
    } catch (err) {
      if (!scope.signal.aborted) throw err
    } finally {
      if (scope.signal.aborted) {
        await reader.cancel().catch(() => undefined)
      }
      reader.releaseLock()
      if (!res.writableEnded && !res.destroyed) res.end()
    }
  } finally {
    scope.dispose()
  }
}

async function handleOpenAiResponses(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJsonBody(req)
  const originalModel = typeof body.model === 'string' && body.model ? body.model : 'gpt-4o'
  const models = await getLiveUpstreamModels()
  const openaiPayload = responsesToOpenAiPayload(body, models)
  const isStream = Boolean(openaiPayload.stream)
  const scope = createRequestAbortScope(req, res, isStream ? undefined : PROXY_NON_STREAM_TIMEOUT_MS)

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (proxyApiKey) headers.Authorization = `Bearer ${proxyApiKey}`

  try {
    const upstreamResp = await fetch(`${proxyUpstreamBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(openaiPayload),
      signal: scope.signal
    })

    if (!upstreamResp.ok) {
      const errText = await upstreamResp.text()
      if (scope.signal.aborted || res.destroyed || res.writableEnded) return
      sendJson(res, upstreamResp.status, {
        error: { message: errText.slice(0, 500), type: 'upstream_error' }
      })
      return
    }

    if (!isStream || !upstreamResp.body) {
      const openaiJson = (await upstreamResp.json()) as Record<string, unknown>
      if (scope.signal.aborted || res.destroyed || res.writableEnded) return
      const responsesJson = openAiToResponsesResult(openaiJson, originalModel)
      sendJson(res, 200, responsesJson)
      return
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    })

    const transformer = new OpenAiToResponsesStreamTransformer(originalModel)
    if (!(await writeChunkWithBackpressure(res, transformer.start(), scope.signal))) {
      await upstreamResp.body.cancel().catch(() => undefined)
      return
    }
    const decoder = new TextDecoder()
    const reader = upstreamResp.body.getReader()
    try {
      while (!scope.signal.aborted) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          const out = transformer.push(decoder.decode(value, { stream: true }))
          if (out && !(await writeChunkWithBackpressure(res, out, scope.signal))) {
            await reader.cancel().catch(() => undefined)
            break
          }
        }
      }
      if (!scope.signal.aborted) {
        const tail = transformer.finish()
        if (tail) await writeChunkWithBackpressure(res, tail, scope.signal)
      }
    } catch (err) {
      if (!scope.signal.aborted) throw err
    } finally {
      if (scope.signal.aborted) {
        await reader.cancel().catch(() => undefined)
      }
      reader.releaseLock()
      if (!res.writableEnded && !res.destroyed) res.end()
    }
  } finally {
    scope.dispose()
  }
}

async function routeRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = (req.method || 'GET').toUpperCase()
  const rawPath = (req.url || '/').split('?')[0]
  // Normalize accidental double /v1 prefix when Anthropic clients configure .../v1 as baseUrl
  const path = rawPath.startsWith('/v1/v1/') ? rawPath.slice(3) : rawPath

  const headerCheck = isAllowedLocalProxyRequestHeaders(req.headers)
  if (!headerCheck.ok) {
    if (path === '/mcp') {
      sendJson(res, 403, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32003, message: headerCheck.reason || 'Forbidden host or origin' }
      })
    } else {
      sendJson(res, 403, {
        error: { message: headerCheck.reason || 'Forbidden host or origin', type: 'forbidden' }
      })
    }
    return
  }

  if (method === 'GET' && path === '/health') {
    sendJson(res, 200, {
      status: 'ok',
      formats: ['openai-chat', 'openai-responses', 'anthropic-messages']
    })
    return
  }

  const clientKey = extractClientKey(req)
  if (!isAuthorizedKey(clientKey, proxyApiKey)) {
    if (path === '/v1/messages' || path.startsWith('/v1/messages/') || path === '/messages' || path.startsWith('/messages/')) {
      sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'Invalid API key' } })
    } else {
      sendJson(res, 401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } })
    }
    return
  }

  if (method === 'GET' && (path === '/v1/models' || path === '/models')) {
    await handleModelsRequest(req, res)
    return
  }

  if (method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions')) {
    await forwardOpenAiPassthrough(req, res)
    return
  }

  if (method === 'POST' && (path === '/v1/messages/count_tokens' || path === '/messages/count_tokens')) {
    const body = await readJsonBody(req)
    sendJson(
      res,
      200,
      { input_tokens: estimateAnthropicInputTokens(body) },
      { 'anthropic-version': '2023-06-01' }
    )
    return
  }

  if (method === 'POST' && (path === '/v1/messages' || path === '/messages')) {
    await handleAnthropicMessages(req, res)
    return
  }

  if (method === 'POST' && (path === '/v1/responses' || path === '/responses')) {
    await handleOpenAiResponses(req, res)
    return
  }

  if (method === 'POST' && path === '/mcp') {
    if (!proxyMcpEnabled) {
      sendJson(res, 403, {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32001,
          message: '本机 MCP 工具接口默认关闭，请先在「设置 → AI 服务」中手动开启。'
        }
      })
      return
    }
    const deps = getRegisteredMcpToolRuntimeDeps()
    if (!deps) {
      sendJson(res, 503, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32002, message: 'MCP 运行时上下文尚未就绪' }
      })
      return
    }
    const body = (await readJsonBody(req)) as JsonRpcRequest
    const mcpRes = await handleMcpJsonRpcPayload(body, deps, undefined, {
      mode: proxyMcpMode,
      callbacks: getRegisteredMcpUiCallbacks() ?? undefined
    })
    if (mcpRes.status === 202 || mcpRes.body === null) {
      res.writeHead(202)
      res.end()
      return
    }
    sendJson(res, mcpRes.status, mcpRes.body)
    return
  }

  sendJson(res, 404, { error: { message: `Unsupported path: ${method} ${path}`, type: 'not_found' } })
}

export async function startLocalProtocolProxy(opts: {
  port: number
  upstreamBaseUrl: string
  apiKey: string
}): Promise<{ ok: boolean; port?: number; error?: string }> {
  if (!opts.apiKey || !opts.apiKey.trim()) {
    return { ok: false, error: '本地协议代理必须配置非空访问密钥' }
  }
  proxyUpstreamBaseUrl = opts.upstreamBaseUrl.replace(/\/+$/, '')
  proxyApiKey = opts.apiKey.trim()
  cachedUpstreamModels = { models: [], ts: 0 }

  if (proxyServer && proxyPort === opts.port) {
    return { ok: true, port: proxyPort }
  }

  await stopLocalProtocolProxy()

  return new Promise(resolve => {
    const server = createServer((req, res) => {
      void routeRequest(req, res).catch(err => {
        const msg = err instanceof Error ? err.message : String(err)
        sendJson(res, 500, { error: { message: msg, type: 'internal_error' } })
      })
    })
    server.once('error', err => {
      resolve({ ok: false, error: err instanceof Error ? err.message : String(err) })
    })
    server.listen(opts.port, '127.0.0.1', () => {
      proxyServer = server
      proxyPort = opts.port
      resolve({ ok: true, port: opts.port })
    })
  })
}

export function updateLocalProtocolProxyUpstream(upstreamBaseUrl: string, apiKey: string): void {
  proxyUpstreamBaseUrl = upstreamBaseUrl.replace(/\/+$/, '')
  proxyApiKey = apiKey
  cachedUpstreamModels = { models: [], ts: 0 }
}

export async function stopLocalProtocolProxy(): Promise<void> {
  const srv = proxyServer as (Server & { closeAllConnections?: () => void }) | null
  proxyServer = null
  proxyPort = null
  cachedUpstreamModels = { models: [], ts: 0 }
  if (!srv) return
  try {
    srv.closeAllConnections?.()
  } catch {
    /* ignore */
  }
  await new Promise<void>(resolve => {
    srv.close(() => resolve())
  })
}

export function getLocalProtocolProxyPort(): number | null {
  return proxyPort
}
