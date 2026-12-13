import type { DownloadMode } from '@shared/types'
import { sanitizeLocalDestRootPreference } from '@shared/utils'

/** An empty or non-absolute preference falls back to the app default absolute Downloads/SJTU课程 folder. */
export async function resolveLocalDestination(mode: DownloadMode, preference: string): Promise<string> {
  if (mode === 'cloud') return ''
  const validPreference = sanitizeLocalDestRootPreference(preference)
  if (validPreference) return validPreference
  const directory = await window.api.getDefaultDownloadsDir()
  if (!directory?.trim()) throw new Error('无法获取系统下载目录，请在设置中选择本地目录')
  return directory
}
