import { z } from 'zod'

// ═══════════════════════════════════════════════════════════
// Auth schemas
// ═══════════════════════════════════════════════════════════
const passwordSchema = z
  .string()
  .min(8, 'Mật khẩu tối thiểu 8 ký tự')
  .regex(/[A-Z]/, 'Mật khẩu phải có ít nhất 1 chữ hoa')
  .regex(/[a-z]/, 'Mật khẩu phải có ít nhất 1 chữ thường')
  .regex(/[0-9]/, 'Mật khẩu phải có ít nhất 1 chữ số')

export const signUpSchema = z
  .object({
    email: z.string().email('Email không hợp lệ'),
    password: passwordSchema,
    confirmPassword: z.string().min(1, 'Vui lòng xác nhận mật khẩu'),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Mật khẩu xác nhận không khớp',
    path: ['confirmPassword'],
  })

export const signInSchema = z.object({
  email: z.string().email('Email không hợp lệ'),
  password: z.string().min(1, 'Vui lòng nhập mật khẩu'),
})

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Vui lòng nhập mật khẩu hiện tại'),
    newPassword: passwordSchema,
    confirmNewPassword: z.string().min(1, 'Vui lòng xác nhận mật khẩu mới'),
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: 'Mật khẩu xác nhận không khớp',
    path: ['confirmNewPassword'],
  })

// ═══════════════════════════════════════════════════════════
// Transaction schemas
// ═══════════════════════════════════════════════════════════
// Wallet ID: UUID cho wallet thường, hoặc 'asset-' + UUID cho bank asset
const walletIdSchema = z
  .string()
  .refine(
    (val) => z.string().uuid().safeParse(val).success || (val.startsWith('asset-') && z.string().uuid().safeParse(val.slice(6)).success),
    'Wallet ID không hợp lệ'
  )

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Định dạng ngày: YYYY-MM-DD')
  .refine((value) => {
    const date = new Date(`${value}T00:00:00`)
    return !Number.isNaN(date.getTime()) && date.toLocaleDateString('sv') === value
  }, 'Ngày không hợp lệ')

const transactionInputSchema = z.object({
  type: z.enum(['income', 'expense', 'transfer']),
  amount: z.number().int().positive('Số tiền phải lớn hơn 0'),
  categoryId: z.string().uuid('Category ID không hợp lệ'),
  walletId: walletIdSchema,
  toWalletId: walletIdSchema.optional(),
  date: dateSchema,
  note: z.string().max(500).optional(),
  isRecurring: z.boolean().default(false),
  recurrenceInterval: z.enum(['weekly', 'monthly', 'yearly']).optional(),
})

export const createTransactionSchema = transactionInputSchema.refine((value) => !value.isRecurring || !!value.recurrenceInterval, {
  message: 'Vui lòng chọn chu kỳ lặp lại',
  path: ['recurrenceInterval'],
})

export const updateTransactionSchema = transactionInputSchema.omit({ type: true }).extend({ applyToFuture: z.boolean() }).partial()

export const deleteTransactionQuerySchema = z.object({ stopSchedule: z.enum(['true', 'false']).optional() })

/** Chuyển tiền giữa 2 tài khoản (tiền mặt / ngân hàng) của chính người dùng. */
export const createTransferSchema = z.object({
  fromAccountId: walletIdSchema,
  toAccountId: walletIdSchema,
  amount: z.number().int().positive('Số tiền phải lớn hơn 0'),
  date: dateSchema,
  note: z.string().max(500).optional(),
}).refine((value) => value.fromAccountId !== value.toAccountId, {
  message: 'Tài khoản nguồn và đích phải khác nhau',
  path: ['toAccountId'],
})

export const transactionFilterSchema = z.object({
  type: z.enum(['income', 'expense', 'transfer']).optional(),
  categoryId: z.string().uuid().optional(),
  walletId: walletIdSchema.optional(),
  walletIds: z.string().optional().refine(
    (value) => !value || value.split(',').every((id) => walletIdSchema.safeParse(id.trim()).success),
    'Danh sách ví không hợp lệ',
  ),
  dateFrom: dateSchema.optional(),
  dateTo: dateSchema.optional(),
  search: z.string().optional(),
  amountFrom: z.coerce.number().int().optional(),
  amountTo: z.coerce.number().int().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
})

export const transactionAnalyticsFilterSchema = transactionFilterSchema.omit({ page: true, limit: true })

const recurringInputSchema = z.object({
  type: z.enum(['income', 'expense', 'transfer']),
  amount: z.number().int().positive('Số tiền phải lớn hơn 0'),
  categoryId: z.string().uuid('Category ID không hợp lệ'),
  walletId: walletIdSchema,
  note: z.string().max(500).optional(),
  interval: z.enum(['weekly', 'monthly', 'yearly']).optional(),
  recurrenceInterval: z.enum(['weekly', 'monthly', 'yearly']).optional(),
  startDate: dateSchema,
  endDate: dateSchema.optional(),
})

export const createRecurringSchema = recurringInputSchema.refine((value) => !!(value.interval ?? value.recurrenceInterval), {
  message: 'Vui lòng chọn chu kỳ lặp lại',
  path: ['interval'],
})

export const updateRecurringSchema = recurringInputSchema
  .pick({ amount: true, note: true, endDate: true, interval: true, recurrenceInterval: true })
  .extend({ isActive: z.boolean().optional() })
  .partial()

// ═══════════════════════════════════════════════════════════
// Category schemas
// ═══════════════════════════════════════════════════════════
export const createCategoryGroupSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.enum(['income', 'expense']),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  sortOrder: z.number().int().default(0),
})

