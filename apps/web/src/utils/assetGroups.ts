import type { AssetOverviewGroup, AssetOverviewItem, AssetType } from '@pf/shared'

export interface DisplayGroup { type: AssetType; items: AssetOverviewItem[]; pnlPercent: number | null }

const GROUP_ORDER: AssetType[] = ['gold', 'stock', 'savings', 'cash', 'debt', 'real_estate']

function groupItems(group: AssetOverviewGroup | undefined, bank: AssetOverviewGroup | undefined) { return [...(group?.items ?? []), ...(bank?.items ?? [])] }

export function toDisplayGroups(groups: AssetOverviewGroup[]): DisplayGroup[] {
  return GROUP_ORDER.map((type) => {
    const group = groups.find((item) => item.type === type)
    // Tiền mặt và ngân hàng hiển thị chung một nhóm.
    const items = type === 'cash' ? groupItems(group, groups.find((item) => item.type === 'bank')) : group?.items ?? []
    return { type, items, pnlPercent: group?.pnlPercent ?? null }
  })
}
