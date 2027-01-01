export type FileKind = 'all' | 'folder' | 'document' | 'video' | 'audio' | 'image' | 'archive' | 'other'
export interface FileInfo {
  name: string
  path: string
  size?: number
  directory?: boolean
  modified?: string
  type?: string
}
export function getFileExtension(name: string, explicitType?: string): string {
  const normalizedType = typeof explicitType === 'string' ? explicitType.trim().replace(/^\./, '').toLowerCase() : ''
  if (normalizedType) return normalizedType
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}
export function isVideoFile(file: Pick<FileInfo, 'name' | 'type'>): boolean {
  return /^(mp4|mkv|mov|webm|flv|ts|video)$/.test(getFileExtension(file.name, file.type))
}
export function isAudioFile(file: Pick<FileInfo, 'name' | 'type'>): boolean {
  return /^(mp3|m4a|wav|flac|ogg|aac|audio)$/.test(getFileExtension(file.name, file.type))
}
export function isImageFile(file: Pick<FileInfo, 'name' | 'type'>): boolean {
  return /^(png|jpg|jpeg|gif|webp|bmp|avif|svg)$/.test(getFileExtension(file.name, file.type))
}
export function fileKind(file: Pick<FileInfo, 'name' | 'directory' | 'type'>): Exclude<FileKind, 'all'> {
  if (file.directory) return 'folder'
  const ext = getFileExtension(file.name, file.type)
  if (isVideoFile(file)) return 'video'
  if (isAudioFile(file)) return 'audio'
  if (isImageFile(file)) return 'image'
  if (/^(pdf|docx?|xlsx?|pptx?|txt|md|csv|html?|rtf)$/.test(ext)) return 'document'
  if (/^(zip|rar|7z|tar|gz)$/.test(ext)) return 'archive'
  return 'other'
}
export function matchesFile(
  file: Pick<FileInfo, 'name' | 'directory' | 'type' | 'modified'>,
  query: string,
  kind: FileKind,
  extraSearchText?: string
): boolean {
  if (kind !== 'all' && fileKind(file) !== kind) return false
  const q = query.trim().toLocaleLowerCase()
  if (!q) return true
  const hay = `${file.name} ${file.modified ?? ''} ${extraSearchText ?? ''}`.toLocaleLowerCase()
  return q.split(/\s+/).filter(Boolean).every(term => hay.includes(term))
}
export function fileSummary(files: FileInfo[]) {
  const regular = files.filter(file => !file.directory)
  const known = regular.filter(file => typeof file.size === 'number' && Number.isFinite(file.size) && file.size >= 0)
  return {
    files: regular.length,
    folders: files.length - regular.length,
    knownBytes: known.reduce((sum, file) => sum + file.size!, 0),
    unknown: regular.length - known.length
  }
}
export async function copyFileText(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error('当前环境无法访问剪贴板')
  await navigator.clipboard.writeText(text)
}
