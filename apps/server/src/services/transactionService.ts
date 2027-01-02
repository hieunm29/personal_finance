import { and, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { db } from '../db'
import { assetHistory, assets, categories, categoryGroups, recurringTemplates, transactions, userProfiles, wallets } from '../db/schema'
import type {
  CreateTransactionInput,
  CreateTransferInput,
  TransactionAnalytics,
  TransactionAnalyticsFilter,
  TransactionFilter,
  UpdateTransactionInput,
} from '@pf/shared'
import { skipPastOccurrences } from './recurringService'

type TransactionQueryFilter = Omit<TransactionAnalyticsFilter, 'page' | 'limit'>

/** Tài sản dùng được làm "tài khoản" của giao dịch: có số dư, tự cộng/trừ theo giao dịch. */
const ACCOUNT_ASSET_TYPES = ['bank', 'cash']

/** Tài khoản đích của chuyển khoản — cùng bảng assets nên cần alias để join lần 2. */
const toAssets = alias(assets, 'to_assets')

function getProfileId(authUserId: string): string {
  const profile = db.select({ id: userProfiles.id }).from(userProfiles)
    .where(eq(userProfiles.authUserId, authUserId)).get()
  if (!profile) throw Object.assign(new Error('Profile not found'), { status: 404 })
  return profile.id
}

const transactionSelect = {
  id: transactions.id, userId: transactions.userId, type: transactions.type, amount: transactions.amount,
  categoryId: transactions.categoryId, walletId: transactions.walletId, assetId: transactions.assetId,
  recurringTemplateId: transactions.recurringTemplateId,
  toWalletId: transactions.toWalletId, toAssetId: transactions.toAssetId, date: transactions.date, note: transactions.note,
  isRecurring: transactions.isRecurring, createdAt: transactions.createdAt, updatedAt: transactions.updatedAt,
  category: {
    id: categories.id, userId: categories.userId, groupId: categories.groupId, name: categories.name,
    type: categories.type, icon: categories.icon, color: categories.color, isVisible: categories.isVisible,
    isDefault: categories.isDefault, sortOrder: categories.sortOrder, createdAt: categories.createdAt,
  },
  wallet: {
    id: wallets.id, userId: wallets.userId, name: wallets.name, type: wallets.type,
    initialBalance: wallets.initialBalance, isDefault: wallets.isDefault, createdAt: wallets.createdAt,
    updatedAt: wallets.updatedAt,
  },
  asset: { id: assets.id, name: assets.name, type: assets.type, currentValue: assets.currentValue },
  toAsset: { id: toAssets.id, name: toAssets.name, type: toAssets.type, currentValue: toAssets.currentValue },
  recurrenceInterval: recurringTemplates.interval,
  recurrenceActive: recurringTemplates.isActive,
}

function walletReferences(filters: TransactionQueryFilter): { walletIds: string[]; assetIds: string[] } {
  const refs = [filters.walletId, ...(filters.walletIds?.split(',') ?? [])]
    .filter((value): value is string => !!value).map((value) => value.trim())
  return {
    walletIds: [...new Set(refs.filter((value) => !value.startsWith('asset-')))],
    assetIds: [...new Set(refs.filter((value) => value.startsWith('asset-')).map((value) => value.slice(6)))],
  }
}

function buildConditions(profileId: string, filters: TransactionQueryFilter) {
  const conditions = [eq(transactions.userId, profileId)]
  if (filters.type) conditions.push(eq(transactions.type, filters.type))
  if (filters.categoryId) conditions.push(eq(transactions.categoryId, filters.categoryId))
  if (filters.dateFrom) conditions.push(gte(transactions.date, filters.dateFrom))
  if (filters.dateTo) conditions.push(lte(transactions.date, filters.dateTo))
  if (filters.amountFrom !== undefined) conditions.push(gte(transactions.amount, filters.amountFrom))
  if (filters.amountTo !== undefined) conditions.push(lte(transactions.amount, filters.amountTo))
  const refs = walletReferences(filters)
  const walletConditions = []
  if (refs.walletIds.length > 0) walletConditions.push(inArray(transactions.walletId, refs.walletIds))
  if (refs.assetIds.length > 0) {
    walletConditions.push(inArray(transactions.assetId, refs.assetIds))
    // Chuyển khoản TỚI tài khoản này cũng thuộc lịch sử của tài khoản.
    walletConditions.push(inArray(transactions.toAssetId, refs.assetIds))
  }
  if (walletConditions.length > 0) conditions.push(walletConditions.length === 1 ? walletConditions[0] : or(...walletConditions)!)
  return conditions
}

function buildTransactionQuery(profileId: string, filters: TransactionQueryFilter) {
  return db.select(transactionSelect).from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(wallets, eq(transactions.walletId, wallets.id))
    .leftJoin(assets, eq(transactions.assetId, assets.id))
    .leftJoin(toAssets, eq(transactions.toAssetId, toAssets.id))
    .leftJoin(recurringTemplates, eq(transactions.recurringTemplateId, recurringTemplates.id))
    .where(and(...buildConditions(profileId, filters)))
    .orderBy(desc(transactions.date), desc(transactions.createdAt))
}

type SearchableTransaction = {
  amount: number
  note: string | null
  category: { name: string | null } | null
  wallet: { name: string | null } | null
  asset: { name: string | null } | null
  toAsset: { name: string | null } | null
}

function matchesSearch(row: SearchableTransaction, search?: string): boolean {
  const needle = search?.trim().toLocaleLowerCase()
  if (!needle) return true
  const amountValues = [String(row.amount), String(Math.round(row.amount / 100)), Math.round(row.amount / 100).toLocaleString('vi-VN')]
  return [row.note, row.category?.name, row.wallet?.name, row.asset?.name, row.toAsset?.name, ...amountValues]
    .some((value) => value?.toLocaleLowerCase().includes(needle))
}

export function getRecentTransactions(authUserId: string, limit: number) {
  return buildTransactionQuery(getProfileId(authUserId), {}).limit(limit).all()
}

function getFilteredRows(authUserId: string, filters: TransactionQueryFilter) {
  const profileId = getProfileId(authUserId)
  const rows = buildTransactionQuery(profileId, filters).all()
  return filters.search ? rows.filter((row) => matchesSearch(row, filters.search)) : rows
}

function resolveAccount(profileId: string, reference: string) {
  if (reference.startsWith('asset-')) {
    const assetId = reference.slice(6)
    const asset = db.select().from(assets).where(eq(assets.id, assetId)).get()
    if (!asset || asset.userId !== profileId) throw Object.assign(new Error('Asset not found'), { status: 404 })
    if (!ACCOUNT_ASSET_TYPES.includes(asset.type)) throw Object.assign(new Error('Tài khoản phải là tiền mặt hoặc ngân hàng'), { status: 400 })
    return { walletId: null, assetId }
  }
  const wallet = db.select({ id: wallets.id }).from(wallets)
    .where(and(eq(wallets.id, reference), eq(wallets.userId, profileId))).get()
  if (!wallet) throw Object.assign(new Error('Wallet not found'), { status: 404 })
  return { walletId: wallet.id, assetId: null }
}

function assertCategory(profileId: string, categoryId: string, type: CreateTransactionInput['type']) {
  const category = db.select().from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.userId, profileId))).get()
  if (!category) throw Object.assign(new Error('Category not found'), { status: 404 })
  if (type === 'transfer' || category.type !== type) {
    throw Object.assign(new Error('Category type mismatch'), { status: 400 })
  }
  return category
}

