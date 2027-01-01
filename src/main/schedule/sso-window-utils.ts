import type Electron from 'electron'

export const SSO_PROBE_TIMEOUT_MS = 5_000
export const SSO_LOAD_URL_TIMEOUT_MS = 7_000
export const SSO_TOTAL_TIMEOUT_MS = 10_000

/**
 * 为隐藏 BrowserWindow 的 loadURL 施加硬超时上限，防止慢节点（如 j.sjtu.edu.cn）
 * 在 loadURL 自身挂起 30s+ 导致后续轮询超时逻辑失效。
 */
export async function loadUrlBounded(
  win: Electron.BrowserWindow,
  url: string,
  label: string,
  timeoutMs = SSO_LOAD_URL_TIMEOUT_MS
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      win.loadURL(url).catch(err => {
        console.warn(`[schedule] ${label} loadURL 异常:`, err instanceof Error ? err.message : String(err))
      }),
      new Promise<void>(resolve => {
        timer = setTimeout(() => {
          console.warn(`[schedule] ${label} loadURL 超时 (${timeoutMs}ms)，继续检查当前页面状态`)
          resolve()
        }, timeoutMs)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 为隐藏窗口 executeJavaScript 施加短超时，避免页面阻塞主线程探针 */
export async function execJsBounded<T>(
  win: Electron.BrowserWindow,
  code: string,
  fallback: T,
  timeoutMs = 2_000
): Promise<T> {
  if (win.isDestroyed()) return fallback
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      win.webContents.executeJavaScript(code).catch(() => fallback) as Promise<T>,
      new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(fallback), timeoutMs)
      })
    ])
  } catch {
    return fallback
  } finally {
    if (timer) clearTimeout(timer)
  }
}
