import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Số liệu hiển thị, file CSV và kiểm tra dữ liệu gửi lên. Mỗi test một process con + DB tạm, đồng hồ giả
 * (giờ VN). Tên test bắt đầu bằng mã lỗi: chạy riêng bằng `-t B12`.
 */
const CHILD = 'PF_DISPLAY_CHILD'
const uuid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [GROUP, GROUP_2, GROUP_B, FOOD, HOUSE, SALARY, FOOD_B] = [1, 2, 3, 4, 5, 6, 7].map(uuid)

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
  const run = (sql: string, ...args: any[]) => sqlite.run(sql, ...args)
  run(`INSERT INTO user_profiles (id,auth_user_id,currency,theme,gold_price_per_luong) VALUES ('pa','auth-a','VND','system',10000),('pb','auth-b','VND','system',10000)`)
  run(`INSERT INTO category_groups (id,user_id,name,type,sort_order,is_default) VALUES (?,'pa','Chi','expense',1,0),(?,'pa','Chi khác','expense',2,0),(?,'pb','Chi','expense',1,0)`, GROUP, GROUP_2, GROUP_B)
  run(`INSERT INTO categories (id,user_id,group_id,name,type,sort_order,is_default) VALUES (?,'pa',?,'Ăn uống','expense',1,0),(?,'pa',?,'Nhà ở','expense',2,0),(?,'pa',?,'Lương','income',3,0),(?,'pb',?,'Ăn uống','expense',1,0)`, FOOD, GROUP, HOUSE, GROUP, SALARY, GROUP, FOOD_B, GROUP_B)

  const app = new Hono<{ Variables: { userId: string } }>()
  app.onError(errorHandler)
  app.use('*', async (c, next) => { c.set('userId', c.req.header('x-test-user') ?? 'auth-a'); await next() })
  for (const name of ['assets', 'budget', 'categories', 'category-groups', 'dashboard', 'recurring', 'reports', 'settings', 'transactions']) {
    app.route(`/${name}`, (await import(`../routes/${name}`)).default)
  }

  const request = (method: string, path: string, body?: unknown, user = 'auth-a') => app.request(path, {
    method, headers: { 'content-type': 'application/json', 'x-test-user': user }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const call = async (method: string, path: string, body?: unknown, user = 'auth-a') => {
    const response = await request(method, path, body, user)
    return { status: response.status, body: (await response.json().catch(() => null)) as any }
  }
  const ok = async (method: string, path: string, body?: unknown, user = 'auth-a') => {
    const result = await call(method, path, body, user)
    assert(result.status < 300, `${method} ${path} -> ${result.status} ${JSON.stringify(result.body)}`)
    return result.body?.data
  }
  let txId = 0
  return {
    sqlite, run, request, call, ok,
    /** Ghi thẳng vào DB, không đụng tới số dư. */
    tx: (date: string, amount: number, { type = 'expense', category = FOOD, user = 'pa' } = {}) =>
      run(`INSERT INTO transactions (id,user_id,type,amount,category_id,date,is_recurring) VALUES (?,?,?,?,?,?,0)`, `tx-${++txId}`, user, type, amount, category, date),
    account: async (name: string, type = 'bank', user = 'auth-a') => (await ok('POST', '/assets', { type, name, currentValue: 100_000_000 }, user)).id as string,
    /** Các dòng CSV đã tách ô; BOM (nếu có) bị `text()` bỏ theo chuẩn. */
    csv: async (path: string) => {
      const response = await request('GET', path)
      assert.equal(response.status, 200, path)
      return (await response.text()).trim().split('\r\n').map((line) => line.slice(1, -1).split('","'))
    },
  }
}

type Ctx = Awaited<ReturnType<typeof setup>>
const NOVEMBER = 'startDate=2026-11-01&endDate=2026-11-30'
const TABS = ['overview', 'categories', 'trend', 'budget', 'assets', 'annual']

const scenarios: Record<string, (ctx: Ctx) => Promise<void>> = {
  'B7 the overview has the real three-month average, for its owner only': async (ctx) => {
    ctx.tx('2026-07-31', 900_000_000) // trước khoảng 3 tháng
    ctx.tx('2026-08-01', 300_000_000)
    ctx.tx('2026-09-15', 300_000_000, { category: HOUSE })
    ctx.tx('2026-10-31', 600_000_100)
    ctx.tx('2026-10-10', 700_000_000, { type: 'income', category: SALARY })
    ctx.tx('2026-10-10', 500_000_000, { type: 'transfer' })
    ctx.tx('2026-11-01', 800_000_000) // tháng đang xem
    ctx.tx('2026-10-10', 30_000, { user: 'pb', category: FOOD_B })
    const average = async (month: string, user?: string) => (await ctx.ok('GET', `/budget/overview?month=${month}`, undefined, user)).averageMonthlySpend
    assert.equal(await average('2026-11'), 400_000_033)
    assert.equal(await average('2026-11', 'auth-b'), 10_000)
    assert.equal(await average('2026-07'), 0)
    assert.equal(await average('2027-01'), 466_666_700, 'the window crosses the new year')
  },

  'C7 suggested limits are rounded up to 10.000 đồng': async (ctx) => {
    ctx.tx('2026-08-10', 50_020_000); ctx.tx('2026-09-10', 50_020_000); ctx.tx('2026-10-10', 50_020_000)
    // TB 1.000.000 ₫ + 10% = đúng 1.100.000 ₫: không được nhảy lên 1.110.000 ₫ vì sai số số thực.
    ctx.tx('2026-10-10', 300_000_000, { category: HOUSE })
    const suggestion = await ctx.ok('GET', '/budget/suggestion?month=2026-11')
    const limits = Object.fromEntries(suggestion.categories.map((item: any) => [item.categoryId, item.limitAmount]))
    assert.deepEqual(limits, { [FOOD]: 56_000_000, [HOUSE]: 110_000_000 })
    assert.equal(suggestion.totalLimit, 166_000_000)
  },

  'C7 other currencies keep their own rounding step': async (ctx) => {
    ctx.run(`UPDATE user_profiles SET currency = 'USD' WHERE id = 'pa'`)
    ctx.tx('2026-10-10', 30_000) // 300,00 $ trong 3 tháng
    assert.equal((await ctx.ok('GET', '/budget/suggestion?month=2026-11')).totalLimit, 20_000)
  },

  'B11 recent transactions carry the account names': async (ctx) => {
    const bank = await ctx.account('VPB'), cash = await ctx.account('Ví tiền', 'cash')
    await ctx.ok('POST', '/transactions', { type: 'expense', amount: 100, categoryId: FOOD, walletId: `asset-${bank}`, date: '2026-11-10' })
    await ctx.ok('POST', '/transactions/transfer', { fromAccountId: `asset-${bank}`, toAccountId: `asset-${cash}`, amount: 100, date: '2026-11-11' })
    ctx.run(`INSERT INTO wallets (id,user_id,name,type,initial_balance,is_default) VALUES ('w','pa','Ví cũ','cash',0,0)`)
    ctx.run(`INSERT INTO transactions (id,user_id,type,amount,category_id,wallet_id,date,is_recurring) VALUES ('old','pa','expense',100,?,'w','2026-11-09',0)`, FOOD)
    const recent = (await ctx.ok('GET', '/dashboard?month=2026-11')).recentTransactions
    assert.deepEqual(recent.map((row: any) => [row.type, row.wallet?.name ?? row.asset?.name, row.toAsset?.name ?? null, row.category.name]), [
      ['transfer', 'VPB', 'Ví tiền', 'Chuyển khoản'], ['expense', 'VPB', null, 'Ăn uống'], ['expense', 'Ví cũ', null, 'Ăn uống'],
    ])
    assert.deepEqual((await ctx.ok('GET', '/dashboard?month=2026-11', undefined, 'auth-b')).recentTransactions, [])
    for (let day = 12; day <= 15; day++) ctx.tx(`2026-11-${day}`, day)
    assert.deepEqual((await ctx.ok('GET', '/dashboard?month=2026-11')).recentTransactions.map((row: any) => row.date),
      ['2026-11-15', '2026-11-14', '2026-11-13', '2026-11-12', '2026-11-11'], 'still the five newest')
  },

  'B12 report CSV has whole VND and no cents in the headers': async (ctx) => {
    ctx.tx('2026-11-02', 4_500_000); ctx.tx('2026-11-03', 2_000_000_000, { type: 'income', category: SALARY }); ctx.tx('2026-10-05', 3_000_000)
    await ctx.ok('POST', '/budget', { month: '2026-11', totalLimit: 500_000_000, categories: [{ categoryId: FOOD, limitAmount: 9_000_000 }] })
    await ctx.account('VPB')
    const report = (tab: string, range = NOVEMBER) => ctx.csv(`/reports/export?tab=${tab}&${range}`)
    for (const tab of TABS) assert.doesNotMatch(JSON.stringify(await report(tab)), /cents/, tab)

    const overview = Object.fromEntries((await report('overview')).map(([metric, ...cells]) => [metric, cells]))
    assert.deepEqual(overview.total_income, ['20000000', '0', ''])
    assert.deepEqual(overview.total_expense, ['45000', '30000', '50'])
    assert.equal(overview.difference[0], '19955000')
    assert.equal(overview.transaction_count[0], '2', 'counts are not money')

    assert.deepEqual(await report('categories'), [
      ['category', 'total_amount', 'previous_amount', 'change_percent', 'percentage', 'transaction_count'],
      ['Ăn uống', '45000', '30000', '50', '100', '1'],
    ])
    const trend = await report('trend', 'startDate=2026-09-01&endDate=2026-11-30')
    assert.deepEqual(trend[0], ['row_type', 'month', 'total_income', 'total_expense', 'average_expense', 'savings_rate_percent', 'rank', 'date', 'amount', 'note', 'category'])
    assert.deepEqual(trend[1].slice(0, 5), ['month', '2026-09', '0', '0', '25000'])
    assert.deepEqual(trend[4].slice(6), ['1', '2026-11-02', '45000', '', 'Ăn uống'])
    assert.deepEqual(await report('budget'), [['month', 'category', 'budget_amount', 'actual_amount', 'percentage'], ['2026-11', 'Ăn uống', '90000', '45000', '50']])
    const assets = await report('assets')
    assert.deepEqual(assets[0], ['row_type', 'month', 'asset_type', 'asset_label', 'total_value', 'allocation_percent', 'net_worth'])
    assert.equal(assets[1][4], '1000000')
    assert.equal(assets.at(-1)![6], '1000000')
    const annual = await report('annual')
    assert.deepEqual(annual[0], ['month', 'income', 'expense', 'difference'])
    assert.deepEqual(annual[11], ['2026-11', '20000000', '45000', '19955000'])

    // Trung bình lẻ vẫn là số đồng nguyên.
    ctx.tx('2026-09-05', 100)
    assert.equal((await report('trend', 'startDate=2026-09-01&endDate=2026-11-30'))[1][4], '25000')
  },

  'B12 other currencies keep their decimals': async (ctx) => {
    ctx.run(`UPDATE user_profiles SET currency = 'USD' WHERE id = 'pa'`)
    ctx.tx('2026-11-02', 1_234)
    assert.equal((await ctx.csv(`/reports/export?tab=categories&${NOVEMBER}`))[1][1], '12.34')
  },

  'B13 both CSV files start with one UTF-8 BOM': async (ctx) => {
    ctx.tx('2026-11-02', 4_500_000)
    for (const path of ['/transactions/export', ...TABS.map((tab) => `/reports/export?tab=${tab}&${NOVEMBER}`)]) {
      const bytes = new Uint8Array(await (await ctx.request('GET', path)).arrayBuffer())
      assert.deepEqual([...bytes.slice(0, 4)], [0xef, 0xbb, 0xbf, '"'.charCodeAt(0)], path)
    }
  },

  'B15 the monthly average counts only the months that have passed': async (ctx) => {
    const averages = async (year: number) => { const data = await ctx.ok('GET', `/reports/annual?year=${year}`); return [data.averageIncome, data.averageExpense] }
    ctx.tx('2026-01-10', 1_200); ctx.tx('2026-11-10', 1_000)
    assert.deepEqual(await averages(2026), [0, 200], 'eleven months so far')
    today('2027-03-01')
    assert.deepEqual(await averages(2026), [0, 183], 'a finished year keeps 12')
    ctx.tx('2027-01-10', 300); ctx.tx('2027-03-01', 600); ctx.tx('2027-02-01', 900, { type: 'income', category: SALARY })
    assert.deepEqual(await averages(2027), [300, 300])
    ctx.tx('2027-12-01', 9_000) // ghi trước cho tháng chưa tới: không kéo trung bình lên
    assert.deepEqual(await averages(2027), [300, 300])
    assert.equal((await ctx.ok('GET', '/reports/annual?year=2027')).totalExpense, 9_900, 'the total still has everything')
    ctx.tx('2028-05-01', 1_200)
    assert.deepEqual(await averages(2028), [0, 100], 'a future year has no elapsed month: spread over 12')
  },

  'C3 a category name differing only in case or Unicode form is a duplicate': async (ctx) => {
    const create = async (name: string, groupId = GROUP, user = 'auth-a') => ctx.call('POST', '/categories', { groupId, name, type: 'expense' }, user)
    for (const name of ['Ăn uống', 'ĂN UỐNG', 'ăn uống', 'Ăn uống'.normalize('NFD')]) assert.equal((await create(name)).status, 409, name)
    for (const name of ['An uong', 'Ăn uống ngoài']) assert.equal((await create(name)).status, 201, name)
    assert.equal((await create('ĂN UỐNG', GROUP_2)).status, 201, 'another group')
    assert.equal((await create('NHÀ Ở', GROUP_B, 'auth-b')).status, 201, 'another user')

    assert.equal((await ctx.call('PUT', `/categories/${HOUSE}`, { name: 'ăn UỐNG' })).status, 409)
    assert.equal((await ctx.ok('PUT', `/categories/${HOUSE}`, { name: 'NHÀ Ở' })).name, 'NHÀ Ở', 'changing only the case of its own name')

    const decomposed = await create('Điện nước'.normalize('NFD'))
    assert.equal(decomposed.body.data.name, 'Điện nước'.normalize('NFC'), 'names are stored in NFC')
    ctx.run(`UPDATE categories SET name = ? WHERE id = ?`, 'Điện nước'.normalize('NFD'), decomposed.body.data.id)
    assert.equal((await create('điện nước')).status, 409, 'rows saved earlier in NFD are compared too')
  },

  'C3 categories that are already duplicated can still change colour': async (ctx) => {
    ctx.run(`UPDATE categories SET name = 'ăn uống' WHERE id = ?`, HOUSE)
    assert.equal((await ctx.ok('PUT', `/categories/${HOUSE}`, { name: 'ăn uống', color: '#112233' })).color, '#112233')
  },

  'C4 every route answers invalid input with a readable Vietnamese message': async (ctx) => {
    const requests: Array<[string, string, unknown?]> = [
      ['POST', '/assets', {}], ['GET', '/budget/overview?month=abc'], ['POST', '/budget', {}], ['POST', '/categories', {}],
      ['DELETE', `/categories/${FOOD}?replacementCategoryId=x`], ['POST', '/category-groups', {}], ['GET', '/dashboard?month=abc'],
      ['POST', '/recurring', {}], ['GET', '/reports/overview?startDate=x'], ['PUT', '/settings/profile', { currency: 'LONG' }],
      ['POST', '/transactions', {}], ['GET', '/transactions?page=0'],
    ]
    for (const [method, path, body] of requests) {
      const result = await ctx.call(method, path, body)
      assert.equal(result.status, 400, `${method} ${path}`)
      assert.equal(result.body.error.code, 'VALIDATION_ERROR', `${method} ${path}`)
      assert.match(result.body.error.message, /không hợp lệ/, `${method} ${path}`)
      assert(result.body.error.details.length > 0, `${method} ${path}`)
    }
    const { body } = await ctx.call('POST', '/transactions', { type: 'expense', amount: -1, categoryId: FOOD, walletId: FOOD, date: '2026-11-01' })
    assert.deepEqual(body.error.details, [{ field: 'amount', message: 'Số tiền phải lớn hơn 0' }])
  },

  'C5 an empty PUT changes nothing and does not crash': async (ctx) => {
    const account = await ctx.account('VPB')
    const base = { type: 'expense', amount: 100, categoryId: FOOD, walletId: `asset-${account}` }
    const transaction = await ctx.ok('POST', '/transactions', { ...base, date: '2026-11-01' })
    const recurring = await ctx.ok('POST', '/recurring', { ...base, interval: 'monthly', startDate: '2026-12-01' })
    const budget = await ctx.ok('POST', '/budget', { month: '2026-11', totalLimit: 500 })
    const before = {
      category: (await ctx.ok('GET', '/categories')).find((row: any) => row.id === FOOD),
      group: (await ctx.ok('GET', '/category-groups')).find((row: any) => row.id === GROUP),
    }
    assert.deepEqual(await ctx.ok('PUT', `/categories/${FOOD}`, {}), before.category)
    assert.deepEqual(await ctx.ok('PUT', `/category-groups/${GROUP}`, {}), before.group)
    assert.deepEqual(await ctx.ok('PUT', `/recurring/${recurring.id}`, {}), recurring)
    assert.equal((await ctx.ok('PUT', `/transactions/${transaction.id}`, {})).amount, 100)
    assert.equal((await ctx.ok('PUT', `/budget/${budget.id}`, {})).totalLimit, 500)
    assert.equal((await ctx.ok('PUT', `/assets/${account}`, {})).name, 'VPB')
    await ctx.ok('PUT', '/settings/profile', {})
    assert.equal((await ctx.call('PUT', `/categories/${FOOD}`, {}, 'auth-b')).status, 404, 'still checks the owner')
    assert.equal((await ctx.call('PUT', `/category-groups/${GROUP}`, {}, 'auth-b')).status, 404)
  },

  'C6 months and days that do not exist are rejected': async (ctx) => {
    for (const month of ['2026-13', '2026-00', '2026-99']) {
      for (const path of ['/budget?', '/budget/overview?', '/budget/progress?', '/budget/suggestion?', '/dashboard?']) assert.equal((await ctx.call('GET', `${path}month=${month}`)).status, 400, path + month)
      assert.equal((await ctx.call('POST', '/budget', { month, totalLimit: 500 })).status, 400, month)
      assert.equal((await ctx.call('POST', '/budget/copy-previous', { targetMonth: month })).status, 400, month)
      assert.equal((await ctx.call('GET', `/reports/budget-comparison?year=2026&month=${Number(month.slice(5))}`)).status, 400, month)
    }
    assert.equal((await ctx.call('GET', '/reports/annual?year=abc')).status, 400)
    for (const path of ['/reports/top-expenses', `/reports/categories/${FOOD}/transactions`]) {
      assert.equal((await ctx.call('GET', `${path}?startDate=2026-02-31&endDate=2026-03-31`)).status, 400, path)
      await ctx.ok('GET', `${path}?startDate=2026-02-28&endDate=2026-03-31`)
      await ctx.ok('GET', path)
    }
    for (const month of ['2026-01', '2026-12']) {
      await ctx.ok('GET', `/budget/overview?month=${month}`); await ctx.ok('GET', `/dashboard?month=${month}`)
      await ctx.ok('GET', `/reports/budget-comparison?year=2026&month=${Number(month.slice(5))}`)
    }
  },
}

async function runIsolated(name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-display-'))
  const filePath = fileURLToPath(import.meta.url)
  const child = Bun.spawn(['bun', 'run', filePath], { cwd: dirname(dirname(dirname(filePath))), env: { ...process.env, TZ: 'Asia/Ho_Chi_Minh', DATABASE_URL: `file:${join(directory, 'test.db')}`, NODE_ENV: 'test', DISABLE_JOBS: '1', [CHILD]: name }, stdout: 'pipe', stderr: 'pipe' })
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
  describe('display figures, CSV and input validation', () => {
    for (const name of Object.keys(scenarios)) test(name, () => runIsolated(name), 20_000)
  })
}