function assertTargetWallet(profileId: string, targetId: string | undefined) {
  if (!targetId) return null
  if (targetId.startsWith('asset-')) throw Object.assign(new Error('Transfer target must be a wallet'), { status: 400 })
  const target = db.select({ id: wallets.id }).from(wallets)
    .where(and(eq(wallets.id, targetId), eq(wallets.userId, profileId))).get()
  if (!target) throw Object.assign(new Error('Target wallet not found'), { status: 404 })
  return target.id
}

/**
 * Danh mục hệ thống "Chuyển khoản" (ẩn) — cột category_id bắt buộc, nên mỗi chuyển khoản
 * gắn vào danh mục này. Tạo lần đầu khi cần.
 */
function ensureTransferCategory(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], profileId: string): string {
  const existing = tx.select({ id: categories.id }).from(categories)
    .where(and(eq(categories.userId, profileId), eq(categories.type, 'transfer'))).get()
  if (existing) return existing.id
  const group = tx.insert(categoryGroups).values({
    userId: profileId, name: 'Chuyển khoản', type: 'transfer', color: '#f59e0b', sortOrder: 999, isDefault: true,
  }).returning({ id: categoryGroups.id }).get()
  return tx.insert(categories).values({
    userId: profileId, groupId: group.id, name: 'Chuyển khoản', type: 'transfer', icon: null, color: '#f59e0b',
    sortOrder: 0, isDefault: true, isVisible: false,
  }).returning({ id: categories.id }).get().id
}

