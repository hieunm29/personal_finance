import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Xóa danh mục đang được giao dịch, mẫu định kỳ hoặc hạn mức ngân sách tham chiếu.
 * Mỗi test chạy trong process con riêng với DB tạm.
 */
const CHILD = 'PF_CATEGORY_DELETE_CHILD'

function applyMigrations(sqlite: any) {
  const directory = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(join(directory, file), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) sqlite.run(statement)
  }
}

const authA = 'auth-a'
const authB = 'auth-b'
const OLD = '40000000-0000-4000-8000-000000000001'
const NEW = '40000000-0000-4000-8000-000000000002'
const INCOME = '40000000-0000-4000-8000-000000000003'
const OTHER_USER = '40000000-0000-4000-8000-000000000004'
const DEFAULT = '40000000-0000-4000-8000-000000000005'

async function setup() {
  const { Hono } = await import('hono')
  const { errorHandler } = await import('../middleware/errorHandler')
  const categoriesRoute = (await import('../routes/categories')).default
  const groupsRoute = (await import('../routes/category-groups')).default
  const { sqlite } = await import('../db')
  applyMigrations(sqlite)
  const run = (sql: string, ...args: any[]) => sqlite.run(sql, ...args)
  run(`INSERT INTO user_profiles (id,auth_user_id,currency,theme) VALUES ('pa',?,'VND','system'),('pb',?,'VND','system')`, authA, authB)
  run(`INSERT INTO category_groups (id,user_id,name,type,sort_order,is_default) VALUES ('ge','pa','Chi','expense',1,0),('gi','pa','Thu','income',2,0),('gb','pb','Chi B','expense',1,0)`)
  run(`INSERT INTO categories (id,user_id,group_id,name,type,sort_order,is_default) VALUES (?,'pa','ge','Cà phê','expense',1,0),(?,'pa','ge','Ăn uống','expense',2,0),(?,'pa','gi','Lương','income',1,0),(?,'pb','gb','Của B','expense',1,0),(?,'pa','ge','Mặc định','expense',3,1)`, OLD, NEW, INCOME, OTHER_USER, DEFAULT)
  const app = new Hono<{ Variables: { userId: string } }>()
  app.onError(errorHandler)
  app.use('*', async (c, next) => { c.set('userId', c.req.header('x-test-user') ?? authA); await next() })
  app.route('/api/categories', categoriesRoute)
  app.route('/api/category-groups', groupsRoute)

  return {
    sqlite,
    addTx: (id: string, categoryId = OLD) => run(`INSERT INTO transactions (id,user_id,type,amount,category_id,date,is_recurring) VALUES (?,'pa','expense',100000,?,'2026-10-01',0)`, id, categoryId),
    addTemplate: (id: string, isActive = 1) => run(`INSERT INTO recurring_templates (id,user_id,type,amount,category_id,interval,start_date,is_active) VALUES (?,'pa','expense',100000,?,'monthly','2026-10-01',?)`, id, OLD, isActive),
    addBudget: (month: string, limits: Record<string, number>) => {
      run(`INSERT INTO budgets (id,user_id,month,total_limit) VALUES (?,'pa',?,900000)`, `b-${month}`, month)
      for (const [categoryId, limit] of Object.entries(limits)) run(`INSERT INTO category_budgets (id,budget_id,category_id,limit_amount) VALUES (?,?,?,?)`, crypto.randomUUID(), `b-${month}`, categoryId, limit)
    },
    limits: (month: string) => Object.fromEntries((sqlite.query('SELECT category_id AS c, limit_amount AS v FROM category_budgets WHERE budget_id = ?').all(`b-${month}`) as any[]).map((row) => [row.c, row.v])),
    categoryOf: (table: 'transactions' | 'recurring_templates', id: string) => (sqlite.query(`SELECT category_id AS c FROM ${table} WHERE id = ?`).get(id) as any)?.c,
    exists: (id: string) => Boolean(sqlite.query('SELECT 1 FROM categories WHERE id = ?').get(id)),
    remove: async (id: string, replacement?: string, user = authA) => {
      const response = await app.request(`/api/categories/${id}${replacement ? `?replacementCategoryId=${replacement}` : ''}`, { method: 'DELETE', headers: { 'x-test-user': user } })
      const body = await response.json().catch(() => null) as any
      return { status: response.status, message: (body?.error?.message ?? '') as string }
    },
    request: (path: string, init: RequestInit = {}, user = authA) => app.request(path, { ...init, headers: { 'x-test-user': user } }),
  }
}

type Ctx = Awaited<ReturnType<typeof setup>>

