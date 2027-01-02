import type { CreateTransactionInput, RecurrenceInterval, UpdateTransactionInput } from '@pf/shared'

export interface Recurrence {
  isRecurring: boolean
  recurrenceInterval: RecurrenceInterval
}

/**
 * Giá trị lặp lại ban đầu của form giao dịch. Chu kỳ luôn có sẵn để lưu đúng thứ đang hiện.
 * Công tắc bật nghĩa là lịch đang chạy: lịch đã dừng hoặc không còn thì mở ra ở trạng thái tắt.
 */
export function initialRecurrence(defaults?: { isRecurring?: boolean; recurrenceInterval?: RecurrenceInterval; recurrenceActive?: boolean | null }): Recurrence {
  return {
    isRecurring: Boolean(defaults?.isRecurring && defaults.recurrenceActive),
    recurrenceInterval: defaults?.recurrenceInterval ?? 'monthly',
  }
}

/** Dữ liệu gửi khi sửa: phần lịch chỉ gửi thứ người dùng đã đổi, để sửa một kỳ không đụng tới lịch. */
export function editTransactionPayload(values: CreateTransactionInput, initial: Recurrence, applyToFuture: boolean): UpdateTransactionInput {
  const { isRecurring, recurrenceInterval, ...content } = values
  const payload: UpdateTransactionInput = { ...content }
  const enabled = Boolean(isRecurring)
  const interval = recurrenceInterval ?? initial.recurrenceInterval
  if (enabled !== initial.isRecurring) payload.isRecurring = enabled
  if (enabled && (!initial.isRecurring || interval !== initial.recurrenceInterval)) payload.recurrenceInterval = interval
  if (applyToFuture && enabled && initial.isRecurring) payload.applyToFuture = true
  return payload
}

/** Dòng chữ dưới "Lặp lại định kỳ": thay đổi đang chọn tác động tới đâu. */
export function recurrenceHint({ initial, stopped, enabled, interval, applyToFuture, date, today }: {
  initial: Recurrence
  stopped: boolean
  enabled: boolean
  interval?: RecurrenceInterval
  applyToFuture: boolean
  date: string
  today: string
}): string {
  if (initial.isRecurring) {
    if (!enabled) return 'Lịch sẽ dừng. Các giao dịch đã ghi vẫn giữ nguyên.'
    if (applyToFuture) return 'Các kỳ sau cũng dùng số tiền, danh mục, tài khoản và ghi chú này.'
    if (interval && interval !== initial.recurrenceInterval) return 'Chu kỳ mới tính từ sau hôm nay. Nội dung khác chỉ đổi ở giao dịch này.'
    return 'Chỉ sửa giao dịch này. Các kỳ sau giữ nguyên.'
  }
  if (enabled && date < today) return 'Bắt đầu từ kỳ sau hôm nay, không ghi bù các kỳ đã qua.'
  if (!enabled && stopped) return 'Lịch này đã dừng. Bật lại để ghi các kỳ sau hôm nay.'
  return 'Tự động tạo giao dịch hàng tuần / tháng / năm'
}
