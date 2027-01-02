import { describe, expect, test } from 'bun:test'
import { formatCompactCurrency, formatCurrency } from './format'

describe('formatCompactCurrency', () => {
  test('B5 dùng "tr" chỉ khi đã chia cho một triệu', () => {
    expect(formatCompactCurrency(1_500_000_000)).toBe('15tr')
    expect(formatCompactCurrency(750_000_000)).toBe('7,5tr')
    expect(formatCompactCurrency(100_000_000)).toBe('1tr')
    expect(formatCompactCurrency(-250_000_000)).toBe('-2,5tr')
    expect(formatCompactCurrency(123_456_000_000)).toBe('1.234,6tr')
  })

  test('B5 dưới một triệu thì ghi đủ số đồng', () => {
    for (const cents of [0, 50_000_000, 99_999_900]) expect(formatCompactCurrency(cents)).toBe(formatCurrency(cents))
  })

  test('B5 tiền tệ khác không bao giờ có "tr"', () => {
    for (const currency of ['USD', 'EUR']) {
      for (const cents of [0, 50_000, 500_000_000]) expect(formatCompactCurrency(cents, currency)).toBe(formatCurrency(cents, currency))
    }
  })
})
