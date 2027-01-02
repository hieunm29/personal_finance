import { expect, test } from 'bun:test'
import { hasPastMonths } from './deleteAsset'

// createdAt là giờ UTC dạng SQLite. Giờ máy chạy test nên các mốc đều cách ranh giới tháng hơn một ngày.
test('E3 only an asset added before this month has past months to keep or remove', () => {
  const now = new Date('2027-01-20T05:00:00Z')
  expect(hasPastMonths('2026-12-15 03:00:00', now)).toBe(true)
  expect(hasPastMonths('2025-01-20 03:00:00', now)).toBe(true)
  expect(hasPastMonths('2027-01-03 03:00:00', now)).toBe(false)
  expect(hasPastMonths('2027-01-20 04:59:00', now)).toBe(false)
})

test('E3 the month is the one on the clock of the user, not in UTC', () => {
  const start = new Date(2027, 0, 1, 0, 30) // 00:30 ngày 01/01 theo giờ máy
  const utc = (date: Date) => date.toISOString().slice(0, 19).replace('T', ' ')
  expect(hasPastMonths(utc(start), new Date(2027, 0, 1, 9))).toBe(false)
  expect(hasPastMonths(utc(new Date(2026, 11, 31, 23, 30)), new Date(2027, 0, 1, 9))).toBe(true)
})
