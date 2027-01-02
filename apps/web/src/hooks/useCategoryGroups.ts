import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { QUERY_KEYS, type CategoryType } from '@pf/shared'
import type { CategoryGroup, CreateCategoryGroupInput, UpdateCategoryGroupInput } from '@pf/shared'
import { apiClient } from '../services/apiClient'
import { invalidateCategoryData } from '../utils/invalidate'

export function useCategoryGroups(type?: CategoryType) {
  return useQuery({
    queryKey: [...QUERY_KEYS.categoryGroups, { type }],
    queryFn: () => {
      const qs = type ? `?type=${type}` : ''
      return apiClient<{ data: CategoryGroup[] }>(`/category-groups${qs}`)
    },
  })
}

export function useCreateCategoryGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: CreateCategoryGroupInput) =>
      apiClient<{ data: CategoryGroup }>('/category-groups', { method: 'POST', body: data }),
    onSuccess: () => invalidateCategoryData(queryClient),
  })
}

export function useUpdateCategoryGroup(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (data: UpdateCategoryGroupInput) =>
      apiClient<{ data: CategoryGroup }>(`/category-groups/${id}`, { method: 'PUT', body: data }),
    onSuccess: () => invalidateCategoryData(queryClient),
  })
}

export function useDeleteCategoryGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient<null>(`/category-groups/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidateCategoryData(queryClient),
  })
}

export function useReorderCategoryGroups() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (items: Array<{ id: string; sortOrder: number }>) =>
      apiClient<null>('/category-groups/order', { method: 'PATCH', body: { items } }),
    onSuccess: () => invalidateCategoryData(queryClient),
  })
}
