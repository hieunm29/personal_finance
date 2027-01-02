import type { Asset, AssetType, CreateAssetInput, GoldUnit } from '@pf/shared'
import { parseGoldMetadata } from './gold'

export type FormType = Exclude<AssetType, 'bank'>
export type AccountKind = 'cash' | 'bank'

export interface FormState {
  type: FormType
  accountKind: AccountKind
  name: string
  currentValue: string
  bankName: string
  goldUnit: GoldUnit
  goldQty: string
  goldPurchaseAmount: string
  ticker: string
  stockQty: string
  stockAvgBuyPrice: string
  stockCurrentPrice: string
  savingsBankName: string
  savingsDepositAmount: string
  savingsInterestRate: string
  savingsTerm: string
  savingsDepositDate: string
  address: string
  debtOriginalAmount: string
  debtRemaining: string
  debtInterestRate: string
  debtStartDate: string
  debtTerm: string
  note: string
}

export const GOLD_PRICE_MISSING = 'Hãy cấu hình giá vàng trước khi lưu'

export function emptyState(type: FormType = 'cash'): FormState {
  return { type, accountKind: 'cash', name: '', currentValue: '', bankName: '', goldUnit: 'luong', goldQty: '', goldPurchaseAmount: '', ticker: '', stockQty: '', stockAvgBuyPrice: '', stockCurrentPrice: '', savingsBankName: '', savingsDepositAmount: '', savingsInterestRate: '', savingsTerm: '12', savingsDepositDate: '', address: '', debtOriginalAmount: '', debtRemaining: '', debtInterestRate: '', debtStartDate: '', debtTerm: '12', note: '' }
}

function readMetadata(value: string | null): Record<string, unknown> { if (!value) return {}; try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {} } catch { return {} } }
function text(value: unknown, fallback = ''): string { return typeof value === 'string' ? value : fallback }
function numeric(value: unknown, fallback = ''): string { return typeof value === 'number' && Number.isFinite(value) ? String(value) : fallback }
export function cents(value: string): number { return Math.round((Number(value) || 0) * 100) }

export function formFromAsset(asset: Asset): FormState {
  const metadata = readMetadata(asset.metadata)
  const parsedGold = parseGoldMetadata(asset.metadata)
  const type = asset.type === 'bank' ? 'cash' : asset.type as FormType
  const quantity = typeof metadata.quantity === 'number' ? metadata.quantity : 0
  return { ...emptyState(type), accountKind: asset.type === 'bank' ? 'bank' : 'cash', name: asset.name, currentValue: String(asset.currentValue / 100), bankName: text(metadata.bankName), goldUnit: parsedGold?.unit ?? 'luong', goldQty: parsedGold ? String(parsedGold.quantity) : '', goldPurchaseAmount: parsedGold?.purchaseAmount ? String(parsedGold.purchaseAmount / 100) : '', ticker: text(metadata.ticker), stockQty: numeric(quantity), stockAvgBuyPrice: typeof metadata.avgBuyPrice === 'number' ? String(metadata.avgBuyPrice / 100) : '', stockCurrentPrice: quantity > 0 ? String(asset.currentValue / 100 / quantity) : '', savingsBankName: text(metadata.bankName), savingsDepositAmount: typeof metadata.depositAmount === 'number' ? String(metadata.depositAmount / 100) : String(asset.currentValue / 100), savingsInterestRate: numeric(metadata.interestRate), savingsTerm: numeric(metadata.term, '12'), savingsDepositDate: text(metadata.depositDate), address: text(metadata.address), debtOriginalAmount: typeof metadata.originalAmount === 'number' ? String(metadata.originalAmount / 100) : String(asset.currentValue / 100), debtRemaining: String(asset.currentValue / 100), debtInterestRate: numeric(metadata.interestRate), debtStartDate: text(metadata.startDate), debtTerm: numeric(metadata.term, '12'), note: asset.note ?? '' }
}

export function assetPayload(
  form: FormState,
  asset: Asset | null | undefined,
  goldPrice: number | null,
): { payload: CreateAssetInput } | { error: string } {
  if (!form.name.trim()) return { error: 'Vui lòng nhập tên tài sản' }
  let type: AssetType = form.type
  let currentValue = cents(form.currentValue)
  let metadata: Record<string, unknown> | null = null

  if (form.type === 'cash') {
    type = form.accountKind
    metadata = form.accountKind === 'bank' ? { bankName: form.bankName.trim() } : null
  } else if (form.type === 'gold') {
    const quantity = Number(form.goldQty)
    if (!goldPrice || quantity <= 0) return { error: goldPrice ? 'Số lượng vàng phải lớn hơn 0' : GOLD_PRICE_MISSING }
    metadata = { unit: form.goldUnit, quantity, ...(Number(form.goldPurchaseAmount) > 0 ? { purchaseAmount: cents(form.goldPurchaseAmount) } : {}) }
  } else if (form.type === 'stock') {
    if (!form.ticker.trim() || Number(form.stockQty) <= 0 || Number(form.stockCurrentPrice) < 0) return { error: 'Vui lòng nhập mã, số lượng và giá hiện tại hợp lệ' }
    currentValue = Math.round((Number(form.stockQty) || 0) * (Number(form.stockCurrentPrice) || 0) * 100)
    metadata = { ticker: form.ticker.trim().toUpperCase(), quantity: Number(form.stockQty), avgBuyPrice: cents(form.stockAvgBuyPrice) }
  } else if (form.type === 'savings') {
    const depositAmount = cents(form.savingsDepositAmount)
    if (depositAmount <= 0 || Number(form.savingsInterestRate) < 0 || Number(form.savingsTerm) <= 0 || !form.savingsDepositDate) return { error: 'Vui lòng nhập đủ thông tin sổ tiết kiệm' }
    // Sửa sổ: giá trị đã ghi nhận chỉ dịch đúng bằng phần chênh của tiền gửi.
    currentValue = asset?.type === 'savings'
      ? Math.max(0, asset.currentValue + depositAmount - cents(formFromAsset(asset).savingsDepositAmount))
      : depositAmount
    metadata = { bankName: form.savingsBankName.trim(), depositAmount, interestRate: Number(form.savingsInterestRate), term: Number(form.savingsTerm), depositDate: form.savingsDepositDate }
  } else if (form.type === 'debt') {
    const originalAmount = cents(form.debtOriginalAmount)
    const remaining = cents(form.debtRemaining)
    if (originalAmount <= 0 || remaining < 0) return { error: 'Khoản vay gốc phải lớn hơn 0 và số còn nợ không được âm' }
    // Khoản nợ đang có được phép lớn hơn gốc, vì lãi cộng dồn.
    if (asset?.type !== 'debt' && remaining > originalAmount) return { error: 'Số dư nợ phải nằm trong khoảng từ 0 đến khoản vay gốc' }
    currentValue = remaining
    metadata = { originalAmount, interestRate: Number(form.debtInterestRate) || 0, startDate: form.debtStartDate, term: Number(form.debtTerm) || 0 }
  } else if (form.type === 'real_estate') {
    if (currentValue < 0) return { error: 'Giá trị bất động sản không hợp lệ' }
    metadata = { address: form.address.trim() }
  }

  return {
    payload: {
      type,
      name: form.name.trim(),
      // Không đổi thì không gửi, để khỏi ghi đè số dư mới hơn trên máy chủ.
      currentValue: type === 'gold' || currentValue === asset?.currentValue ? undefined : currentValue,
      metadata: metadata ? JSON.stringify(metadata) : undefined,
      note: form.note.trim() || (asset ? '' : undefined),
    },
  }
}