const scenarios: Record<string, (ctx: Ctx) => Promise<void>> = {
  'moves transactions and recurring templates to the replacement': async (ctx) => {
    ctx.addTx('t1'); ctx.addTemplate('r-on', 1); ctx.addTemplate('r-off', 0)
    assert.equal((await ctx.remove(OLD, NEW)).status, 204)
    assert.equal(ctx.exists(OLD), false)
    assert.equal(ctx.categoryOf('transactions', 't1'), NEW)
    assert.equal(ctx.categoryOf('recurring_templates', 'r-on'), NEW)
    assert.equal(ctx.categoryOf('recurring_templates', 'r-off'), NEW)
  },

  'asks for a replacement when only a running recurring template uses the category': async (ctx) => {
    ctx.addTemplate('r-on', 1)
    const refused = await ctx.remove(OLD)
    assert.equal(refused.status, 400)
    assert.match(refused.message, /định kỳ/)
    assert.match(refused.message, /danh mục thay thế/)
    assert.equal(ctx.exists(OLD), true)
    assert.equal(ctx.categoryOf('recurring_templates', 'r-on'), OLD)
    assert.equal((await ctx.remove(OLD, NEW)).status, 204)
  },

  'asks for a replacement when transactions use the category': async (ctx) => {
    ctx.addTx('t1')
    const refused = await ctx.remove(OLD)
    assert.equal(refused.status, 400)
    assert.match(refused.message, /giao dịch/)
    assert.equal(ctx.categoryOf('transactions', 't1'), OLD)
  },

  // Web không có chỗ xem/xóa mẫu đã dừng, nên nó không được chặn việc xóa.
  'a stopped recurring template does not block deletion': async (ctx) => {
    ctx.addTemplate('r-off', 0)
    assert.equal((await ctx.remove(OLD)).status, 204)
    assert.equal(ctx.exists(OLD), false)
    assert.equal(ctx.categoryOf('recurring_templates', 'r-off'), undefined)
  },

  'deletes budget limits of an unused category without touching the month total': async (ctx) => {
    ctx.addBudget('2026-10', { [OLD]: 300000, [NEW]: 200000 })
    ctx.addBudget('2027-02', { [OLD]: 50000 })
    assert.equal((await ctx.remove(OLD)).status, 204)
    assert.deepEqual(ctx.limits('2026-10'), { [NEW]: 200000 })
    assert.deepEqual(ctx.limits('2027-02'), {})
    const totals = ctx.sqlite.query('SELECT total_limit AS v FROM budgets').all() as any[]
    assert.deepEqual(totals.map((row) => row.v), [900000, 900000])
  },

  'budget limits follow the transactions: added to an existing limit, moved otherwise': async (ctx) => {
    ctx.addTx('t1')
    ctx.addBudget('2026-09', { [NEW]: 70000 })
    ctx.addBudget('2026-10', { [OLD]: 300000, [NEW]: 200000 })
    ctx.addBudget('2026-11', { [OLD]: 50000 })
    assert.equal((await ctx.remove(OLD, NEW)).status, 204)
    assert.deepEqual(ctx.limits('2026-09'), { [NEW]: 70000 })
    assert.deepEqual(ctx.limits('2026-10'), { [NEW]: 500000 })
    assert.deepEqual(ctx.limits('2026-11'), { [NEW]: 50000 })
  },

  'changes nothing when the delete fails halfway': async (ctx) => {
    ctx.addTx('t1'); ctx.addTemplate('r-on', 1)
    ctx.addBudget('2026-10', { [OLD]: 300000, [NEW]: 200000 })
    ctx.sqlite.run(`CREATE TRIGGER fail_delete BEFORE DELETE ON categories BEGIN SELECT RAISE(ABORT, 'boom'); END`)
    assert.equal((await ctx.remove(OLD, NEW)).status, 500)
    assert.equal(ctx.exists(OLD), true)
    assert.equal(ctx.categoryOf('transactions', 't1'), OLD)
    assert.equal(ctx.categoryOf('recurring_templates', 'r-on'), OLD)
    assert.deepEqual(ctx.limits('2026-10'), { [OLD]: 300000, [NEW]: 200000 })
  },

  'rejects invalid replacements and other owners without changing data': async (ctx) => {
    ctx.addTx('t1'); ctx.addTemplate('r-on', 1)
    assert.equal((await ctx.remove(OLD, OLD)).status, 400, 'a category cannot replace itself')
    assert.equal((await ctx.remove(OLD, INCOME)).status, 400)
    assert.equal((await ctx.remove(OLD, OTHER_USER)).status, 404)
    assert.equal((await ctx.remove(OLD, NEW, authB)).status, 404)
    assert.equal((await ctx.remove(DEFAULT)).status, 400)
    assert.equal(ctx.exists(OLD), true)
    assert.equal(ctx.categoryOf('transactions', 't1'), OLD)
    assert.equal(ctx.categoryOf('recurring_templates', 'r-on'), OLD)
  },

  'usage reports everything the delete dialog needs': async (ctx) => {
    ctx.addTx('t1'); ctx.addTx('t2'); ctx.addTemplate('r-on', 1); ctx.addTemplate('r-off', 0)
    ctx.addBudget('2026-10', { [OLD]: 300000 }); ctx.addBudget('2026-11', { [OLD]: 50000, [NEW]: 1 })
    const usage = await (await ctx.request(`/api/categories/${OLD}/usage`)).json() as any
    assert.deepEqual(usage.data, { transactionCount: 2, totalAmount: 200000, recurringCount: 1, budgetMonthCount: 2 })
    assert.equal((await ctx.request(`/api/categories/${OLD}/usage`, {}, authB)).status, 404)
  },

  'deleting a group that still has categories stays a clear 409': async (ctx) => {
    ctx.addTemplate('r-on', 1)
    const response = await ctx.request('/api/category-groups/ge', { method: 'DELETE' })
    assert.equal(response.status, 409)
    assert.equal(ctx.exists(OLD), true)
  },
}

async function runIsolated(name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-category-delete-'))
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
  describe('deleting a category', () => {
    for (const name of Object.keys(scenarios)) test(name, () => runIsolated(name), 20_000)
  })
}
