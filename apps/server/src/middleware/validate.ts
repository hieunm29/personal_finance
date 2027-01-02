import { zValidator as baseValidator } from '@hono/zod-validator'
import type { ValidationTargets } from 'hono'
import type { ZodSchema } from 'zod'

/** Như `@hono/zod-validator`, nhưng ném `ZodError` để `errorHandler` trả lời cùng một dạng lỗi. */
export const zValidator = <Target extends keyof ValidationTargets, Schema extends ZodSchema>(target: Target, schema: Schema) =>
  baseValidator(target, schema, (result) => { if (!result.success) throw result.error })
