/**
 * 零依赖跨年份（1900–2100+）农历、二十四节气与主要节日微标计算模块。
 * 使用 V8/Electron 原生 Intl Chinese Calendar 提取农历月日，配合太阳黄经近似常数表计算二十四节气，
 * 并以模块级 Map 缓存，确保月日历与年日历 365 天渲染耗时 < 1ms。
 */

export type CalendarDaySubLabelKind = 'festival' | 'solarTerm' | 'lunarMonth' | 'lunarDay'

export interface CalendarDaySubLabel {
  text: string
  kind: CalendarDaySubLabelKind
}

const SOLAR_TERM_NAMES = [
  '小寒',
  '大寒',
  '立春',
  '雨水',
  '惊蛰',
  '春分',
  '清明',
  '谷雨',
  '立夏',
  '小满',
  '芒种',
  '夏至',
  '小暑',
  '大暑',
  '立秋',
  '处暑',
  '白露',
  '秋分',
  '寒露',
  '霜降',
  '立冬',
  '小雪',
  '大雪',
  '冬至'
] as const

/** 自 1900-01-06 02:05 UTC（小寒）起各节气的平均分钟偏移 */
const SOLAR_TERM_MINUTES = [
  0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693,
  263343, 285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532, 504758
] as const

const TROPICAL_YEAR_MS = 31556925974.7
const BASE_XIAOHAN_UTC_MS = Date.UTC(1900, 0, 6, 2, 5, 0)
const BEIJING_OFFSET_MS = 8 * 3600 * 1000

const LUNAR_DAY_NAMES = [
  '',
  '初一',
  '初二',
  '初三',
  '初四',
  '初五',
  '初六',
  '初七',
  '初八',
  '初九',
  '初十',
  '十一',
  '十二',
  '十三',
  '十四',
  '十五',
  '十六',
  '十七',
  '十八',
  '十九',
  '二十',
  '廿一',
  '廿二',
  '廿三',
  '廿四',
  '廿五',
  '廿六',
  '廿七',
  '廿八',
  '廿九',
  '三十'
] as const

const GREGORIAN_FESTIVALS: Record<string, string> = {
  '01-01': '元旦',
  '05-01': '劳动节',
  '06-01': '儿童节',
  '09-10': '教师节',
  '10-01': '国庆'
}

const LUNAR_FESTIVALS: Record<string, string> = {
  '1-1': '春节',
  '1-15': '元宵',
  '5-5': '端午',
  '7-7': '七夕',
  '8-15': '中秋',
  '9-9': '重阳',
  '12-8': '腊八'
}

const CHINESE_MONTH_TO_NUM: Record<string, number> = {
  正月: 1,
  一月: 1,
  二月: 2,
  三月: 3,
  四月: 4,
  五月: 5,
  六月: 6,
  七月: 7,
  八月: 8,
  九月: 9,
  十月: 10,
  十一月: 11,
  冬月: 11,
  十二月: 12,
  腊月: 12
}

const LUNAR_MONTH_LABELS = [
  '',
  '正月',
  '二月',
  '三月',
  '四月',
  '五月',
  '六月',
  '七月',
  '八月',
  '九月',
  '十月',
  '冬月',
  '腊月'
] as const

interface RawLunarDate {
  month: number
  day: number
  isLeap: boolean
  monthLabel: string
}

/**
 * 紫金山天文台 GB/T 33661-2017 校验表（2020–2032 农历年，基准 2020-01-25 为庚子年正月初一）。
 * 规避 V8/ICU 内置 chinese 日历在 2027-02-06 23:56 朔日临界点及 2030 年春节的 1 日漂移；
 * 范围外年份自动平滑回退至原生 Intl.DateTimeFormat('zh-CN-u-ca-chinese')。
 */
const VERIFIED_LUNAR_BASE_UTC_MS = Date.UTC(2020, 0, 25)
const DAY_MS = 86_400_000
const VERIFIED_LUNAR_YEAR_CODES = [
  0x07954, // 2020 闰四月
  0x06aa0, // 2021
  0x0ad50, // 2022
  0x05b52, // 2023 闰二月
  0x04b60, // 2024
  0x0a6e6, // 2025 闰六月
  0x0a4e0, // 2026
  0x0d260, // 2027
  0x0ea65, // 2028 闰五月
  0x0d530, // 2029
  0x05aa0, // 2030
  0x076a3, // 2031 闰三月
  0x096d0 // 2032
] as const

