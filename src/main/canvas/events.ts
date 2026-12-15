import type { DownloadProgress } from '../../shared/types'

/** Canvas 轻量事件发送回调 */
export type CanvasEmitter = (channel: string, data?: unknown) => void
export type CanvasProgressSink = (progress: DownloadProgress) => void

let _emit: CanvasEmitter | null = null
let _progressSink: CanvasProgressSink | null = null

export function setCanvasEmitter(emitter: CanvasEmitter): void {
  _emit = emitter
}

export function setCanvasProgressSink(sink: CanvasProgressSink | null): void {
  _progressSink = sink
}

export function emitCanvasTaskSnapshot(progress: DownloadProgress): void {
  _progressSink?.(progress)
}

export function emitToRenderer(channel: string, data?: unknown): void {
  _emit?.(channel, data)
}

export function emitScanProgress(courseId: number, phase: string, message: string): void {
  emitToRenderer('canvas:scan-progress', { courseId, phase, message })
}
