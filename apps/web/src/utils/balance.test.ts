import { describe, expect, test } from 'bun:test'
import { overdrawnAccounts } from './balance'

const accounts = [
  { id: 'asset-cash', name: 'Tiền mặt', balance: 100_000 },
  { id: 'asset-bank', name: 'VPB', balance: 500_000 },
  { id: 'asset-minus', name: 'Ví âm', balance: -20_000 },
  { id: 'wallet', name: 'Ví cũ' }, // không theo dõi số dư
]
const entry = (type: string, amount: number, walletId: string) => ({ type, amount, walletId })

describe('overdrawnAccounts (Q2)', () => {
  test('a new expense larger than the balance is reported with the balance it leaves', () => {
    expect(overdrawnAccounts(accounts, entry('expense', 150_000, 'asset-cash'))).toEqual([{ name: 'Tiền mặt', balance: -50_000 }])
    expect(overdrawnAccounts(accounts, entry('expense', 10_000, 'asset-minus'))).toEqual([{ name: 'Ví âm', balance: -30_000 }])
  })

  test('nothing to warn about', () => {
    expect(overdrawnAccounts(accounts, entry('expense', 100_000, 'asset-cash'))).toEqual([]) // vừa hết tiền
    expect(overdrawnAccounts(accounts, entry('income', 10_000, 'asset-minus'))).toEqual([]) // còn âm nhưng đang tăng
    expect(overdrawnAccounts(accounts, entry('expense', 0, 'asset-minus'))).toEqual([])
    expect(overdrawnAccounts(accounts, entry('expense', 999_999, 'wallet'))).toEqual([])
    expect(overdrawnAccounts(accounts, entry('expense', 999_999, ''))).toEqual([])
    expect(overdrawnAccounts([], entry('expense', 999_999, 'asset-cash'))).toEqual([])
    // Chuyển khoản quá số dư đã bị máy chủ từ chối.
    expect(overdrawnAccounts(accounts, entry('transfer', 999_999, 'asset-cash'))).toEqual([])
  })

  test('editing counts only the difference from what was already taken', () => {
    const saved = entry('expense', 80_000, 'asset-cash')
    expect(overdrawnAccounts(accounts, entry('expense', 180_000, 'asset-cash'), saved)).toEqual([])
    expect(overdrawnAccounts(accounts, entry('expense', 200_000, 'asset-cash'), saved)).toEqual([{ name: 'Tiền mặt', balance: -20_000 }])
    // Tài khoản đã âm từ trước: chỉ sửa ghi chú hoặc giảm số tiền thì không cảnh báo.
    const overdrawn = entry('expense', 50_000, 'asset-minus')
    expect(overdrawnAccounts(accounts, overdrawn, overdrawn)).toEqual([])
    expect(overdrawnAccounts(accounts, entry('expense', 40_000, 'asset-minus'), overdrawn)).toEqual([])
  })

  test('editing looks at both the old and the new account', () => {
    expect(overdrawnAccounts(accounts, entry('expense', 150_000, 'asset-cash'), entry('expense', 150_000, 'asset-bank'))).toEqual([{ name: 'Tiền mặt', balance: -50_000 }])
    // Chuyển một khoản thu sang tài khoản khác làm tài khoản cũ mất khoản đó.
    expect(overdrawnAccounts(accounts, entry('income', 150_000, 'asset-bank'), entry('income', 150_000, 'asset-cash'))).toEqual([{ name: 'Tiền mặt', balance: -50_000 }])
    expect(overdrawnAccounts(accounts, entry('income', 30_000, 'asset-cash'), entry('income', 150_000, 'asset-cash'))).toEqual([{ name: 'Tiền mặt', balance: -20_000 }])
  })
})
