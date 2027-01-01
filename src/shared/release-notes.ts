import type { ActiveTab, ScheduleViewMode } from './types'
import { sanitizeLocalDestRootPreference } from './utils'

export interface ReleaseFeatureTarget {
  tab: ActiveTab
  settingsNav?: string
  scheduleViewMode?: ScheduleViewMode
}

export interface ReleaseFeatureHighlight {
  title: string
  whereToUse: string
  description: string
  target?: ReleaseFeatureTarget
}

export interface ReleaseNoteEntry {
  version: string
  headline: string
  summary: string
  features: ReleaseFeatureHighlight[]
}

export const RELEASE_CHANGELOG: ReleaseNoteEntry[] = [
  {
    version: '2.5.9',
    headline: '校园台历月/年日历、校园活动发现、Canvas 学业扩展与存储自动瘦身',
    summary:
      '日历视图升级为交大四季台历画卷并支持单次滚轮平滑翻月，新增校园活动发现与 Canvas 公告、成绩、讨论区及站内信，同时支持切换全功能本机 MCP、导出完整课堂逐字稿，并在启动与升级时自动清理旧安装包与超限缓存。',
    features: [
      {
        title: '校园台历画卷日历与待办重构',
        whereToUse: '日程 → 日历与待办',
        description:
          '月日历与年日历铺入 12 个月交大校园手绘底图，支持单次滚轮平滑翻月、手写月令与「本月画卷」赏析；右栏近期事项与当日日程完成去重与倒计时分级，顶部与当日列表就近提供新建日程入口。',
        target: { tab: 'schedule', scheduleViewMode: 'todo' }
      },
      {
        title: '校园活动发现与 Canvas 学业扩展',
        whereToUse: '日程 → 校园活动 / Canvas 课程页与站内信',
        description:
          '日程新增校园活动与讲座浏览，支持按「交大之声」「第二课堂」「学思进阶」筛选并加入个人待办；Canvas 新增课程公告、成绩与教师评语、讨论区、在线测验、课程页面与站内信查看。',
        target: { tab: 'canvas' }
      },
      {
        title: '全功能本机 MCP、完整逐字稿导出与 AI 响应提速',
        whereToUse: '设置 → AI 服务 / 讲次预览与 AI 助手',
        description:
          '可在设置中将本机 MCP 从仅查询切换为全功能模式（始终保留凭证与粉碎删除防线），支持无截断导出完整课堂逐字稿，并将 PDF 提取迁入独立工作线程以加快多工具协同响应。',
        target: { tab: 'settings', settingsNav: 'ai' }
      },
      {
        title: '全站稳定性修复与存储缓存自动瘦身',
        whereToUse: '设置 → 存储与更新 / 旁听 / 日程',
        description:
          '修复旁听课程列表刷新停滞、周视图跨节连排与往期学期课表同步异常；升级或启动时自动清理残留安装包、过期临时目录与超限浏览器缓存，并限制后台缓存体积防止空间与内存膨胀。',
        target: { tab: 'settings', settingsNav: 'storage' }
      }
    ]
  },
  {
    version: '2.5.8',
    headline: '独立学习日记板块、日程极简去框与 AI 助手全模块协同',
    summary: '将每日日记设为日程中的独立标签页并简化整体边框，修复年日历跨学期同步卡顿与月历行高空白问题，同时开放更多应用内 AI 助手操作与问题反馈预填功能。',
    features: [
      {
        title: '独立「日记」板块与无外框简洁日程',
        whereToUse: '日程 → 日记 / 日历与待办 / 周视图 / 学期视图',
        description:
          '将日记拆分至独立标签页，左侧提供迷你月历与筛选，右侧支持直接点击正文编辑与 / 快捷输入；周视图、学期视图与日历待办整体去除外层圆角框线，月日历高度会按当月实际周数自然贴合。',
        target: { tab: 'schedule', scheduleViewMode: 'journal' }
      },
      {
        title: '修复年日历同步卡顿与统一角标计数',
        whereToUse: '日程 → 日历与待办',
        description:
          '修复未认证部分往期学期时年日历重复触发请求导致的卡顿，改为只在刷新或重新登录后补全；清理无截止日期展示，使顶栏与子页待办角标计数一致。',
        target: { tab: 'schedule', scheduleViewMode: 'todo' }
      },
      {
        title: 'AI 助手全模块操作与问题反馈自动起草',
        whereToUse: '主页右下角 AI 助手 / 反馈与建议',
        description:
          'AI 助手现可直接在对话中协助查询教务课表与作业详情、管理交大云盘与本地下载目录（删除一律移入回收站并带有红色高危确认卡）、管理资料库订阅、导出日历或手账以及调节常见偏好设置，并支持将问题描述整理为预填反馈表单。',
        target: { tab: 'settings', settingsNav: 'about' }
      }
    ]
  },
  {
    version: '2.5.7',
    headline: '日历与待办重构、每日日记手账及跨模块协同升级',
    summary: '将原学期总览与待办清单合二为一，推出等宽高月/年日历视图、内置每日日记、学习手账导出与云盘同步，并全面修复 AI 助手与全站全局搜索能力。',
    features: [
      {
        title: '全新月历/年历视图与内置每日日记',
        whereToUse: '日程 → 日历与待办',
        description:
          '统一为左历右栏排版，支持月日历与全年 3×4 缩略日历切换，支持回看并拼合往期学期完整排课；右栏置顶近期重要考试与作业，直接内置「每日日记」随记（含 5 档心情、自定义标签、Markdown 预览、AI 今日复盘草稿、手账导出与交大云盘双向同步）。',
        target: { tab: 'schedule', scheduleViewMode: 'todo' }
      },
      {
        title: 'AI 助手与课程、日记、资源库全面联动',
        whereToUse: '主页右下角 AI 助手 / 讲次预览弹窗',
        description:
          'AI 助手现已支持检索每日日记、读取个人与课程待办、查询好大学在线与旁听课程目录、拉取 Canvas 课堂录播与 PPT 要点，并可在用户确认后新增待办或追加日记复盘；讲次总结与官方概要也支持一键「记入今日日记」。',
        target: { tab: 'canvas' }
      },
      {
        title: '跨页全局搜索、课程一键订阅与界面主题统一',
        whereToUse: '顶部全局搜索栏 / 课程浏览顶栏',
        description:
          '全局搜索支持直搜每日日记（跳转定位对应日期）、Canvas 课堂录播以及随时检索资源库订阅与传输记录；Canvas、旁听和 CNMOOC 课程内新增一键「加入资源库」按钮，同时清理残留局部色值并升级前端构建依赖。',
        target: { tab: 'library' }
      }
    ]
  },
  {
    version: '2.5.6',
    headline: '主页 AI 助手、多轮讲次对话总结与反馈建议通道',
    summary: '在主页右下角新增可折叠的 AI 助手侧边栏，升级讲次多轮对话总结与公式排版，并加入脱敏运行日志与反馈直传通道。',
    features: [
      {
        title: '主页右侧 AI 助手与本机只读 MCP 接口',
        whereToUse: '主页右下角悬浮按钮 / 设置 → AI 服务',
        description:
          '可在任意页面随时呼出 AI 助手查课程、问日程、整理笔记或协助下载；涉及保存文件和写入云盘的操作会先弹窗确认并允许改选目录，支持历史会话回看、上下文记忆整理、消息回滚及只读 MCP 接口。',
        target: { tab: 'settings', settingsNav: 'ai' }
      },
      {
        title: '课堂讲次多轮 AI 对话与公式渲染',
        whereToUse: 'Canvas / 旁听 / CNMOOC → 讲次预览与 AI 总结',
        description:
          '讲次总结改为可连续追问的对话形式，支持自动整理长上下文、完整渲染 Markdown 表格与 LaTeX 数学公式、复制原文及在底部直接切换模型（默认 DeepSeek-Flash），并同步支持旁听课程逐字稿与整讲 PPT。',
        target: { tab: 'audited' }
      },
      {
        title: '问题反馈与脱敏运行日志通道',
        whereToUse: '设置 → 关于与更新 → 提交反馈与建议',
        description:
          '遇到异常可直接附带截图与自动脱敏的运行日志提交反馈，系统会自动隐藏密码、令牌与本机用户名，同时保留导出诊断报告与前往 GitHub 提交的方式。',
        target: { tab: 'settings', settingsNav: 'about' }
      },
      {
        title: '版本更新导览与稳定性细节整理',
        whereToUse: '设置 → 关于与更新 / CNMOOC',
        description:
          '升级后向导改为展示各版本新增功能，不再重复询问已配置好的保存目录；同时精简设置页排版并为 CNMOOC 加载补充自动重试。',
        target: { tab: 'cnmooc' }
      }
    ]
  },
  {
    version: '2.5.5',
    headline: '交大 Qoder AI 课堂总结与顶部全局搜索',
    summary: '接入学校合作 Qoder AI 服务，升级顶部跨板块搜索，并补全课程讲次流式 AI 总结能力。',
    features: [
      {
        title: '交大 Qoder AI 服务与本地兼容端口',
        whereToUse: '设置 → AI 服务',
        description:
          '登录交大账号即可自动完成授权、实时查看个人与组织剩余额度及可用模型；同时开放本机 10081 端口，供 Cursor、Cherry Studio、Chatbox 等本地工具直接调用。',
        target: { tab: 'settings', settingsNav: 'ai' }
      },
      {
        title: '课堂讲次流式 AI 总结（支持旁听全讲 PPT）',
        whereToUse: 'Canvas / 旁听 / CNMOOC → 讲次右侧「AI 总结 / 预览」',
        description:
          '在课程讲次列表悬停即可直接打开预览与 AI 总结窗口，实时流式输出核心摘要与知识点大纲；旁听课程会自动抓取整讲全部 PPT 幻灯片分批提炼，不再只看前几页。',
        target: { tab: 'audited' }
      },
      {
        title: '顶部全局搜索栏（支持搜索教师与云盘全盘）',
        whereToUse: '顶部导航栏中央搜索框',
        description:
          '可从同一搜索框直接检索 Canvas 课程与任课教师、旁听课程、CNMOOC、交大云盘全目录文件、日程与待办事项，以及设置菜单项。',
        target: { tab: 'canvas' }
      },
      {
        title: '待办清单与临期桌面提醒',
        whereToUse: '日程 → 待办清单',
        description:
          '集中管理作业截止日期与个人待办，已过时间的考试自动归入历史日程而不再误标为逾期；支持设置临期桌面通知提醒。',
        target: { tab: 'schedule', scheduleViewMode: 'todo' }
      }
    ]
  },
  {
    version: '2.5.4',
    headline: '会话自动续期、精简顶栏与交大云盘交互优化',
    summary: '减少重复登录打扰，简化顶部导航与右侧工具入口，并优化弹窗与列表稳定度。',
    features: [
      {
        title: '登录会话恢复与导航栏精简',
        whereToUse: '顶部导航栏',
        description:
          '重启应用自动恢复交大登录状态并直达课程主页；左侧栏目简化为 Canvas、旁听、CNMOOC 与日程，右侧图标悬停时展开文字说明。'
      },
      {
        title: '交大云盘路径定位与防误触布局',
        whereToUse: '交大云盘',
        description:
          '选中列表项时操作栏悬浮在底部而不挤压列表位置，减少单击选中、双击打开时的错位误操作。',
        target: { tab: 'cloudpan' }
      }
    ]
  },
  {
    version: '2.5.3',
    headline: '多选交互与底部指令条精简',
    summary: '统一课程与网盘视图中的勾选交互与底部批量下载条外观。',
    features: [
      {
        title: '列表 / 网格 / 分栏三视图多选统一',
        whereToUse: 'Canvas / 旁听 / CNMOOC 工具栏视图切换',
        description:
          '支持框选、Ctrl/Shift 连选以及底部悬浮操作岛快捷勾选课程分类，选中数量与预计体积实时统计。',
        target: { tab: 'canvas' }
      }
    ]
  },
  {
    version: '2.5.2',
    headline: '旧版录播兼容与独立选择态分离',
    summary: '修复早期 Canvas 录播拉取超时问题，将旁听与 CNMOOC 选择记录互不干扰。',
    features: [
      {
        title: '旁听与好大学在线选择状态独立保存',
        whereToUse: '旁听 / CNMOOC',
        description:
          '分别记忆每个平台已勾选的资源与视角偏好，切换板块不再互相覆盖。',
        target: { tab: 'cnmooc' }
      }
    ]
  },
  {
    version: '2.5.1',
    headline: 'Canvas 子目录自选、作业归档与云盘管理器重构',
    summary: '支持按课程原始目录结构浏览下载，并加入作业提交附件打包导出。',
    features: [
      {
        title: 'Canvas 作业打包与子文件夹浏览',
        whereToUse: 'Canvas → 课程 → 作业 / 课程文件',
        description:
          '支持按目录层级挑选单个课件或目录，作业支持导出题目说明 Markdown、教师附件与本人已提交原件。',
        target: { tab: 'canvas' }
      }
    ]
  },
  {
    version: '2.5.0',
    headline: '课表与日程总览、多视角视频与页面状态常驻',
    summary: '加入周课表与学期总览视图、`.ics` 日历导出，以及课程页状态常驻保留。',
    features: [
      {
        title: '本周课表、学期总览与日历导出',
        whereToUse: '日程',
        description:
          '自动汇聚排课、考试、校园活动与 Canvas 作业截止时间，支持导出标准 `.ics` 日历文件导入手机或电脑日历。',
        target: { tab: 'schedule', scheduleViewMode: 'week' }
      }
    ]
  },
  {
    version: '2.2.0',
    headline: '应用内更新检查与身份凭据加密保存',
    summary: '支持在应用内检测新版本并核对 SHA-256 校验和后覆盖升级。',
    features: [
      {
        title: '软件更新检查与系统级密钥保护',
        whereToUse: '设置 → 关于与账号安全',
        description:
          '记住账号密码与云盘会话均经系统安全模块加密存储在本地，并可在设置页随时检查正式版更新。',
        target: { tab: 'settings', settingsNav: 'about' }
      }
    ]
  },
  {
    version: '2.0.0',
    headline: '好大学在线接入、PPT 转 PDF 与内置转码工具',
    summary: '整合 Canvas、旁听与 CNMOOC 三大教学平台，并内置 FFmpeg 自动封装视频。',
    features: [
      {
        title: '课堂录播与 PPT 幻灯片合并 PDF',
        whereToUse: 'Canvas / 旁听 / 设置 → 课件与多媒体',
        description:
          '无需自行安装 FFmpeg，下载录播流自动无损封装 MP4；支持将讲次幻灯片自动合并导出为 PDF 讲义。',
        target: { tab: 'settings', settingsNav: 'media' }
      }
    ]
  }
]

