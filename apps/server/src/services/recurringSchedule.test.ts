import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Sửa, xóa, bật và tắt lịch định kỳ. Mỗi test một process con + DB tạm, đồng hồ giả (giờ VN).
 * Tên test bắt đầu bằng mã lỗi: chạy riêng bằng `-t A11`. BF = ghi bù khi bật lịch.
 */
const CHILD = 'PF_RECURRING_SCHEDULE_CHILD'
const RENT = '30000000-0000-4000-8000-000000000001'
const FOOD = '30000000-0000-4000-8000-000000000002'
const BANK = '40000000-0000-4000-8000-000000000001'
const CASH = '40000000-0000-4000-8000-000000000002'
const AMOUNT = 100_000

function applyMigrations(sqlite: any) {
  const directory = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(join(directory, file), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) sqlite.run(statement)
  }
}

const RealDate = Date
let fakeNow = 0
/** "Hôm nay" là trưa ngày này theo giờ VN. */
function today(date: string) { fakeNow = RealDate.parse(`${date}T12:00:00+07:00`) }

async function setup() {
  globalThis.Date = class extends RealDate {
    constructor(...args: any[]) { if (args.length === 0) super(fakeNow); else super(...(args as [any])) }
    static now() { return fakeNow }
  } as DateConstructor
  today('2026-11-15')

  const { Hono } = await import('hono')
  const { errorHandler } = await import('../middleware/errorHandler')
  const { sqlite } = await import('../db')
  applyMigrations(sqlite)
  const run = (sql: string, ...args: any[]) => sqlite.run(sql, args)
  run(`INSERT INTO user_profiles (id,auth_user_id,currency,theme) VALUES ('pa','auth-a','VND','system'),('pb','auth-b','VND','system')`)
  run(`INSERT INTO category_groups (id,user_id,name,type,sort_order,is_default) VALUES ('g','pa','Chi','expense',1,0)`)
  run(`INSERT INTO categories (id,user_id,group_id,name,type,sort_order,is_default) VALUES (?,'pa','g','Nhà ở','expense',1,0),(?,'pa','g','Ăn uống','expense',2,0)`, RENT, FOOD)
  run(`INSERT INTO assets (id,user_id,type,name,current_value) VALUES (?,'pa','bank','VPB',10000000),(?,'pa','cash','Tiền mặt',10000000)`, BANK, CASH)

  const app = new Hono<{ Variables: { userId: string } }>()
  app.onError(errorHandler)
  app.use('*', async (c, next) => { c.set('userId', c.req.header('x-test-user') ?? 'auth-a'); await next() })
  app.route('/transactions', (await import('../routes/transactions')).default)
  app.route('/recurring', (await import('../routes/recurring')).default)
  app.route('/categories', (await import('../routes/categories')).default)
  const { getSafeToSpend } = await import('./budgetService')
  const { buildTransactionTools } = await import('../ai/tools/transactionTools')

  const call = async (method: string, path: string, body?: unknown, user = 'auth-a') => {
    const response = await app.request(path, {
      method, headers: { 'content-type': 'application/json', 'x-test-user': user }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, data: ((await response.json().catch(() => null)) as any)?.data }
  }
  const ok = async (method: string, path: string, body?: unknown) => {
    const { status, data } = await call(method, path, body)
    assert(status < 300, `${method} ${path} -> ${status}`)
    return data
  }
  const rows = (templateId: string) => sqlite.query('SELECT id, date, amount, note, category_id AS category, asset_id AS asset FROM transactions WHERE recurring_template_id = ? ORDER BY date').all(templateId) as any[]
  return {
    sqlite, call, ok, rows,
    create: (date: string, extra: object = {}) => ok('POST', '/transactions', {
      type: 'expense', amount: AMOUNT, categoryId: RENT, walletId: `asset-${BANK}`, date, note: 'Tiền nhà', isRecurring: true, recurrenceInterval: 'monthly', ...extra,
    }),
    edit: (id: string, body: object) => ok('PUT', `/transactions/${id}`, body),
    get: (id: string) => ok('GET', `/transactions/${id}`),
    schedule: (id: string) => ok('GET', `/recurring/${id}`),
    /** Số giao dịch job ghi nếu chạy lúc này. */
    generate: async () => (await ok('POST', '/recurring/generate')).created as number,
    dates: (templateId: string) => rows(templateId).map((row) => row.date),
    balance: (id = BANK) => (sqlite.query('SELECT current_value AS v FROM assets WHERE id = ?').get(id) as any).v as number,
    running: () => (sqlite.query('SELECT COUNT(*) AS n FROM recurring_templates WHERE is_active = 1').get() as any).n as number,
    budget: (month: string) => run('INSERT INTO budgets (id,user_id,month,total_limit) VALUES (?,?,?,?)', `b-${month}`, 'pa', month, 3_000_000),
    safe: () => getSafeToSpend('auth-a', new Date().toLocaleDateString('sv'))!,
    bot: async (name: string, input: object = {}) => {
      const tool = buildTransactionTools({ authUserId: 'auth-a' } as any).find((item) => item.name === name)!
      return JSON.parse(await (tool.run as any)(input))
    },
  }
}

type Ctx = Awaited<ReturnType<typeof setup>>

/** Lịch hàng tháng từ 15/11, đã ghi 15/11, 15/12 và 15/01; hôm nay 20/01. */
async function threeOccurrences(ctx: Ctx) {
  const first = await ctx.create('2026-11-15')
  today('2027-01-20')
  assert.equal(await ctx.generate(), 2)
  const scheduleId = first.recurringTemplateId as string
  const [november, december, january] = ctx.rows(scheduleId)
  return { scheduleId, november, december, january }
}

const scenarios: Record<string, (ctx: Ctx) => Promise<void>> = {
  'A10 editing one occurrence changes only that occurrence': async (ctx) => {
    const { scheduleId, december } = await threeOccurrences(ctx)
    const before = await ctx.schedule(scheduleId)
    await ctx.edit(december.id, { amount: 130_000, note: 'Tháng này thêm tiền nước', categoryId: FOOD })
    assert.deepEqual(await ctx.schedule(scheduleId), before)
    assert.deepEqual(ctx.rows(scheduleId).map((row) => row.amount), [AMOUNT, 130_000, AMOUNT])
    assert.equal(ctx.balance(), 10_000_000 - 2 * AMOUNT - 130_000)
    today('2027-02-15')
    assert.equal(await ctx.generate(), 1)
    const february = ctx.rows(scheduleId).at(-1)
    assert.deepEqual([february.date, february.amount, february.note, february.category], ['2027-02-15', AMOUNT, 'Tiền nhà', RENT])
  },

  'A10 editing an occurrence of a stopped schedule does not start it again': async (ctx) => {
    const { scheduleId, december } = await threeOccurrences(ctx)
    await ctx.ok('PUT', `/recurring/${scheduleId}`, { isActive: false })
    const edited = await ctx.edit(december.id, { note: 'Ghi chú mới' })
    assert.deepEqual([edited.note, edited.isRecurring, edited.recurrenceActive], ['Ghi chú mới', true, false])
    // "Áp dụng cho các kỳ sau" hay chu kỳ cũng không được bật lịch đã dừng.
    await ctx.edit(december.id, { amount: 1_000, applyToFuture: true, recurrenceInterval: 'weekly' })
    assert.equal((await ctx.schedule(scheduleId)).isActive, false)
    today('2027-04-20')
    assert.equal(await ctx.generate(), 0)
  },

  'A10 applyToFuture changes the schedule and this occurrence, not the other recorded ones': async (ctx) => {
    const { scheduleId, december } = await threeOccurrences(ctx)
    await ctx.edit(december.id, { amount: 120_000, note: 'Tăng giá', categoryId: FOOD, walletId: `asset-${CASH}`, date: '2026-12-18', applyToFuture: true })
    assert.deepEqual(ctx.rows(scheduleId).map((row) => row.amount), [AMOUNT, 120_000, AMOUNT])
    assert.equal(await ctx.generate(), 0, 'nothing is written for dates that already passed')
    today('2027-02-15')
    assert.equal(await ctx.generate(), 1)
    const february = ctx.rows(scheduleId).at(-1)
    assert.deepEqual([february.date, february.amount, february.note, february.category, february.asset], ['2027-02-15', 120_000, 'Tăng giá', FOOD, CASH])
    assert.equal(ctx.balance(BANK), 10_000_000 - 2 * AMOUNT)
    assert.equal(ctx.balance(CASH), 10_000_000 - 2 * 120_000)
  },

  'A10 changing the interval affects the schedule from after today, content stays per occurrence': async (ctx) => {
    const { scheduleId, december } = await threeOccurrences(ctx)
    await ctx.edit(december.id, { amount: 1_000, recurrenceInterval: 'weekly' })
    const schedule = await ctx.schedule(scheduleId)
    assert.deepEqual([schedule.interval, schedule.amount, schedule.isActive], ['weekly', AMOUNT, true])
    assert.equal(await ctx.generate(), 0, '17/01 is a weekly date before today and must not be written')
    today('2027-01-24') // Chủ nhật, cùng thứ với 15/11/2026
    assert.equal(await ctx.generate(), 1)
    assert.equal(ctx.dates(scheduleId).at(-1), '2027-01-24')
  },

  'A10 an unchanged interval does not skip an occurrence that is due': async (ctx) => {
    const first = await ctx.create('2026-11-15')
    today('2026-12-20') // job chưa kịp chạy
    await ctx.edit(first.id, { note: 'x', isRecurring: true, recurrenceInterval: 'monthly' })
    assert.equal(await ctx.generate(), 1)
    assert.deepEqual(ctx.dates(first.recurringTemplateId), ['2026-11-15', '2026-12-15'])
  },

  'A10 switching off stops the schedule; switching on an older occurrence resumes it without catching up': async (ctx) => {
    const { scheduleId, november, december } = await threeOccurrences(ctx)
    const off = await ctx.edit(november.id, { isRecurring: false })
    assert.equal(off.isRecurring, false)
    assert.equal((await ctx.schedule(scheduleId)).isActive, false)
    today('2027-04-20')
    assert.equal(await ctx.generate(), 0)
    const on = await ctx.edit(december.id, { amount: 150_000, isRecurring: true, recurrenceInterval: 'monthly' })
    assert.deepEqual([on.recurrenceActive, on.recurringTemplateId], [true, scheduleId])
    assert.equal(ctx.running(), 1, 'resuming must not create a second schedule')
    assert.equal(await ctx.generate(), 0)
    today('2027-05-15')
    assert.equal(await ctx.generate(), 1)
    const may = ctx.rows(scheduleId).at(-1)
    assert.deepEqual([may.date, may.amount], ['2027-05-15', 150_000])
  },

  'A10 switching on after the end date has passed keeps the schedule going': async (ctx) => {
    const { scheduleId, january } = await threeOccurrences(ctx)
    await ctx.ok('PUT', `/recurring/${scheduleId}`, { endDate: '2027-01-31' })
    today('2027-02-15')
    assert.equal(await ctx.generate(), 0)
    assert.equal((await ctx.schedule(scheduleId)).isActive, false, 'the job stops an ended schedule')
    await ctx.edit(january.id, { isRecurring: true })
    today('2027-03-15')
    assert.equal(await ctx.generate(), 1)
    assert.equal((await ctx.schedule(scheduleId)).isActive, true)
  },

  'A10 a transaction whose schedule was deleted with its category can still be edited': async (ctx) => {
    const { scheduleId, november, december, january } = await threeOccurrences(ctx)
    await ctx.ok('PUT', `/recurring/${scheduleId}`, { isActive: false })
    for (const row of [november, december, january]) await ctx.edit(row.id, { categoryId: FOOD })
    await ctx.ok('DELETE', `/categories/${RENT}`) // xóa luôn mẫu đã dừng
    assert.equal((await ctx.call('GET', `/recurring/${scheduleId}`)).status, 404)

    const edited = await ctx.edit(december.id, { note: 'Vẫn sửa được', amount: 90_000 })
    assert.deepEqual([edited.note, edited.amount, edited.recurrenceActive], ['Vẫn sửa được', 90_000, null])
    assert.equal(ctx.running(), 0)
    assert.equal((await ctx.edit(november.id, { isRecurring: false })).isRecurring, false)
    assert.equal((await ctx.call('PUT', `/transactions/${january.id}`, { isRecurring: true })).status, 400, 'there is no interval to reuse')
    const on = await ctx.edit(january.id, { isRecurring: true, recurrenceInterval: 'monthly' })
    assert.equal(on.recurrenceActive, true)
    assert.equal(await ctx.generate(), 0)
    today('2027-02-15')
    assert.equal(await ctx.generate(), 1)
    assert.equal((await ctx.call('DELETE', `/transactions/${january.id}?stopSchedule=true`)).status, 204)
    assert.equal(ctx.running(), 0)
  },

  'A11 deleting one occurrence keeps the schedule and never writes that occurrence again': async (ctx) => {
    const { scheduleId, january } = await threeOccurrences(ctx)
    assert.equal((await ctx.call('DELETE', `/transactions/${january.id}`)).status, 204)
    assert.equal(ctx.balance(), 10_000_000 - 2 * AMOUNT)
    assert.equal((await ctx.schedule(scheduleId)).isActive, true)
    assert.equal(await ctx.generate(), 0)
    assert.equal(await ctx.generate(), 0)
    today('2027-02-15')
    assert.equal(await ctx.generate(), 1)
    assert.deepEqual(ctx.dates(scheduleId), ['2026-11-15', '2026-12-15', '2027-02-15'])
  },

  'A11 deleting the transaction that started the schedule keeps it running too': async (ctx) => {
    const first = await ctx.create('2026-11-15')
    await ctx.ok('DELETE', `/transactions/${first.id}?stopSchedule=false`)
    assert.equal(await ctx.generate(), 0)
    today('2026-12-15')
    assert.equal(await ctx.generate(), 1)
  },

  'A11 stopSchedule=true deletes one occurrence, stops the schedule and keeps the others': async (ctx) => {
    const { scheduleId, december } = await threeOccurrences(ctx)
    assert.equal((await ctx.call('DELETE', `/transactions/${december.id}?stopSchedule=true`)).status, 204)
    assert.equal((await ctx.schedule(scheduleId)).isActive, false)
    assert.deepEqual(ctx.dates(scheduleId), ['2026-11-15', '2027-01-15'])
    assert.equal(ctx.balance(), 10_000_000 - 2 * AMOUNT)
    today('2027-06-20')
    assert.equal(await ctx.generate(), 0)
  },

  'A11 an invalid choice deletes nothing': async (ctx) => {
    const first = await ctx.create('2026-11-15')
    assert.equal((await ctx.call('DELETE', `/transactions/${first.id}?stopSchedule=maybe`)).status, 400)
    assert.equal((await ctx.get(first.id)).id, first.id)
    assert.equal(ctx.running(), 1)
  },

  'A11 the list and the detail say whether the schedule is running': async (ctx) => {
    const first = await ctx.create('2026-11-15')
    const plain = await ctx.create('2026-11-14', { isRecurring: false })
    const inList = async () => Object.fromEntries(((await ctx.ok('GET', '/transactions')) as any[]).map((row) => [row.id, row.recurrenceActive]))
    assert.deepEqual(await inList(), { [first.id]: true, [plain.id]: null })
    await ctx.ok('PUT', `/recurring/${first.recurringTemplateId}`, { isActive: false })
    assert.deepEqual(await inList(), { [first.id]: false, [plain.id]: null })
    assert.equal((await ctx.get(first.id)).recurrenceActive, false)
  },

  'A11 a deleted bill is not counted again as upcoming in safe to spend': async (ctx) => {
    ctx.budget('2027-01')
    const { january } = await threeOccurrences(ctx)
    const before = ctx.safe()
    assert.deepEqual([before.remaining, before.upcomingBills], [3_000_000 - AMOUNT, 0])
    await ctx.ok('DELETE', `/transactions/${january.id}`)
    const after = ctx.safe()
    assert.deepEqual([after.remaining, after.upcomingBills], [3_000_000, 0])
  },

  'A11 bot undo deletes only the transaction and says the schedule is still running': async (ctx) => {
    const plain = await ctx.bot('create_transaction', { type: 'expense', amountVnd: 1_000, categoryId: RENT })
    assert.equal((await ctx.bot('undo_last_action')).note, undefined)
    assert.equal((await ctx.call('GET', `/transactions/${plain.transactionId}`)).status, 404)

    const made = await ctx.bot('create_transaction', { type: 'expense', amountVnd: 1_000, categoryId: RENT })
    await ctx.edit(made.transactionId, { isRecurring: true, recurrenceInterval: 'monthly' }) // bật trên web
    const undone = await ctx.bot('undo_last_action')
    assert.equal(undone.ok, true)
    assert.match(undone.note, /định kỳ/)
    assert.equal((await ctx.call('GET', `/transactions/${made.transactionId}`)).status, 404)
    assert.equal(ctx.running(), 1)
    assert.equal(ctx.balance() + ctx.balance(CASH), 20_000_000)
  },

  'A11 another user can neither edit, delete nor stop': async (ctx) => {
    const first = await ctx.create('2026-11-15')
    const before = await ctx.schedule(first.recurringTemplateId)
    assert.equal((await ctx.call('DELETE', `/transactions/${first.id}?stopSchedule=true`, undefined, 'auth-b')).status, 404)
    assert.equal((await ctx.call('PUT', `/transactions/${first.id}`, { amount: 1, applyToFuture: true }, 'auth-b')).status, 404)
    assert.equal((await ctx.call('PUT', `/transactions/${first.id}`, { isRecurring: false }, 'auth-b')).status, 404)
    assert.deepEqual(await ctx.schedule(first.recurringTemplateId), before)
    assert.equal((await ctx.get(first.id)).amount, AMOUNT)
  },

  'C1 resuming a paused schedule continues from after today': async (ctx) => {
    const { scheduleId } = await threeOccurrences(ctx)
    await ctx.ok('PUT', `/recurring/${scheduleId}`, { isActive: false })
    today('2027-05-15') // đúng ngày của một kỳ: kỳ hôm nay cũng không tự ghi
    await ctx.ok('PUT', `/recurring/${scheduleId}`, { isActive: true })
    assert.equal(await ctx.generate(), 0)
    today('2027-06-15')
    assert.equal(await ctx.generate(), 1)
    assert.deepEqual(ctx.dates(scheduleId), ['2026-11-15', '2026-12-15', '2027-01-15', '2027-06-15'])
  },

  'C1 a schedule that never ran can be resumed without catching up': async (ctx) => {
    const made = await ctx.ok('POST', '/recurring', { type: 'expense', amount: AMOUNT, categoryId: RENT, walletId: `asset-${BANK}`, interval: 'monthly', startDate: '2026-12-01' })
    await ctx.ok('PUT', `/recurring/${made.id}`, { isActive: false })
    today('2027-03-10')
    await ctx.ok('PUT', `/recurring/${made.id}`, { isActive: true })
    assert.equal(await ctx.generate(), 0)
    today('2027-04-01')
    assert.equal(await ctx.generate(), 1)
  },

  'C1 saving a schedule that is already running keeps overdue occurrences': async (ctx) => {
    const first = await ctx.create('2026-11-15')
    today('2027-01-20')
    await ctx.ok('PUT', `/recurring/${first.recurringTemplateId}`, { isActive: true, interval: 'monthly', amount: 70_000 })
    assert.equal(await ctx.generate(), 2)
  },

  'C1 changing the interval of a schedule through the API does not write past dates': async (ctx) => {
    const { scheduleId } = await threeOccurrences(ctx)
    await ctx.ok('PUT', `/recurring/${scheduleId}`, { interval: 'weekly' })
    assert.equal(await ctx.generate(), 0)
  },

  'BF creating a repeating transaction with an old date writes only that one': async (ctx) => {
    ctx.budget('2026-11')
    const first = await ctx.create('2026-08-31')
    assert.equal(await ctx.generate(), 0)
    assert.equal(ctx.balance(), 10_000_000 - AMOUNT)
    assert.equal(ctx.safe().upcomingBills, AMOUNT, 'only 30/11 is still to come this month')
    today('2026-11-30') // ngày 31 rút về 30
    assert.equal(await ctx.generate(), 1)
    assert.equal(ctx.safe().upcomingBills, 0)
    today('2026-12-31')
    assert.equal(await ctx.generate(), 1)
    assert.deepEqual(ctx.dates(first.recurringTemplateId), ['2026-08-31', '2026-11-30', '2026-12-31'])
  },

  'BF skipped occurrences are not upcoming bills either': async (ctx) => {
    ctx.budget('2026-11')
    await ctx.create('2026-09-05') // 05/11 đã qua, không ghi bù
    assert.equal(ctx.safe().upcomingBills, 0)
  },

  'BF switching on for an old transaction writes nothing for past dates': async (ctx) => {
    const plain = await ctx.create('2026-06-10', { isRecurring: false })
    const on = await ctx.edit(plain.id, { isRecurring: true, recurrenceInterval: 'monthly' })
    assert.equal(on.recurrenceActive, true)
    assert.equal(await ctx.generate(), 0)
    assert.equal(ctx.balance(), 10_000_000 - AMOUNT)
    today('2026-12-10')
    assert.equal(await ctx.generate(), 1)
    assert.deepEqual(ctx.dates(on.recurringTemplateId), ['2026-06-10', '2026-12-10'])
  },

  'BF a future-dated repeating transaction is not written twice': async (ctx) => {
    const first = await ctx.create('2026-12-10')
    today('2026-12-10')
    assert.equal(await ctx.generate(), 0)
    today('2027-01-10')
    assert.equal(await ctx.generate(), 1)
    assert.deepEqual(ctx.dates(first.recurringTemplateId), ['2026-12-10', '2027-01-10'])
  },

  'BF a running schedule still catches up when the server was off, once': async (ctx) => {
    const first = await ctx.create('2026-11-15')
    today('2027-02-20')
    assert.equal(await ctx.generate(), 3)
    assert.equal(await ctx.generate(), 0)
    assert.deepEqual(ctx.dates(first.recurringTemplateId), ['2026-11-15', '2026-12-15', '2027-01-15', '2027-02-15'])
    const history = ctx.sqlite.query('SELECT value, date FROM asset_history ORDER BY rowid').all() as any[]
    assert.deepEqual(history.map((point) => point.value), [1, 2, 3, 4].map((n) => 10_000_000 - n * AMOUNT))
    assert.equal(history.at(-1).date, '2027-02-20')
  },
}

async function runIsolated(name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-schedule-'))
  const filePath = fileURLToPath(import.meta.url)
  const child = Bun.spawn(['bun', 'run', filePath], { cwd: dirname(dirname(dirname(filePath))), env: { ...process.env, TZ: 'Asia/Ho_Chi_Minh', DATABASE_URL: `file:${join(directory, 'test.db')}`, NODE_ENV: 'test', DISABLE_RECURRING_JOB: '1', [CHILD]: name }, stdout: 'pipe', stderr: 'pipe' })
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
  describe('editing, deleting, stopping and resuming a recurring schedule', () => {
    for (const name of Object.keys(scenarios)) test(name, () => runIsolated(name), 20_000)
  })
}
