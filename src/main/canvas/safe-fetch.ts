import * as electronMod from 'electron'
import type Electron from 'electron'
import { calculateBackoffMs } from '../download-engine/domain-guard'

function getElectronNet(): typeof Electron.net | undefined {
  try {
    if (!('net' in electronMod)) return undefined
    return (electronMod as unknown as { net?: typeof Electron.net }).net
  } catch {
    return undefined
  }
}

function isRealElectronSession(ses: Electron.Session | null | undefined): boolean {
  if (!ses || typeof (ses as unknown as { getUserAgent?: unknown }).getUserAgent !== 'function') {
    return false
  }
  const netApi = getElectronNet()
  return Boolean(netApi && typeof netApi.request === 'function')
}

function normalizeNetHeaders(raw: Record<string, string | string[]> | undefined): Headers {
  const headers = new Headers()
  if (!raw) return headers
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item)
    } else if (typeof v === 'string') {
      headers.set(k, v)
    }
  }
  return headers
}

/**
 * 使用 Electron 原生 net.request 发起绑定 session 的 HTTP 请求（优先避免 Electron 39 net.fetch 在
 * `redirect: 'manual'` / `AbortController` 场景构造 status=0 Response 触发 uncaught RangeError）；
 * 在单元测试等非真实 Electron Session 环境下自动回退到 `ses.fetch`。
 */
