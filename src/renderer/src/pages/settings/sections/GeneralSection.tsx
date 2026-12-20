import { useAppStore, type Theme, type WindowCloseAction, type ExitWhenDownloadingPolicy } from '../../../store/app'
import { Segmented } from '../../../components/Segmented'
import { DropdownSelect, type DropdownOption } from '../../../components/widgets'
import { applyTheme } from '../../../components/TitleBar'

const DDL_REMINDER_OPTIONS: DropdownOption<number>[] = [
  { value: 2, label: '提前 2 小时' },
  { value: 12, label: '提前 12 小时' },
  { value: 24, label: '提前 24 小时' },
  { value: 48, label: '提前 48 小时' }
]

export function GeneralSection() {
  const theme = useAppStore(s => s.theme)
  const setTheme = useAppStore(s => s.setTheme)
  const canvasGroupByTerm = useAppStore(s => s.canvasGroupByTerm)
  const setCanvasGroupByTerm = useAppStore(s => s.setCanvasGroupByTerm)
  const windowCloseAction = useAppStore(s => s.windowCloseAction)
  const setWindowCloseAction = useAppStore(s => s.setWindowCloseAction)
  const exitWhenDownloading = useAppStore(s => s.exitWhenDownloading)
  const setExitWhenDownloading = useAppStore(s => s.setExitWhenDownloading)
  const ddlReminderEnabled = useAppStore(s => s.ddlReminderEnabled)
  const setDdlReminderEnabled = useAppStore(s => s.setDdlReminderEnabled)
  const ddlReminderHoursBefore = useAppStore(s => s.ddlReminderHoursBefore)
  const setDdlReminderHoursBefore = useAppStore(s => s.setDdlReminderHoursBefore)

  const onSelectTheme = (t: Theme): void => {
    setTheme(t)
    applyTheme(t)
  }

  return (
              <section className="space-y-6">
                <div className="divide-y divide-bd">
                  {/* 行 1：主题切换 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5">
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-text-1">界面外观模式</div>
                      <div className="text-xs text-text-3">跟随系统或固定浅色 / 深色</div>
                    </div>
                    <div className="shrink-0">
                      <Segmented
                        size="md"
                        value={theme}
                        onChange={(v) => onSelectTheme(v as Theme)}
                        options={[
                          { key: 'system', label: '💻 系统' },
                          { key: 'light', label: '☀️ 浅色' },
                          { key: 'dark', label: '🌙 深色' }
                        ]}
                      />
                    </div>
                  </div>

                  {/* 行 2：Canvas 课程默认分组方式 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">Canvas 默认展示方式</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        进入 Canvas 时的默认分组方式。
                      </div>
                    </div>
                    <div className="shrink-0">
                      <Segmented
                        size="md"
                        value={canvasGroupByTerm ? 'term' : 'flat'}
                        onChange={(v) => setCanvasGroupByTerm(v === 'term')}
                        options={[
                          { key: 'term', label: '🗂️ 按学期分栏折叠' },
                          { key: 'flat', label: '📄 平铺全部课程' }
                        ]}
                      />
                    </div>
                  </div>

                  {/* 行 4：关闭主窗口动作 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">关闭主窗口动作</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        点击窗口关闭按钮时的默认行为。
                      </div>
                    </div>
                    <div className="shrink-0">
                      <Segmented
                        size="md"
                        value={windowCloseAction}
                        onChange={(v) => setWindowCloseAction(v as WindowCloseAction)}
                        options={[
                          { key: 'tray', label: '最小化到系统托盘' },
                          { key: 'taskbar', label: '最小化到任务栏' },
                          { key: 'quit', label: '彻底退出应用' }
                        ]}
                      />
                    </div>
                  </div>

                  {/* 行 5：正在下载时关闭策略 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">正在下载时关闭策略</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        仍有任务传输时关闭窗口的处理方式。
                      </div>
                    </div>
                    <div className="shrink-0">
                      <Segmented
                        size="md"
                        value={exitWhenDownloading}
                        onChange={(v) => setExitWhenDownloading(v as ExitWhenDownloadingPolicy)}
                        options={[
                          { key: 'prompt', label: '始终弹窗询问确认' },
                          { key: 'background', label: '自动转入托盘继续下载' },
                          { key: 'pause_quit', label: '退出时自动取消任务' }
                        ]}
                      />
                    </div>
                  </div>

                  {/* 行 6：作业与考试临期桌面提醒 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">临期桌面提醒</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        Canvas 作业截止、考试安排或个人待办临近时发送系统通知。
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <Segmented
                        size="md"
                        value={ddlReminderEnabled ? 'on' : 'off'}
                        onChange={(v) => setDdlReminderEnabled(v === 'on')}
                        options={[
                          { key: 'on', label: '开启提醒' },
                          { key: 'off', label: '关闭' }
                        ]}
                      />
                      {ddlReminderEnabled && (
                        <DropdownSelect
                          value={ddlReminderHoursBefore}
                          options={DDL_REMINDER_OPTIONS}
                          onChange={(val) => setDdlReminderHoursBefore(val)}
                          className="min-w-[116px]"
                        />
                      )}
                    </div>
                  </div>
                </div>
              </section>
  )
}
