import { eq, and, sql, max, inArray, ne } from 'drizzle-orm'
import { db } from '../db'
import { categories, categoryGroups, userProfiles, transactions, recurringTemplates, budgets, categoryBudgets } from '../db/schema'
import type {
  CreateCategoryInput,
  UpdateCategoryInput,
  CreateCategoryGroupInput,
  UpdateCategoryGroupInput,
} from '@pf/shared'

// Resolve authUserId → userProfile.id
function getProfileId(authUserId: string): string {
  const profile = db
    .select({ id: userProfiles.id })
    .from(userProfiles)
    .where(eq(userProfiles.authUserId, authUserId))
    .get()
  if (!profile) throw Object.assign(new Error('Profile not found'), { status: 404 })
  return profile.id
}

/** So bằng chữ thường và NFC trong JS: `lower()` của SQLite chỉ đổi được ASCII. */
function assertUniqueName(groupId: string, name: string, exceptId?: string) {
  const key = (value: string) => value.normalize('NFC').toLocaleLowerCase('vi')
  const wanted = key(name)
  const duplicate = db.select({ id: categories.id, name: categories.name }).from(categories)
    .where(eq(categories.groupId, groupId)).all()
    .some((row) => row.id !== exceptId && key(row.name) === wanted)
  if (duplicate) throw Object.assign(new Error('Tên danh mục đã tồn tại trong nhóm này'), { status: 409 })
}

// ─── Category Groups ────────────────────────────────────────

export function getCategoryGroups(authUserId: string, type?: 'income' | 'expense') {
  const profileId = getProfileId(authUserId)

  const conditions = [eq(categoryGroups.userId, profileId), ne(categoryGroups.type, 'transfer')]
  if (type) conditions.push(eq(categoryGroups.type, type))

  return db
    .select()
    .from(categoryGroups)
    .where(and(...conditions))
    .orderBy(categoryGroups.sortOrder)
    .all()
}

export function createCategoryGroup(authUserId: string, data: CreateCategoryGroupInput) {
  const profileId = getProfileId(authUserId)

  // Compute next sortOrder
  const result = db
    .select({ maxOrder: max(categoryGroups.sortOrder) })
    .from(categoryGroups)
    .where(eq(categoryGroups.userId, profileId))
    .get()
  const nextOrder = (result?.maxOrder ?? 0) + 1

  const id = crypto.randomUUID()
  db.insert(categoryGroups).values({
    id,
    userId: profileId,
    name: data.name,
    type: data.type,
    color: data.color ?? null,
    sortOrder: nextOrder,
    isDefault: false,
  }).run()

  return db
    .select()
    .from(categoryGroups)
    .where(eq(categoryGroups.id, id))
    .get()!
}

export function updateCategoryGroup(authUserId: string, id: string, data: UpdateCategoryGroupInput) {
  const profileId = getProfileId(authUserId)

  const group = db
    .select()
    .from(categoryGroups)
    .where(and(eq(categoryGroups.id, id), eq(categoryGroups.userId, profileId)))
    .get()
  if (!group) throw Object.assign(new Error('Category group not found'), { status: 404 })

  const updateData: Record<string, unknown> = {}
  if (data.name !== undefined) updateData.name = data.name
  if (data.color !== undefined) updateData.color = data.color

  if (Object.keys(updateData).length > 0) db.update(categoryGroups).set(updateData).where(eq(categoryGroups.id, id)).run()

  return db
    .select()
    .from(categoryGroups)
    .where(eq(categoryGroups.id, id))
    .get()!
}

export function deleteCategoryGroup(authUserId: string, id: string) {
  const profileId = getProfileId(authUserId)
  const group = db.select().from(categoryGroups)
    .where(and(eq(categoryGroups.id, id), eq(categoryGroups.userId, profileId))).get()
  if (!group) throw Object.assign(new Error('Category group not found'), { status: 404 })
  if (group.isDefault) throw Object.assign(new Error('Không thể xóa nhóm mặc định'), { status: 400 })

  const category = db.select({ id: categories.id }).from(categories)
    .where(and(eq(categories.groupId, id), eq(categories.userId, profileId))).get()
  if (category) {
    throw Object.assign(new Error('Không thể xóa nhóm đang có danh mục. Hãy chuyển hoặc xóa các danh mục trước.'), { status: 409 })
  }
  db.delete(categoryGroups).where(eq(categoryGroups.id, id)).run()
}

