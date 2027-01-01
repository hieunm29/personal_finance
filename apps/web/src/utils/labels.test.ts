import { describe, expect, test } from 'bun:test'
import { accountLabel, userDisplayName } from './labels'

describe('tên tài khoản của giao dịch', () => {
  const none = { type: 'expense', wallet: null, asset: null, toWallet: null, toAsset: null }

  test('B11 lấy từ tài sản, hoặc từ ví cũ', () => {
    expect(accountLabel({ ...none, asset: { name: 'VPB' } })).toBe('VPB')
    expect(accountLabel({ ...none, wallet: { name: 'Ví cũ' } })).toBe('Ví cũ')
    expect(accountLabel(none)).toBe('')
  })

  test('B11 chuyển khoản hiện cả hai tài khoản', () => {
    expect(accountLabel({ ...none, type: 'transfer', asset: { name: 'VPB' }, toAsset: { name: 'Tiền mặt' } })).toBe('VPB → Tiền mặt')
    expect(accountLabel({ ...none, type: 'transfer', asset: { name: 'VPB' } })).toBe('VPB → —')
  })
})

describe('tên người dùng', () => {
  test('B16 tên hiển thị trong Cài đặt được ưu tiên', () => {
    expect(userDisplayName('  Hà Linh ', { name: 'linh.ha', email: 'linh.ha@example.com' })).toBe('Hà Linh')
  })

  test('B16 chưa có tên hiển thị hoặc hồ sơ chưa tải xong', () => {
    for (const empty of [null, undefined, '', '  ']) {
      expect(userDisplayName(empty, { name: 'linh.ha', email: 'linh.ha@example.com' })).toBe('linh.ha')
      expect(userDisplayName(empty, { name: '', email: 'linh.ha@example.com' })).toBe('linh.ha@example.com')
    }
    expect(userDisplayName(null, { name: 'linh.ha' })).toBe('linh.ha')
    expect(userDisplayName(undefined, undefined)).toBe('')
  })
})
