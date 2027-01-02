import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/**
 * D2: ai được tạo tài khoản. E6: đăng ký hỏng giữa chừng. D3: đổi mật khẩu đăng xuất thiết bị khác.
 * Mỗi kịch bản chạy trong tiến trình con, vì NODE_ENV, ALLOW_SIGNUP và PUBLIC_BASE_URL được đọc lúc khởi động.
 */
const CHILD_FLAG = 'PF_AUTH_SECURITY_CHILD'
const ORIGIN = 'http://localhost:5174'
const PASSWORD = 'Password123!'
const CLOSED_CODE = 'SIGNUP_CLOSED'

async function setup() {
  const { runMigrations } = await import('./db/migrate')
  runMigrations(process.env.DATABASE_URL!.replace('file:', ''))
  const { app } = await import('./index')
  const { sqlite } = await import('./db')

  const count = (table: 'user' | 'account' | 'session' | 'user_profiles' | 'assets') =>
    (sqlite.query(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n

  /** Một trình duyệt: giữ và gửi lại mọi cookie mà máy chủ đặt. */
  const device = () => {
    const jar = new Map<string, string>()
    const send = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
      const response = await app.request(path, {
        method,
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; '),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      for (const cookie of response.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
        if (/Max-Age=0(;|$)/i.test(cookie)) jar.delete(name)
        else jar.set(name, value)
      }
      return { status: response.status, body: await response.json().catch(() => null), cookies: response.headers.getSetCookie() }
    }
    return {
      jar,
      send,
      signUp: (email: string, password = PASSWORD) => send('POST', '/api/auth/sign-up/email', { name: email.split('@')[0], email, password }),
      signIn: (email: string, password = PASSWORD) => send('POST', '/api/auth/sign-in/email', { email, password }),
      apiStatus: async () => (await send('GET', '/api/transactions')).status,
      session: async () => (await send('GET', '/api/auth/get-session')).body,
    }
  }
  type Result = Awaited<ReturnType<ReturnType<typeof device>['signUp']>>
  const expectClosed = (result: Result) => {
    expect(result.status).toBe(403)
    expect(result.body.code).toBe(CLOSED_CODE)
    // Câu này hiện nguyên văn trên trang Đăng ký
    expect(result.body.message).toMatch(/không nhận đăng ký/)
    expect(result.cookies).toEqual([])
  }
  return { count, device, expectClosed, sqlite }
}

const scenarios: Record<string, () => Promise<void>> = {
  'production-first': async () => {
    const { count, device, expectClosed } = await setup()
    // Lần đăng ký hỏng không được chiếm mất suất của chủ
    expect((await device().signUp('owner@example.com', 'short')).status).toBe(400)
    const owner = device()
    expect((await owner.signUp('owner@example.com')).status).toBe(200)
    expect(await owner.apiStatus()).toBe(200)
    const before = [count('user'), count('account'), count('session'), count('user_profiles'), count('assets')]
    expect(before.slice(0, 4)).toEqual([1, 1, 1, 1])

    expectClosed(await device().signUp('stranger@example.com'))
    // Email đã có tài khoản nhận cùng câu trả lời: không để lộ email nào đang dùng
    expectClosed(await device().signUp('owner@example.com'))
    expect([count('user'), count('account'), count('session'), count('user_profiles'), count('assets')]).toEqual(before)
    expect((await device().signIn('stranger@example.com')).status).toBe(401)

    const again = device()
    expect((await again.signIn('owner@example.com')).status).toBe(200)
    expect(await again.apiStatus()).toBe(200)
  },
  'production-race': async () => {
    const { count, device, expectClosed } = await setup()
    const results = await Promise.all([1, 2, 3, 4].map((n) => device().signUp(`racer${n}@example.com`)))
    expect(results.filter((r) => r.status === 200)).toHaveLength(1)
    results.filter((r) => r.status !== 200).forEach(expectClosed)
    expect([count('user'), count('account'), count('session'), count('user_profiles')]).toEqual([1, 1, 1, 1])
    const winner = results.find((r) => r.status === 200)!.body.user.email
    expect((await device().signIn(winner)).status).toBe(200)
  },
  'open': async () => {
    const { count, device } = await setup()
    for (const email of ['first@example.com', 'second@example.com']) expect((await device().signUp(email)).status).toBe(200)
    expect(count('user_profiles')).toBe(2)
    // E5: trang Đăng ký dịch câu báo theo mã này (apps/web/src/utils/signUpError.ts)
    const duplicate = await device().signUp('first@example.com')
    expect([duplicate.status, duplicate.body.code]).toEqual([422, 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'])
  },
  'seed-failure': async () => {
    const { count, device, sqlite } = await setup()
    const rows = () => [count('user'), count('account'), count('session'), count('user_profiles'), count('assets')]
    // Tên bảng là bước hỏng: danh mục đầu tiên, rồi tài khoản tiền mặt (bước cuối cùng).
    const steps = process.env.NODE_ENV === 'production' ? ['categories'] : ['categories', 'assets']
    for (const [index, table] of steps.entries()) {
      const email = `owner${index}@example.com`
      const before = rows()
      sqlite.run(`CREATE TRIGGER broken BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'boom'); END`)
      const failed = await device().signUp(email)
      expect(failed.status).toBe(500)
      // Câu này hiện nguyên văn trên trang Đăng ký
      expect(failed.body.code).toBe('SIGNUP_FAILED')
      expect(failed.body.message).toMatch(/đăng ký lại/)
      expect(failed.cookies).toEqual([])
      expect(rows()).toEqual(before)
      sqlite.run('DROP TRIGGER broken')

      const owner = device()
      expect((await owner.signUp(email)).status).toBe(200)
      expect(await owner.apiStatus()).toBe(200)
      expect(rows()).toEqual(before.map((n) => n + 1))
    }
  },
  'production-existing': async () => {
    const { device, expectClosed } = await setup()
    for (const email of ['first@example.com', 'second@example.com']) {
      const existing = device()
      expect((await existing.signIn(email)).status).toBe(200)
      expect(await existing.apiStatus()).toBe(200)
    }
    expectClosed(await device().signUp('third@example.com'))
  },
  'change-password': async () => {
    const { device } = await setup()
    const phone = device(), laptop = device(), other = device()
    expect((await phone.signUp('owner@example.com')).status).toBe(200)
    expect((await laptop.signIn('owner@example.com')).status).toBe(200)
    expect((await other.signUp('other@example.com')).status).toBe(200)
    expect((await laptop.session()).user.email).toBe('owner@example.com')
    const phoneBefore = new Map(phone.jar)
    const change = (currentPassword: string, extra = {}) =>
      phone.send('POST', '/api/auth/change-password', { currentPassword, newPassword: 'NewPassword456!', ...extra })

    // Sai mật khẩu hiện tại: không thiết bị nào bị đăng xuất
    const wrong = await change('Wrong-password1')
    expect(wrong.status).toBe(400)
    expect(wrong.body.code).toBe('INVALID_PASSWORD')
    expect([await phone.apiStatus(), await laptop.apiStatus()]).toEqual([200, 200])

    // Máy chủ tự ép: bản web cũ còn trong cache của trình duyệt vẫn gửi false
    const changed = await change(PASSWORD, { revokeOtherSessions: false })
    expect(changed.status).toBe(200)
    const cookie = changed.cookies.find((value) => value.startsWith('better-auth.session_token='))
    expect(Number(/Max-Age=(\d+)/i.exec(cookie ?? '')?.[1])).toBe(30 * 24 * 60 * 60)

    // Thiết bị đang đổi vẫn đăng nhập
    expect(await phone.apiStatus()).toBe(200)
    expect((await phone.session()).user.email).toBe('owner@example.com')
    // Thiết bị khác mất quyền ngay lần gọi kế tiếp, ở cả API của app lẫn /api/auth
    expect(await laptop.apiStatus()).toBe(401)
    expect((await laptop.send('POST', '/api/auth/update-user', { name: 'Kẻ khác' })).status).toBe(401)
    expect(await laptop.session()).toBeNull()
    // Cookie cũ của chính thiết bị đang đổi (có thể đã bị chép đi) cũng hết hiệu lực
    const copied = device()
    phoneBefore.forEach((value, name) => copied.jar.set(name, value))
    expect(await copied.apiStatus()).toBe(401)
    // Người dùng khác không bị ảnh hưởng
    expect(await other.apiStatus()).toBe(200)

    expect((await device().signIn('owner@example.com')).status).toBe(401)
    expect((await laptop.signIn('owner@example.com', 'NewPassword456!')).status).toBe(200)
    expect(await laptop.apiStatus()).toBe(200)
  },
}

const scenario = process.env[CHILD_FLAG]
if (scenario) {
  await scenarios[scenario]()
  process.exit(0)
} else {
  const withDirectory = (fn: (run: (name: string, env?: Record<string, string>) => void) => void) => {
    const directory = mkdtempSync(join(tmpdir(), 'personal-finance-auth-security-'))
    try {
      fn((name, env = {}) => {
        const result = Bun.spawnSync({
          cmd: ['bun', 'run', import.meta.path],
          env: {
            ...process.env,
            NODE_ENV: 'production',
            ALLOW_SIGNUP: '',
            PUBLIC_BASE_URL: '',
            ...env,
            [CHILD_FLAG]: name,
            DATABASE_URL: `file:${join(directory, 'app.db')}`,
            BETTER_AUTH_SECRET: 'test-secret-long-enough-1234567890',
            BETTER_AUTH_URL: 'http://localhost:3101',
            FRONTEND_URL: ORIGIN,
            DISABLE_JOBS: '1',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        })
        if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr) + new TextDecoder().decode(result.stdout))
      })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }

  test('D2 production: chỉ tài khoản đầu tiên được đăng ký', () => withDirectory((run) => run('production-first')), 30_000)
  test('D2 production: nhiều người đăng ký cùng lúc thì chỉ một người được', () => withDirectory((run) => run('production-race')), 30_000)
  test('D2 production: ALLOW_SIGNUP=true mở đăng ký, giá trị khác thì không', () => {
    withDirectory((run) => run('open', { ALLOW_SIGNUP: 'true' }))
    withDirectory((run) => run('production-first', { ALLOW_SIGNUP: 'false' }))
  }, 30_000)
  test('D2 dev mở như cũ; máy chủ đã có nhiều tài khoản thì mọi người vẫn dùng được', () => withDirectory((run) => {
    run('open', { NODE_ENV: 'development' })
    run('production-existing')
  }), 30_000)
  test('D2 dev có địa chỉ công khai (tunnel cho bot Zalo): khóa đăng ký như production', () => {
    const tunnel = { NODE_ENV: 'development', PUBLIC_BASE_URL: 'https://example.trycloudflare.com' }
    withDirectory((run) => run('production-first', tunnel))
    withDirectory((run) => run('open', { ...tunnel, ALLOW_SIGNUP: 'true' }))
    withDirectory((run) => run('open', { NODE_ENV: 'development', PUBLIC_BASE_URL: 'http://localhost:3000' }))
  }, 30_000)
  test('E6 đăng ký hỏng giữa chừng không để lại gì và đăng ký lại được ngay', () => {
    withDirectory((run) => run('seed-failure'))
    withDirectory((run) => run('seed-failure', { NODE_ENV: 'development' }))
  }, 30_000)
  test('D3 đổi mật khẩu đăng xuất ngay mọi thiết bị khác', () => withDirectory((run) => run('change-password', { NODE_ENV: 'development' })), 30_000)
}
