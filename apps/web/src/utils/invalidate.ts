import type { QueryClient } from '@tanstack/react-query'
import { QUERY_KEYS } from '@pf/shared'

function invalidate(queryClient: QueryClient, keys: ReadonlyArray<readonly string[]>) {
  for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey })
}

/** `QUERY_KEYS.budgets` là tiền tố của tiến độ và lịch sử ngân sách. */
export function invalidateBudgetData(queryClient: QueryClient) {
  invalidate(queryClient, [QUERY_KEYS.budgets, QUERY_KEYS.dashboard, QUERY_KEYS.reports])
}

/** Tên, màu và nhóm của danh mục hiện ở cả giao dịch, ngân sách, Tổng quan và báo cáo. */
export function invalidateCategoryData(queryClient: QueryClient) {
  invalidate(queryClient, [QUERY_KEYS.categories, QUERY_KEYS.categoryGroups, QUERY_KEYS.transactions])
  invalidateBudgetData(queryClient)
}
