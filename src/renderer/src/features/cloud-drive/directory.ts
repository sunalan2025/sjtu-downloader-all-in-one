import type { CloudPanApi, CloudPanItem } from '@shared/types'

/** Load complete directories, so search, counts and selection never silently stop at page one. */
export async function readDirectory(
  path: string[],
  list: CloudPanApi['listDirectory'] = window.api.cloudpan.listDirectory
): Promise<CloudPanItem[]> {
  const items = new Map<string, CloudPanItem>()
  let loaded = 0
  for (let page = 1; page <= 200; page++) {
    const result = await list(path, page, 500)
    if (!result.ok || !result.data) throw new Error(result.error || '无法读取目录')
    const data = result.data
    for (const item of data.contents) items.set(item.name, item)
    loaded += data.contents.length
    if (loaded >= data.totalNum) return [...items.values()]
    if (!data.contents.length) throw new Error('目录分页中断，请刷新后重试')
  }
  throw new Error('目录超过 100000 项，请使用网页版管理')
}

const nameCollator = new Intl.Collator('zh-CN', { numeric: true })

export type SortKey = 'name' | 'modified' | 'size'
export function sortItems(items: CloudPanItem[], search: string, sort: SortKey, descending: boolean): CloudPanItem[] {
  const query = search.trim().toLocaleLowerCase()
  const filtered = query ? items.filter(item => item.name.toLocaleLowerCase().includes(query)) : items.slice()
  const dir = descending ? -1 : 1
  if (sort === 'modified') {
    const decorated = filtered.map(item => ({ item, ts: Date.parse(item.modificationTime) || 0 }))
    decorated.sort((a, b) => {
      if (a.item.type !== b.item.type) return a.item.type === 'dir' ? -1 : 1
      return ((a.ts - b.ts) || nameCollator.compare(a.item.name, b.item.name)) * dir
    })
    return decorated.map(entry => entry.item)
  }
  return filtered.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
    const value =
      sort === 'size'
        ? (a.size ?? 0) - (b.size ?? 0)
        : nameCollator.compare(a.name, b.name)
    return (value || nameCollator.compare(a.name, b.name)) * dir
  })
}
