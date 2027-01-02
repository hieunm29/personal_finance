import { describe, expect, test } from 'bun:test'
import { createAssetSchema, updateAssetSchema, type Asset, type AssetType } from '@pf/shared'
import { assetPayload, emptyState, formFromAsset, GOLD_PRICE_MISSING, type FormState } from './assetForm'

const GOLD_PRICE = 120_000_000_00

function asset(type: AssetType, currentValue: number, metadata: object | null = null, note: string | null = null): Asset {
  return {
    id: 'a', userId: 'u', type, name: 'Cũ', currentValue, metadata: metadata && JSON.stringify(metadata), note,
    createdAt: '2026-11-01 00:00:00', updatedAt: '2026-11-01 00:00:00',
  } as Asset
}
/** Mở form sửa, đổi vài ô rồi lưu. */
function edit(source: Asset, changes: Partial<FormState> = {}, goldPrice: number | null = GOLD_PRICE) {
  const result = assetPayload({ ...formFromAsset(source), ...changes }, source, goldPrice)
  if ('error' in result) throw new Error(result.error)
  expect(updateAssetSchema.safeParse(result.payload).success).toBe(true)
  return result.payload
}
function create(type: FormState['type'], changes: Partial<FormState>, goldPrice: number | null = GOLD_PRICE) {
  return assetPayload({ ...emptyState(type), name: 'Mới', ...changes }, null, goldPrice)
}

const SAVINGS = { bankName: 'VCB', depositAmount: 100_000_000_00, interestRate: 6.2, term: 12, depositDate: '2026-01-31' }
// Sổ gửi 100 triệu, đã cập nhật giá trị lên 120 triệu.
const savings = asset('savings', 120_000_000_00, SAVINGS)

describe('editing keeps the recorded value (B3)', () => {
  test('renaming a savings book does not send a value', () => {
    const payload = edit(savings, { name: 'Mới' })
    expect(payload.name).toBe('Mới')
    expect(payload.currentValue).toBeUndefined()
    expect(JSON.parse(payload.metadata!)).toEqual(SAVINGS)
  })

  test('changing the rate, term or date of a savings book does not touch its value', () => {
    const payload = edit(savings, { savingsInterestRate: '5', savingsTerm: '6', savingsDepositDate: '2026-02-01' })
    expect(payload.currentValue).toBeUndefined()
    expect(JSON.parse(payload.metadata!)).toEqual({ ...SAVINGS, interestRate: 5, term: 6, depositDate: '2026-02-01' })
  })

  test('changing the deposit moves the value by the same amount', () => {
    const up = edit(savings, { savingsDepositAmount: '150000000' })
    expect(up.currentValue).toBe(170_000_000_00)
    expect(JSON.parse(up.metadata!).depositAmount).toBe(150_000_000_00)
    expect(edit(savings, { savingsDepositAmount: '90000000' }).currentValue).toBe(110_000_000_00)
  })

  test('a book whose value was never updated still follows its deposit', () => {
    expect(edit(asset('savings', 100_000_000_00, SAVINGS), { savingsDepositAmount: '150000000' }).currentValue).toBe(150_000_000_00)
  })

  test('the value never goes below zero', () => {
    expect(edit(asset('savings', 50_000_000_00, SAVINGS), { savingsDepositAmount: '10000000' }).currentValue).toBe(0)
  })

  test('turning another type into a savings book makes it worth the deposit, whatever old metadata it carries', () => {
    const toSavings = { type: 'savings', savingsDepositAmount: '50000000', savingsInterestRate: '6', savingsDepositDate: '2026-02-01' } as const
    // Từng là sổ tiết kiệm: metadata cũ vẫn còn depositAmount 100 triệu.
    const payload = edit(asset('cash', 50_000_000_00, SAVINGS), toSavings)
    // Bằng giá trị đang lưu thì form được phép không gửi.
    expect(payload.currentValue ?? 50_000_000_00).toBe(50_000_000_00)
    expect(JSON.parse(payload.metadata!).depositAmount).toBe(50_000_000_00)
    expect(edit(asset('cash', 30_000_000_00, SAVINGS), toSavings).currentValue).toBe(50_000_000_00)
    expect(edit(asset('bank', 30_000_000_00), toSavings).currentValue).toBe(50_000_000_00)
  })

  test('renaming any other type does not send a value either', () => {
    const others = [
      asset('cash', 1_234_500),
      asset('bank', 55_000_000_00, { bankName: 'VPBank' }),
      asset('debt', 42_000_000_00, { originalAmount: 60_000_000_00, interestRate: 9, startDate: '2026-01-01', term: 36 }),
      asset('real_estate', 2_000_000_000_00, { address: 'Quận 1' }),
      asset('gold', GOLD_PRICE, { unit: 'luong', quantity: 1, purchaseAmount: 90_000_000_00 }),
      // Giá mỗi cổ phiếu không chia hết: đi qua form rồi về vẫn phải đúng giá trị cũ.
      ...[3, 7, 0.3, 1_234, 99_999].map((quantity) => asset('stock', 98_765_432_101, { ticker: 'DCM', quantity, avgBuyPrice: 3_200_000 })),
    ]
    for (const source of others) {
      const payload = edit(source, { name: 'Mới' })
      expect([source.type, payload.type, payload.name, payload.currentValue]).toEqual([source.type, source.type, 'Mới', undefined])
      expect(payload.metadata ? JSON.parse(payload.metadata) : null).toEqual(source.metadata ? JSON.parse(source.metadata) : null)
    }
  })

  test('a value the user does change is sent', () => {
    expect(edit(asset('cash', 1_000_00), { currentValue: '2500' }).currentValue).toBe(2_500_00)
    expect(edit(asset('debt', 42_000_000_00, { originalAmount: 60_000_000_00 }), { debtRemaining: '40000000' }).currentValue).toBe(40_000_000_00)
    expect(edit(asset('stock', 1_000_00, { ticker: 'DCM', quantity: 10, avgBuyPrice: 0 }), { stockQty: '20' }).currentValue).toBe(2_000_00)
  })
})

