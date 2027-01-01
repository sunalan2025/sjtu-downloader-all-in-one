/**
 * 交大教学周次匹配、周次解析与节次标准时刻映射（主进程与渲染进程共享单一真相）
 */

const PERIOD_CLOCK_MAP: Record<number, { start: string; end: string }> = {
  1: { start: '08:00', end: '08:45' },
  2: { start: '08:55', end: '09:40' },
  3: { start: '10:00', end: '10:45' },
  4: { start: '10:55', end: '11:40' },
  5: { start: '12:00', end: '12:45' },
  6: { start: '12:55', end: '13:40' },
  7: { start: '14:00', end: '14:45' },
  8: { start: '14:55', end: '15:40' },
  9: { start: '16:00', end: '16:45' },
  10: { start: '16:55', end: '17:40' },
  11: { start: '18:00', end: '18:45' },
  12: { start: '18:55', end: '19:40' },
  13: { start: '19:50', end: '20:35' },
  14: { start: '20:45', end: '21:30' }
}

/** 判定给定教学周是否落在周次描述字符串中（如 "1-16周", "1-15周(单)", "2-16周(双)", "第12周"） */
export function isWeekInZcd(weekNum: number, zcd: string): boolean {
  if (!zcd) return true
  const parts = zcd.split(/[,，]/)
  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (!part) continue

    if (part.includes('(单)')) {
      const m = part.match(/(\d+)-(\d+)/)
      if (m) {
        const start = parseInt(m[1], 10)
        const end = parseInt(m[2], 10)
        if (weekNum >= start && weekNum <= end && weekNum % 2 === 1) return true
      }
      continue
    }

    if (part.includes('(双)')) {
      const m = part.match(/(\d+)-(\d+)/)
      if (m) {
        const start = parseInt(m[1], 10)
        const end = parseInt(m[2], 10)
        if (weekNum >= start && weekNum <= end && weekNum % 2 === 0) return true
      }
      continue
    }

    const rangeMatch = part.match(/(\d+)-(\d+)/)
    if (rangeMatch) {
      const start = parseInt(rangeMatch[1], 10)
      const end = parseInt(rangeMatch[2], 10)
      if (weekNum >= start && weekNum <= end) return true
      continue
    }

    const singleMatch = part.match(/(?:第)?(\d+)周?/)
    if (singleMatch) {
      const w = parseInt(singleMatch[1], 10)
      if (weekNum === w) return true
    }
  }
  return false
}

/** 从周次文本或英文解析阿拉伯数字周次 (如 "第五周", "Week 5" -> 5) */
export function parseWeekNumber(weekStr: string, weekEn?: string): number | null {
  if (weekEn) {
    const m = weekEn.match(/\d+/)
    if (m) return parseInt(m[0], 10)
  }
  const digitMatch = weekStr.match(/\d+/)
  if (digitMatch) return parseInt(digitMatch[0], 10)

  const chMatch = weekStr.match(/第([一二三四五六七八九十]+)周/)
  const token = chMatch ? chMatch[1] : weekStr

  const digitCharMap: Record<string, number> = {
    一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9
  }
  const parseChineseNum = (raw: string): number | null => {
    if (!raw) return null
    if (raw === '十') return 10
    if (raw === '二十') return 20
    if (raw === '三十') return 30
    const mTwenty = raw.match(/^二十([一二三四五六七八九])$/)
    if (mTwenty) return 20 + digitCharMap[mTwenty[1]]
    const mTen = raw.match(/^十([一二三四五六七八九])$/)
    if (mTen) return 10 + digitCharMap[mTen[1]]
    const mThirty = raw.match(/^三十([一二三四五六七八九])$/)
    if (mThirty) return 30 + digitCharMap[mThirty[1]]
    if (digitCharMap[raw]) return digitCharMap[raw]
    return null
  }

  const parsedToken = parseChineseNum(token.trim())
  if (parsedToken !== null) {
    return parsedToken
  }

  const chMap: Record<string, number> = {
    三十: 30, 二十: 20, 十九: 19, 十八: 18, 十七: 17, 十六: 16, 十五: 15, 十四: 14, 十三: 13, 十二: 12, 十一: 11,
    十: 10, 九: 9, 八: 8, 七: 7, 六: 6, 五: 5, 四: 4, 三: 3, 二: 2, 一: 1
  }
  const embedded = weekStr.match(/(?:二十|三十|十)[一二三四五六七八九]|[二三]十|十[一二三四五六七八九]|[一二三四五六七八九十]/)
  if (embedded) {
    const val = parseChineseNum(embedded[0])
    if (val !== null) return val
  }

  for (const [ch, num] of Object.entries(chMap)) {
    if (weekStr.includes(`第${ch}周`) || weekStr.includes(ch)) return num
  }
  return null
}

/** 将教务节次字符串（如 "1-2节", "7-10节", "5-6"）解析为标准上下课时刻 */
export function getClockRangeFromJc(jc: string): { start: string; end: string } {
  const clean = (jc || '').replace(/节/g, '').trim()
  const m = clean.match(/^(\d+)(?:-(\d+))?/)
  if (!m) return { start: '08:00', end: '09:40' }
  const startP = parseInt(m[1], 10)
  const endP = m[2] ? parseInt(m[2], 10) : startP
  const startClock = PERIOD_CLOCK_MAP[startP]?.start || '08:00'
  const endClock = PERIOD_CLOCK_MAP[endP]?.end || PERIOD_CLOCK_MAP[startP]?.end || '09:40'
  return { start: startClock, end: endClock }
}
