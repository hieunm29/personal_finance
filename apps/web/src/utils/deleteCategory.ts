export interface CategoryUsage {
  transactionCount: number
  totalAmount: number
  recurringCount: number
  budgetMonthCount: number
}

export function needsReplacement(usage: CategoryUsage): boolean {
  return usage.transactionCount > 0 || usage.recurringCount > 0
}

export function describeCategoryUsage(usage: CategoryUsage): string {
  const parts: string[] = []
  if (usage.transactionCount > 0) parts.push(`${usage.transactionCount} giao dịch`)
  if (usage.recurringCount > 0) parts.push(`${usage.recurringCount} giao dịch định kỳ đang chạy`)
  return parts.join(' và ')
}

export function budgetNotice(usage: CategoryUsage): string {
  if (usage.budgetMonthCount === 0) return ''
  return needsReplacement(usage)
    ? `Hạn mức ngân sách trong ${usage.budgetMonthCount} tháng sẽ được cộng vào danh mục thay thế.`
    : `Hạn mức ngân sách của danh mục này trong ${usage.budgetMonthCount} tháng cũng sẽ bị xóa.`
}