function resolveTransferAccount(profileId: string, reference: string, label: string) {
  if (!reference.startsWith('asset-')) throw Object.assign(new Error(`${label} phải là tài khoản tiền mặt hoặc ngân hàng`), { status: 400 })
  const asset = db.select().from(assets).where(eq(assets.id, reference.slice(6))).get()
  if (!asset || asset.userId !== profileId) throw Object.assign(new Error(`${label} không tồn tại`), { status: 404 })
  if (!ACCOUNT_ASSET_TYPES.includes(asset.type)) throw Object.assign(new Error(`${label} phải là tài khoản tiền mặt hoặc ngân hàng`), { status: 400 })
  return asset
}

/**
 * Chuyển tiền giữa 2 tài khoản của chính người dùng (rút ATM, nộp tiền, chuyển ngân hàng).
 * Một dòng giao dịch type='transfer'; nguồn bị trừ, đích được cộng trong CÙNG một DB transaction.
 * Không tính vào thu/chi — mọi báo cáo đều lọc theo type income/expense.
 */
export function createTransfer(authUserId: string, data: CreateTransferInput) {
  const profileId = getProfileId(authUserId)
  if (data.fromAccountId === data.toAccountId) throw Object.assign(new Error('Tài khoản nguồn và đích phải khác nhau'), { status: 400 })
  const from = resolveTransferAccount(profileId, data.fromAccountId, 'Tài khoản nguồn')
  const to = resolveTransferAccount(profileId, data.toAccountId, 'Tài khoản đích')
  if (from.currentValue < data.amount) {
    throw Object.assign(new Error(`Số dư ${from.name} không đủ (còn ${Math.round(from.currentValue / 100).toLocaleString('vi-VN')}đ)`), { status: 400 })
  }
  const id = crypto.randomUUID()
  db.transaction((tx) => {
    const categoryId = ensureTransferCategory(tx, profileId)
    tx.insert(transactions).values({
      id, userId: profileId, type: 'transfer', amount: data.amount, categoryId,
      walletId: null, assetId: from.id, toAssetId: to.id, date: data.date, note: data.note ?? null, isRecurring: false,
    }).run()
    updateAssetValueInTransaction(tx, profileId, from.id, -data.amount)
    updateAssetValueInTransaction(tx, profileId, to.id, data.amount)
  })
  return getTransactionById(authUserId, id)
}

function assetDelta(type: string, amount: number): number {
  return type === 'income' ? amount : -amount
}

function updateAssetValueInTransaction(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0], profileId: string, assetId: string, delta: number,
) {
  const asset = tx.select({ id: assets.id, userId: assets.userId, currentValue: assets.currentValue })
    .from(assets).where(eq(assets.id, assetId)).get()
  if (!asset || asset.userId !== profileId) throw Object.assign(new Error('Asset not found'), { status: 404 })
  const nextValue = asset.currentValue + delta
  tx.update(assets).set({ currentValue: nextValue, updatedAt: sql`(datetime('now'))` })
    .where(eq(assets.id, assetId)).run()
  tx.insert(assetHistory).values({ id: crypto.randomUUID(), assetId, value: nextValue, date: new Date().toLocaleDateString('sv') }).run()
}