export function reorderCategoryGroups(authUserId: string, items: Array<{ id: string; sortOrder: number }>) {
  const profileId = getProfileId(authUserId)
  const ids = items.map((item) => item.id)
  if (new Set(ids).size !== ids.length) throw Object.assign(new Error('Danh sách thứ tự không hợp lệ'), { status: 400 })
  const owned = db.select({ id: categoryGroups.id }).from(categoryGroups)
    .where(and(eq(categoryGroups.userId, profileId), inArray(categoryGroups.id, ids))).all()
  if (owned.length !== ids.length) throw Object.assign(new Error('Category group not found'), { status: 404 })
  db.transaction((tx) => {
    for (const item of items) tx.update(categoryGroups).set({ sortOrder: item.sortOrder }).where(eq(categoryGroups.id, item.id)).run()
  })
}

// ─── Categories ─────────────────────────────────────────────

export function getCategories(
  authUserId: string,
  type?: 'income' | 'expense',
  showHidden?: boolean,
) {
  const profileId = getProfileId(authUserId)

  // Danh mục hệ thống "Chuyển khoản" không bao giờ hiện trong danh sách.
  const conditions = [eq(categories.userId, profileId), ne(categories.type, 'transfer')]
  if (type) conditions.push(eq(categories.type, type))
  if (!showHidden) conditions.push(eq(categories.isVisible, true))

  return db
    .select({
      id: categories.id,
      userId: categories.userId,
      groupId: categories.groupId,
      name: categories.name,
      type: categories.type,
      icon: categories.icon,
      color: categories.color,
      isVisible: categories.isVisible,
      isDefault: categories.isDefault,
      sortOrder: categories.sortOrder,
      createdAt: categories.createdAt,
      group: {
        id: categoryGroups.id,
        userId: categoryGroups.userId,
        name: categoryGroups.name,
        type: categoryGroups.type,
        color: categoryGroups.color,
        sortOrder: categoryGroups.sortOrder,
        isDefault: categoryGroups.isDefault,
        createdAt: categoryGroups.createdAt,
      },
    })
    .from(categories)
    .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(and(...conditions))
    .orderBy(categoryGroups.sortOrder, categories.sortOrder)
    .all()
}

function getCategoryWithGroup(id: string) {
  return db
    .select({
      id: categories.id,
      userId: categories.userId,
      groupId: categories.groupId,
      name: categories.name,
      type: categories.type,
      icon: categories.icon,
      color: categories.color,
      isVisible: categories.isVisible,
      isDefault: categories.isDefault,
      sortOrder: categories.sortOrder,
      createdAt: categories.createdAt,
      group: {
        id: categoryGroups.id,
        userId: categoryGroups.userId,
        name: categoryGroups.name,
        type: categoryGroups.type,
        color: categoryGroups.color,
        sortOrder: categoryGroups.sortOrder,
        isDefault: categoryGroups.isDefault,
        createdAt: categoryGroups.createdAt,
      },
    })
    .from(categories)
    .leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(eq(categories.id, id))
    .get()
}

export function createCategory(authUserId: string, data: CreateCategoryInput) {
  const profileId = getProfileId(authUserId)

  // Verify group ownership
  const group = db
    .select()
    .from(categoryGroups)
    .where(and(eq(categoryGroups.id, data.groupId), eq(categoryGroups.userId, profileId)))
    .get()
  if (!group) throw Object.assign(new Error('Category group not found'), { status: 404 })
  if (group.type !== data.type) throw Object.assign(new Error('Loại danh mục phải khớp với nhóm'), { status: 400 })

  const name = data.name.normalize('NFC')
  assertUniqueName(data.groupId, name)

  const id = crypto.randomUUID()
  db.insert(categories).values({
    id,
    userId: profileId,
    groupId: data.groupId,
    name,
    type: data.type,
    icon: data.icon ?? null,
    color: data.color ?? null,
    sortOrder: data.sortOrder ?? 0,
    isDefault: false,
  }).run()

  return getCategoryWithGroup(id)!
}

