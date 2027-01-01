import { useCallback, useEffect, useRef, useState } from 'react'
import native, { APP_VERSION, type AppUpdateCheckResult } from './native'
import { useTransientMessage } from './TransientMessage'

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}

export function UpdateSettings({
  info,
  onInfoChange
}: {
  info: AppUpdateCheckResult | null
  onInfoChange: (next: AppUpdateCheckResult) => void
}) {
  const [checking, setChecking] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'downloading' | 'verifying'>('idle')
  const [progress, setProgress] = useState<{ bytes: number; total: number }>({ bytes: 0, total: 0 })
  const [currentVersion, setCurrentVersion] = useState(info?.currentVersion || APP_VERSION)
  const [canInstall, setCanInstall] = useState<boolean>(info?.canInstall ?? true)
  const [needsPermission, setNeedsPermission] = useState(false)
  const [message, setMessage] = useTransientMessage()
  const mounted = useRef(true)

  const refreshLocalInfo = useCallback(async () => {
    try {
      const local = await native.appUpdateInfo()
      if (!mounted.current) return
      setCurrentVersion(local.currentVersion)
      setCanInstall(local.canInstall)
      if (local.canInstall) setNeedsPermission(false)
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    mounted.current = true
    void refreshLocalInfo()
    const onVisible = () => {
      if (!document.hidden) void refreshLocalInfo()
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    let handle: { remove: () => Promise<void> } | null = null
    void native.addListener('updateProgress', event => {
      if (!mounted.current) return
      if (event.phase === 'downloading' || event.phase === 'verifying') {
        setPhase(event.phase)
        setProgress({ bytes: event.bytes || 0, total: event.total || 0 })
      }
    }).then(h => { handle = h })
    return () => {
      mounted.current = false
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
      void handle?.remove()
    }
  }, [refreshLocalInfo])

  const handleCheck = useCallback(async () => {
    if (checking || downloading) return
    setChecking(true)
    setMessage('')
    try {
      const res = await native.checkAppUpdate()
      if (!mounted.current) return
      setCurrentVersion(res.currentVersion)
      setCanInstall(res.canInstall)
      onInfoChange(res)
      if (!res.hasUpdate) {
        setMessage('当前已是最新版本。')
      }
    } catch (error) {
      if (!mounted.current) return
      setMessage(error instanceof Error ? error.message : '检查更新失败，请检查网络连接或稍后重试。')
    } finally {
      if (mounted.current) setChecking(false)
    }
  }, [checking, downloading, onInfoChange, setMessage])

  const handleDownload = useCallback(async () => {
    if (!info || !info.hasUpdate || downloading) return
    setDownloading(true)
    setPhase('downloading')
    setProgress({ bytes: 0, total: info.assetSize || 0 })
    setMessage('')
    try {
      const res = await native.downloadAppUpdate({
        assetName: info.assetName,
        downloadUrl: info.downloadUrl,
        checksumsUrl: info.checksumsUrl
      })
      if (!mounted.current) return
      setCanInstall(res.canInstall)
      onInfoChange({ ...info, downloadedReady: true, canInstall: res.canInstall })
      setMessage('安装包校验通过，点击「安装更新」即可覆盖升级，保留已有日程和设置。')
    } catch (error) {
      if (!mounted.current) return
      setMessage(error instanceof Error ? error.message : '下载更新失败，请稍后重试。')
    } finally {
      if (mounted.current) {
        setDownloading(false)
        setPhase('idle')
      }
    }
  }, [downloading, info, onInfoChange, setMessage])

  const handleInstall = useCallback(async () => {
    if (!info?.assetName) return
    setMessage('')
    try {
      const res = await native.installAppUpdate({ assetName: info.assetName })
      if (!mounted.current) return
      if (res.needsPermission) {
        setCanInstall(false)
        setNeedsPermission(true)
        setMessage('请先在系统设置中允许本应用安装未知应用，返回后再点击「安装更新」。')
      }
    } catch (error) {
      if (!mounted.current) return
      const msg = error instanceof Error ? error.message : '无法启动安装程序，请重新下载。'
      setMessage(msg)
      if (msg.includes('重新下载')) {
        onInfoChange({ ...info, downloadedReady: false })
      }
    }
  }, [info, onInfoChange, setMessage])

  const handleOpenPermission = useCallback(async () => {
    try {
      await native.openInstallPermissionSettings()
    } catch {
      setMessage('无法直接跳转系统设置，请在手机设置中开启本应用的「安装未知应用」权限。')
    }
  }, [setMessage])

  const handleCancel = useCallback(async () => {
    try {
      await native.cancelAppUpdate()
    } catch { /* ignore */ }
  }, [])

  const handleOpenBrowser = useCallback(async () => {
    try {
      await native.openReleasePage({ url: info?.releaseUrl })
    } catch {
      setMessage('暂时无法打开浏览器，请手动访问 GitHub Releases 页面。')
    }
  }, [info?.releaseUrl, setMessage])

  const percent =
    progress.total > 0 ? Math.min(100, Math.round((progress.bytes / progress.total) * 100)) : 0
  const ready = Boolean(info?.hasUpdate && info?.downloadedReady)

  return (
    <div className="update-settings-content">
      <p className="settings-intro">
        从官方 GitHub Release 检查安卓正式版，下载后自动核对 SHA-256 校验和，覆盖安装不会清除本地日程与设置。
      </p>
      {message && <p role="status" className="settings-message">{message}</p>}

      <section className="settings-group">
        <h3>版本状态</h3>
        <p className="permission-state">
          当前版本：v{currentVersion}
          {info ? (info.hasUpdate ? ` · 可更新至 v${info.latestVersion}` : ' · 已是最新') : ''}
        </p>

        {downloading && (
          <div className="update-progress-wrap" aria-live="polite">
            <div className="update-progress-meta">
              <span>
                {phase === 'verifying'
                  ? '正在核对安装包校验和…'
                  : progress.total > 0
                    ? `正在下载安装包（${percent}%）…`
                    : '正在下载安装包…'}
              </span>
              {progress.bytes > 0 && (
                <span>
                  {formatSize(progress.bytes)}
                  {progress.total > 0 ? ` / ${formatSize(progress.total)}` : ''}
                </span>
              )}
            </div>
            <div className="update-progress-track">
              <div
                className="update-progress-fill"
                style={{ width: `${phase === 'verifying' ? 100 : Math.max(4, percent)}%` }}
              />
            </div>
          </div>
        )}

        <div className="settings-actions" style={{ marginTop: 14 }}>
          {downloading ? (
            <button type="button" className="button button--tonal" onClick={() => void handleCancel()}>
              取消下载
            </button>
          ) : ready ? (
            !canInstall || needsPermission ? (
              <button type="button" className="button button--filled" onClick={() => void handleOpenPermission()}>
                前往开启安装权限
              </button>
            ) : (
              <button type="button" className="button button--filled" onClick={() => void handleInstall()}>
                安装更新
              </button>
            )
          ) : info?.hasUpdate ? (
            <button type="button" className="button button--filled" onClick={() => void handleDownload()}>
              下载更新{info.assetSize > 0 ? `（${formatSize(info.assetSize)}）` : ''}
            </button>
          ) : (
            <button
              type="button"
              className="button button--filled"
              disabled={checking}
              onClick={() => void handleCheck()}
            >
              {checking ? '正在检查更新…' : '检查更新'}
            </button>
          )}

          {!downloading && info?.hasUpdate && (
            <button
              type="button"
              className="button button--tonal"
              disabled={checking}
              onClick={() => void handleCheck()}
            >
              重新检查
            </button>
          )}
          <button type="button" className="button button--tonal" onClick={() => void handleOpenBrowser()}>
            浏览器打开发布页
          </button>
        </div>

        {ready && (
          <p className="settings-help">
            安装包已就绪，点击安装即可覆盖升级，保留已有日程和设置。
          </p>
        )}
      </section>

      {info?.hasUpdate && info.releaseNotes && (
        <section className="settings-group">
          <h3>v{info.latestVersion} 更新说明</h3>
          <pre className="update-notes">{info.releaseNotes}</pre>
        </section>
      )}
    </div>
  )
}
