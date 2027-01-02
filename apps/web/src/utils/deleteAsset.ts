/** Tài sản thêm trước tháng này thì có giá trị ở các tháng cũ để giữ hoặc xóa. `createdAt` là giờ UTC. */
export function hasPastMonths(createdAt: string, now = new Date()): boolean {
  const created = new Date(`${createdAt.replace(' ', 'T')}Z`)
  return created.getFullYear() * 12 + created.getMonth() < now.getFullYear() * 12 + now.getMonth()
}
