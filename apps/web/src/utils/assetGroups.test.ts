import { describe, expect, test } from 'bun:test'
import type { AssetOverviewGroup, AssetType } from '@pf/shared'
import { toDisplayGroups } from './assetGroups'

const group = (type: AssetType, items: Array<{ id: string; pnlPercent?: number | null }>, pnlPercent: number | null = null) =>
  ({ type, label: type, count: items.length, totalValue: 0, pnl: null, pnlPercent, expectedInterest: null, items }) as unknown as AssetOverviewGroup

describe('toDisplayGroups', () => {
  test('phần trăm của nhóm là số chung của nhóm, không phải của mục đầu tiên', () => {
    const groups = toDisplayGroups([group('stock', [{ id: 'a', pnlPercent: 100 }, { id: 'b', pnlPercent: 0 }], 50)])
    expect(groups.find((item) => item.type === 'stock')).toMatchObject({ pnlPercent: 50, items: [{ id: 'a' }, { id: 'b' }] })
  })

  test('luôn có đủ sáu nhóm theo thứ tự của trang, nhóm trống không có phần trăm', () => {
    const groups = toDisplayGroups([group('debt', [{ id: 'd' }])])
    expect(groups.map((item) => item.type)).toEqual(['gold', 'stock', 'savings', 'cash', 'debt', 'real_estate'])
    expect(groups[0]).toEqual({ type: 'gold', items: [], pnlPercent: null })
  })

  test('tiền mặt và ngân hàng gộp chung một nhóm', () => {
    const groups = toDisplayGroups([group('bank', [{ id: 'b' }]), group('cash', [{ id: 'c' }])])
    expect(groups.find((item) => item.type === 'cash')?.items.map((item) => item.id)).toEqual(['c', 'b'])
  })
})