export function updateCategory(authUserId: string, id: string, data: UpdateCategoryInput) {
  const profileId = getProfileId(authUserId)

  const category = db
    .select()
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, profileId)))
    .get()
  if (!category) throw Object.assign(new Error('Category not found'), { status: 404 })

  const name = data.name?.normalize('NFC')
  // Chỉ kiểm tra khi tên thật sự đổi, để hai danh mục đã trùng từ trước vẫn đổi được màu và biểu tượng.
  if (name !== undefined && name !== category.name.normalize('NFC')) assertUniqueName(category.groupId, name, id)

  const updateData: Record<string, unknown> = {}
  if (name !== undefined) updateData.name = name
  if (data.icon !== undefined) updateData.icon = data.icon
  if (data.color !== undefined) updateData.color = data.color

  if (Object.keys(updateData).length > 0) db.update(categories).set(updateData).where(eq(categories.id, id)).run()

  return getCategoryWithGroup(id)!
}

export function toggleCategoryVisibility(authUserId: string, id: string) {
  const profileId = getProfileId(authUserId)

  const category = db
    .select()
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, profileId)))
    .get()
  if (!category) throw Object.assign(new Error('Category not found'), { status: 404 })

  db.update(categories)
    .set({ isVisible: !category.isVisible })
    .where(eq(categories.id, id))
    .run()

  return getCategoryWithGroup(id)!
}

export function reorderCategories(authUserId: string, items: Array<{ id: string; sortOrder: number }>) {
  const profileId = getProfileId(authUserId)
  const ids = items.map((item) => item.id)
  if (new Set(ids).size !== ids.length) throw Object.assign(new Error('Danh sách thứ tự không hợp lệ'), { status: 400 })
  const owned = db.select({ id: categories.id }).from(categories)
    .where(and(eq(categories.userId, profileId), inArray(categories.id, ids))).all()
  if (owned.length !== ids.length) throw Object.assign(new Error('Category not found'), { status: 404 })
  db.transaction((tx) => {
    for (const item of items) tx.update(categories).set({ sortOrder: item.sortOrder }).where(eq(categories.id, item.id)).run()
  })
}

export function getCategoryUsage(authUserId: string, id: string) {
  const profileId = getProfileId(authUserId)
  const category = db.select({ id: categories.id }).from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, profileId))).get()
  if (!category) throw Object.assign(new Error('Category not found'), { status: 404 })
  const result = db.select({
    transactionCount: sql<number>`count(*)`,
    totalAmount: sql<number>`coalesce(sum(${transactions.amount}), 0)`,
  }).from(transactions)
    .where(and(eq(transactions.userId, profileId), eq(transactions.categoryId, id))).get()
  const budgetMonths = db.select({ count: sql<number>`count(distinct ${budgets.month})` })
    .from(categoryBudgets)
    .innerJoin(budgets, eq(categoryBudgets.budgetId, budgets.id))
    .where(and(eq(budgets.userId, profileId), eq(categoryBudgets.categoryId, id))).get()
  return {
    transactionCount: result?.transactionCount ?? 0,
    totalAmount: result?.totalAmount ?? 0,
    recurringCount: getRunningTemplateCount(profileId, id),
    budgetMonthCount: budgetMonths?.count ?? 0,
  }
}

// Mẫu đã dừng không tính: web không có chỗ xem/xóa nó, nên không được để nó chặn việc xóa danh mục.
function getRunningTemplateCount(profileId: string, categoryId: string): number {
  const result = db
    .select({ count: sql<number>`count(*)` })
    .from(recurringTemplates)
    .where(and(
      eq(recurringTemplates.userId, profileId),
      eq(recurringTemplates.categoryId, categoryId),
      eq(recurringTemplates.isActive, true),
    ))
    .get()
  return result?.count ?? 0
}

export function getTransactionCountByCategory(authUserId: string, categoryId: string): number {
  const profileId = getProfileId(authUserId)

  const result = db
    .select({ count: sql<number>`count(*)` })
    .from(transactions)
    .where(and(eq(transactions.userId, profileId), eq(transactions.categoryId, categoryId)))
    .get()
  return result?.count ?? 0
}

