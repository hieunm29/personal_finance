import { describe, expect, test } from 'bun:test'
import { overAllocated, todayMarker } from './budget'

describe('vạch "Hôm nay" trên thanh ngân sách', () => {
  test('B6 theo ngày trong tháng', () => {
    expect(todayMarker('2026-11', '2026-11-15')).toBe(50)
    expect(todayMarker('2026-10', '2026-10-24')).toBe(77)
    expect(todayMarker('2026-10', '2026-10-31')).toBe(100)
    expect(todayMarker('2028-02', '2028-02-29')).toBe(100)
    expect(todayMarker('2026-02', '2026-02-01')).toBe(4)
  })

  test('B6 tháng khác không có "hôm nay"', () => {
    expect(todayMarker('2026-10', '2026-11-15')).toBeNull()
    expect(todayMarker('2026-12', '2026-11-15')).toBeNull()
    expect(todayMarker('2025-11', '2026-11-15')).toBeNull()
  })
})

describe('tổng hạn mức so với ngân sách', () => {
  test('B8 trả về phần vượt', () => {
    expect(overAllocated(5_000_000, ['3000000', '2500000'])).toBe(500_000)
    expect(overAllocated(5_000_000, ['5000000.5'])).toBe(0.5)
  })

  test('B8 không cảnh báo khi vừa đủ, còn dư, để trống hoặc chưa nhập ngân sách', () => {
    expect(overAllocated(5_000_000, ['3000000', '2000000', ''])).toBe(0)
    expect(overAllocated(5_000_000, [])).toBe(0)
    expect(overAllocated(0, ['1000000'])).toBe(0)
    // 0,1 + 0,2 không được báo vượt 0,3 vì sai số số thực.
    expect(overAllocated(0.3, ['0.1', '0.2'])).toBe(0)
  })
})