export function createTransaction(authUserId: string, data: CreateTransactionInput) {
  const profileId = getProfileId(authUserId)
  if (data.isRecurring && !data.recurrenceInterval) {
    throw Object.assign(new Error('Vui lòng chọn chu kỳ lặp lại'), { status: 400 })
  }
  assertCategory(profileId, data.categoryId, data.type)
  const account = resolveAccount(profileId, data.walletId)
  const targetWalletId = assertTargetWallet(profileId, data.toWalletId)
  if (data.type !== 'transfer' && targetWalletId) throw Object.assign(new Error('Target wallet is only valid for transfers'), { status: 400 })
  const id = crypto.randomUUID()
  db.transaction((tx) => {
    const recurringTemplateId = data.isRecurring && data.recurrenceInterval ? crypto.randomUUID() : null
    tx.insert(transactions).values({
      id, userId: profileId, type: data.type, amount: data.amount, categoryId: data.categoryId,
      walletId: account.walletId, assetId: account.assetId, recurringTemplateId, toWalletId: targetWalletId,
      date: data.date, note: data.note ?? null, isRecurring: data.isRecurring ?? false,
    }).run()
    if (recurringTemplateId) {
      tx.insert(recurringTemplates).values({
        id: recurringTemplateId, userId: profileId, type: data.type, amount: data.amount,
        categoryId: data.categoryId, walletId: account.walletId, assetId: account.assetId,
        note: data.note ?? null, interval: data.recurrenceInterval!, startDate: data.date,
        endDate: null, lastGeneratedDate: skipPastOccurrences(data.date), isActive: true,
      }).run()
    }
    if (account.assetId && data.type !== 'transfer') updateAssetValueInTransaction(tx, profileId, account.assetId, assetDelta(data.type, data.amount))
  })
  return getTransactionById(authUserId, id)
}

export function getTransactionById(authUserId: string, id: string) {
  const profileId = getProfileId(authUserId)
  const row = db.select(transactionSelect).from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(wallets, eq(transactions.walletId, wallets.id))
    .leftJoin(assets, eq(transactions.assetId, assets.id))
    .leftJoin(toAssets, eq(transactions.toAssetId, toAssets.id))
    .leftJoin(recurringTemplates, eq(transactions.recurringTemplateId, recurringTemplates.id))
    .where(and(eq(transactions.id, id), eq(transactions.userId, profileId))).get()
  if (!row) throw Object.assign(new Error('Transaction not found'), { status: 404 })
  return row
}

export function getTransactions(authUserId: string, filters: TransactionFilter) {
  const page = filters.page ?? 1
  const limit = filters.limit ?? 20
  const rows = getFilteredRows(authUserId, filters)
  const totalIncome = rows.reduce((sum, row) => sum + (row.type === 'income' ? row.amount : 0), 0)
  const totalExpense = rows.reduce((sum, row) => sum + (row.type === 'expense' ? row.amount : 0), 0)
  return {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: { page, limit, total: rows.length, totalPages: Math.ceil(rows.length / limit), totalIncome, totalExpense },
  }
}

function previousDateRange(filters: TransactionAnalyticsFilter): { dateFrom: string; dateTo: string } | null {
  if (!filters.dateFrom || !filters.dateTo) return null
  const start = new Date(`${filters.dateFrom}T00:00:00`)
  const end = new Date(`${filters.dateTo}T00:00:00`)
  const span = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
  if (span <= 0) return null
  const lastDayOfMonth = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate()
  if (start.getDate() === 1 && end.getDate() === lastDayOfMonth) {
    const previousStart = new Date(start.getFullYear(), start.getMonth() - 1, 1)
    const previousEnd = new Date(start.getFullYear(), start.getMonth(), 0)
    return { dateFrom: previousStart.toLocaleDateString('sv'), dateTo: previousEnd.toLocaleDateString('sv') }
  }
  const previousEnd = new Date(start)
  previousEnd.setDate(previousEnd.getDate() - 1)
  const previousStart = new Date(previousEnd)
  previousStart.setDate(previousStart.getDate() - span + 1)
  return { dateFrom: previousStart.toLocaleDateString('sv'), dateTo: previousEnd.toLocaleDateString('sv') }
}

