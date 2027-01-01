/** % của tháng; null khi `month` không phải tháng của `today` (YYYY-MM-DD). */
export function todayMarker(month: string, today: string): number | null {
  if (today.slice(0, 7) !== month) return null
  const [year, monthNumber, day] = today.split('-').map(Number)
  return Math.round((day / new Date(year, monthNumber, 0).getDate()) * 100)
}

/** Phần vượt, 0 nếu không vượt hoặc total <= 0. Cùng đơn vị với ô nhập; cộng theo số nguyên để tránh sai số. */
export function overAllocated(total: number, limits: string[]): number {
  if (total <= 0) return 0
  // Bỏ ô trống và số âm, giống dữ liệu được gửi khi lưu.
  const allocated = limits.reduce((sum, value) => sum + Math.max(0, Math.round((Number(value) || 0) * 100)), 0)
  return Math.max(0, allocated - Math.round(total * 100)) / 100
}