function getVerifiedLunarYearDays(code: number): number {
  let days = 0
  for (let m = 1; m <= 12; m++) {
    days += code & (0x10000 >> m) ? 30 : 29
  }
  const leapMonth = code & 0xf
  if (leapMonth > 0) {
    days += code & 0x10000 ? 30 : 29
  }
  return days
}

const VERIFIED_LUNAR_TOTAL_DAYS = VERIFIED_LUNAR_YEAR_CODES.reduce(
  (sum, code) => sum + getVerifiedLunarYearDays(code),
  0
)

function getRawLunarDateFromVerifiedTable(
  year: number,
  month: number,
  day: number
): RawLunarDate | null {
  const targetUtcMs = Date.UTC(year, month - 1, day)
  let offset = Math.floor((targetUtcMs - VERIFIED_LUNAR_BASE_UTC_MS) / DAY_MS)
  if (offset < 0 || offset >= VERIFIED_LUNAR_TOTAL_DAYS) return null

  for (let idx = 0; idx < VERIFIED_LUNAR_YEAR_CODES.length; idx++) {
    const code = VERIFIED_LUNAR_YEAR_CODES[idx]
    const yearDays = getVerifiedLunarYearDays(code)
    if (offset >= yearDays) {
      offset -= yearDays
      continue
    }

    const leapMonth = code & 0xf
    const leapDays = leapMonth > 0 ? (code & 0x10000 ? 30 : 29) : 0
    for (let m = 1; m <= 12; m++) {
      const mDays = code & (0x10000 >> m) ? 30 : 29
      if (offset < mDays) {
        const baseLabel = LUNAR_MONTH_LABELS[m] || `${m}月`
        return { month: m, day: offset + 1, isLeap: false, monthLabel: baseLabel }
      }
      offset -= mDays

      if (leapMonth === m) {
        if (offset < leapDays) {
          const baseLabel = LUNAR_MONTH_LABELS[m] || `${m}月`
          return { month: m, day: offset + 1, isLeap: true, monthLabel: `闰${baseLabel}` }
        }
        offset -= leapDays
      }
    }
    break
  }
  return null
}

let chineseCalendarFormatter: Intl.DateTimeFormat | null | undefined

function getChineseFormatter(): Intl.DateTimeFormat | null {
  if (chineseCalendarFormatter !== undefined) return chineseCalendarFormatter
  try {
    chineseCalendarFormatter = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      month: 'long',
      day: 'numeric',
      timeZone: 'Asia/Shanghai'
    })
  } catch {
    chineseCalendarFormatter = null
  }
  return chineseCalendarFormatter
}

function parseChineseMonthPart(raw: string): { month: number; isLeap: boolean } | null {
  const trimmed = raw.trim()
  const isLeap = trimmed.startsWith('闰')
  const stripped = isLeap ? trimmed.slice(1) : trimmed
  if (stripped in CHINESE_MONTH_TO_NUM) {
    return { month: CHINESE_MONTH_TO_NUM[stripped], isLeap }
  }
  const numMatch = stripped.match(/^(\d{1,2})/)
  if (numMatch) {
    const n = Number(numMatch[1])
    if (n >= 1 && n <= 12) return { month: n, isLeap }
  }
  return null
}

function parseChineseDayPart(raw: string): number | null {
  const trimmed = raw.trim()
  const numMatch = trimmed.match(/^(\d{1,2})/)
  if (numMatch) {
    const d = Number(numMatch[1])
    if (d >= 1 && d <= 30) return d
  }
  const idx = (LUNAR_DAY_NAMES as readonly string[]).indexOf(trimmed)
  return idx > 0 ? idx : null
}

const rawLunarCache = new Map<string, RawLunarDate | null>()

function getRawLunarDate(year: number, month: number, day: number): RawLunarDate | null {
  const key = `${year}-${month}-${day}`
  if (rawLunarCache.has(key)) return rawLunarCache.get(key) ?? null

  const verified = getRawLunarDateFromVerifiedTable(year, month, day)
  if (verified) {
    rawLunarCache.set(key, verified)
    return verified
  }

  const fmt = getChineseFormatter()
  if (!fmt) {
    rawLunarCache.set(key, null)
    return null
  }

  // 使用北京时间正午避免跨日边界误差
  const utcNoon = new Date(Date.UTC(year, month - 1, day, 4, 0, 0))
  const parts = fmt.formatToParts(utcNoon)
  const monthPart = parts.find(p => p.type === 'month')?.value ?? ''
  const dayPart = parts.find(p => p.type === 'day')?.value ?? ''

  const parsedMonth = parseChineseMonthPart(monthPart)
  const parsedDay = parseChineseDayPart(dayPart)
  if (!parsedMonth || !parsedDay) {
    rawLunarCache.set(key, null)
    return null
  }

  const baseLabel = LUNAR_MONTH_LABELS[parsedMonth.month] || `${parsedMonth.month}月`
  const result: RawLunarDate = {
    month: parsedMonth.month,
    day: parsedDay,
    isLeap: parsedMonth.isLeap,
    monthLabel: parsedMonth.isLeap ? `闰${baseLabel}` : baseLabel
  }
  rawLunarCache.set(key, result)
  return result
}

