export interface AccountBalance { id: string; name: string; balance?: number }
export interface BalanceEntry { type: string; amount: number; walletId: string }

/** Giao dịch làm số dư tài khoản đổi bao nhiêu; chuyển khoản quá số dư đã bị máy chủ chặn nên không tính. */
function effectOn(accountId: string, entry?: BalanceEntry): number {
  if (!entry || entry.walletId !== accountId) return 0
  return entry.type === 'income' ? entry.amount : entry.type === 'expense' ? -entry.amount : 0
}

/** Các tài khoản mà lần lưu này làm giảm xuống dưới 0, kèm số dư sau khi lưu (cents). */
export function overdrawnAccounts(accounts: AccountBalance[], next: BalanceEntry, saved?: BalanceEntry): { name: string; balance: number }[] {
  return accounts.flatMap(({ id, name, balance }) => {
    if (balance === undefined) return []
    const change = effectOn(id, next) - effectOn(id, saved)
    const after = balance + change
    return change < 0 && after < 0 ? [{ name, balance: after }] : []
  })
}
