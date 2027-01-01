import type { NetWorthHistoryPoint } from '@pf/shared'

export interface NetWorthChange { amount: number; percent: number | null; newAssets: number }

// Lịch sử luôn kéo tới tháng hiện tại, nên hai điểm cuối là tháng này và tháng trước.
export function netWorthChange(history: NetWorthHistoryPoint[]): NetWorthChange | null {
  if (history.length < 2) return null
  const previous = history[history.length - 2].netWorth
  const latest = history[history.length - 1]
  const amount = latest.netWorth - previous
  // Phần tăng do thêm tài sản không phải tăng trưởng, nên không tính phần trăm.
  const percent = previous === 0 || latest.newAssets !== 0 ? null : (amount / Math.abs(previous)) * 100
  return { amount, percent, newAssets: latest.newAssets }
}

export function newAssetsNote(newAssets: number, money: (cents: number) => string): string {
  if (newAssets === 0) return ''
  return ` (gồm ${newAssets > 0 ? '+' : '−'}${money(Math.abs(newAssets))} từ tài sản/nợ mới thêm)`
}