export const createCategorySchema = z.object({
  groupId: z.string().uuid(),
  name: z.string().min(1).max(100),
  type: z.enum(['income', 'expense']),
  icon: z.string().max(50).optional(),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  sortOrder: z.number().int().default(0),
})

export const updateCategorySchema = createCategorySchema
  .pick({ name: true, icon: true, color: true })
  .partial()

export const updateCategoryGroupSchema = createCategoryGroupSchema
  .pick({ name: true, color: true })
  .partial()

export const deleteCategorySchema = z.object({
  replacementCategoryId: z.string().uuid().optional(),
})

export const categoryOrderSchema = z.object({
  items: z.array(z.object({ id: z.string().uuid(), sortOrder: z.number().int().min(0) })).min(1),
})

export const categoryGroupOrderSchema = categoryOrderSchema

// ═══════════════════════════════════════════════════════════
// Wallet schemas
// ═══════════════════════════════════════════════════════════
export const createWalletSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.enum(['cash', 'bank', 'e-wallet']),
  initialBalance: z.number().default(0),
  isDefault: z.boolean().default(false),
})

export const updateWalletSchema = createWalletSchema.partial()

// ═══════════════════════════════════════════════════════════
// Budget schemas
// ═══════════════════════════════════════════════════════════
export const categoryBudgetItemSchema = z.object({
  categoryId: z.string().uuid(),
  limitAmount: z.number().int().positive(),
})

export const createBudgetSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Định dạng tháng: YYYY-MM'),
  totalLimit: z.number().int().positive('Ngân sách phải lớn hơn 0'),
  categories: z.array(categoryBudgetItemSchema).optional(),
})

export const updateBudgetSchema = z.object({
  totalLimit: z.number().int().positive().optional(),
  categories: z.array(categoryBudgetItemSchema).optional(),
})

export const copyPreviousBudgetSchema = z.object({
  targetMonth: z.string().regex(/^\d{4}-\d{2}$/, 'Định dạng tháng: YYYY-MM'),
})

export const budgetFilterSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Định dạng tháng: YYYY-MM'),
})

export type UpdateBudgetInput = z.infer<typeof updateBudgetSchema>
export type CopyPreviousBudgetInput = z.infer<typeof copyPreviousBudgetSchema>
export type BudgetFilterInput = z.infer<typeof budgetFilterSchema>
export type CategoryBudgetItem = z.infer<typeof categoryBudgetItemSchema>

// ═══════════════════════════════════════════════════════════
// Asset schemas
// ═══════════════════════════════════════════════════════════
const assetBaseSchema = z.object({
  type: z.enum(['cash', 'bank', 'gold', 'stock', 'savings', 'real_estate', 'debt']),
  name: z.string().min(1).max(200),
  currentValue: z.number().min(0).optional(),
  metadata: z.string().optional(),
  note: z.string().max(500).optional(),
})

export const createAssetSchema = assetBaseSchema.superRefine((data, ctx) => {
  if (data.type === 'gold' && data.currentValue !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['currentValue'],
      message: 'Tài sản vàng được định giá tự động từ đơn vị và số lượng',
    })
  }

  if (data.type !== 'gold' && data.currentValue === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['currentValue'],
      message: 'Vui lòng nhập giá trị hiện tại',
    })
  }
})

export const updateAssetSchema = assetBaseSchema.partial().superRefine((data, ctx) => {
  if (data.type === 'gold' && data.currentValue !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['currentValue'],
      message: 'Tài sản vàng được định giá tự động từ đơn vị và số lượng',
    })
  }
})

// ═══════════════════════════════════════════════════════════
// Settings schemas
// ═══════════════════════════════════════════════════════════
export const updateProfileSchema = z.object({
  displayName: z.preprocess(
    (value) => {
      if (typeof value === 'string' && value.trim() === '') {
        return undefined
      }

      return value
    },
    z.string().trim().min(1).max(100).optional(),
  ),
  currency: z.string().length(3).optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  goldPricePerLuong: z.number().int().positive().optional(),
})

// ═══════════════════════════════════════════════════════════
// Inferred input types
// ═══════════════════════════════════════════════════════════
export type SignUpInput = z.infer<typeof signUpSchema>
export type SignInInput = z.infer<typeof signInSchema>
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>
export type CreateTransactionInput = z.infer<typeof createTransactionSchema>
export type UpdateTransactionInput = z.infer<typeof updateTransactionSchema>
export type CreateTransferInput = z.infer<typeof createTransferSchema>
export type TransactionFilter = z.infer<typeof transactionFilterSchema>
export type TransactionAnalyticsFilter = z.infer<typeof transactionAnalyticsFilterSchema>
export type CreateRecurringInput = z.infer<typeof createRecurringSchema>
export type UpdateRecurringInput = z.infer<typeof updateRecurringSchema>
export type CreateCategoryGroupInput = z.infer<typeof createCategoryGroupSchema>
export type UpdateCategoryGroupInput = z.infer<typeof updateCategoryGroupSchema>
export type CreateCategoryInput = z.infer<typeof createCategorySchema>
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>
export type DeleteCategoryInput = z.infer<typeof deleteCategorySchema>
export type CategoryOrderInput = z.infer<typeof categoryOrderSchema>
export type CategoryGroupOrderInput = z.infer<typeof categoryGroupOrderSchema>
export type CreateWalletInput = z.infer<typeof createWalletSchema>
export type UpdateWalletInput = z.infer<typeof updateWalletSchema>
export type CreateBudgetInput = z.infer<typeof createBudgetSchema>
export type CreateAssetInput = z.infer<typeof createAssetSchema>
export type UpdateAssetInput = z.infer<typeof updateAssetSchema>
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>
