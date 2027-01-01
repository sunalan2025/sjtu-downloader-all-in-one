// 启动清理：每次打开应用清掉上次残留的临时/半下载文件、已安装更新包及超限浏览器缓存，释放本地空间。
// 纯 fs + Electron Session 缓存接口操作，绝不触碰 Cookie、LocalStorage、日程/日记或用户下载成品。

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeComparePath } from './utils/paths'

// 应用子目录名（Canvas / 好大学在线 / 旁听课程），下载根下统一。
export const APP_COURSE_DIRS = ['Canvas课程', '好大学在线', 'SJTU旁听课程']

/** 单分区 Chromium HTTP 磁盘缓存上限（80 MB） */
export const DEFAULT_ELECTRON_DISK_CACHE_LIMIT_BYTES = 80 * 1024 * 1024
/** 单分区 Chromium 媒体缓存上限（32 MB） */
export const DEFAULT_ELECTRON_MEDIA_CACHE_LIMIT_BYTES = 32 * 1024 * 1024
/** 多分区累计 Cache + Code Cache 触发后台自动清理的阈值（150 MB） */
export const DEFAULT_ELECTRON_CACHE_PRUNE_THRESHOLD_BYTES = 150 * 1024 * 1024

const STALE_ASSIGN_DIR_TTL_MS = 24 * 60 * 60 * 1000
const APP_VERSION_MARKER_FILE = '.last-app-version'
const ELECTRON_CACHE_SUBDIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Partitions/sjtu/Cache',
  'Partitions/sjtu/Code Cache',
  'Partitions/sjtu/GPUCache',
  'Partitions/sjtu/DawnGraphiteCache',
  'Partitions/sjtu/DawnWebGPUCache'
] as const

export interface CachePrunableSession {
  clearCache: () => Promise<void>
  clearCodeCaches?: (options: Record<string, unknown>) => Promise<void>
}

/** 递归遍历 dir，仅清理 *.part 临时未完成文件。
 *  保留 *.mp4、*.ts 等所有合法文件与课件代码——用户选定目录里的成品与文件绝不误删。
 *  遇到符号链接时跳过，严禁穿越软链接。 */
export function cleanupHalfDownloaded(dir: string, protectedPaths: readonly string[] = []): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch (_err) {
    // 目录不存在或无读取权限时静默返回
    return
  }

  for (const name of entries) {
    const p = join(dir, name)
    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(p, { throwIfNoEntry: false })
    } catch (_err) {
      // 偶发文件系统锁占或无权限读取时跳过
      continue
    }
    if (!st || st.isSymbolicLink()) continue

    if (st.isDirectory()) {
      cleanupHalfDownloaded(p, protectedPaths)
    } else if (name.endsWith('.part')) {
      if (protectedPaths.some(kept => normalizeComparePath(kept) === normalizeComparePath(p))) continue
      try {
        unlinkSync(p)
      } catch (err) {
        // 遇到文件锁占或只读权限时跳过，记录调试日志
        console.debug('[cleanup] 删除残留 .part 失败:', err instanceof Error ? err.message : err)
      }
    }
  }
}

/** 递归统计目录内常规文件总字节数（严格跳过符号链接，受 maxDepth 限制） */
export function measureDirectoryBytes(dirPath: string, maxDepth = 6): number {
  if (maxDepth < 0) return 0
  let entries: string[]
  try {
    entries = readdirSync(dirPath)
  } catch {
    return 0
  }
  let total = 0
  for (const name of entries) {
    const full = join(dirPath, name)
    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(full, { throwIfNoEntry: false })
    } catch {
      continue
    }
    if (!st || st.isSymbolicLink()) continue
    if (st.isDirectory()) {
      total += measureDirectoryBytes(full, maxDepth - 1)
    } else if (st.isFile()) {
      total += st.size
    }
  }
  return total
}

