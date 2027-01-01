import { describe, expect, test } from 'bun:test'
import { netWorthChange, newAssetsNote } from './netWorth'

const point = (month: string, netWorth: number, newAssets = 0) => ({ month, netWorth, newAssets })

describe('netWorthChange', () => {
  test('so điểm cuối (tháng này) với tháng liền trước', () => {
    expect(netWorthChange([point('2026-11', 1), point('2026-12', 1000), point('2027-01', 1250)])).toEqual({ amount: 250, percent: 25, newAssets: 0 })
    expect(netWorthChange([point('2026-12', 1000), point('2027-01', 900)])).toEqual({ amount: -100, percent: -10, newAssets: 0 })
  })

  test('chưa có tháng trước thì không có gì để so', () => {
    expect(netWorthChange([])).toBeNull()
    expect(netWorthChange([point('2027-01', 1000, 1000)])).toBeNull()
  })

  test('có tài sản mới thêm thì không tính phần trăm', () => {
    expect(netWorthChange([point('2026-12', 98_000_000), point('2027-01', 10_098_000_000, 10_000_000_000)]))
      .toEqual({ amount: 10_000_000_000, percent: null, newAssets: 10_000_000_000 })
  })

  test('tháng trước bằng 0 thì không có phần trăm; tháng trước âm vẫn đúng chiều', () => {
    expect(netWorthChange([point('2026-12', 0), point('2027-01', 500)])?.percent).toBeNull()
    expect(netWorthChange([point('2026-12', -1000), point('2027-01', -500)])?.percent).toBe(50)
  })
})

describe('newAssetsNote', () => {
  const money = (cents: number) => `${cents / 100}đ`

  test('nói rõ phần thay đổi đến từ tài sản hoặc nợ mới thêm', () => {
    expect(newAssetsNote(10_000, money)).toBe(' (gồm +100đ từ tài sản/nợ mới thêm)')
    expect(newAssetsNote(-5_000, money)).toBe(' (gồm −50đ từ tài sản/nợ mới thêm)')
  })

  test('không có gì mới thì không ghi chú', () => {
    expect(newAssetsNote(0, money)).toBe('')
  })
})
