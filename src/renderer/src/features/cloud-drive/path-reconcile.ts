import type { CloudEntry } from '@shared/cloud-drive'

export function isPathPrefix(prefix: string[], full: string[]): boolean {
  return (
    prefix.length > 0 &&
    prefix.length <= full.length &&
    prefix.every((seg, idx) => full[idx] === seg)
  )
}

/**
 * 删除或移走条目后，若当前浏览路径（或分栏中的祖先目录）已被移除，
 * 自动回退到最近的存活父目录，杜绝分栏视图继续请求已删除目录报 HTTP 404。
 */
export function reconcilePathAfterRemoval(
  currentPath: string[],
  removedEntries: CloudEntry[]
): string[] {
  let nextPath = currentPath
  for (const entry of removedEntries) {
    if (entry.path.length > 0 && isPathPrefix(entry.path, nextPath)) {
      nextPath = entry.path.slice(0, -1)
    }
  }
  return nextPath
}

/**
 * 重命名当前目录或祖先目录后，平滑替换路径对应段，保持停留在原位置而不触发 404。
 */
export function reconcilePathAfterRename(
  currentPath: string[],
  oldPath: string[],
  newName: string
): string[] {
  const clean = newName.trim()
  if (!clean || oldPath.length === 0 || !isPathPrefix(oldPath, currentPath)) {
    return currentPath
  }
  const next = [...currentPath]
  next[oldPath.length - 1] = clean
  return next
}

/** 判断某路径（如当前预览文件）是否落入已删除/移走的条目范围内 */
export function isPathAffectedByRemoval(
  targetPath: string[],
  removedEntries: CloudEntry[]
): boolean {
  return removedEntries.some(entry => entry.path.length > 0 && isPathPrefix(entry.path, targetPath))
}

/** 判断云盘接口错误是否属于目录不存在 (HTTP 404 / DirectoryNotFound) */
export function isDirectoryNotFoundError(error?: string | null): boolean {
  return /404|DirectoryNotFound|Directory not found|NotFound/i.test(error || '')
}
