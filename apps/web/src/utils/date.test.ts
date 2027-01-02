import { describe, expect, test } from 'bun:test'
import { addMonths } from './date'

describe('addMonths', () => {
  test('tháng đích ngắn hơn thì lấy ngày cuối tháng, không tràn sang tháng sau', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonths('2026-08-31', 6)).toBe('2027-02-28')
    expect(addMonths('2026-10-31', 1)).toBe('2026-11-30')
  })

  test('ngày thường giữ nguyên ngày, kể cả khi qua năm', () => {
    expect(addMonths('2026-03-15', 12)).toBe('2027-03-15')
    expect(addMonths('2026-12-31', 1)).toBe('2027-01-31')
  })
})
