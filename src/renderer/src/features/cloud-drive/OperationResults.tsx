import type { CloudOperationResult } from '@shared/cloud-drive'
import { Button } from '../../components/ui'
export function OperationResults({
  results,
  onClear,
  raised = false
}: {
  results: CloudOperationResult[]
  onClear: () => void
  raised?: boolean
}) {
  if (!results.length) return null
  const pending = results.filter(item => item.state === 'pending').length
  return (
    <details
      data-testid="cloud-operation-results"
      className={`fixed right-4 z-[55] w-[min(92vw,30rem)] rounded-xl border border-bd bg-surface-1/95 p-3 text-xs shadow-2xl backdrop-blur-xl transition-[bottom] duration-200 ${
        raised ? 'bottom-24' : 'bottom-12'
      }`}
      open={pending > 0 || undefined}
    >
      <summary className="cursor-pointer select-none text-text-2">
        操作结果：完成 {results.filter(item => item.state === 'done').length} 项 · 处理中 {pending} 项 · 未完成{' '}
        {results.filter(item => item.state === 'error').length} 项
      </summary>
      <ul className="mt-2 max-h-36 space-y-2 overflow-auto">
        {results.map((item, index) => (
          <li key={index} className={`break-all ${item.state === 'error' ? 'text-danger' : 'text-text-2'}`}>
            {item.source.join('/')} → {item.destination.join('/')} ·{' '}
            {item.state === 'done' ? '完成' : item.state === 'pending' ? `服务器处理中（${item.taskId}）` : item.error}
          </li>
        ))}
      </ul>
      <Button className="mt-2" onClick={onClear}>
        清除已结束记录
      </Button>
    </details>
  )
}
