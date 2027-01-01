import { parentPort, workerData } from 'node:worker_threads'
import { extractPdfBufferInProcess } from './pdf-extract-core'

const run = async (): Promise<void> => {
  if (!parentPort) return
  const payload = workerData as { bytes?: Uint8Array } | undefined
  if (!payload?.bytes || !(payload.bytes instanceof Uint8Array)) {
    parentPort.postMessage({ ok: false, error: '无效的 PDF 工作线程输入' })
    return
  }
  const result = await extractPdfBufferInProcess(payload.bytes)
  parentPort.postMessage(result)
}

void run().catch(err => {
  parentPort?.postMessage({
    ok: false,
    error: `解析 PDF 文本失败：${err instanceof Error ? err.message : String(err)}`
  })
})
