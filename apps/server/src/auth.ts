import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { eq, sql } from 'drizzle-orm'
import { db } from './db'
import { user as userTable } from './db/schema'
import { seedUserData } from './services/seedService'

// Production, hoặc dev đang mở ra internet qua tunnel (PUBLIC_BASE_URL là https), chỉ cho tài khoản
// đầu tiên đăng ký, trừ khi ALLOW_SIGNUP=true.
const isPublic = /^https:/i.test(process.env.PUBLIC_BASE_URL ?? '')
const signUpLimited = (process.env.NODE_ENV === 'production' || isPublic) && process.env.ALLOW_SIGNUP !== 'true'
const firstUserId = () => db.select({ id: userTable.id }).from(userTable).orderBy(sql`rowid`).limit(1).get()?.id
const signUpClosed = () =>
  new APIError('FORBIDDEN', {
    code: 'SIGNUP_CLOSED',
    message: 'Máy chủ này không nhận đăng ký tài khoản mới. Nếu đã có tài khoản, bạn hãy đăng nhập.',
  })

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'sqlite' }),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL || 'http://localhost:3000',
  basePath: '/api/auth',
  emailAndPassword: { enabled: true },
  session: {
    // Giữ đăng nhập lâu cho app cài trên màn hình chính: phiên sống 30 ngày và được gia hạn
    // thêm 30 ngày mỗi khi dùng (làm mới tối đa 1 lần/ngày). Đơn vị: giây.
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    // Không bật cookieCache: phiên đã thu hồi (đổi mật khẩu) vẫn được chấp nhận tới khi cache hết hạn.
  },
  trustedOrigins: [
    process.env.FRONTEND_URL || 'http://localhost:5173',
  ],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Chặn sớm, trước bước tra email, để không lộ email nào đã có tài khoản.
      if (ctx.path === '/sign-up/email' && signUpLimited && firstUserId()) throw signUpClosed()
      // Đổi mật khẩu luôn đăng xuất thiết bị khác, kể cả khi client gửi false.
      if (ctx.path === '/change-password') return { context: { body: { revokeOtherSessions: true } } }
    }),
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          // Đăng ký cùng lúc đều qua được hooks.before: chỉ giữ người ghi vào DB đầu tiên.
          if (signUpLimited && firstUserId() !== user.id) {
            db.delete(userTable).where(eq(userTable.id, user.id)).run()
            throw signUpClosed()
          }
          try {
            await seedUserData(user.id, user.name)
          } catch (error) {
            // Không giữ tài khoản thiếu dữ liệu ban đầu, để đăng ký lại cùng email được ngay.
            console.error('[auth] tạo dữ liệu ban đầu lỗi', error)
            db.delete(userTable).where(eq(userTable.id, user.id)).run()
            throw new APIError('INTERNAL_SERVER_ERROR', {
              code: 'SIGNUP_FAILED',
              message: 'Máy chủ gặp lỗi nên chưa tạo được tài khoản. Bạn đăng ký lại sau ít phút nhé.',
            })
          }
        },
      },
    },
  },
})
