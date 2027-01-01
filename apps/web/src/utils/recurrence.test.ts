import { describe, expect, test } from 'bun:test'
import { createTransactionSchema } from '@pf/shared'
import { initialRecurrence } from './recurrence'

describe('recurrence in the transaction form (B1)', () => {
  test('the interval the form shows is the one it holds, also when editing', () => {
    // Bật công tắc chỉ đổi isRecurring; chu kỳ phải có sẵn để lưu đúng thứ đang hiện.
    expect(initialRecurrence({ isRecurring: false })).toEqual({ isRecurring: false, recurrenceInterval: 'monthly' })
    expect(initialRecurrence(undefined)).toEqual({ isRecurring: false, recurrenceInterval: 'monthly' })
  })

  test('an existing schedule is not replaced', () => {
    expect(initialRecurrence({ isRecurring: true, recurrenceInterval: 'weekly' })).toEqual({ isRecurring: true, recurrenceInterval: 'weekly' })
    expect(initialRecurrence({ isRecurring: false, recurrenceInterval: 'yearly' })).toEqual({ isRecurring: false, recurrenceInterval: 'yearly' })
  })

  test('a transaction marked recurring whose schedule no longer exists opens as not recurring', () => {
    // Nếu để bật kèm "Hàng tháng", sửa ghi chú cũng sẽ âm thầm tạo lịch mới và ghi bù các tháng cũ.
    expect(initialRecurrence({ isRecurring: true, recurrenceInterval: undefined })).toEqual({ isRecurring: false, recurrenceInterval: 'monthly' })
  })

  test('turning it on is accepted by the server schema', () => {
    const id = '30000000-0000-4000-8000-000000000001'
    const values = { type: 'expense', amount: 100, categoryId: id, walletId: `asset-${id}`, date: '2026-11-15', ...initialRecurrence({ isRecurring: false }), isRecurring: true }
    expect(createTransactionSchema.safeParse(values).success).toBe(true)
  })
})
