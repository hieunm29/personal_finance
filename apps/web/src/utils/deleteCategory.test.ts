import { describe, expect, test } from 'bun:test'
import { budgetNotice, describeCategoryUsage, needsReplacement } from './deleteCategory'

const usage = (transactionCount = 0, recurringCount = 0, budgetMonthCount = 0) => ({ transactionCount, totalAmount: 0, recurringCount, budgetMonthCount })

describe('hộp thoại xóa danh mục', () => {
  test('bắt chọn danh mục thay thế khi còn giao dịch hoặc mẫu định kỳ đang chạy', () => {
    expect(needsReplacement(usage(3))).toBe(true)
    expect(needsReplacement(usage(0, 1))).toBe(true)
    expect(needsReplacement(usage())).toBe(false)
    // Chỉ có hạn mức ngân sách thì xóa được luôn.
    expect(needsReplacement(usage(0, 0, 2))).toBe(false)
  })

  test('mô tả đúng những gì đang dùng danh mục, bỏ phần bằng 0', () => {
    expect(describeCategoryUsage(usage(3))).toBe('3 giao dịch')
    expect(describeCategoryUsage(usage(0, 1))).toBe('1 giao dịch định kỳ đang chạy')
    expect(describeCategoryUsage(usage(3, 1))).toBe('3 giao dịch và 1 giao dịch định kỳ đang chạy')
  })

  test('báo trước điều sẽ xảy ra với hạn mức ngân sách', () => {
    expect(budgetNotice(usage(3))).toBe('')
    expect(budgetNotice(usage(0, 0, 2))).toBe('Hạn mức ngân sách của danh mục này trong 2 tháng cũng sẽ bị xóa.')
    expect(budgetNotice(usage(3, 0, 2))).toBe('Hạn mức ngân sách trong 2 tháng sẽ được cộng vào danh mục thay thế.')
  })
})