export function deleteCategory(
  authUserId: string,
  id: string,
  replacementCategoryId?: string,
) {
  const profileId = getProfileId(authUserId)

  const category = db
    .select()
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, profileId)))
    .get()
  if (!category) throw Object.assign(new Error('Category not found'), { status: 404 })
  if (category.isDefault) throw Object.assign(new Error('Không thể xóa danh mục mặc định'), { status: 400 })
  if (replacementCategoryId === id) {
    throw Object.assign(new Error('Danh mục thay thế phải khác danh mục đang xóa'), { status: 400 })
  }

  const transactionCount = getTransactionCountByCategory(authUserId, id)
  const recurringCount = getRunningTemplateCount(profileId, id)
  if ((transactionCount > 0 || recurringCount > 0) && !replacementCategoryId) {
    const uses: string[] = []
    if (transactionCount > 0) uses.push(`${transactionCount} giao dịch`)
    if (recurringCount > 0) uses.push(`${recurringCount} giao dịch định kỳ đang chạy`)
    throw Object.assign(new Error(`Danh mục này đang được dùng trong ${uses.join(' và ')}. Vui lòng chọn danh mục thay thế`), { status: 400 })
  }

  if (replacementCategoryId) {
    // Verify ownership of replacement
    const replacement = db
      .select()
      .from(categories)
      .where(and(eq(categories.id, replacementCategoryId), eq(categories.userId, profileId)))
      .get()
    if (!replacement) throw Object.assign(new Error('Replacement category not found'), { status: 404 })
    if (replacement.type !== category.type) throw Object.assign(new Error('Danh mục thay thế phải cùng loại giao dịch'), { status: 400 })
  }

  db.transaction((tx) => {
    const templatesOfCategory = and(eq(recurringTemplates.userId, profileId), eq(recurringTemplates.categoryId, id))
    if (replacementCategoryId) {
      // Re-assign transactions and recurring templates (kể cả mẫu đã dừng)
      tx.update(transactions)
        .set({ categoryId: replacementCategoryId })
        .where(and(eq(transactions.userId, profileId), eq(transactions.categoryId, id)))
        .run()
      tx.update(recurringTemplates).set({ categoryId: replacementCategoryId }).where(templatesOfCategory).run()
    } else {
      // Tới đây chỉ còn mẫu đã dừng.
      tx.delete(recurringTemplates).where(and(templatesOfCategory, eq(recurringTemplates.isActive, false))).run()
    }

    // Hạn mức đi theo giao dịch: tổng đã phân bổ mỗi tháng không đổi.
    const limits = tx
      .select({ id: categoryBudgets.id, budgetId: categoryBudgets.budgetId, limitAmount: categoryBudgets.limitAmount })
      .from(categoryBudgets)
      .innerJoin(budgets, eq(categoryBudgets.budgetId, budgets.id))
      .where(and(eq(budgets.userId, profileId), eq(categoryBudgets.categoryId, id)))
      .all()
    for (const limit of limits) {
      if (!replacementCategoryId) {
        tx.delete(categoryBudgets).where(eq(categoryBudgets.id, limit.id)).run()
        continue
      }
      // Không dùng onConflictDoUpdate: index unique (budget_id, category_id) không có trong migration.
      const existing = tx
        .select({ id: categoryBudgets.id })
        .from(categoryBudgets)
        .where(and(eq(categoryBudgets.budgetId, limit.budgetId), eq(categoryBudgets.categoryId, replacementCategoryId)))
        .get()
      if (existing) {
        tx.update(categoryBudgets)
          .set({ limitAmount: sql`${categoryBudgets.limitAmount} + ${limit.limitAmount}` })
          .where(eq(categoryBudgets.id, existing.id))
          .run()
        tx.delete(categoryBudgets).where(eq(categoryBudgets.id, limit.id)).run()
      } else {
        tx.update(categoryBudgets).set({ categoryId: replacementCategoryId }).where(eq(categoryBudgets.id, limit.id)).run()
      }
    }

    tx.delete(categories).where(and(eq(categories.id, id), eq(categories.userId, profileId))).run()
  })
}