/** 启动时清理上次更新后残留的安装包目录（%TEMP%/sjtu-update* 及旧版 Windows updater 目录）。
 *  仅应在应用刚启动、尚未发起新下载时调用。任一步失败不抛、不阻塞启动。 */
export function cleanupStaleUpdateInstallers(opts?: {
  tempDir?: string
  localAppDataDir?: string
}): { removed: string[] } {
  const removed: string[] = []
  const tempBase = opts?.tempDir || tmpdir()
  const targets = [
    join(tempBase, 'sjtu-update'),
    join(tempBase, 'sjtu-update-extract'),
    join(tempBase, 'sjtu-update-replace.sh')
  ]

  const localAppData = opts?.localAppDataDir ?? (process.platform === 'win32' ? process.env.LOCALAPPDATA : undefined)
  if (localAppData) {
    targets.push(join(localAppData, 'sjtu-course-downloader-updater'))
  }

  for (const target of targets) {
    let st: ReturnType<typeof lstatSync>
    try {
      st = lstatSync(target, { throwIfNoEntry: false })
    } catch {
      continue
    }
    if (!st || st.isSymbolicLink()) continue
    try {
      rmSync(target, { recursive: true, force: true })
      removed.push(target)
    } catch (err) {
      console.debug('[cleanup] 清理残留更新安装包失败:', err instanceof Error ? err.message : err)
    }
  }
  return { removed }
}

/** 版本升级后首次启动或缓存总量超阈值时，后台清理 Electron Session 的 HTTP/V8 字节码缓存。
 *  严格只调用 clearCache / clearCodeCaches，绝不触碰 Cookie、LocalStorage、IndexedDB、session.enc 或业务数据。 */
export async function pruneElectronCachesIfNeeded(opts: {
  userDataDir: string
  currentVersion: string
  sessions: readonly CachePrunableSession[]
  maxCacheBytes?: number
}): Promise<{ cleared: boolean; reason?: 'version-change' | 'size-limit'; bytesBefore: number }> {
  const { userDataDir, currentVersion, sessions } = opts
  const threshold = opts.maxCacheBytes ?? DEFAULT_ELECTRON_CACHE_PRUNE_THRESHOLD_BYTES
  const markerPath = join(userDataDir, APP_VERSION_MARKER_FILE)

  let prevVersion = ''
  try {
    if (existsSync(markerPath)) {
      prevVersion = readFileSync(markerPath, 'utf8').trim()
    }
  } catch {
    prevVersion = ''
  }

  let bytesBefore = 0
  for (const sub of ELECTRON_CACHE_SUBDIRS) {
    bytesBefore += measureDirectoryBytes(join(userDataDir, sub))
  }

  const normalizedCurrent = currentVersion.trim()
  const versionChanged = Boolean(normalizedCurrent && prevVersion !== normalizedCurrent)
  const sizeExceeded = bytesBefore > threshold
  const reason: 'version-change' | 'size-limit' | undefined = versionChanged
    ? 'version-change'
    : sizeExceeded
      ? 'size-limit'
      : undefined

  let cleared = false
  if (reason && sessions.length > 0) {
    await Promise.allSettled(
      sessions.flatMap(ses => {
        const jobs: Promise<void>[] = [ses.clearCache()]
        if (typeof ses.clearCodeCaches === 'function') {
          jobs.push(ses.clearCodeCaches({}))
        }
        return jobs
      })
    )
    cleared = true
  }

  if (normalizedCurrent && prevVersion !== normalizedCurrent) {
    try {
      mkdirSync(userDataDir, { recursive: true })
      writeFileSync(markerPath, `${normalizedCurrent}\n`, 'utf8')
    } catch {
      /* ignore */
    }
  }

  return { cleared, reason, bytesBefore }
}

