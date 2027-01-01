import type { CloudEntry, CloudOperationKind, CloudOperationResult } from '@shared/cloud-drive'

export function isPathPrefix(prefix: string[], full: string[]): boolean {
  return (
    prefix.length > 0 &&
    prefix.length <= full.length &&
    prefix.every((seg, idx) => full[idx] === seg)
  )
}

export function isSamePath(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((seg, idx) => b[idx] === seg)
}

/**
 * 仅依据 state === 'done' 的移动结果提取真正已移走的条目，
 * 确保失败或 pending 的移动任务不会被误当作成功而踢出当前目录或清空剪贴板。
 */
export function getCompletedMoveEntries(
  requestedEntries: CloudEntry[],
  results: CloudOperationResult[]
): CloudEntry[] {
  const completed: CloudEntry[] = []
  for (const res of results) {
    if (res.state !== 'done') continue
    const match = requestedEntries.find(entry => isSamePath(entry.path, res.source))
    completed.push(match ?? { path: res.source, type: 'file' })
  }
  return completed
}

/**
 * 移动或删除结束后收敛剪贴板：仅移除已完成移走/删除的条目，
 * 失败或仍在服务器端处理的条目继续保留在剪贴板中。
 */
export function reconcileClipboardAfterRemoval<T extends { kind: CloudOperationKind; entries: CloudEntry[] }>(
  clipboard: T | null,
  removedEntries: CloudEntry[]
): T | null {
  if (!clipboard || removedEntries.length === 0) return clipboard
  const remaining = clipboard.entries.filter(entry => !isPathAffectedByRemoval(entry.path, removedEntries))
  if (remaining.length === 0) return null
  if (remaining.length === clipboard.entries.length) return clipboard
  return { ...clipboard, entries: remaining }
}

/**
 * 重命名目录或文件后，同步更新剪贴板中受影响的条目路径。
 */
export function reconcileClipboardAfterRename<T extends { kind: CloudOperationKind; entries: CloudEntry[] }>(
  clipboard: T | null,
  oldPath: string[],
  newName: string
): T | null {
  if (!clipboard) return null
  let changed = false
  const nextEntries = clipboard.entries.map(entry => {
    const nextPath = reconcilePathAfterRename(entry.path, oldPath, newName)
    if (nextPath !== entry.path) {
      changed = true
      return { ...entry, path: nextPath }
    }
    return entry
  })
  return changed ? { ...clipboard, entries: nextEntries } : clipboard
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
