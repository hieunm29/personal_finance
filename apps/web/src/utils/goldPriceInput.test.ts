import { describe, expect, test } from 'bun:test'
import { formatGoldPriceInput, goldPriceToInput, goldPriceUpdate } from './gold'

// Ô "Giá vàng (mỗi lượng)" ở trang Cài đặt: người dùng gõ VND, máy chủ lưu VND x100.
const SAVED = 120_000_000_00

describe('gold price field (A4)', () => {
  test('shows the saved price in VND, and nothing when it was never set', () => {
    expect(goldPriceToInput(SAVED)).toBe('120.000.000')
    expect(goldPriceToInput(null)).toBe('')
    expect(goldPriceToInput(undefined)).toBe('')
  })

  test('groups digits while typing and drops everything else', () => {
    expect(formatGoldPriceInput('120000000')).toBe('120.000.000')
    expect(formatGoldPriceInput('120.000.0005')).toBe('1.200.000.005')
    expect(formatGoldPriceInput(' 120,000,000 ₫ ')).toBe('120.000.000')
    expect(formatGoldPriceInput('-5tr')).toBe('5')
    expect(formatGoldPriceInput('abc')).toBe('')
    expect(formatGoldPriceInput('')).toBe('')
  })

  test('sends the typed price as VND x100', () => {
    expect(goldPriceUpdate('120.000.000', null)).toEqual({ goldPricePerLuong: SAVED })
    expect(goldPriceUpdate('135.500.000', SAVED)).toEqual({ goldPricePerLuong: 135_500_000_00 })
  })

  test('sends nothing when the price was not touched, so saving the name alone works', () => {
    expect(goldPriceUpdate('', null)).toEqual({})
    expect(goldPriceUpdate('120.000.000', SAVED)).toEqual({})
  })

  test('refuses zero and refuses clearing a saved price instead of pretending it was saved', () => {
    expect(goldPriceUpdate('0', null)).toEqual({ error: 'Giá vàng phải lớn hơn 0' })
    expect(goldPriceUpdate('0', SAVED)).toEqual({ error: 'Giá vàng phải lớn hơn 0' })
    expect(goldPriceUpdate('', SAVED)).toEqual({ error: 'Giá vàng phải lớn hơn 0' })
  })
})
