import type { CategoryGroup, CategoryType, CategoryWithGroup } from '@pf/shared'

/**
 * Danh mục mà khung sửa phải hiện. Tạo mới thì không chọn mục nào; sửa thì giữ mục đang chọn
 * (bản mới nhất), không có thì lấy mục đầu tiên đang hiện của tab.
 */
export function nextSelected(mode: 'edit' | 'create', selected: CategoryWithGroup | null, categories: CategoryWithGroup[], type: CategoryType): CategoryWithGroup | null {
  if (mode === 'create') return null
  const current = selected && categories.find((category) => category.id === selected.id && category.type === type)
  return current || (categories.find((category) => category.type === type && category.isVisible) ?? null)
}

/** Nhóm chọn sẵn trong khung sửa. Nhóm mặc định chỉ dùng được khi thuộc tab đang mở. */
export function initialGroupId(groups: CategoryGroup[], category: CategoryWithGroup | null, defaultGroupId?: string): string {
  if (category) return category.groupId
  return groups.find((group) => group.id === defaultGroupId)?.id ?? groups[0]?.id ?? ''
}