export interface UserSetupStateSnapshot {
  hasCompletedInitialSetup?: boolean
  lastSetupVersion?: string | null
  localDestRoot?: string
  downloadHistory?: unknown[]
}

/**
 * 判断用户是否已使用/配置过应用（老用户升级时不应再反复弹出下载文件夹向导）。
 */
export function hasExistingUserPreferences(state: UserSetupStateSnapshot): boolean {
  if (state.hasCompletedInitialSetup) return true
  if (state.lastSetupVersion && state.lastSetupVersion.trim().length > 0) return true
  if (sanitizeLocalDestRootPreference(state.localDestRoot)) return true
  if (Array.isArray(state.downloadHistory) && state.downloadHistory.length > 0) return true
  return false
}

export type StartupWizardTrigger = 'none' | 'onboarding' | 'whatsnew'

/**
 * 判断登录后/启动恢复后应弹出的引导类型：
 * - 真正从未配置过的全新用户 -> 'onboarding'（3 步初始偏好向导）
 * - 已配置过的老用户且版本发生变化 -> 'whatsnew'（版本新功能导览，不再询问下载文件夹）
 * - 当前版本已确认过 -> 'none'
 */
export function resolveStartupWizardTrigger(
  state: UserSetupStateSnapshot,
  currentVersion: string
): StartupWizardTrigger {
  const existing = hasExistingUserPreferences(state)
  if (!existing) return 'onboarding'
  if (!state.lastSetupVersion || state.lastSetupVersion !== currentVersion) {
    return 'whatsnew'
  }
  return 'none'
}