/** 启动清理残留文件。
 *  - cloud-only 临时根（C:/tmp | /tmp）+ OS tmpdir 下的应用子目录：纯中间产物，整目录 rmSync。
 *  - 若用户恰好把 localDestRoot 设成了 tempRoot/tmpdir，跳过整删，交由 .part 安全清理，避免误删用户文件。
 *  - OS tmpdir/sjtu-ppt-*：PPT 图片临时目录，rmSync。
 *  - OS tmpdir/sjtu-canvas-assign-*（超过 24 小时）：过期云盘作业临时目录，rmSync。
 *  - localDestRoot（用户选定目录）应用子目录：仅删除 *.part，保留全部成品与代码文件。
 *  任一步失败不抛、不阻塞启动。 */
export function cleanupStaleDownloads(
  localDestRoot?: string,
  protectedPaths: readonly string[] = [],
  opts?: { tempDir?: string; nowMs?: number }
): void {
  const tempRoot = process.platform === 'win32' ? 'C:/tmp' : '/tmp'
  const osTmp = opts?.tempDir || tmpdir()
  const nowMs = opts?.nowMs ?? Date.now()
  // 1) cloud-only 临时根 + OS tmpdir 下的应用子目录：整目录删（纯中间产物）。
  //    若用户恰好把 localDestRoot 设成了 tempRoot/tmpdir，通过 normalizeComparePath 规范化比较跳过整删。
  for (const base of [tempRoot, osTmp]) {
    if (localDestRoot && normalizeComparePath(base) === normalizeComparePath(localDestRoot)) continue
    for (const d of APP_COURSE_DIRS) {
      const targetDir = join(base, d)
      const normalizedTarget = normalizeComparePath(targetDir).replace(/\\/g, '/')
      if (protectedPaths.some(kept => {
        const normalized = normalizeComparePath(kept).replace(/\\/g, '/')
        return normalized === normalizedTarget || normalized.startsWith(normalizedTarget + '/')
      })) continue
      if (!existsSync(targetDir)) continue
      try {
        rmSync(targetDir, { recursive: true, force: true })
      } catch (err) {
        console.debug('[cleanup] 清理临时应用目录失败:', err instanceof Error ? err.message : err)
      }
    }
  }

  // 2) PPT 图片临时目录（tmpdir/sjtu-ppt-*）与超过 24h 的作业临时目录（tmpdir/sjtu-canvas-assign-*）
  let tmpEntries: string[] = []
  try {
    tmpEntries = readdirSync(osTmp)
  } catch (_err) {
    /* ignore */
  }

  for (const name of tmpEntries) {
    if (name.startsWith('sjtu-ppt-')) {
      const targetPptDir = join(osTmp, name)
      let st: ReturnType<typeof lstatSync>
      try {
        st = lstatSync(targetPptDir, { throwIfNoEntry: false })
      } catch {
        continue
      }
      if (!st || st.isSymbolicLink()) continue
      try {
        rmSync(targetPptDir, { recursive: true, force: true })
      } catch (err) {
        console.debug('[cleanup] 清理 PPT 临时目录失败:', err instanceof Error ? err.message : err)
      }
    } else if (name.startsWith('sjtu-canvas-assign-')) {
      const targetAssignDir = join(osTmp, name)
      let st: ReturnType<typeof lstatSync>
      try {
        st = lstatSync(targetAssignDir, { throwIfNoEntry: false })
      } catch {
        continue
      }
      if (!st || st.isSymbolicLink()) continue
      if (nowMs - st.mtimeMs < STALE_ASSIGN_DIR_TTL_MS) continue
      try {
        rmSync(targetAssignDir, { recursive: true, force: true })
      } catch (err) {
        console.debug('[cleanup] 清理过期作业临时目录失败:', err instanceof Error ? err.message : err)
      }
    }
  }

  // 3) localDestRoot 应用子目录：仅清理半下载 .part 文件，保留 .mp4 等所有成品及代码文件。
  if (localDestRoot) {
    for (const d of APP_COURSE_DIRS) {
      cleanupHalfDownloaded(join(localDestRoot, d), protectedPaths)
    }
  }
}
