import { useEffect, useState } from 'react'
import { useAppStore } from '../../../store/app'
import { Segmented } from '../../../components/Segmented'
import { IconCloud, IconFolder } from '../../../components/Icons'
import type { DownloadMode } from '@shared/types'
import {
  DEFAULT_NAMING_TEMPLATE,
  CLOUD_DEST_PRESETS,
  formatCloudArchivePreview,
  formatLocalArchivePreview,
  normalizeCloudPath
} from '../../../../../shared/utils'

export interface StorageSectionProps {
  handleSelectFolder: () => Promise<void>
  handleResetLocalFolder?: () => void
  handleOpenLocalFolder?: () => Promise<void>
  resolvedLocalPath: string
  isDefaultLocalPath: boolean
  isCustomTemplate: boolean
  setIsCustomTemplate: (val: boolean) => void
}

export function StorageSection({
  handleSelectFolder,
  handleResetLocalFolder,
  handleOpenLocalFolder,
  resolvedLocalPath,
  isDefaultLocalPath,
  isCustomTemplate,
  setIsCustomTemplate
}: StorageSectionProps) {
  const storeDownloadMode = useAppStore(s => s.downloadMode)
  const setDownloadMode = useAppStore(s => s.setDownloadMode)
  const storeFileConflictStrategy = useAppStore(s => s.fileConflictStrategy)
  const setFileConflictStrategy = useAppStore(s => s.setFileConflictStrategy)
  const storeNamingTemplate = useAppStore(s => s.namingTemplate)
  const setNamingTemplate = useAppStore(s => s.setNamingTemplate)
  const storeCloudDestRoot = useAppStore(s => s.cloudDestRoot)
  const setCloudDestRoot = useAppStore(s => s.setCloudDestRoot)

  const snapshot = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null
  const downloadMode = snapshot?.downloadMode ?? storeDownloadMode
  const fileConflictStrategy = snapshot?.fileConflictStrategy ?? storeFileConflictStrategy
  const namingTemplate = snapshot?.namingTemplate ?? storeNamingTemplate
  const cloudDestRoot = snapshot?.cloudDestRoot ?? storeCloudDestRoot

  const showLocal = downloadMode !== 'cloud'
  const showCloud = downloadMode !== 'local'
  const normalizedCloudRoot = cloudDestRoot || '/SJTU课程备份'
  const isPresetCloudPath = CLOUD_DEST_PRESETS.some(p => p.value === normalizedCloudRoot)
  const [isCustomCloudPath, setIsCustomCloudPath] = useState(!isPresetCloudPath)
  const [openPathError, setOpenPathError] = useState<string | null>(null)

  useEffect(() => {
    setIsCustomCloudPath(!CLOUD_DEST_PRESETS.some(p => p.value === normalizedCloudRoot))
  }, [normalizedCloudRoot])

  return (
              <section className="space-y-6">
                <div className="divide-y divide-bd">
                  {/* 行 1：存储目标模式 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">存储目标模式</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        {downloadMode === 'local' && '仅存放在本地磁盘指定目录中'}
                        {downloadMode === 'cloud' && '不落本地硬盘，直接转存到交大云盘（配置校内节点后可免本机流量）'}
                        {downloadMode === 'both' && '先下载至本地，完成后自动转存备份到交大云盘（不重复耗费下载流量）'}
                      </div>
                    </div>
                    <div className="shrink-0">
                      <Segmented
                        size="md"
                        value={downloadMode}
                        onChange={(v) => setDownloadMode(v as DownloadMode)}
                        options={[
                          { key: 'local', label: '本地' },
                          { key: 'cloud', label: '交大云盘' },
                          { key: 'both', label: '双备份' }
                        ]}
                      />
                    </div>
                  </div>

                  {/* 行 2：本地保存目录（仅本地保存或双备份时展示） */}
                  {showLocal && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 min-w-0 flex-1 pr-4">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-text-1">本地保存目录</span>
                        {isDefaultLocalPath && resolvedLocalPath && (
                          <span className="rounded-md bg-accent/10 text-accent px-1.5 py-0.5 text-3xs font-semibold border border-accent/20">
                            系统默认
                          </span>
                        )}
                      </div>
                      <div className="truncate font-mono text-xs text-text-3" title={resolvedLocalPath || '系统默认下载目录'}>
                        {resolvedLocalPath || '系统默认下载目录'}
                      </div>
                      {openPathError && (
                        <div className="text-2xs text-danger" role="alert">{openPathError}</div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleSelectFolder}
                        className="rounded-lg border border-bd bg-surface-2 px-3 py-1.5 text-xs font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 cursor-pointer shadow-2xs"
                      >
                        更改路径…
                      </button>
                      {!isDefaultLocalPath && handleResetLocalFolder && (
                        <button
                          type="button"
                          onClick={handleResetLocalFolder}
                          className="rounded-lg border border-bd bg-surface-2 px-3 py-1.5 text-xs font-medium text-text-3 transition-all hover:bg-surface-3 hover:text-accent cursor-pointer shadow-2xs"
                        >
                          恢复默认目录
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={async () => {
                          setOpenPathError(null)
                          if (handleOpenLocalFolder) {
                            await handleOpenLocalFolder()
                          } else if (window.api?.openPath) {
                            try {
                              const res = await window.api.openPath(resolvedLocalPath)
                              if (res && !res.ok) {
                                setOpenPathError(res.error || '无法打开目标目录，请检查路径是否存在')
                              }
                            } catch (err) {
                              setOpenPathError(err instanceof Error ? err.message : '无法打开目标目录，请检查路径是否存在')
                            }
                          }
                        }}
                        className="rounded-lg border border-bd bg-surface-2 px-3 py-1.5 text-xs font-medium text-text-2 transition-all hover:bg-surface-3 hover:text-text-1 cursor-pointer shadow-2xs"
                        title="在系统文件管理器中打开保存主目录"
                      >
                        打开所在目录 ↗
                      </button>
                    </div>
                  </div>
                  )}

                  {/* 行：交大云盘保存目录（仅云盘直传或双备份时展示） */}
                  {showCloud && (
                  <div className="py-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 max-w-sm">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-text-1">交大云盘保存目录</span>
                          {cloudDestRoot === '/SJTU课程备份' && (
                            <span className="rounded-md bg-accent/10 text-accent px-1.5 py-0.5 text-3xs font-semibold border border-accent/20">
                              默认预设
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-text-3 leading-relaxed">
                          教学资源在交大云盘个人空间中的顶层目录
                        </div>
                      </div>
                      {/* 快捷切换胶囊 */}
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {CLOUD_DEST_PRESETS.map(preset => {
                          const isSelected = !isCustomCloudPath && normalizedCloudRoot === preset.value
                          return (
                            <button
                              key={preset.value}
                              type="button"
                              onClick={() => {
                                setCloudDestRoot(preset.value)
                                setIsCustomCloudPath(false)
                              }}
                              className={`rounded-full px-2.5 py-1 text-xs font-medium transition-all cursor-pointer ${
                                isSelected
                                  ? 'bg-accent text-white shadow-2xs font-semibold'
                                  : 'bg-surface-2 border border-bd text-text-3 hover:text-text-1 hover:border-bd-strong hover:bg-surface-3'
                              }`}
                            >
                              {preset.label}
                            </button>
                          )
                        })}
                        <button
                          type="button"
                          onClick={() => setIsCustomCloudPath(true)}
                          className={`rounded-full px-2.5 py-1 text-xs font-medium transition-all cursor-pointer ${
                            isCustomCloudPath || !isPresetCloudPath
                              ? 'bg-accent text-white shadow-2xs font-semibold'
                              : 'bg-surface-2 border border-bd text-text-3 hover:text-text-1 hover:border-bd-strong hover:bg-surface-3'
                          }`}
                        >
                          自定义…
                        </button>
                      </div>
                    </div>

                    {/* 自定义路径输入（仅选择自定义或非预设路径时展开，避免与下方目录预览重复） */}
                    {(isCustomCloudPath || !isPresetCloudPath) && (
                      <div className="rounded-xl border border-bd bg-surface-2/50 p-3">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-text-3 shrink-0">自定义路径：</span>
                          <input
                            type="text"
                            value={cloudDestRoot}
                            onChange={e => setCloudDestRoot(e.target.value)}
                            onBlur={() => setCloudDestRoot(normalizeCloudPath(cloudDestRoot))}
                            placeholder="/SJTU课程备份"
                            className="h-9 flex-1 rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-mono text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-2 focus:ring-accent/15 transition-all"
                          />
                          {cloudDestRoot !== '/SJTU课程备份' && (
                            <button
                              type="button"
                              onClick={() => {
                                setCloudDestRoot('/SJTU课程备份')
                                setIsCustomCloudPath(false)
                              }}
                              className="text-2xs text-text-3 hover:text-accent cursor-pointer shrink-0"
                            >
                              恢复默认
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  )}

                  {/* 行 3：文件归档路径模板 */}
                  <div className="py-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1 max-w-sm">
                        <div className="text-sm font-medium text-text-1">文件归档与目录结构</div>
                        <div className="text-xs text-text-3 leading-relaxed">
                          自定义下载文件在本地磁盘与交大云盘中的多级目录组织结构
                        </div>
                      </div>
                      <div className="shrink-0">
                        <Segmented
                          size="md"
                          value={
                            isCustomTemplate
                              ? 'custom'
                              : namingTemplate === '{term}/{course}/{category}/{fileName}'
                                ? 'full'
                                : namingTemplate === '{course}/{category}/{fileName}'
                                  ? 'course_cat'
                                  : namingTemplate === '{course}/{fileName}'
                                    ? 'flat'
                                    : 'custom'
                          }
                          onChange={(v) => {
                            if (v === 'full') {
                              setNamingTemplate('{term}/{course}/{category}/{fileName}')
                              setIsCustomTemplate(false)
                            } else if (v === 'course_cat') {
                              setNamingTemplate('{course}/{category}/{fileName}')
                              setIsCustomTemplate(false)
                            } else if (v === 'flat') {
                              setNamingTemplate('{course}/{fileName}')
                              setIsCustomTemplate(false)
                            } else {
                              setIsCustomTemplate(true)
                            }
                          }}
                          options={[
                            { key: 'full', label: '学期/课程/分类' },
                            { key: 'course_cat', label: '课程/分类' },
                            { key: 'flat', label: '紧凑扁平' },
                            { key: 'custom', label: '自定义…' }
                          ]}
                        />
                      </div>
                    </div>

                    {/* 自定义模板输入与动态路径效果预览 */}
                    <div className="rounded-xl border border-bd bg-surface-2/50 p-3 space-y-2.5">
                      {isCustomTemplate && (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-text-3 shrink-0">自定义结构：</span>
                            <input
                              type="text"
                              value={namingTemplate}
                              onChange={e => setNamingTemplate(e.target.value)}
                              placeholder="{term}/{course}/{category}/{fileName}"
                              className="h-9 flex-1 rounded-xl border border-bd bg-surface-1 px-3 py-1.5 text-xs font-mono text-text-1 placeholder:text-text-4 outline-none focus:border-accent focus:ring-2 focus:ring-accent/15 transition-all"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setNamingTemplate(DEFAULT_NAMING_TEMPLATE)
                                setIsCustomTemplate(false)
                              }}
                              className="text-2xs text-text-3 hover:text-accent cursor-pointer"
                            >
                              恢复默认
                            </button>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-text-4">
                            <span>可用占位符：</span>
                            {['{platform}', '{term}', '{course}', '{category}', '{fileName}'].map(tag => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => {
                                  if (!namingTemplate.includes(tag)) {
                                    setNamingTemplate(namingTemplate ? `${namingTemplate}/${tag}` : tag)
                                  }
                                }}
                                className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-accent hover:bg-surface-4 transition-colors cursor-pointer"
                              >
                                {tag}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="space-y-1.5 text-2xs text-text-3 font-mono">
                        {showLocal && (
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="inline-flex items-center gap-1 text-accent select-none font-sans font-medium shrink-0">
                              <IconFolder size={12} />
                              <span>本机保存示例：</span>
                            </span>
                            <span className="truncate text-text-2" title={formatLocalArchivePreview(resolvedLocalPath, namingTemplate)}>
                              {formatLocalArchivePreview(resolvedLocalPath, namingTemplate)}
                            </span>
                          </div>
                        )}
                        {showCloud && (
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="inline-flex items-center gap-1 text-accent select-none font-sans font-medium shrink-0">
                              <IconCloud size={12} />
                              <span>云盘保存示例：</span>
                            </span>
                            <span className="truncate text-text-2" title={formatCloudArchivePreview(cloudDestRoot, namingTemplate)}>
                              {formatCloudArchivePreview(cloudDestRoot, namingTemplate)}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 行 4：同名冲突 */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-5">
                    <div className="space-y-1 max-w-sm">
                      <div className="text-sm font-medium text-text-1">同名文件冲突策略</div>
                      <div className="text-xs text-text-3 leading-relaxed">
                        {fileConflictStrategy === 'skip' ? '目标位置已存在同名且大小一致的文件时自动跳过' : '始终重新下载并覆盖旧版文件'}
                      </div>
                    </div>
                    <div className="shrink-0">
                      <Segmented
                        size="md"
                        value={fileConflictStrategy}
                        onChange={(v) => setFileConflictStrategy(v as any)}
                        options={[
                          { key: 'skip', label: '智能跳过' },
                          { key: 'overwrite', label: '覆盖更新' }
                        ]}
                      />
                    </div>
                  </div>
                </div>
              </section>
  )
}
