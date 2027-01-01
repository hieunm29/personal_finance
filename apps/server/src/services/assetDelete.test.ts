import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Xóa tài sản đang được giao dịch hoặc mẫu định kỳ tham chiếu. Mỗi test một process con + DB tạm. */
const CHILD = 'PF_ASSET_DELETE_CHILD'

function applyMigrations(sqlite: any) {
  const directory = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(join(directory, file), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) sqlite.run(statement)
  }
}

async function setup() {
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../middleware/errorHandler')
  const route = (await import('../routes/assets')).default
  const { sqlite } = await import('../db')
  applyMigrations(sqlite)
  const run = (sql: string, ...args: any[]) => sqlite.run(sql, ...args)
  run(`INSERT INTO user_profiles (id,auth_user_id,currency,theme) VALUES ('pa','auth-a','VND','system'),('pb','auth-b','VND','system')`)
  run(`INSERT INTO category_groups (id,user_id,name,type,sort_order,is_default) VALUES ('g','pa','Chi','expense',1,0)`)
  run(`INSERT INTO categories (id,user_id,group_id,name,type,sort_order,is_default) VALUES ('c','pa','g','Ăn uống','expense',1,0)`)
  run(`INSERT INTO assets (id,user_id,type,name,current_value) VALUES ('bank','pa','bank','VPB',500000),('cash','pa','cash','Tiền mặt',100000)`)
  run(`INSERT INTO asset_history (id,asset_id,date,value) VALUES ('h1','bank','2026-10-01',500000)`)
  const app = new Hono<{ Variables: { userId: string } }>()
  app.onError(errorHandler)
  app.use('*', async (c, next) => { c.set('userId', c.req.header('x-test-user') ?? 'auth-a'); await next() })
  app.route('/api/assets', route)
  const count = (sql: string) => (sqlite.query(sql).get() as any).n as number
  return {
    sqlite,
    addTx: (id: string, assetId: string, toAssetId: string | null = null) => run(
      `INSERT INTO transactions (id,user_id,type,amount,category_id,asset_id,to_asset_id,date,is_recurring) VALUES (?,'pa',?,1000,'c',?,?,'2026-10-01',0)`, id, toAssetId ? 'transfer' : 'expense', assetId, toAssetId),
    addTemplate: (id: string, isActive: number) => run(
      `INSERT INTO recurring_templates (id,user_id,type,amount,category_id,asset_id,interval,start_date,is_active) VALUES (?,'pa','expense',1000,'c','bank','monthly','2026-10-01',?)`, id, isActive),
    txCount: () => count('SELECT COUNT(*) AS n FROM transactions'),
    templateCount: () => count('SELECT COUNT(*) AS n FROM recurring_templates'),
    historyCount: () => count(`SELECT COUNT(*) AS n FROM asset_history WHERE asset_id = 'bank'`),
    value: () => (sqlite.query(`SELECT current_value AS v FROM assets WHERE id = 'bank'`).get() as any)?.v,
    remove: async (user = 'auth-a') => {
      const response = await app.request('/api/assets/bank', { method: 'DELETE', headers: { 'x-test-user': user } })
      const body = await response.json().catch(() => null) as any
      return { status: response.status, message: (body?.error?.message ?? '') as string }
    },
  }
}

type Ctx = Awaited<ReturnType<typeof setup>>

const scenarios: Record<string, (ctx: Ctx) => Promise<void>> = {
  'is refused with the number of related transactions, both transfer directions included': async (ctx) => {
    ctx.addTx('t1', 'bank'); ctx.addTx('t2', 'bank', 'cash'); ctx.addTx('t3', 'cash', 'bank'); ctx.addTx('t4', 'cash')
    const refused = await ctx.remove()
    assert.equal(refused.status, 409)
    assert.match(refused.message, /VPB/)
    assert.match(refused.message, /\b3 giao dịch/)
    assert.doesNotMatch(refused.message, /định kỳ/, 'do not mention templates when there are none')
    assert.equal(ctx.value(), 500000)
    assert.equal(ctx.txCount(), 4)
    assert.equal(ctx.historyCount(), 1)
  },

  'is refused when a running recurring template uses it': async (ctx) => {
    ctx.addTemplate('r-on', 1); ctx.addTemplate('r-off', 0)
    const refused = await ctx.remove()
    assert.equal(refused.status, 409)
    assert.match(refused.message, /\b1 (giao dịch|lịch|mẫu)[^,.]*định kỳ/)
    assert.doesNotMatch(refused.message, /\b0 /, 'do not list empty counts')
    assert.equal(ctx.value(), 500000)
    assert.equal(ctx.templateCount(), 2)
  },

  // Xóa hết giao dịch chỉ tắt mẫu định kỳ chứ không xóa; web không có chỗ xóa mẫu đã dừng.
  'a stopped recurring template does not block deletion': async (ctx) => {
    ctx.addTemplate('r-off', 0)
    assert.equal((await ctx.remove()).status, 204)
    assert.equal(ctx.value(), undefined)
    assert.equal(ctx.templateCount(), 0)
  },

  'changes nothing when the delete fails halfway': async (ctx) => {
    ctx.addTemplate('r-off', 0)
    ctx.sqlite.run(`CREATE TRIGGER fail_delete BEFORE DELETE ON assets BEGIN SELECT RAISE(ABORT, 'boom'); END`)
    assert.equal((await ctx.remove()).status, 500)
    assert.equal(ctx.templateCount(), 1)
    assert.equal(ctx.value(), 500000)
  },

  'works for an unused asset and removes its value history': async (ctx) => {
    ctx.addTx('t4', 'cash')
    assert.equal((await ctx.remove()).status, 204)
    assert.equal(ctx.value(), undefined)
    assert.equal(ctx.historyCount(), 0)
    assert.equal(ctx.txCount(), 1)
  },

  'is a 404 for another user, without leaking usage': async (ctx) => {
    ctx.addTx('t1', 'bank')
    const refused = await ctx.remove('auth-b')
    assert.equal(refused.status, 404)
    assert.doesNotMatch(refused.message, /VPB|giao dịch/)
    assert.equal(ctx.value(), 500000)
  },
}

async function runIsolated(name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-asset-delete-'))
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
  describe('deleting an asset', () => {
    for (const name of Object.keys(scenarios)) test(name, () => runIsolated(name), 20_000)
  })
}