describe('a debt that has grown past the original loan (E2)', () => {
  // Vay 60 triệu, cộng lãi thành 65 triệu qua nút cập nhật giá trị.
  const grown = asset('debt', 65_000_000_00, { originalAmount: 60_000_000_00, interestRate: 9, startDate: '2026-01-01', term: 36 })

  test('can still be renamed, and its value is left alone', () => {
    const payload = edit(grown, { name: 'Vay mua xe', note: 'mới' })
    expect([payload.name, payload.note, payload.currentValue]).toEqual(['Vay mua xe', 'mới', undefined])
    expect(JSON.parse(payload.metadata!)).toEqual(JSON.parse(grown.metadata!))
  })

  test('the remaining amount may be edited on either side of the original loan', () => {
    expect(edit(grown, { debtRemaining: '67000000' }).currentValue).toBe(67_000_000_00)
    expect(edit(grown, { debtRemaining: '50000000' }).currentValue).toBe(50_000_000_00)
    expect(edit(asset('debt', 42_000_000_00, { originalAmount: 60_000_000_00 }), { debtRemaining: '61000000' }).currentValue).toBe(61_000_000_00)
  })

  test('impossible amounts are still refused', () => {
    const save = (changes: Partial<FormState>) => assetPayload({ ...formFromAsset(grown), ...changes }, grown, GOLD_PRICE)
    expect(save({ debtRemaining: '-1' })).toHaveProperty('error')
    expect(save({ debtOriginalAmount: '0' })).toHaveProperty('error')
  })

  test('turning another asset into a debt is checked like a new debt', () => {
    const source = asset('cash', 10_000_00)
    expect(assetPayload({ ...formFromAsset(source), type: 'debt', debtOriginalAmount: '1', debtRemaining: '2' }, source, GOLD_PRICE)).toHaveProperty('error')
  })
})

describe('notes (B2)', () => {
  const noted = asset('cash', 1_000_00, null, 'ghi chú cũ')
  test('clearing the note of an existing asset is sent as an empty note', () => {
    expect(edit(noted, { note: '' }).note).toBe('')
    expect(edit(noted, { note: '   ' }).note).toBe('')
  })
  test('other notes are kept or trimmed', () => {
    expect(edit(noted).note).toBe('ghi chú cũ')
    expect(edit(noted, { note: ' mới ' }).note).toBe('mới')
  })
})

describe('creating and validating stays as before', () => {
  test('a new savings book is worth its deposit', () => {
    const result = create('savings', { savingsDepositAmount: '100000000', savingsInterestRate: '6.2', savingsDepositDate: '2026-01-31' })
    expect('payload' in result && result.payload.currentValue).toBe(100_000_000_00)
  })

  test('a new account without a value or note is still accepted', () => {
    const result = create('cash', {})
    if ('error' in result) throw new Error(result.error)
    expect(result.payload.currentValue).toBe(0)
    expect(result.payload.note).toBeUndefined()
    expect(createAssetSchema.safeParse(result.payload).success).toBe(true)
  })

  test('new gold is valued by the server and needs a configured price (A4)', () => {
    const result = create('gold', { goldQty: '2', goldUnit: 'chi', goldPurchaseAmount: '20000000' })
    if ('error' in result) throw new Error(result.error)
    expect(result.payload.currentValue).toBeUndefined()
    expect(JSON.parse(result.payload.metadata!)).toEqual({ unit: 'chi', quantity: 2, purchaseAmount: 20_000_000_00 })
    expect(createAssetSchema.safeParse(result.payload).success).toBe(true)

    expect(create('gold', { goldQty: '2' }, null)).toEqual({ error: GOLD_PRICE_MISSING })
    expect(create('gold', { goldQty: '0' })).toEqual({ error: 'Số lượng vàng phải lớn hơn 0' })
  })

  test('the existing checks still refuse bad input', () => {
    expect(create('cash', { name: ' ' })).toEqual({ error: 'Vui lòng nhập tên tài sản' })
    expect(create('stock', { stockQty: '1' })).toEqual({ error: 'Vui lòng nhập mã, số lượng và giá hiện tại hợp lệ' })
    expect(create('savings', {})).toEqual({ error: 'Vui lòng nhập đủ thông tin sổ tiết kiệm' })
    expect(create('debt', { debtOriginalAmount: '1', debtRemaining: '2' })).toEqual({ error: 'Số dư nợ phải nằm trong khoảng từ 0 đến khoản vay gốc' })
  })
})