export function getTransactionAnalytics(authUserId: string, filters: TransactionAnalyticsFilter): TransactionAnalytics {
  const rows = getFilteredRows(authUserId, filters)
  const totalIncome = rows.reduce((sum, row) => sum + (row.type === 'income' ? row.amount : 0), 0)
  const totalExpense = rows.reduce((sum, row) => sum + (row.type === 'expense' ? row.amount : 0), 0)
  const dailyMap = new Map<string, number>()
  const dailyTotals = new Map<string, { income: number; expense: number }>()
  const categoryMap = new Map<string, { categoryId: string | null; categoryName: string; categoryColor: string | null; categoryIcon: string | null; amount: number }>()
  for (const row of rows) {
    const day = dailyTotals.get(row.date) ?? { income: 0, expense: 0 }
    if (row.type === 'income') day.income += row.amount
    if (row.type === 'expense') day.expense += row.amount
    dailyTotals.set(row.date, day)
    if (row.type !== 'expense') continue
    dailyMap.set(row.date, (dailyMap.get(row.date) ?? 0) + row.amount)
    const key = row.categoryId ?? 'null'
    const current = categoryMap.get(key) ?? { categoryId: row.categoryId, categoryName: row.category?.name ?? 'Không phân loại', categoryColor: row.category?.color ?? null, categoryIcon: row.category?.icon ?? null, amount: 0 }
    current.amount += row.amount
    categoryMap.set(key, current)
  }
  const previous = previousDateRange(filters)
  let prevNetAmount: number | null = null
  if (previous) {
    const previousRows = getFilteredRows(authUserId, { ...filters, ...previous })
    prevNetAmount = previousRows.reduce((sum, row) => sum + (row.type === 'income' ? row.amount : row.type === 'expense' ? -row.amount : 0), 0)
  }
  return {
    totalIncome, totalExpense,
    incomeCount: rows.filter((row) => row.type === 'income').length,
    expenseCount: rows.filter((row) => row.type === 'expense').length,
    netAmount: totalIncome - totalExpense, prevNetAmount, total: rows.length,
    dailyExpenses: [...dailyMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, amount]) => ({ date, amount })),
    dailyTotals: [...dailyTotals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, totals]) => ({ date, ...totals, netAmount: totals.income - totals.expense })),
    categories: [...categoryMap.values()].sort((a, b) => b.amount - a.amount).map((category) => ({ ...category, percentage: totalExpense > 0 ? Math.round(category.amount / totalExpense * 1000) / 10 : 0 })),
  }
}

function csvCell(value: string | number | null | undefined): string {
  const raw = String(value ?? '')
  const safe = /^[\t\r\n ]*[=+\-@]/.test(raw) ? `'${raw}` : raw
  return `"${safe.replaceAll('"', '""')}"`
}

