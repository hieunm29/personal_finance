import { describe, expect, test } from 'bun:test'
import { createTransactionSchema, updateTransactionSchema, type CreateTransactionInput } from '@pf/shared'
import { editTransactionPayload, initialRecurrence, recurrenceHint } from './recurrence'

const id = '30000000-0000-4000-8000-000000000001'

describe('recurrence in the transaction form (B1)', () => {
  test('the interval the form shows is the one it holds, also when editing', () => {
    // Bật công tắc chỉ đổi isRecurring; chu kỳ phải có sẵn để lưu đúng thứ đang hiện.
    expect(initialRecurrence({ isRecurring: false })).toEqual({ isRecurring: false, recurrenceInterval: 'monthly' })
    expect(initialRecurrence(undefined)).toEqual({ isRecurring: false, recurrenceInterval: 'monthly' })
  })

  test('a running schedule opens switched on with its own interval', () => {
    expect(initialRecurrence({ isRecurring: true, recurrenceInterval: 'weekly', recurrenceActive: true })).toEqual({ isRecurring: true, recurrenceInterval: 'weekly' })
    expect(initialRecurrence({ isRecurring: false, recurrenceInterval: 'yearly' })).toEqual({ isRecurring: false, recurrenceInterval: 'yearly' })
  })

  test('the switch is off when the schedule is stopped or no longer exists', () => {
    expect(initialRecurrence({ isRecurring: true, recurrenceInterval: 'weekly', recurrenceActive: false })).toEqual({ isRecurring: false, recurrenceInterval: 'weekly' })
    expect(initialRecurrence({ isRecurring: true, recurrenceInterval: undefined, recurrenceActive: null })).toEqual({ isRecurring: false, recurrenceInterval: 'monthly' })
  })

  test('turning it on is accepted by the server schema', () => {
    const values = { type: 'expense', amount: 100, categoryId: id, walletId: `asset-${id}`, date: '2026-11-15', ...initialRecurrence({ isRecurring: false }), isRecurring: true }
    expect(createTransactionSchema.safeParse(values).success).toBe(true)
  })
})

describe('what an edit sends about the schedule (A10)', () => {
  const content = { type: 'expense' as const, amount: 100, categoryId: id, walletId: `asset-${id}`, date: '2026-11-15', note: 'x' }
  const values = (isRecurring: boolean, recurrenceInterval: 'weekly' | 'monthly' = 'monthly'): CreateTransactionInput => ({ ...content, isRecurring, recurrenceInterval })
  const running = { isRecurring: true, recurrenceInterval: 'monthly' as const }
  const notRunning = { isRecurring: false, recurrenceInterval: 'monthly' as const }

  test('content only: nothing about the schedule, running or not', () => {
    for (const payload of [editTransactionPayload(values(true), running, false), editTransactionPayload(values(false), notRunning, false)]) {
      expect(payload).toMatchObject({ amount: 100, note: 'x', categoryId: id, date: '2026-11-15' })
      for (const key of ['isRecurring', 'recurrenceInterval', 'applyToFuture']) expect(payload).not.toHaveProperty(key)
    }
  })

  test('the switch and the interval are sent only when they changed', () => {
    expect(editTransactionPayload(values(false), running, false)).toMatchObject({ isRecurring: false })
    expect(editTransactionPayload(values(true), notRunning, false)).toMatchObject({ isRecurring: true, recurrenceInterval: 'monthly' })
    const weekly = editTransactionPayload(values(true, 'weekly'), running, false)
    expect(weekly).toMatchObject({ recurrenceInterval: 'weekly' })
    expect(weekly).not.toHaveProperty('applyToFuture')
  })

  test('applyToFuture is sent only for a running schedule that stays on', () => {
    expect(editTransactionPayload(values(true), running, true)).toMatchObject({ applyToFuture: true })
    expect(editTransactionPayload(values(false), running, true)).not.toHaveProperty('applyToFuture')
    expect(editTransactionPayload(values(true), notRunning, true)).not.toHaveProperty('applyToFuture')
  })

  test('the server schema keeps applyToFuture and adds no schedule field by itself', () => {
    expect(updateTransactionSchema.parse({ note: 'x', applyToFuture: true })).toEqual({ note: 'x', applyToFuture: true })
    expect(updateTransactionSchema.parse({ note: 'x' })).toEqual({ note: 'x' })
  })
})

describe('the form says what the change reaches', () => {
  const base = { today: '2027-01-20', date: '2027-01-15', stopped: false, applyToFuture: false, interval: 'monthly' as const }
  const running = { ...base, initial: { isRecurring: true, recurrenceInterval: 'monthly' as const } }
  const idle = { ...base, initial: { isRecurring: false, recurrenceInterval: 'monthly' as const } }

  test('editing an occurrence of a running schedule', () => {
    expect(recurrenceHint({ ...running, enabled: true })).toMatch(/Chỉ sửa giao dịch này/)
    expect(recurrenceHint({ ...running, enabled: true, applyToFuture: true })).toMatch(/Các kỳ sau cũng dùng/)
    expect(recurrenceHint({ ...running, enabled: true, interval: 'weekly' })).toMatch(/Chu kỳ mới/)
    expect(recurrenceHint({ ...running, enabled: false })).toMatch(/Lịch sẽ dừng/)
  })

  test('switching on with an old date warns that past occurrences are not written', () => {
    expect(recurrenceHint({ ...idle, enabled: true })).toMatch(/không ghi bù/)
    expect(recurrenceHint({ ...idle, enabled: true, date: '2027-01-20' })).not.toMatch(/không ghi bù/)
    expect(recurrenceHint({ ...idle, enabled: false })).toBe('Tự động tạo giao dịch hàng tuần / tháng / năm')
  })

  test('a stopped schedule says so', () => {
    expect(recurrenceHint({ ...idle, stopped: true, enabled: false })).toMatch(/đã dừng/)
  })
})
