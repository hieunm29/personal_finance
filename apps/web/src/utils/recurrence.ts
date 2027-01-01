import type { RecurrenceInterval } from '@pf/shared'

/**
 * Giá trị lặp lại ban đầu của form giao dịch. Chu kỳ luôn có sẵn để lưu đúng thứ đang hiện.
 * Giao dịch gắn cờ định kỳ mà không còn lịch (dữ liệu cũ) mở ra với công tắc tắt: nếu để bật,
 * lưu lại sẽ tạo lịch mới và ghi bù các tháng cũ.
 */
export function initialRecurrence(defaults?: { isRecurring?: boolean; recurrenceInterval?: RecurrenceInterval }): { isRecurring: boolean; recurrenceInterval: RecurrenceInterval } {
  return {
    isRecurring: Boolean(defaults?.isRecurring && defaults.recurrenceInterval),
    recurrenceInterval: defaults?.recurrenceInterval ?? 'monthly',
  }
}
