import { useState } from 'react'
import { useAppStore } from '../../../store/app'
import pkg from '../../../../../../package.json'

export interface AboutSectionProps {
  updateChecking: boolean
  updateMessage: string | null
  updateMessageError?: boolean
  handleManualCheckUpdate: () => Promise<void>
}

export function AboutSection({
  updateChecking,
  updateMessage,
  updateMessageError = false,
  handleManualCheckUpdate
}: AboutSectionProps) {
  const autoDownloadUpdate = useAppStore(s => s.autoDownloadUpdate)
  const setAutoDownloadUpdate = useAppStore(s => s.setAutoDownloadUpdate)
  const openFeedbackModal = useAppStore(s => s.openFeedbackModal)
  const updateInfo = useAppStore(s => s.updateInfo)
  const updatePhase = useAppStore(s => s.updatePhase)
  const updateProgress = useAppStore(s => s.updateProgress)
  const updateError = useAppStore(s => s.updateError)
  const setUpdateRuntime = useAppStore(s => s.setUpdateRuntime)
  const [logsActionError, setLogsActionError] = useState<string | null>(null)
  const [updateActionError, setUpdateActionError] = useState<string | null>(null)

  const hasAvailableUpdate = Boolean(updateInfo?.hasUpdate && updateInfo?.latestVersion)
  const hasAsset = Boolean(updateInfo?.asset)

  const handleStartDownload = (): void => {
    setUpdateRuntime({ updateProgress: null, updateError: null, updatePhase: 'downloading' })
    void window.api.downloadUpdate().then(res => {
      if (res && !res.ok && res.error) {
        setUpdateRuntime({ updatePhase: 'failed', updateError: res.error })
      }
    }).catch(err => {
      setUpdateRuntime({
        updatePhase: 'failed',
        updateError: err instanceof Error ? err.message : '下载启动失败'
      })
    })
  }

  return (
              <section className="space-y-6">
                <div className="divide-y divide-bd">
                  {/* 版本信息卡片 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-text-1">交大课程转存助手</span>
                        <span className="rounded-md bg-accent/10 px-2 py-0.5 text-2xs font-semibold text-accent font-mono">
                          v{window.api?.version || pkg.version}
                        </span>
                        {hasAvailableUpdate && (
                          <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-2xs font-semibold text-emerald-600 dark:text-emerald-400 font-mono">
                            新版 v{updateInfo?.latestVersion}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-text-3">
                        上海交通大学课程一站式转存与同步套件 · Canvas / 录播 / 慕课 / 交大云盘
                      </div>
                      {updateMessage && (
                        <div className={`text-xs font-medium mt-1 ${updateMessageError ? 'text-danger' : 'text-accent'}`}>
                          {updateMessage}
                        </div>
                      )}
                      {updatePhase === 'failed' && updateError && (
                        <div className="text-xs text-danger mt-1">
                          更新下载失败：{updateError}
                        </div>
                      )}
                      {updateActionError && (
                        <div className="text-xs text-danger mt-1" role="alert">
                          {updateActionError}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {hasAvailableUpdate ? (
                        updatePhase === 'ready' ? (
                          <button
                            type="button"
                            onClick={async () => {
                              setUpdateActionError(null)
                              try {
                                const res = await window.api.installUpdate()
                                if (res && !res.ok) {
                                  setUpdateActionError(res.error || '启动安装失败，请重试')
                                }
                              } catch (err) {
                                setUpdateActionError(err instanceof Error ? err.message : '启动安装失败，请重试')
                              }
                            }}
                            className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-light transition-all cursor-pointer shadow-2xs"
                          >
                            安装并重启
                          </button>
                        ) : updatePhase === 'downloading' ? (
                          <button
                            type="button"
                            onClick={async () => {
                              setUpdateActionError(null)
                              try {
                                const res = await window.api.cancelUpdate()
                                if (res && !res.ok) {
                                  setUpdateActionError('取消更新失败，请重试')
                                  return
                                }
                                setUpdateRuntime({ updatePhase: 'idle', updateProgress: null })
                              } catch (err) {
                                setUpdateActionError(err instanceof Error ? err.message : '取消更新失败，请重试')
                              }
                            }}
                            className="rounded-xl border border-bd bg-surface-2 px-3.5 py-1.5 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs"
                          >
                            {updateProgress?.percent ? `下载中 ${Math.round(updateProgress.percent)}% · 取消` : '下载中… 取消'}
                          </button>
                        ) : hasAsset ? (
                          <button
                            type="button"
                            onClick={handleStartDownload}
                            className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-light transition-all cursor-pointer shadow-2xs"
                          >
                            {updatePhase === 'failed' ? '重试下载' : '下载更新'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              if (!updateInfo?.releaseUrl) return
                              setUpdateActionError(null)
                              try {
                                const res = await window.api.openExternal(updateInfo.releaseUrl)
                                if (res && !res.ok) {
                                  setUpdateActionError('无法打开发布页，请检查系统浏览器设置')
                                }
                              } catch (err) {
                                setUpdateActionError(err instanceof Error ? err.message : '无法打开发布页，请重试')
                              }
                            }}
                            className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-light transition-all cursor-pointer shadow-2xs"
                          >
                            前往发布页
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleManualCheckUpdate()}
                          disabled={updateChecking}
                          className="rounded-xl border border-bd bg-surface-2 px-3.5 py-1.5 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {updateChecking ? '正在检查…' : '检查更新'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 自动后台下载新版本 */}
                  <div className="flex items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">新版本后台自动下载</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        检测到新版本时后台下载，就绪后再提示安装。
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAutoDownloadUpdate(!autoDownloadUpdate)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-150 ${
                        autoDownloadUpdate ? 'bg-accent' : 'bg-surface-4'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-150 mt-0.5 ml-0.5 ${
                          autoDownloadUpdate ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  {/* 版本新功能导览 & 初始偏好向导 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">版本新功能导览与初始设置</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        查看版本更新亮点，或重新配置初始目录与偏好。
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          const s = useAppStore.getState()
                          s.setSetupWizardMode('whatsnew')
                          s.setShowSetupWizardModal(true)
                        }}
                        className="rounded-xl border border-accent/40 bg-accent/10 px-3.5 py-1.5 text-xs font-semibold text-accent hover:bg-accent/20 transition-all cursor-pointer shadow-2xs"
                      >
                        ✨ 查看各版本新功能
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const s = useAppStore.getState()
                          s.setSetupWizardMode('onboarding')
                          s.setShowSetupWizardModal(true)
                        }}
                        className="rounded-xl border border-bd bg-surface-2 px-3.5 py-1.5 text-xs font-semibold text-text-2 hover:text-accent hover:border-accent transition-all cursor-pointer shadow-2xs"
                      >
                        重新设置初始偏好
                      </button>
                    </div>
                  </div>

                  {/* 反馈与运行日志诊断 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">反馈建议与诊断日志</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        遇到问题可一键附带脱敏运行日志提交反馈，或查看本地日志文件。
                      </div>
                      {logsActionError && (
                        <div className="text-2xs text-danger">{logsActionError}</div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => openFeedbackModal({ type: 'bug' })}
                        className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-accent-light transition-all cursor-pointer shadow-2xs"
                      >
                        提交反馈与建议
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setLogsActionError(null)
                          try {
                            const res = await window.api?.feedback?.openLogsDir?.()
                            if (res && !res.ok) {
                              setLogsActionError(res.error || '无法打开日志目录')
                            }
                          } catch (err) {
                            setLogsActionError(err instanceof Error ? err.message : '无法打开日志目录')
                          }
                        }}
                        className="rounded-xl border border-bd bg-surface-2 px-3.5 py-1.5 text-xs font-medium text-text-2 hover:text-text-1 hover:bg-surface-3 transition-all cursor-pointer shadow-2xs"
                      >
                        打开日志目录
                      </button>
                    </div>
                  </div>

                  {/* 开源与技术说明 */}
                  <div className="py-5 space-y-2 text-2xs text-text-4">
                    <div className="flex items-center gap-2">
                      <span>SJTU All-In-One Downloader Suite</span>
                      <span>•</span>
                      <span>Electron + React + TypeScript + Tailwind CSS</span>
                    </div>
                    <p className="leading-relaxed">
                      面向上海交通大学师生的开源课程工具，所有请求均直连学校官方教学平台，账号凭据仅保存在本机加密存储中。
                    </p>
                  </div>
                </div>
              </section>
  )
}
