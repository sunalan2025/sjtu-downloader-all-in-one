import { useState, useEffect, useRef } from 'react'
import { useAppStore } from '../../../store/app'
import { Segmented } from '../../../components/Segmented'
import {
  IconBolt,
  IconCheckCircle,
  IconCloud,
  IconCopy,
  IconKey,
  IconServer,
  IconShield,
  IconTerminal
} from '../../../components/Icons'
import { parseWorkerShareConfig, serializeWorkerShareConfig } from '@shared/utils'
import type { PrivateWorkerTestResult, SshDeployWorkerResult, SshTunnelStatus } from '@shared/types'

function generateClientRandomToken(): string {
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function NetworkSection() {
  const storeConcurrency = useAppStore(s => s.concurrency)
  const setConcurrency = useAppStore(s => s.setConcurrency)
  const storeMaxDownloadSpeedKBps = useAppStore(s => s.maxDownloadSpeedKBps)
  const setMaxDownloadSpeedKBps = useAppStore(s => s.setMaxDownloadSpeedKBps)

  const storePrivateWorkerConfig = useAppStore(s => s.privateWorkerConfig)
  const setPrivateWorkerConfig = useAppStore(s => s.setPrivateWorkerConfig)

  const snapshot = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null
  const concurrency = snapshot?.concurrency ?? storeConcurrency
  const maxDownloadSpeedKBps = snapshot?.maxDownloadSpeedKBps ?? storeMaxDownloadSpeedKBps
  const privateWorkerConfig = snapshot?.privateWorkerConfig ?? storePrivateWorkerConfig
  const tunnelConfig = privateWorkerConfig?.tunnel ?? {
    enabled: false,
    host: '',
    remotePort: 6880,
    localPort: 6880
  }

  const [workerTesting, setWorkerTesting] = useState(false)
  const [workerTestResult, setWorkerTestResult] = useState<PrivateWorkerTestResult | null>(null)
  const [sshDeploying, setSshDeploying] = useState(false)
  const [sshDeployResult, setSshDeployResult] = useState<SshDeployWorkerResult | null>(null)
  const [devWorkerInfo, setDevWorkerInfo] = useState<{ isDev: boolean; devWorkerUrl: string | null } | null>(null)
  const [tunnelAccordionOpen, setTunnelAccordionOpen] = useState(Boolean(tunnelConfig.enabled))
  const [tunnelStatus, setTunnelStatus] = useState<SshTunnelStatus | null>(null)
  const [actionNotice, setActionNotice] = useState<string>('')
  const [importBoxOpen, setImportBoxOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importError, setImportError] = useState('')

  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flashNotice = (msg: string): void => {
    setActionNotice(msg)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null
      setActionNotice(prev => (prev === msg ? '' : prev))
    }, 3000)
  }

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    let mounted = true
    if (typeof window !== 'undefined' && window.api?.getSshTunnelStatus) {
      window.api
        .getSshTunnelStatus()
        .then(status => {
          if (!mounted || !status) return
          setTunnelStatus(status)
        })
        .catch(() => undefined)
    }
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    let mounted = true
    if (typeof window !== 'undefined' && window.api?.credentials?.getWorkerToken) {
      window.api.credentials
        .getWorkerToken()
        .then(token => {
          if (!mounted || !token) return
          if (!useAppStore.getState().privateWorkerConfig?.authToken) {
            setPrivateWorkerConfig({ authToken: token })
          }
        })
        .catch(() => undefined)
    }
    return () => {
      mounted = false
    }
  }, [setPrivateWorkerConfig])

  useEffect(() => {
    let mounted = true
    if (typeof window !== 'undefined' && window.api?.getDevWorkerInfo) {
      window.api
        .getDevWorkerInfo()
        .then(info => {
          if (!mounted || !info) return
          setDevWorkerInfo(info)
          const curCfg = useAppStore.getState().privateWorkerConfig
          if (info.isDev && info.devWorkerUrl && !curCfg?.tunnel?.enabled) {
            if (!curCfg?.endpointUrl || curCfg.endpointUrl === 'http://127.0.0.1:6880') {
              setPrivateWorkerConfig({ endpointUrl: info.devWorkerUrl })
            }
          }
        })
        .catch(() => undefined)
    }
    return () => {
      mounted = false
    }
  }, [setPrivateWorkerConfig])

  const handleTestWorker = async () => {
    if (!window?.api?.testPrivateWorker) return
    setWorkerTesting(true)
    setWorkerTestResult(null)
    try {
      const res = await window.api.testPrivateWorker(
        privateWorkerConfig.endpointUrl,
        privateWorkerConfig.authToken,
        privateWorkerConfig.tunnel
      )
      setWorkerTestResult(res)
    } catch (err) {
      setWorkerTestResult({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setWorkerTesting(false)
      window.api?.getSshTunnelStatus?.().then(setTunnelStatus).catch(() => undefined)
    }
  }

  const handleDeployWorkerViaSsh = async () => {
    if (!window?.api?.deployWorkerViaSsh) return
    setSshDeploying(true)
    setSshDeployResult(null)
    setWorkerTestResult(null)
    try {
      const res = await window.api.deployWorkerViaSsh({
        enabled: true,
        host: tunnelConfig.host,
        remotePort: tunnelConfig.remotePort || 6880,
        localPort: tunnelConfig.localPort || 6880
      })
      setSshDeployResult(res)
      if (res.success && res.endpointUrl) {
        setPrivateWorkerConfig({
          enabled: true,
          endpointUrl: res.endpointUrl,
          ...(res.authToken ? { authToken: res.authToken } : {}),
          tunnel: { enabled: true }
        })
      }
    } catch (err) {
      setSshDeployResult({
        success: false,
        error: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setSshDeploying(false)
      window.api?.getSshTunnelStatus?.().then(setTunnelStatus).catch(() => undefined)
    }
  }

  const handleStopTunnel = async () => {
    if (!window?.api?.stopSshTunnel) return
    try {
      const res = await window.api.stopSshTunnel()
      if (res && !res.success) {
        flashNotice(res.error || '断开安全通道失败，请重试')
      }
    } catch (err) {
      flashNotice(err instanceof Error ? err.message : '断开安全通道失败，请重试')
    } finally {
      window.api?.getSshTunnelStatus?.().then(setTunnelStatus).catch(() => undefined)
    }
  }

  const copyText = (text: string, label: string): void => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(
        () => flashNotice(`已复制${label}`),
        () => flashNotice('复制失败，请手动复制')
      )
    } else {
      flashNotice('复制失败，请手动复制')
    }
  }

  const handleGenerateToken = (): void => {
    const token = generateClientRandomToken()
    setPrivateWorkerConfig({ authToken: token })
    setWorkerTestResult(null)
    flashNotice('已生成 32 位高熵密钥')
  }

  const handleCopyNodeCommand = (): void => {
    const port = tunnelConfig.remotePort || 6880
    const token = privateWorkerConfig.authToken?.trim() || generateClientRandomToken()
    if (!privateWorkerConfig.authToken?.trim()) {
      setPrivateWorkerConfig({ authToken: token })
    }
    copyText(`PORT=${port} HOST=127.0.0.1 WORKER_TOKEN=${token} node scripts/private-worker-daemon.mjs`, 'Node 启动命令')
  }

  const handleCopyDockerCommand = (): void => {
    const port = tunnelConfig.remotePort || 6880
    const token = privateWorkerConfig.authToken?.trim() || generateClientRandomToken()
    if (!privateWorkerConfig.authToken?.trim()) {
      setPrivateWorkerConfig({ authToken: token })
    }
    copyText(
      `docker run -d --name sjtu-worker --restart unless-stopped -p 127.0.0.1:${port}:6880 -e HOST=0.0.0.0 -e WORKER_TOKEN=${token} -v ~/sjtu-downloads:/data/downloads -e WORKER_DOWNLOAD_ROOT=/data/downloads sjtu-downloader-worker:latest`,
      'Docker 启动命令'
    )
  }

  const handleExportProfile = (): void => {
    const json = serializeWorkerShareConfig({
      endpointUrl: privateWorkerConfig.endpointUrl,
      storageMode: privateWorkerConfig.storageMode,
      serverDownloadDir: privateWorkerConfig.serverDownloadDir,
      tunnel: tunnelConfig.enabled ? tunnelConfig : undefined
    })
    copyText(json, '脱敏节点配置（不含密钥）')
  }

  const handleImportProfile = (): void => {
    const parsed = parseWorkerShareConfig(importText)
    if (!parsed.ok || !parsed.profile) {
      setImportError(parsed.error || '配置格式无效')
      return
    }
    setPrivateWorkerConfig({
      enabled: true,
      endpointUrl: parsed.profile.endpointUrl,
      storageMode: parsed.profile.storageMode,
      ...(parsed.profile.serverDownloadDir ? { serverDownloadDir: parsed.profile.serverDownloadDir } : {}),
      ...(parsed.profile.tunnel ? { tunnel: parsed.profile.tunnel } : {})
    })
    setImportError('')
    setImportText('')
    setImportBoxOpen(false)
    setWorkerTestResult(null)
    flashNotice('已导入节点配置（请单独填写访问密钥）')
  }

  const SPEED_PRESETS = [0, 5120, 10240, 25600, 51200]
  const isPresetSpeed = SPEED_PRESETS.includes(maxDownloadSpeedKBps)
  const [isCustomSpeed, setIsCustomSpeed] = useState(!isPresetSpeed && maxDownloadSpeedKBps > 0)
  const [customSpeedMBText, setCustomSpeedMBText] = useState(
    maxDownloadSpeedKBps > 0 ? (maxDownloadSpeedKBps / 1024).toFixed(1).replace(/\.0$/, '') : '10'
  )

  useEffect(() => {
    const preset = SPEED_PRESETS.includes(maxDownloadSpeedKBps)
    setIsCustomSpeed(!preset && maxDownloadSpeedKBps > 0)
    if (maxDownloadSpeedKBps > 0) {
      setCustomSpeedMBText((maxDownloadSpeedKBps / 1024).toFixed(1).replace(/\.0$/, ''))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxDownloadSpeedKBps])

  return (
    <section className="space-y-6">
      <div className="divide-y divide-bd">
        {/* 并发数 */}
        <div className="pb-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-1">
              <div className="text-sm font-medium text-text-1">最大并发任务数</div>
              <div className="text-xs text-text-3">
                同时进行网络传输的文件数量，千兆有线网络推荐 5~8，校园网无线 Wi-Fi 推荐 3
              </div>
            </div>
            <div className="flex items-center gap-1.5 self-start sm:self-auto">
              {[1, 3, 5, 8].map(p => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setConcurrency(p)}
                  className={`rounded-md px-2.5 py-1 text-xs font-mono transition-all cursor-pointer ${
                    concurrency === p
                      ? 'bg-accent text-white font-semibold'
                      : 'bg-surface-2 text-text-3 hover:bg-surface-3 hover:text-text-1'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-4 rounded-xl bg-surface-2/60 p-3.5">
            <span className="text-xs text-text-3 shrink-0">1</span>
            <input
              type="range"
              min={1}
              max={16}
              step={1}
              value={concurrency}
              onChange={e => setConcurrency(parseInt(e.target.value, 10))}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface-4 accent-accent"
            />
            <span className="text-xs text-text-3 shrink-0">16</span>
            <div className="flex items-center gap-1 shrink-0 rounded-lg border border-bd bg-surface-1 px-2 py-1 shadow-2xs">
              <input
                type="number"
                min={1}
                max={16}
                value={concurrency}
                onChange={e => {
                  const val = parseInt(e.target.value, 10)
                  if (!isNaN(val)) {
                    setConcurrency(Math.max(1, Math.min(16, val)))
                  }
                }}
                className="w-8 !border-0 !bg-transparent !shadow-none !rounded-none !px-0 text-center font-mono text-sm font-bold text-accent outline-none focus:ring-0"
                title="直接键入 1~16 并发数"
              />
              <span className="text-2xs text-text-3 select-none">并发</span>
            </div>
          </div>
        </div>

        {/* 全局下载限速 */}
        <div className="py-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 max-w-sm">
              <div className="text-sm font-medium text-text-1">全局下载限速</div>
              <div className="text-xs text-text-3 leading-relaxed">
                限制单机总下载带宽，避免占满网络影响其他正常业务
              </div>
            </div>
            <div className="shrink-0">
              <Segmented
                size="md"
                value={isCustomSpeed ? 'custom' : String(maxDownloadSpeedKBps)}
                onChange={v => {
                  if (v === 'custom') {
                    setIsCustomSpeed(true)
                    const mb = parseFloat(customSpeedMBText) || 10
                    setMaxDownloadSpeedKBps(Math.round(mb * 1024))
                  } else {
                    setIsCustomSpeed(false)
                    const kbps = parseInt(v, 10)
                    setMaxDownloadSpeedKBps(kbps)
                    if (kbps > 0) {
                      setCustomSpeedMBText((kbps / 1024).toFixed(1).replace(/\.0$/, ''))
                    }
                  }
                }}
                options={[
                  { key: '0', label: '不限速' },
                  { key: '5120', label: '5 MB/s' },
                  { key: '10240', label: '10 MB/s' },
                  { key: '25600', label: '25 MB/s' },
                  { key: '51200', label: '50 MB/s' },
                  { key: 'custom', label: '自定义…' }
                ]}
              />
            </div>
          </div>

          {isCustomSpeed && (
            <div className="rounded-xl border border-bd bg-surface-2/40 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="text-xs font-medium text-text-1">自定义限制速率 · MB/s</span>
                  <p className="text-2xs text-text-3">支持键入任意大小或拖动滑块连续调节</p>
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex items-center rounded-lg border border-bd bg-surface-1 px-2.5 py-1 shadow-2xs">
                    <input
                      type="number"
                      min={0.5}
                      max={200}
                      step={0.5}
                      value={customSpeedMBText}
                      onChange={e => {
                        const text = e.target.value
                        setCustomSpeedMBText(text)
                        const num = parseFloat(text)
                        if (!isNaN(num) && num > 0) {
                          setMaxDownloadSpeedKBps(Math.round(num * 1024))
                        }
                      }}
                      className="w-16 border-none bg-transparent text-right font-mono text-sm font-bold text-accent outline-none focus:ring-0"
                    />
                    <span className="ml-1 text-xs text-text-3 select-none">MB/s</span>
                  </div>
                  <span className="text-2xs text-text-4 font-mono">
                    约 {Math.round((maxDownloadSpeedKBps * 8) / 1000)} Mbps
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 pt-1">
                <span className="text-2xs text-text-3 shrink-0 font-mono">1 MB/s</span>
                <input
                  type="range"
                  min={1}
                  max={100}
                  step={1}
                  value={Math.min(100, Math.max(1, Math.round(maxDownloadSpeedKBps / 1024)))}
                  onChange={e => {
                    const mb = parseInt(e.target.value, 10)
                    setCustomSpeedMBText(String(mb))
                    setMaxDownloadSpeedKBps(mb * 1024)
                  }}
                  className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-surface-4 accent-accent"
                />
                <span className="text-2xs text-text-3 shrink-0 font-mono">100 MB/s</span>
              </div>
            </div>
          )}
        </div>

        {/* 校内远端加速节点 */}
        <div className="py-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 max-w-md">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-text-1">校内远端加速节点</span>
                <span className="rounded-md bg-accent/10 px-2 py-0.5 text-2xs font-semibold text-accent border border-accent/20">
                  校内加速
                </span>
              </div>
              <div className="text-xs text-text-3 leading-relaxed">
                将下载与云盘转存委托给你的校内主机（寝室 Linux、实验室服务器）执行，享受校园网高速内网通道，也可解决校外/VPN 下载旁听视频受限问题
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={privateWorkerConfig.enabled}
              onClick={() => {
                setPrivateWorkerConfig({ enabled: !privateWorkerConfig.enabled })
                setWorkerTestResult(null)
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                privateWorkerConfig.enabled ? 'bg-accent' : 'bg-surface-4'
              }`}
              title="开启或关闭校内远端加速节点"
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                  privateWorkerConfig.enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {privateWorkerConfig.enabled && (
            <div className="rounded-2xl border border-bd bg-surface-2/50 p-4 sm:p-5 space-y-4 animate-in fade-in duration-150">
              {devWorkerInfo?.isDev && devWorkerInfo.devWorkerUrl && !privateWorkerConfig.tunnel?.enabled && (
                <div className="flex items-center justify-between rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                    <span className="font-semibold">开发测试节点已自动就绪</span>
                    <span className="font-mono text-2xs opacity-80">({devWorkerInfo.devWorkerUrl})</span>
                  </div>
                  <span className="text-3xs text-text-4 font-mono select-none">即开即测</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* 节点地址输入 */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-text-2">服务节点地址</span>
                    <span className="text-3xs text-text-4">支持内网 IP 或穿透域名</span>
                  </div>
                  <input
                    type="text"
                    value={privateWorkerConfig.endpointUrl}
                    onChange={e => {
                      setPrivateWorkerConfig({ endpointUrl: e.target.value })
                      setWorkerTestResult(null)
                    }}
                    placeholder="http://127.0.0.1:6880"
                    className="w-full rounded-xl border border-bd bg-surface-1 px-3.5 py-2 font-mono text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-1 focus:ring-accent/30 transition-all shadow-2xs"
                  />
                </div>

                {/* 授权密钥输入 */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-text-2">访问授权密钥</span>
                    <button
                      type="button"
                      onClick={handleGenerateToken}
                      className="inline-flex items-center gap-1 text-3xs font-medium text-accent hover:underline cursor-pointer"
                    >
                      <IconKey size={11} />
                      <span>随机生成</span>
                    </button>
                  </div>
                  <input
                    type="password"
                    value={privateWorkerConfig.authToken || ''}
                    onChange={e => {
                      setPrivateWorkerConfig({ authToken: e.target.value })
                      setWorkerTestResult(null)
                    }}
                    placeholder="可选，若节点配置了密钥请输入"
                    className="w-full rounded-xl border border-bd bg-surface-1 px-3.5 py-2 font-mono text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-1 focus:ring-accent/30 transition-all shadow-2xs"
                  />
                </div>
              </div>

              {/* 快捷部署命令与配置共享栏 */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyNodeCommand}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-2xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer"
                >
                  <IconTerminal size={12} />
                  <span>复制 Node 启动命令</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyDockerCommand}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-2xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer"
                >
                  <IconCopy size={12} />
                  <span>复制 Docker 命令</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportProfile}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-2xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer"
                >
                  <span>导出脱敏配置</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportBoxOpen(prev => !prev)
                    setImportError('')
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-2xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer"
                >
                  <span>导入配置</span>
                </button>
                {actionNotice && (
                  <span className="inline-flex items-center gap-1 text-2xs font-medium text-emerald-600 dark:text-emerald-400">
                    <IconCheckCircle size={12} />
                    <span>{actionNotice}</span>
                  </span>
                )}
              </div>

              {importBoxOpen && (
                <div className="rounded-xl border border-bd bg-surface-1 p-3 space-y-2">
                  <div className="text-2xs font-medium text-text-2">粘贴宿友或课题组分享的脱敏节点配置 JSON：</div>
                  <textarea
                    rows={4}
                    value={importText}
                    onChange={e => {
                      setImportText(e.target.value)
                      setImportError('')
                    }}
                    placeholder='{"endpointUrl": "http://127.0.0.1:6880", "storageMode": "cloudpan"}'
                    className="w-full rounded-lg border border-bd bg-surface-2/60 p-2 font-mono text-2xs text-text-1 outline-none focus:border-accent"
                  />
                  {importError && <div className="text-2xs text-rose-500">{importError}</div>}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setImportBoxOpen(false)}
                      className="rounded-lg border border-bd bg-surface-1 px-3 py-1 text-2xs text-text-2 hover:bg-surface-2 cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={handleImportProfile}
                      className="rounded-lg bg-accent px-3 py-1 text-2xs font-medium text-white hover:bg-accent-light cursor-pointer"
                    >
                      应用配置
                    </button>
                  </div>
                </div>
              )}

              {/* 节点目标存储模式单选组 */}
              <div className="space-y-2 pt-1 border-t border-bd">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-text-2">节点目标存储模式</span>
                  <span className="text-3xs text-text-4">决定校内主机下载完成后的课件保存位置</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* 选项 1：转存至交大云盘 */}
                  <button
                    type="button"
                    onClick={() => setPrivateWorkerConfig({ storageMode: 'cloudpan' })}
                    className={`flex flex-col items-start p-3 rounded-xl border text-left cursor-pointer transition-all ${
                      (privateWorkerConfig.storageMode || 'cloudpan') === 'cloudpan'
                        ? 'border-accent bg-accent/5 ring-1 ring-accent/30 shadow-xs'
                        : 'border-bd bg-surface-1 hover:bg-surface-2/70 text-text-3'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <IconCloud size={15} className={(privateWorkerConfig.storageMode || 'cloudpan') === 'cloudpan' ? 'text-accent' : 'text-text-2'} />
                      <span
                        className={`text-xs font-semibold ${
                          (privateWorkerConfig.storageMode || 'cloudpan') === 'cloudpan' ? 'text-accent' : 'text-text-1'
                        }`}
                      >
                        转存至交大云盘 (JBox)
                      </span>
                    </div>
                    <p className="mt-1 text-2xs text-text-3 leading-relaxed">
                      免本机流量，由校内主机下载后直接转存备份到你的交大云盘
                    </p>
                  </button>

                  {/* 选项 2：保存在校内主机磁盘 */}
                  <button
                    type="button"
                    onClick={() => setPrivateWorkerConfig({ storageMode: 'server_local' })}
                    className={`flex flex-col items-start p-3 rounded-xl border text-left cursor-pointer transition-all ${
                      privateWorkerConfig.storageMode === 'server_local'
                        ? 'border-accent bg-accent/5 ring-1 ring-accent/30 shadow-xs'
                        : 'border-bd bg-surface-1 hover:bg-surface-2/70 text-text-3'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <IconServer size={15} className={privateWorkerConfig.storageMode === 'server_local' ? 'text-accent' : 'text-text-2'} />
                      <span
                        className={`text-xs font-semibold ${
                          privateWorkerConfig.storageMode === 'server_local' ? 'text-accent' : 'text-text-1'
                        }`}
                      >
                        保存在校内主机磁盘
                      </span>
                    </div>
                    <p className="mt-1 text-2xs text-text-3 leading-relaxed">
                      集中保存在寝室/实验室主机中，自动按课程与课件明细分级存储
                    </p>
                  </button>
                </div>

                {privateWorkerConfig.storageMode === 'server_local' && (
                  <div className="mt-2 rounded-xl border border-bd bg-surface-1 p-3 space-y-1.5 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-text-2">主机保存根目录</span>
                      <span className="text-3xs text-text-4">支持绝对路径或 ~ 家目录</span>
                    </div>
                    <input
                      type="text"
                      value={privateWorkerConfig.serverDownloadDir ?? '~/downloads'}
                      onChange={e => setPrivateWorkerConfig({ serverDownloadDir: e.target.value })}
                      placeholder="~/downloads"
                      className="w-full rounded-xl border border-bd bg-surface-2/50 px-3.5 py-2 font-mono text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-1 focus:ring-accent/30 transition-all shadow-2xs"
                    />
                    <div className="text-3xs text-text-3">
                      课件将自动存储于：<code className="font-mono text-text-2">{privateWorkerConfig.serverDownloadDir || '~/downloads'}/[课程名称]/[分类]/...</code>
                    </div>
                  </div>
                )}
              </div>

              {/* 通过 SSH 一键部署与自动连接 */}
              <div className="rounded-xl border border-bd bg-surface-1/50 p-3.5 space-y-3">
                <button
                  type="button"
                  onClick={() => setTunnelAccordionOpen(prev => !prev)}
                  className="flex w-full items-center justify-between text-left cursor-pointer group"
                  aria-expanded={tunnelAccordionOpen}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-text-3 text-xs group-hover:text-text-2 transition-colors">
                      {tunnelAccordionOpen ? '▾' : '▸'}
                    </span>
                    <span className="text-xs font-semibold text-text-2 group-hover:text-text-1 transition-colors">
                      通过 SSH 一键部署与自动连接
                    </span>
                    {tunnelConfig.enabled && (
                      <span className="rounded-md bg-accent/10 px-1.5 py-0.5 text-3xs font-semibold text-accent border border-accent/20">
                        已启用
                      </span>
                    )}
                  </div>
                  <span className="text-3xs text-text-4 font-mono">
                    {tunnelAccordionOpen ? '收起' : '展开'}
                  </span>
                </button>

                {tunnelAccordionOpen && (
                  <div className="pt-2 space-y-3.5 border-t border-bd animate-in fade-in duration-150">
                    <div className="flex items-center justify-between gap-4">
                      <div className="space-y-0.5">
                        <div className="text-xs font-medium text-text-1">启用 SSH 端口转发与远端托管</div>
                        <div className="text-3xs text-text-3">
                          无需在远端手动配置：支持一键下发零依赖 Node 服务、自动生成安全密钥并建立加密通道
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={tunnelConfig.enabled}
                        onClick={() => {
                          const nextEnabled = !tunnelConfig.enabled
                          const isDefaultUrl =
                            !privateWorkerConfig.endpointUrl ||
                            privateWorkerConfig.endpointUrl === 'http://127.0.0.1:6880'
                          setPrivateWorkerConfig({
                            ...(nextEnabled && isDefaultUrl
                              ? { endpointUrl: `http://127.0.0.1:${tunnelConfig.localPort || 6880}` }
                              : {}),
                            tunnel: { enabled: nextEnabled }
                          })
                          setWorkerTestResult(null)
                        }}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-150 ${
                          tunnelConfig.enabled ? 'bg-accent' : 'bg-surface-4'
                        }`}
                        title="开启或关闭 SSH 自动连接"
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-150 mt-0.5 ml-0.5 ${
                            tunnelConfig.enabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    {tunnelConfig.enabled && (
                      <div className="space-y-3 pt-1 animate-in fade-in duration-150">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-text-2">SSH 主机别名 / 地址</span>
                            <span className="text-3xs text-text-4">支持 ~/.ssh/config 主机别名、内网 IP 或域名</span>
                          </div>
                          <input
                            type="text"
                            value={tunnelConfig.host}
                            onChange={e => {
                              setPrivateWorkerConfig({
                                tunnel: { host: e.target.value }
                              })
                              setWorkerTestResult(null)
                              setSshDeployResult(null)
                            }}
                            placeholder="例如 lab-gpu 或 my-server"
                            className="w-full rounded-xl border border-bd bg-surface-1 px-3.5 py-2 font-mono text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-1 focus:ring-accent/30 transition-all shadow-2xs"
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-text-2">远端节点端口</span>
                              <span className="text-3xs text-text-4">仅监听远端回环 · 默认 6880</span>
                            </div>
                            <input
                              type="number"
                              min={1}
                              max={65535}
                              value={tunnelConfig.remotePort}
                              onChange={e => {
                                const val = parseInt(e.target.value, 10)
                                setPrivateWorkerConfig({
                                  tunnel: { remotePort: isNaN(val) ? 6880 : val }
                                })
                                setWorkerTestResult(null)
                              }}
                              placeholder="6880"
                              className="w-full rounded-xl border border-bd bg-surface-1 px-3.5 py-2 font-mono text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-1 focus:ring-accent/30 transition-all shadow-2xs"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-text-2">本地监听端口</span>
                              <span className="text-3xs text-text-4">本机转发端口 · 默认 6880</span>
                            </div>
                            <input
                              type="number"
                              min={1}
                              max={65535}
                              value={tunnelConfig.localPort}
                              onChange={e => {
                                const val = parseInt(e.target.value, 10)
                                const newPort = isNaN(val) ? 6880 : val
                                const isDefaultLocalUrl =
                                  !privateWorkerConfig.endpointUrl ||
                                  privateWorkerConfig.endpointUrl === `http://127.0.0.1:${tunnelConfig.localPort}` ||
                                  privateWorkerConfig.endpointUrl === 'http://127.0.0.1:6880'
                                setPrivateWorkerConfig({
                                  ...(isDefaultLocalUrl && !isNaN(val)
                                    ? { endpointUrl: `http://127.0.0.1:${val}` }
                                    : {}),
                                  tunnel: { localPort: newPort }
                                })
                                setWorkerTestResult(null)
                              }}
                              placeholder="6880"
                              className="w-full rounded-xl border border-bd bg-surface-1 px-3.5 py-2 font-mono text-xs text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-1 focus:ring-accent/30 transition-all shadow-2xs"
                            />
                          </div>
                        </div>

                        {/* SSH 一键部署动作与状态条 */}
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-bd bg-surface-2/70 px-3 py-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`inline-block h-2 w-2 rounded-full shrink-0 ${
                                tunnelStatus?.running ? 'bg-emerald-500' : 'bg-surface-4'
                              }`}
                            />
                            {tunnelStatus?.running ? (
                              <span className="truncate font-medium text-emerald-600 dark:text-emerald-400">
                                已通过安全通道连接至 {tunnelStatus.host || tunnelConfig.host}
                              </span>
                            ) : (
                              <span className="text-text-3">
                                填写已配置免密登录的 SSH 主机后，可一键自动部署并启动节点
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={sshDeploying || !tunnelConfig.host.trim()}
                              onClick={() => void handleDeployWorkerViaSsh()}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1 text-2xs font-semibold text-white shadow-2xs hover:bg-accent-light transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <IconTerminal size={12} />
                              <span>{sshDeploying ? '正在远端部署…' : '一键部署并启动'}</span>
                            </button>
                            {tunnelStatus?.running && (
                              <button
                                type="button"
                                onClick={handleStopTunnel}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-2xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 transition-all cursor-pointer"
                                title="断开当前安全通道"
                              >
                                断开
                              </button>
                            )}
                          </div>
                        </div>

                        {sshDeployResult && (
                          <div
                            className={`rounded-xl border p-3 text-xs space-y-2 ${
                              sshDeployResult.success
                                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {sshDeployResult.success ? (
                              <div className="flex flex-wrap items-center gap-2 font-medium">
                                <IconCheckCircle size={14} />
                                <span>
                                  远端节点已部署并连通（Node {sshDeployResult.remoteNodeVersion}
                                  {sshDeployResult.latencyMs ? ` · ${sshDeployResult.latencyMs}ms` : ''}）
                                </span>
                              </div>
                            ) : (
                              <>
                                <div className="font-medium">{sshDeployResult.error}</div>
                                {sshDeployResult.fallbackDockerCommand && (
                                  <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-1/80 px-2.5 py-1.5 font-mono text-2xs text-text-2">
                                    <span className="truncate">{sshDeployResult.fallbackDockerCommand}</span>
                                    <button
                                      type="button"
                                      onClick={() => copyText(sshDeployResult.fallbackDockerCommand!, 'Docker 兜底命令')}
                                      className="shrink-0 rounded-md border border-bd bg-surface-1 px-2 py-0.5 font-sans text-2xs text-accent hover:bg-surface-2 cursor-pointer"
                                    >
                                      复制命令
                                    </button>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 操作栏与测试反馈 */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-bd">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleTestWorker}
                    disabled={workerTesting || !privateWorkerConfig.endpointUrl.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-bd bg-surface-1 px-3.5 py-1.5 text-xs font-semibold text-text-1 shadow-2xs hover:bg-surface-2 active:scale-98 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <IconBolt size={13} className="text-accent" />
                    <span>{workerTesting ? '正在探测服务…' : '测试服务连接'}</span>
                  </button>

                  {workerTestResult && (
                    <div className="flex items-center gap-2 text-xs animate-in fade-in duration-150">
                      {workerTestResult.success ? (
                        <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                          <IconCheckCircle size={14} />
                          <span>连接成功</span>
                          <span className="font-mono text-2xs bg-emerald-500/10 px-2 py-0.5 rounded-md border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 font-semibold">
                            {workerTestResult.latencyMs}ms · v{workerTestResult.version}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-rose-500 font-medium max-w-sm sm:max-w-md">
                          <span>✕</span>
                          <span className="truncate" title={workerTestResult.error}>
                            {workerTestResult.error}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="inline-flex items-center gap-1.5 text-3xs text-text-4 select-none">
                  <IconShield size={12} />
                  <span>仅连接你自己的校内主机 · 登录凭据不留存远端</span>
                </div>
              </div>

              {/* 校内自建与校外排查说明 */}
              <div className="rounded-xl border border-sky-500/20 bg-sky-500/5 dark:bg-sky-500/10 p-3 text-2xs text-text-3 space-y-1 leading-relaxed">
                <div className="font-semibold text-text-1">
                  {devWorkerInfo?.isDev ? '开发环境无感调试说明' : '校内节点与校外访问说明'}
                </div>
                <p>
                  {devWorkerInfo?.isDev
                    ? '当前处于开发模式，主进程已在后台为您自动托管并启动了测试节点。直接点击上方的「测试服务连接」即可秒连验证。'
                    : '未配置校内节点时，云盘转存与双备份默认经本机网络中转。若在校外使用 VPN 仍遇到旁听视频无法拉流，可通过上方 SSH 一键在寝室或实验室主机拉起加速节点。'}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