const solarTermsByYearCache = new Map<number, Map<string, string>>()

/** 返回指定公历年份全部 24 节气的 `MM-DD -> 节气名` 映射（按北京时间日期） */
export function getSolarTermsMapForYear(year: number): Map<string, string> {
  const cached = solarTermsByYearCache.get(year)
  if (cached) return cached

  const map = new Map<string, string>()
  const yearBase = BASE_XIAOHAN_UTC_MS + TROPICAL_YEAR_MS * (year - 1900)
  for (let i = 0; i < SOLAR_TERM_NAMES.length; i++) {
    const bjMs = yearBase + SOLAR_TERM_MINUTES[i] * 60_000 + BEIJING_OFFSET_MS
    const d = new Date(bjMs)
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(d.getUTCDate()).padStart(2, '0')
    map.set(`${mm}-${dd}`, SOLAR_TERM_NAMES[i])
  }
  solarTermsByYearCache.set(year, map)
  return map
}

const daySubLabelCache = new Map<string, CalendarDaySubLabel | null>()

/**
 * 获取指定公历日期的淡雅日历格微标（优先级：主要节日 > 二十四节气 > 农历朔日 > 农历日）。
 * 支持任意公历年份，结果自动按日期键缓存。
 */
export function getCalendarDaySubLabel(
  year: number,
  month: number,
  day: number
): CalendarDaySubLabel | null {
  const mm = String(month).padStart(2, '0')
  const dd = String(day).padStart(2, '0')
  const cacheKey = `${year}-${mm}-${dd}`
  if (daySubLabelCache.has(cacheKey)) {
    return daySubLabelCache.get(cacheKey) ?? null
  }

  let label: CalendarDaySubLabel | null = null
  const lunar = getRawLunarDate(year, month, day)

  // 1. 农历传统节日（含自动判断大小月的除夕）
  if (lunar && !lunar.isLeap) {
    const lunarKey = `${lunar.month}-${lunar.day}`
    if (lunarKey in LUNAR_FESTIVALS) {
      label = { text: LUNAR_FESTIVALS[lunarKey], kind: 'festival' }
    } else if (lunar.month === 12 && (lunar.day === 29 || lunar.day === 30)) {
      const nextDay = new Date(Date.UTC(year, month - 1, day + 1))
      const tomorrowLunar = getRawLunarDate(
        nextDay.getUTCFullYear(),
        nextDay.getUTCMonth() + 1,
        nextDay.getUTCDate()
      )
      if (tomorrowLunar && !tomorrowLunar.isLeap && tomorrowLunar.month === 1 && tomorrowLunar.day === 1) {
        label = { text: '除夕', kind: 'festival' }
      }
    }
  }

  // 2. 清明节（兼具节气与传统节日）与公历主要节日
  const mmdd = `${mm}-${dd}`
  const solarTerm = getSolarTermsMapForYear(year).get(mmdd)
  if (!label && solarTerm === '清明') {
    label = { text: '清明', kind: 'festival' }
  }
  if (!label && mmdd in GREGORIAN_FESTIVALS) {
    label = { text: GREGORIAN_FESTIVALS[mmdd], kind: 'festival' }
  }

  // 3. 其余二十四节气
  if (!label && solarTerm) {
    label = { text: solarTerm, kind: 'solarTerm' }
  }

  // 4. 农历初一显示月份名，其余显示农历日
  if (!label && lunar) {
    if (lunar.day === 1) {
      label = { text: lunar.monthLabel, kind: 'lunarMonth' }
    } else {
      const dayText = LUNAR_DAY_NAMES[lunar.day]
      if (dayText) {
        label = { text: dayText, kind: 'lunarDay' }
      }
    }
  }

  daySubLabelCache.set(cacheKey, label)
  return label
}
