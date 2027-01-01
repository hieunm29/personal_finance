import { describe, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { invalidateBudgetData, invalidateCategoryData } from './invalidate'

/** Khóa cache thật mà các hook đang dùng. */
const KEYS = {
  'ngân sách tháng': ['budgets', '2026-11'],
  'tổng quan ngân sách': ['budgets', 'overview', '2026-11'],
  'tiến độ ngân sách': ['budgets', 'progress', '2026-11'],
  'Tổng quan': ['dashboard', '2026-11'],
  'báo cáo': ['reports', 'user-1', '/reports/overview'],
  'danh mục': ['categories', {}],
  'nhóm danh mục': ['category-groups', {}],
  'giao dịch': ['transactions', {}],
  'tài sản': ['assets', 'overview'],
  'hồ sơ': ['profile'],
}

function staleAfter(invalidate: (client: QueryClient) => void) {
  const client = new QueryClient()
  for (const key of Object.values(KEYS)) client.setQueryData(key, {})
  invalidate(client)
  return Object.entries(KEYS).filter(([, key]) => client.getQueryState(key)!.isInvalidated).map(([name]) => name)
}

describe('làm mới dữ liệu liên quan', () => {
  test('C8 đổi ngân sách làm mới ngân sách, Tổng quan và báo cáo', () => {
    expect(staleAfter(invalidateBudgetData)).toEqual(['ngân sách tháng', 'tổng quan ngân sách', 'tiến độ ngân sách', 'Tổng quan', 'báo cáo'])
  })

  test('C8 đổi danh mục làm mới mọi nơi hiện tên, màu hoặc nhóm của nó', () => {
    expect(staleAfter(invalidateCategoryData)).toEqual([
      'ngân sách tháng', 'tổng quan ngân sách', 'tiến độ ngân sách', 'Tổng quan', 'báo cáo', 'danh mục', 'nhóm danh mục', 'giao dịch',
    ])
  })
})