export function exportTransactions(authUserId: string, filters: TransactionAnalyticsFilter): string {
  const rows = getFilteredRows(authUserId, filters)
  const lines = [
    ['date', 'type', 'category', 'amount', 'wallet', 'note'].map(csvCell).join(','),
    ...rows.map((row) => [row.date, row.type, row.category?.name ?? 'Không phân loại', row.amount / 100, row.toAsset ? `${row.asset?.name ?? ''} → ${row.toAsset.name}` : row.wallet?.name ?? row.asset?.name ?? '', row.note].map(csvCell).join(',')),
  ]
  // BOM để Excel đọc đúng tiếng Việt.
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

export function updateTransaction(authUserId: string, id: string, data: UpdateTransactionInput) {
  const profileId = getProfileId(authUserId)
  const existing = db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.userId, profileId))).get()
  if (!existing) throw Object.assign(new Error('Transaction not found'), { status: 404 })
  if (existing.type === 'transfer') throw Object.assign(new Error('Không sửa được chuyển khoản. Hãy xóa và tạo lại.'), { status: 400 })
  if (data.categoryId !== undefined) assertCategory(profileId, data.categoryId, existing.type as CreateTransactionInput['type'])
  const nextAccount = data.walletId !== undefined ? resolveAccount(profileId, data.walletId) : { walletId: existing.walletId, assetId: existing.assetId }
  const nextTarget = data.toWalletId !== undefined ? assertTargetWallet(profileId, data.toWalletId) : existing.toWalletId
  if (existing.type !== 'transfer' && nextTarget) throw Object.assign(new Error('Target wallet is only valid for transfers'), { status: 400 })
  const nextAmount = data.amount ?? existing.amount
  const nextCategoryId = data.categoryId ?? existing.categoryId
  const nextDate = data.date ?? existing.date
  const nextNote = data.note !== undefined ? data.note : existing.note
  const template = existing.recurringTemplateId
    ? db.select().from(recurringTemplates)
      .where(and(eq(recurringTemplates.id, existing.recurringTemplateId), eq(recurringTemplates.userId, profileId))).get()
    : undefined
  const content = { amount: nextAmount, categoryId: nextCategoryId, walletId: nextAccount.walletId, assetId: nextAccount.assetId, note: nextNote }

  // Sửa một kỳ chỉ sửa giao dịch đó; lịch chỉ đổi khi người dùng nói rõ (bật, tắt, đổi chu kỳ, áp dụng cho kỳ sau).
  let nextRecurring = existing.isRecurring
  let nextTemplateId = existing.recurringTemplateId
  let templateUpdates: Partial<typeof recurringTemplates.$inferInsert> = {}
  let newTemplate: typeof recurringTemplates.$inferInsert | null = null
  if (data.isRecurring === false) {
    nextRecurring = false
    nextTemplateId = null
    if (template?.isActive) templateUpdates = { isActive: false }
  } else if (data.isRecurring && !template?.isActive) {
    const interval = data.recurrenceInterval ?? template?.interval
    if (!interval) throw Object.assign(new Error('Vui lòng chọn chu kỳ lặp lại'), { status: 400 })
    nextRecurring = true
    nextTemplateId = existing.recurringTemplateId ?? crypto.randomUUID()
    if (template) {
      const lastGeneratedDate = skipPastOccurrences(nextDate, template.lastGeneratedDate)
      templateUpdates = { ...content, interval, isActive: true, lastGeneratedDate }
      // Ngày kết thúc đã qua sẽ khiến job dừng lịch ngay.
      if (template.endDate && template.endDate <= lastGeneratedDate) templateUpdates.endDate = null
    } else {
      newTemplate = {
        id: nextTemplateId, userId: profileId, type: existing.type, ...content, interval,
        startDate: nextDate, endDate: null, lastGeneratedDate: skipPastOccurrences(nextDate), isActive: true,
      }
    }
  } else if (template?.isActive) {
    if (data.applyToFuture) templateUpdates = { ...content }
    if (data.recurrenceInterval && data.recurrenceInterval !== template.interval) {
      templateUpdates.interval = data.recurrenceInterval
      templateUpdates.lastGeneratedDate = skipPastOccurrences(template.lastGeneratedDate)
    }
  }

  db.transaction((tx) => {
    if (existing.assetId && existing.type !== 'transfer') updateAssetValueInTransaction(tx, profileId, existing.assetId, -assetDelta(existing.type, existing.amount))
    tx.update(transactions).set({ ...content, recurringTemplateId: nextTemplateId, toWalletId: nextTarget, date: nextDate, isRecurring: nextRecurring, updatedAt: sql`(datetime('now'))` }).where(eq(transactions.id, id)).run()
    if (nextAccount.assetId && existing.type !== 'transfer') updateAssetValueInTransaction(tx, profileId, nextAccount.assetId, assetDelta(existing.type, nextAmount))
    if (newTemplate) tx.insert(recurringTemplates).values(newTemplate).run()
    else if (template && Object.keys(templateUpdates).length > 0) {
      tx.update(recurringTemplates).set(templateUpdates).where(eq(recurringTemplates.id, template.id)).run()
    }
  })
  return getTransactionById(authUserId, id)
}

/** `scheduleRunning`: lịch của giao dịch này còn chạy sau khi xóa. */
export function deleteTransaction(authUserId: string, id: string, { stopSchedule = false } = {}): { scheduleRunning: boolean } {
  const profileId = getProfileId(authUserId)
  const existing = db.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.userId, profileId))).get()
  if (!existing) throw Object.assign(new Error('Transaction not found'), { status: 404 })
  const template = existing.recurringTemplateId
    ? db.select({ id: recurringTemplates.id, isActive: recurringTemplates.isActive }).from(recurringTemplates)
      .where(and(eq(recurringTemplates.id, existing.recurringTemplateId), eq(recurringTemplates.userId, profileId))).get()
    : undefined
  db.transaction((tx) => {
    if (existing.type === 'transfer') {
      // Hoàn lại cả hai phía: nguồn được cộng lại, đích bị trừ lại.
      if (existing.assetId) updateAssetValueInTransaction(tx, profileId, existing.assetId, existing.amount)
      if (existing.toAssetId) updateAssetValueInTransaction(tx, profileId, existing.toAssetId, -existing.amount)
    } else if (existing.assetId) {
      updateAssetValueInTransaction(tx, profileId, existing.assetId, -assetDelta(existing.type, existing.amount))
    }
    if (template && stopSchedule) {
      tx.update(recurringTemplates).set({ isActive: false }).where(eq(recurringTemplates.id, template.id)).run()
    }
    tx.delete(transactions).where(eq(transactions.id, id)).run()
  })
  return { scheduleRunning: !stopSchedule && !!template?.isActive }
}