export async function sessionRequest(
  ses: Electron.Session,
  url: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS
): Promise<Response> {
  const netApi = isRealElectronSession(ses) ? getElectronNet() : undefined
  if (!netApi) {
    const controller = new AbortController()
    const onCallerAbort = (): void => controller.abort(init?.signal?.reason)
    if (init?.signal) {
      if (init.signal.aborted) controller.abort(init.signal.reason)
      else init.signal.addEventListener('abort', onCallerAbort, { once: true })
    }
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            controller.abort(new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s): ${sanitizeForLog(url)}`))
          }, timeoutMs)
        : undefined
    try {
      return await ses.fetch(url, { ...init, signal: controller.signal })
    } catch (err) {
      throw wrapDnsError(url, err) ?? err
    } finally {
      if (timer) clearTimeout(timer)
      init?.signal?.removeEventListener('abort', onCallerAbort)
    }
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const redirectMode: 'follow' | 'error' | 'manual' =
      init?.redirect === 'manual' || init?.redirect === 'error' ? init.redirect : 'follow'

    const req = netApi.request({
      url,
      method: (init?.method || 'GET').toUpperCase(),
      session: ses,
      credentials: init?.credentials === 'omit' ? 'omit' : 'include',
      useSessionCookies: init?.credentials !== 'omit',
      redirect: redirectMode
    })

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      init?.signal?.removeEventListener('abort', onCallerAbort)
    }

    const settleResolve = (resp: Response): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(resp)
    }

    const settleReject = (err: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(wrapDnsError(url, err) ?? err)
    }

    const onCallerAbort = (): void => {
      const reason = init?.signal?.reason ?? new Error('This operation was aborted')
      settleReject(reason)
      try {
        req.abort()
      } catch {
        /* ignore */
      }
    }

    if (init?.signal) {
      if (init.signal.aborted) {
        onCallerAbort()
        return
      }
      init.signal.addEventListener('abort', onCallerAbort, { once: true })
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        const timeoutErr = new Error(
          `请求超时 (${Math.round(timeoutMs / 1000)}s): ${sanitizeForLog(url)}`
        )
        settleReject(timeoutErr)
        try {
          req.abort()
        } catch {
          /* ignore */
        }
      }, timeoutMs)
    }

    if (init?.headers) {
      const hdrs = new Headers(init.headers)
      hdrs.forEach((value, key) => {
        req.setHeader(key, value)
      })
    }

    if (redirectMode === 'manual') {
      req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
        const headers = normalizeNetHeaders(responseHeaders)
        if (redirectUrl && !headers.has('location')) {
          headers.set('location', redirectUrl)
        }
        const redirectResp = {
          ok: false,
          status: statusCode,
          statusText: '',
          url,
          redirected: false,
          headers,
          text: async () => '',
          json: async () => null,
          arrayBuffer: async () => new ArrayBuffer(0)
        } as unknown as Response
        settleResolve(redirectResp)
        try {
          req.abort()
        } catch {
          /* ignore */
        }
      })
    } else if (redirectMode === 'error') {
      req.on('redirect', () => {
        settleReject(new Error(`Unexpected redirect for ${sanitizeForLog(url)}`))
        try {
          req.abort()
        } catch {
          /* ignore */
        }
      })
    }

    req.on('response', response => {
      const status = response.statusCode || 0
      const headers = normalizeNetHeaders(response.headers)
      const chunks: Buffer[] = []
      response.on('data', chunk => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      })
      response.on('aborted', () => {
        settleReject(new Error(`响应流提前中断: ${sanitizeForLog(url)}`))
      })
      response.on('end', () => {
        const buf = Buffer.concat(chunks)
        let cachedText: string | undefined
        const readText = (): string => {
          if (cachedText === undefined) cachedText = buf.toString('utf8')
          return cachedText
        }
        const resolvedUrl =
          typeof (response as unknown as { url?: unknown }).url === 'string' &&
          (response as unknown as { url: string }).url
            ? (response as unknown as { url: string }).url
            : url
        const resObj = {
          ok: status >= 200 && status < 300,
          status,
          statusText: response.statusMessage || '',
          url: resolvedUrl,
          redirected: resolvedUrl !== url,
          headers,
          text: async () => readText(),
          json: async () => JSON.parse(readText()) as unknown,
          arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        } as unknown as Response
        settleResolve(resObj)
      })
      response.on('error', err => {
        settleReject(err)
      })
    })

    req.on('error', err => {
      settleReject(err)
    })

    if (typeof init?.body === 'string') {
      req.write(init.body)
    } else if (init?.body instanceof URLSearchParams) {
      const hdrs = init.headers ? new Headers(init.headers) : new Headers()
      if (!hdrs.has('content-type')) {
        req.setHeader('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8')
      }
      req.write(init.body.toString())
    } else if (init?.body instanceof Uint8Array || Buffer.isBuffer(init?.body)) {
      req.write(Buffer.from(init.body))
    }
    req.end()
  })
}

/** 清洗用于日志的字符串：剥离 CR/LF 与其他 C0 控制字符（防 CRLF 日志注入），并截断超长内容。
 *  CodeQL js/log-injection：把用户提供的值（URL、错误消息、文件名）拼进 console.warn/log 前，
 *  必须先经此清洗，避免攻击者通过控制字符伪造日志行或注入终端转义序列。 */
export function sanitizeForLog(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\x00-\x1F\x7F]/g, '?')
    .slice(0, 500)
}

/** 将 Chromium DNS/网络错误转为可读消息；非 DNS 错误返回 null（由调用方原样抛出）。 */
export function wrapDnsError(url: string, err: unknown): Error | null {
  const msg = err instanceof Error ? err.message : String(err)
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(msg)) {
    return new Error(`DNS 解析失败，无法连接到 ${new URL(url).hostname}，请检查网络连接`)
  }
  return null
}

export const DEFAULT_429_MAX_RETRIES = 4
export const DEFAULT_FETCH_TIMEOUT_MS = 30_000

/** 包装 ses.fetch，具备超时熔断（AbortController 深度中止底层网络连接）、Chromium DNS 错误转义以及 429 限流指数退避自愈 */
export async function safeFetch(
  ses: Electron.Session,
  url: string,
  init?: RequestInit,
  maxRetries = DEFAULT_429_MAX_RETRIES,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS
): Promise<Response> {
  let attempt = 0
  for (;;) {
    let resp: Response
    let removeCallerAbortListener: (() => void) | undefined

    try {
      // 真实 Electron 会话一律走原生 net.request，彻底规避 Electron net.fetch 在 AbortController/重定向上抛 status=0 RangeError
      if (isRealElectronSession(ses)) {
        resp = await sessionRequest(ses, url, init, timeoutMs)
      } else {
        const controller = new AbortController()
        if (init?.signal) {
          if (init.signal.aborted) {
            controller.abort(init.signal.reason)
          } else {
            const onCallerAbort = (): void => {
              controller.abort(init.signal?.reason)
            }
            init.signal.addEventListener('abort', onCallerAbort, { once: true })
            removeCallerAbortListener = (): void => {
              init.signal?.removeEventListener('abort', onCallerAbort)
            }
          }
        }
        let fetchPromise: Promise<Response>
        try {
          fetchPromise = ses.fetch(url, { ...init, signal: controller.signal })
        } catch (callErr) {
          throw wrapDnsError(url, callErr) ?? callErr
        }

      if (timeoutMs > 0) {
        let timer: NodeJS.Timeout | undefined
        try {
          resp = await new Promise<Response>((resolve, reject) => {
            let settled = false

            timer = setTimeout(() => {
              if (settled) return
              settled = true
              const timeoutError = new Error(
                `请求超时 (${Math.round(timeoutMs / 1000)}s): ${sanitizeForLog(url)}`
              )
              controller.abort(timeoutError)
              reject(timeoutError)
            }, timeoutMs)

            fetchPromise.then(
              r => {
                if (settled) return
                settled = true
                if (timer) clearTimeout(timer)
                resolve(r)
              },
              err => {
                if (settled) return
                settled = true
                if (timer) clearTimeout(timer)
                reject(err)
              }
            )
          })
        } finally {
          if (timer) clearTimeout(timer)
        }
      } else {
        resp = await fetchPromise
      }
      }
    } catch (err) {
      throw wrapDnsError(url, err) ?? err
    } finally {
      removeCallerAbortListener?.()
    }

    if (resp.status !== 429 || attempt >= maxRetries) {
      return resp
    }

    // 释放 429 响应体，避免连接悬挂
    try {
      await resp.text()
    } catch {
      /* ignore */
    }

    const ra = resp.headers.get('retry-after')
    const delayMs = calculateBackoffMs(ra, attempt + 1)
    console.warn(
      `[safeFetch] 429 Too Many Requests (${sanitizeForLog(url)})，${Math.round(delayMs / 1000)}s 后重试 (${attempt + 1}/${maxRetries})`
    )

    await new Promise<void>((resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(init.signal.reason ?? new Error('This operation was aborted'))
        return
      }

      function onAbort(): void {
        clearTimeout(backoffTimer)
        reject(init?.signal?.reason ?? new Error('This operation was aborted'))
      }

      const backoffTimer = setTimeout(() => {
        init?.signal?.removeEventListener('abort', onAbort)
        resolve()
      }, delayMs)

      init?.signal?.addEventListener('abort', onAbort, { once: true })
    })

    attempt++
  }
}
