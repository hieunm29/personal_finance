type Named = { name: string } | null | undefined

/** Tên tài khoản của giao dịch; chuyển khoản hiện cả nguồn và đích. */
export function accountLabel(t: { type: string; wallet: Named; asset: Named; toWallet?: Named; toAsset?: Named }): string {
  const from = t.asset?.name ?? t.wallet?.name ?? ''
  if (t.type !== 'transfer') return from
  return `${from || '—'} → ${t.toAsset?.name ?? t.toWallet?.name ?? '—'}`
}

/** "Tên hiển thị" trong hồ sơ, chưa đặt thì tên lúc đăng ký, rồi tới email. */
export function userDisplayName(displayName: string | null | undefined, user: { name?: string | null; email?: string | null } | null | undefined): string {
  return displayName?.trim() || user?.name?.trim() || user?.email || ''
}
