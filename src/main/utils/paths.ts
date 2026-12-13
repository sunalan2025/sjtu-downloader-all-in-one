import path from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { CLOUDPAN_DOWNLOAD_SUBDIR, DEFAULT_LOCAL_SUBDIR } from '../../shared/utils'

/** Filesystem semantics belong to the main process; renderer utilities must not import node:path. */
export function normalizeComparePath(value: string): string {
  if (!value) return ''
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 获取应用默认本地保存根目录：<系统下载目录>/SJTU课程（保证为绝对路径） */
export function getDefaultLocalDownloadsDir(): string {
  let baseDownloads: string
  try {
    baseDownloads = app?.getPath?.('downloads') || path.join(tmpdir(), 'downloads')
  } catch {
    baseDownloads = path.join(tmpdir(), 'downloads')
  }
  return path.normalize(path.join(baseDownloads, DEFAULT_LOCAL_SUBDIR))
}

/** 解析有效的绝对本地保存根目录：仅当传入为合法绝对路径时采用，否则统一回退到默认本地下载目录 */
export function resolveLocalRootPath(candidate?: unknown): string {
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim()
    if (trimmed && !trimmed.includes('\0') && path.isAbsolute(trimmed)) {
      return path.normalize(trimmed)
    }
  }
  return getDefaultLocalDownloadsDir()
}

/** 解析交大云盘下载的本地落地目录：默认归档在 <本地保存目录>/交大云盘，自定义“下载到指定位置”时不额外嵌套子目录 */
export function resolveCloudPanDownloadDir(targetDir?: unknown, useSubfolder = true): string {
  const base = resolveLocalRootPath(targetDir)
  return useSubfolder ? path.normalize(path.join(base, CLOUDPAN_DOWNLOAD_SUBDIR)) : base
}
