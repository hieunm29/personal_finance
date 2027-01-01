import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Các yêu cầu mà form Cài đặt và form tài sản gửi lên (A4, B2, B3). Máy chủ đã đúng từ trước;
 * test này giữ hành vi mà giao diện dựa vào. Mỗi test một process con + DB tạm.
 */
const CHILD = 'PF_GOLD_SETTINGS_CHILD'

function applyMigrations(sqlite: any) {
  const directory = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(join(directory, file), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) sqlite.run(statement)
  }
}

async function setup() {
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../middleware/errorHandler')
  const { sqlite } = await import('../db')
  applyMigrations(sqlite)
  // Người dùng mới: chưa có giá vàng.
  sqlite.run(`INSERT INTO user_profiles (id,auth_user_id,display_name,currency,theme) VALUES ('pa','auth-a','A','VND','system'),('pb','auth-b','B','VND','system')`)
  const app = new Hono<{ Variables: { userId: string } }>()
  app.onError(errorHandler)
  app.use('*', async (c, next) => { c.set('userId', c.req.header('x-test-user') ?? 'auth-a'); await next() })
  app.route('/assets', (await import('../routes/assets')).default)
  app.route('/settings', (await import('../routes/settings')).default)
  const call = async (method: string, path: string, body?: unknown, user = 'auth-a') => {
    const response = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-test-user': user }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: ((await response.json().catch(() => null)) as any)?.data }
  }
  const ok = async (method: string, path: string, body?: unknown, user = 'auth-a') => {
    const { status, data } = await call(method, path, body, user)
    assert(status < 300, `${method} ${path} -> ${status}`)
    return data
  }
  return {
    sqlite, call, ok,
    setPrice: (goldPricePerLuong: number, user = 'auth-a') => ok('PUT', '/settings/profile', { goldPricePerLuong }, user),
    price: async (user = 'auth-a') => (await ok('GET', '/settings/profile', undefined, user)).goldPricePerLuong,
    addGold: async (user = 'auth-a') =>
      (await ok('POST', '/assets', { type: 'gold', name: 'Nhẫn', metadata: JSON.stringify({ unit: 'chi', quantity: 5 }) }, user)).id as string,
    asset: async (id: string, user = 'auth-a') => ((await ok('GET', '/assets', undefined, user)) as any[]).find((row) => row.id === id),
    recorded: (id: string) => sqlite.query('SELECT value FROM asset_history WHERE asset_id = ? ORDER BY rowid').all(id).map((row: any) => row.value),
  }
}
type Ctx = Awaited<ReturnType<typeof setup>>

const scenarios: Record<string, (ctx: Ctx) => Promise<void>> = {
  'A4 a new user can add gold once the price is saved, and a new price revalues it': async (ctx) => {
    const gold = { type: 'gold', name: 'Nhẫn', metadata: JSON.stringify({ unit: 'chi', quantity: 5 }) }
    assert.equal((await ctx.call('POST', '/assets', gold)).status, 400)
    await ctx.setPrice(100_000)
    const id = await ctx.addGold()
    assert.equal((await ctx.asset(id)).currentValue, 50_000)
    await ctx.setPrice(120_000)
    assert.equal((await ctx.asset(id)).currentValue, 60_000)
    await ctx.setPrice(120_000) // lưu lại cùng giá thì không thêm mốc
    assert.deepEqual(ctx.recorded(id), [50_000, 60_000])
  },

  'A4 saving the other settings keeps the gold price and the gold value': async (ctx) => {
    await ctx.setPrice(100_000)
    const id = await ctx.addGold()
    const saved = await ctx.ok('PUT', '/settings/profile', { displayName: 'Tên mới', currency: 'VND', theme: 'dark' })
    assert.deepEqual([saved.displayName, saved.theme, saved.goldPricePerLuong], ['Tên mới', 'dark', 100_000])
    await ctx.setPrice(110_000)
    const profile = await ctx.ok('GET', '/settings/profile')
    assert.deepEqual([profile.displayName, profile.theme], ['Tên mới', 'dark'])
    assert.deepEqual(ctx.recorded(id), [50_000, 55_000])
  },

  'A4 the price belongs to one user': async (ctx) => {
    await ctx.setPrice(100_000)
    assert.equal(await ctx.price('auth-b'), null)
    await ctx.setPrice(200_000, 'auth-b')
    const ofB = await ctx.addGold('auth-b')
    await ctx.setPrice(150_000)
    assert.equal(await ctx.price('auth-b'), 200_000)
    assert.equal((await ctx.asset(ofB, 'auth-b')).currentValue, 100_000)
    assert.deepEqual(ctx.recorded(ofB), [100_000])
  },

  'A4 an invalid price is refused and the old one stays': async (ctx) => {
    await ctx.setPrice(100_000)
    for (const goldPricePerLuong of [0, -1, 1.5, '120000000', null]) {
      assert.equal((await ctx.call('PUT', '/settings/profile', { goldPricePerLuong })).status, 400, String(goldPricePerLuong))
    }
    assert.equal(await ctx.price(), 100_000)
  },

  'B2 B3 an edit without a value clears the note and leaves the value alone': async (ctx) => {
    const metadata = JSON.stringify({ depositAmount: 10_000, interestRate: 6, term: 12, depositDate: '2026-01-01' })
    const { id } = await ctx.ok('POST', '/assets', { type: 'savings', name: 'Sổ', currentValue: 10_000, metadata, note: 'cũ' })
    await ctx.ok('PUT', `/assets/${id}/value`, { newValue: 12_000 })
    await ctx.ok('PUT', `/assets/${id}`, { type: 'savings', name: 'Sổ mới', metadata, note: '' })
    const saved = await ctx.asset(id)
    assert.deepEqual([saved.name, saved.currentValue, saved.note || null], ['Sổ mới', 12_000, null])
    assert.deepEqual(ctx.recorded(id), [10_000, 12_000])
    assert.equal((await ctx.call('PUT', `/assets/${id}`, { note: '' }, 'auth-b')).status, 404)
  },
}

async function runIsolated(name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-gold-settings-'))
  const filePath = fileURLToPath(import.meta.url)
  const child = Bun.spawn(['bun', 'run', filePath], { cwd: dirname(dirname(dirname(filePath))), env: { ...process.env, DATABASE_URL: `file:${join(directory, 'test.db')}`, NODE_ENV: 'test', [CHILD]: name }, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  try { assert.equal(exitCode, 0, `${name}\n${stdout}\n${stderr}`); assert(stdout.includes('"ok":true')) } finally { rmSync(directory, { recursive: true, force: true }) }
}

const scenario = process.env[CHILD]
if (scenario) {
  const ctx = await setup()
  await scenarios[scenario](ctx)
  console.log(JSON.stringify({ ok: true }))
  ctx.sqlite.close()
} else {
  const { describe, test } = await import('bun:test')
  describe('gold price and partial asset edits', () => {
    for (const name of Object.keys(scenarios)) test(name, () => runIsolated(name), 20_000)
  })
}
