import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Lịch sử tài sản ròng và biểu đồ theo tháng. Mỗi test một process con + DB tạm, đồng hồ giả
 * (giờ VN) để đi qua nhiều tháng. Tên test bắt đầu bằng mã lỗi: chạy riêng bằng `-t A7`.
 */
const CHILD = 'PF_NET_WORTH_CHILD'
const CATEGORY = '30000000-0000-4000-8000-000000000001'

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
  run(`INSERT INTO category_groups (id,user_id,name,type,sort_order,is_default) VALUES ('g','pa','Chi','expense',1,0)`)
  run(`INSERT INTO categories (id,user_id,group_id,name,type,sort_order,is_default) VALUES (?,'pa','g','Ăn uống','expense',1,0)`, CATEGORY)

  const app = new Hono<{ Variables: { userId: string } }>()
  app.onError(errorHandler)
  app.use('*', async (c, next) => { c.set('userId', c.req.header('x-test-user') ?? 'auth-a'); await next() })
  app.route('/assets', (await import('../routes/assets')).default)
  app.route('/transactions', (await import('../routes/transactions')).default)
  app.route('/recurring', (await import('../routes/recurring')).default)
  app.route('/settings', (await import('../routes/settings')).default)
  app.route('/dashboard', (await import('../routes/dashboard')).default)
  const { buildReportTools } = await import('../ai/tools/reportTools')

  const call = async (method: string, path: string, body?: unknown, user = 'auth-a') => {
    const response = await app.request(path, {
      method, headers: { 'content-type': 'application/json', 'x-test-user': user }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, data: ((await response.json().catch(() => null)) as any)?.data }
  }
  const ok = async (method: string, path: string, body?: unknown, user = 'auth-a') => {
    const { status, data } = await call(method, path, body, user)
    assert(status < 300, `${method} ${path} -> ${status}`)
    return data
  }
  return {
    sqlite, call, ok,
    add: async (type: string, currentValue: number | undefined, metadata?: object, user = 'auth-a') =>
      (await ok('POST', '/assets', { type, name: `${type} test`, currentValue, metadata: metadata && JSON.stringify(metadata) }, user)).id as string,
    spend: (assetId: string, amount: number, date: string) =>
      ok('POST', '/transactions', { type: 'expense', amount, categoryId: CATEGORY, walletId: `asset-${assetId}`, date }),
    /** { '2026-11': 100, ... } */
    history: async (user = 'auth-a') =>
      Object.fromEntries(((await ok('GET', '/assets/networth-history', undefined, user)) as any[]).map((point) => [point.month, point.netWorth])),
    /** Giá trị tới ngày hôm nay của một tài sản, nhóm của nó và ô "Lãi/lỗ đầu tư". */
    profit: async (id: string) => {
      const overview = await ok('GET', '/assets/overview')
      const group = overview.groups.find((item: any) => item.items.some((row: any) => row.id === id))
      const item = group.items.find((row: any) => row.id === id)
      return { item: [item.pnl, item.pnlPercent], group: [group.pnl, group.pnlPercent], total: overview.investmentPnl }
    },
    newAssets: async () =>
      Object.fromEntries(((await ok('GET', '/assets/networth-history')) as any[]).map((point) => [point.month, point.newAssets])),
    overview: () => ok('GET', '/assets/overview'),
    botNetWorth: async () => {
      const tool = buildReportTools({ authUserId: 'auth-a' } as any).find((item) => item.name === 'get_net_worth')!
      return JSON.parse(await (tool.run as any)({}))
    },
  }
}

type Ctx = Awaited<ReturnType<typeof setup>>

const scenarios: Record<string, (ctx: Ctx) => Promise<void>> = {
  'A6 a new asset counts from the month it is added and is reported as new, not as growth': async (ctx) => {
    await ctx.add('bank', 98_000_000)
    today('2027-01-10')
    await ctx.add('stock', 10_000_000_000)
    assert.deepEqual(await ctx.history(), { '2026-11': 98_000_000, '2026-12': 98_000_000, '2027-01': 10_098_000_000 })
    assert.deepEqual(await ctx.newAssets(), { '2026-11': 98_000_000, '2026-12': 0, '2027-01': 10_000_000_000 })
    const overview = await ctx.overview()
    assert.equal(overview.netWorth, 10_098_000_000)
    assert.equal(overview.previousNetWorth, 98_000_000)
    assert.equal(overview.netWorthDelta, 10_000_000_000)
    assert.equal(overview.netWorthDeltaPercent, null, 'a percentage would read as growth (+10204%)')
  },

  'A6 an edit in the asset form is recorded and compared with the end of last month': async (ctx) => {
    const id = await ctx.add('stock', 10_000)
    today('2026-12-20')
    await ctx.ok('PUT', `/assets/${id}`, { currentValue: 12_000 })
    today('2027-01-10')
    await ctx.ok('PUT', `/assets/${id}`, { currentValue: 15_000 })
    await ctx.ok('PUT', `/assets/${id}`, { name: 'Tên mới' })
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 12_000, '2027-01': 15_000 })
    assert.equal((await ctx.newAssets())['2027-01'], 0)
    const overview = await ctx.overview()
    assert.equal(overview.previousNetWorth, 12_000)
    assert.equal(overview.netWorthDelta, 3_000)
    assert.equal(overview.netWorthDeltaPercent, 25)
  },

  'A6 several changes in one month compare with last month, not with each other': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    today('2026-12-05')
    await ctx.ok('PUT', `/assets/${id}/value`, { newValue: 11_000 })
    await ctx.spend(id, 3_000, '2026-12-05')
    const overview = await ctx.overview()
    assert.equal(overview.netWorthDelta, -2_000)
    assert.equal(overview.netWorthDeltaPercent, -20)
  },

  'A6 there is nothing to compare in the first month': async (ctx) => {
    await ctx.add('bank', 10_000)
    const overview = await ctx.overview()
    assert.deepEqual(overview.history.map((point: any) => point.month), ['2026-11'])
    assert.equal(overview.previousNetWorth, null)
    assert.equal(overview.netWorthDelta, null)
    assert.equal(overview.netWorthDeltaPercent, null)
    assert.equal((await ctx.botNetWorth()).changeFromLastMonthVnd, null)
  },

  'A6 history runs to the current month even when nothing changed': async (ctx) => {
    await ctx.add('bank', 10_000)
    today('2027-01-31')
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 10_000, '2027-01': 10_000 })
    assert.equal((await ctx.overview()).netWorthDelta, 0)
    assert.deepEqual((await ctx.ok('GET', '/assets/networth-history?limit=2')).map((point: any) => point.month), ['2026-12', '2027-01'])
  },

  'A6 a new debt lowers net worth from the month it is added': async (ctx) => {
    await ctx.add('bank', 10_000)
    today('2026-12-10')
    await ctx.add('debt', 4_000)
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 6_000 })
    assert.equal((await ctx.newAssets())['2026-12'], -4_000)
  },

  // Đổi loại là sửa chỗ nhập nhầm: nó vẫn luôn là khoản nợ, nên các tháng cũ đổi dấu theo và không có cú nhảy.
  'A6 changing the type to or from debt corrects the whole history': async (ctx) => {
    const id = await ctx.add('savings', 5_000)
    await ctx.add('bank', 20_000)
    today('2026-12-10')
    await ctx.ok('PUT', `/assets/${id}`, { type: 'debt', currentValue: 5_000 })
    assert.deepEqual(await ctx.history(), { '2026-11': 15_000, '2026-12': 15_000 })
    assert.equal((await ctx.overview()).netWorthDelta, 0)
    await ctx.ok('PUT', `/assets/${id}`, { type: 'savings' })
    assert.deepEqual(await ctx.history(), { '2026-11': 25_000, '2026-12': 25_000 })
  },

  'A6 gold is recorded when created, edited and revalued': async (ctx) => {
    const id = await ctx.add('gold', undefined, { unit: 'luong', quantity: 1 })
    today('2026-12-10')
    await ctx.ok('PUT', `/assets/${id}`, { metadata: JSON.stringify({ unit: 'luong', quantity: 2 }) })
    today('2027-01-10')
    await ctx.ok('PUT', '/settings/profile', { goldPricePerLuong: 15_000 })
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 20_000, '2027-01': 30_000 })
    assert.equal((await ctx.overview()).netWorthDeltaPercent, 50)
  },

  'A6 deleting a new asset removes it from the comparison': async (ctx) => {
    await ctx.add('bank', 10_000)
    today('2026-12-10')
    const id = await ctx.add('stock', 7_000)
    assert.equal((await ctx.overview()).netWorthDelta, 7_000)
    await ctx.ok('DELETE', `/assets/${id}`)
    assert.equal((await ctx.overview()).netWorthDelta, 0)
    assert.equal((await ctx.newAssets())['2026-12'], 0)
  },

  'A6 creating or editing changes nothing when the history cannot be written': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    ctx.sqlite.run(`CREATE TRIGGER fail_history BEFORE INSERT ON asset_history BEGIN SELECT RAISE(ABORT, 'boom'); END`)
    assert.equal((await ctx.call('POST', '/assets', { type: 'cash', name: 'Ví', currentValue: 1 })).status, 500)
    assert.equal((await ctx.call('PUT', `/assets/${id}`, { name: 'Khác', currentValue: 1 })).status, 500)
    const rows = await ctx.ok('GET', '/assets')
    assert.deepEqual(rows.map((row: any) => [row.name, row.currentValue]), [['bank test', 10_000]])
  },

  'A6 the default cash account of a new user is recorded at sign-up': async (ctx) => {
    await (await import('./seedService')).seedUserData('auth-new')
    today('2026-12-10')
    const [cash] = await ctx.ok('GET', '/assets', undefined, 'auth-new')
    await ctx.ok('PUT', `/assets/${cash.id}/value`, { newValue: 5_000 }, 'auth-new')
    assert.deepEqual(await ctx.ok('GET', '/assets/networth-history', undefined, 'auth-new'), [
      { month: '2026-11', netWorth: 0, newAssets: 0 }, { month: '2026-12', netWorth: 5_000, newAssets: 0 },
    ])
  },

  'A6 history is private to its owner': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    await ctx.add('bank', 777, undefined, 'auth-b')
    assert.equal((await ctx.call('PUT', `/assets/${id}`, { currentValue: 1 }, 'auth-b')).status, 404)
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000 })
    assert.deepEqual(await ctx.history('auth-b'), { '2026-11': 777 })
  },

  'A6 bot the assistant can tell new assets from growth': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    today('2026-12-10')
    await ctx.add('stock', 500_000)
    await ctx.ok('PUT', `/assets/${id}`, { currentValue: 30_000 })
    const answer = await ctx.botNetWorth()
    assert.equal(answer.changeFromLastMonthVnd, 5_200)
    assert.equal(answer.changeFromNewAssetsVnd, 5_000)
  },

  'A7 catching up past recurring dates leaves past months alone': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    await ctx.ok('PUT', `/assets/${id}/value`, { newValue: 10_000 }) // không phụ thuộc phần sửa A6
    today('2026-12-05')
    await ctx.ok('PUT', `/assets/${id}/value`, { newValue: 4_000 })
    today('2027-01-10')
    await ctx.ok('PUT', `/assets/${id}/value`, { newValue: 9_000 })
    await ctx.ok('POST', '/recurring', { type: 'expense', amount: 1_000, categoryId: CATEGORY, walletId: `asset-${id}`, interval: 'monthly', startDate: '2026-11-20' })
    assert.equal((await ctx.ok('POST', '/recurring/generate')).created, 2)
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 4_000, '2027-01': 7_000 })
    const dates = ctx.sqlite.query('SELECT date FROM transactions ORDER BY date').all().map((row: any) => row.date)
    assert.deepEqual(dates, ['2026-11-20', '2026-12-20'], 'the transactions keep their own dates')
  },

  'A7 backdated transactions leave past months alone when created, edited and deleted': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    await ctx.ok('PUT', `/assets/${id}/value`, { newValue: 10_000 }) // không phụ thuộc phần sửa A6
    today('2026-12-10')
    const transaction = await ctx.spend(id, 1_000, '2026-11-20')
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 9_000 })
    await ctx.ok('PUT', `/transactions/${transaction.id}`, { amount: 3_000, date: '2026-11-16' })
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 7_000 })
    await ctx.ok('DELETE', `/transactions/${transaction.id}`)
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 10_000 })
  },

  'A8 the six month chart has every month on any day of the month': async (ctx) => {
    const id = await ctx.add('bank', 1_000_000)
    for (const month of ['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']) await ctx.spend(id, 100, `${month}-01`)
    const expected: Record<string, string[]> = {
      '2027-03-01': ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03'],
      '2027-03-29': ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03'],
      '2027-03-31': ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03'],
      '2026-12-31': ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
      '2027-01-30': ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01'],
    }
    for (const [date, months] of Object.entries(expected)) {
      today(date)
      const { monthlyChart } = await ctx.ok('GET', '/dashboard')
      assert.deepEqual(monthlyChart.map((point: any) => point.month), months, date)
      const withData = months.filter((month) => month >= '2026-09')
      assert.deepEqual(monthlyChart.filter((point: any) => point.expense === 100).map((point: any) => point.month), withData, date)
    }
  },

  'A8 maturity is clamped to the last day of a short month': async (ctx) => {
    const cases = [['2026-01-31', 1, '2026-02-28'], ['2026-08-31', 6, '2027-02-28'], ['2026-10-31', 1, '2026-11-30'], ['2026-03-15', 12, '2027-03-15'], ['2026-12-31', 24, '2028-12-31']] as const
    for (const [depositDate, term, maturity] of cases) {
      const id = await ctx.add('savings', 1_000, { depositDate, term, depositAmount: 1_000, interestRate: 5 })
      const item = (await ctx.overview()).groups.flatMap((group: any) => group.items).find((row: any) => row.id === id)
      assert.equal(item.maturityDate, maturity, `${depositDate} + ${term}`)
    }
  },

  'B10 the group percentage is total profit over total cost': async (ctx) => {
    const stock = (quantity: number, avgBuyPrice: number) => ({ ticker: 'AAA', quantity, avgBuyPrice })
    await ctx.add('stock', 20_000, stock(10, 1_000)) // +100%
    await ctx.add('stock', 10_000, stock(10, 1_000)) // 0%
    const group = async () => (await ctx.overview()).groups.find((item: any) => item.type === 'stock')
    assert.equal((await group()).pnlPercent, 50)
    // Form để trống giá mua lưu avgBuyPrice = 0: chưa biết vốn thì không được kéo % lên.
    await ctx.add('stock', 90_000, stock(10, 0))
    assert.equal((await group()).pnlPercent, 50)
  },

  // ─── Gói 7 ───
  'Q2 a negative balance never pushes the allocation above 100%': async (ctx) => {
    const cash = await ctx.add('cash', 1_000)
    await ctx.add('bank', 10_200)
    await ctx.spend(cash, 1_200, '2026-11-15')
    const expected = [['bank', 10_200, 100], ['cash', -200, 0]]
    const { byType, netWorth, totalAssets } = await ctx.ok('GET', '/assets/networth')
    assert.deepEqual(byType.map((item: any) => [item.type, item.totalValue, item.percentage]).sort(), expected)
    assert.deepEqual([netWorth, totalAssets], [10_000, 10_000], 'the overdrawn account still lowers the totals')
    assert.deepEqual((await ctx.overview()).allocation, byType)
    assert.deepEqual((await ctx.botNetWorth()).allocation.map((item: any) => item.percentage).sort(), [0, 100])
  },

  'Q2 the allocation has no broken numbers when every balance is negative': async (ctx) => {
    await ctx.spend(await ctx.add('cash', 0), 500, '2026-11-15')
    assert.deepEqual((await ctx.ok('GET', '/assets/networth')).byType.map((item: any) => [item.totalValue, item.percentage]), [[-500, 0]])
  },

  'Q4 savings interest grows day by day and stops at maturity': async (ctx) => {
    const id = await ctx.add('savings', 10_000_000_000, { depositDate: '2026-11-15', term: 12, depositAmount: 10_000_000_000, interestRate: 6 })
    assert.deepEqual(await ctx.profit(id), { item: [0, 0], group: [0, 0], total: 0 })
    const interest: Record<string, number> = {
      '2026-11-16': 1_643_836, '2027-01-27': 120_000_000, // 73 ngày = 1/5 kỳ hạn
      '2027-11-14': 598_356_164, '2027-11-15': 600_000_000, '2028-06-01': 600_000_000,
    }
    for (const [date, pnl] of Object.entries(interest)) {
      today(date)
      const percent = Math.round(pnl / 10_000_000) / 10
      assert.deepEqual(await ctx.profit(id), { item: [pnl, percent], group: [pnl, percent], total: pnl }, date)
    }
    const overview = await ctx.overview()
    const [item] = overview.groups[0].items
    assert.equal(item.expectedInterest, 600_000_000, 'interest at maturity is still reported on its own')
    assert.equal(item.progressPercent, 100)
    assert.deepEqual([item.currentValue, overview.netWorth, overview.netWorthDelta], [10_000_000_000, 10_000_000_000, 0], 'interest is not money in the account yet')
  },

  'Q4 interest is zero before the deposit date and unknown without one': async (ctx) => {
    const book = { term: 1, depositAmount: 1_000_000, interestRate: 12 }
    const future = await ctx.add('savings', 1_000_000, { ...book, depositDate: '2026-12-01' })
    assert.deepEqual((await ctx.profit(future)).item, [0, 0])
    const undated = await ctx.add('savings', 1_000_000, book)
    assert.deepEqual((await ctx.profit(undated)).item, [null, null])
    assert.equal((await ctx.overview()).investmentPnl, 0)
  },

  'Q4 updating the value of a savings book by hand does not change its interest': async (ctx) => {
    const id = await ctx.add('savings', 1_000_000, { depositDate: '2026-01-31', term: 1, depositAmount: 1_000_000, interestRate: 12 })
    await ctx.ok('PUT', `/assets/${id}/value`, { newValue: 1_500_000 })
    assert.deepEqual((await ctx.profit(id)).item, [10_000, 1])
  },

  'E1 an investment without a purchase price has no profit or loss': async (ctx) => {
    const ids = [
      await ctx.add('stock', 90_000, { ticker: 'AAA', quantity: 10, avgBuyPrice: 0 }), // form để trống giá mua
      await ctx.add('stock', 80_000, { ticker: 'BBB', quantity: 10 }),
      await ctx.add('gold', undefined, { unit: 'luong', quantity: 1 }),
      await ctx.add('gold', undefined, { unit: 'luong', quantity: 1, purchaseAmount: 0 }),
    ]
    for (const id of ids) assert.deepEqual(await ctx.profit(id), { item: [null, null], group: [null, null], total: null })
  },

  'E1 totals count only the investments with a known cost': async (ctx) => {
    const unknown = await ctx.add('stock', 90_000, { ticker: 'AAA', quantity: 10, avgBuyPrice: 0 })
    const losing = await ctx.add('stock', 8_000, { ticker: 'BBB', quantity: 10, avgBuyPrice: 1_000 })
    await ctx.add('gold', undefined, { unit: 'luong', quantity: 1, purchaseAmount: 4_000 }) // giá 10.000
    assert.deepEqual(await ctx.profit(losing), { item: [-2_000, -20], group: [-2_000, -20], total: 4_000 })
    assert.deepEqual((await ctx.profit(unknown)).item, [null, null])
    assert.equal((await ctx.overview()).totalAssets, 108_000, 'its value still counts as an asset')
  },

  'E3 deleting an asset keeps what it was worth in past months': async (ctx) => {
    const bank = await ctx.add('bank', 10_000)
    const stock = await ctx.add('stock', 4_000)
    const debt = await ctx.add('debt', 1_000)
    today('2026-12-10')
    await ctx.ok('PUT', `/assets/${stock}/value`, { newValue: 6_000 })
    await ctx.ok('PUT', `/assets/${stock}/value`, { newValue: 5_000 })
    today('2027-01-10')
    await ctx.ok('DELETE', `/assets/${stock}`)
    await ctx.ok('DELETE', `/assets/${debt}`)
    assert.deepEqual(await ctx.history(), { '2026-11': 13_000, '2026-12': 14_000, '2027-01': 10_000 })
    assert.equal((await ctx.overview()).netWorthDelta, -4_000)
    // Ghi tiền bán vào tài khoản: tháng này không có lãi giả.
    await ctx.ok('PUT', `/assets/${bank}/value`, { newValue: 14_000 })
    assert.equal((await ctx.overview()).netWorthDelta, 0)
    today('2027-02-10')
    assert.deepEqual(await ctx.history(), { '2026-11': 13_000, '2026-12': 14_000, '2027-01': 14_000, '2027-02': 14_000 })
    assert.deepEqual((await ctx.ok('GET', '/assets')).map((row: any) => row.id), [bank])
  },

  'E3 an asset entered by mistake can be removed from past months too': async (ctx) => {
    await ctx.add('bank', 10_000)
    const keep = await ctx.add('stock', 4_000)
    const mistake = await ctx.add('stock', 900_000)
    today('2026-12-10')
    await ctx.ok('DELETE', `/assets/${keep}?removeHistory=false`)
    await ctx.ok('DELETE', `/assets/${mistake}?removeHistory=true`)
    assert.deepEqual(await ctx.history(), { '2026-11': 14_000, '2026-12': 10_000 })
  },

  'E3 an unreadable choice deletes nothing': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    assert.equal((await ctx.call('DELETE', `/assets/${id}?removeHistory=yes`)).status, 400)
    assert.equal((await ctx.ok('GET', '/assets')).length, 1)
  },

  'E3 past months survive when the last asset is deleted': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    today('2026-12-10')
    await ctx.ok('DELETE', `/assets/${id}`)
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 0 })
  },

  'E3 a refused or failed delete leaves the history alone': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    const used = await ctx.add('cash', 5_000)
    await ctx.spend(used, 1_000, '2026-11-15')
    today('2026-12-10')
    const before = await ctx.history()
    assert.equal((await ctx.call('DELETE', `/assets/${used}`)).status, 409)
    ctx.sqlite.run(`CREATE TRIGGER fail_delete BEFORE DELETE ON assets BEGIN SELECT RAISE(ABORT, 'boom'); END`)
    assert.equal((await ctx.call('DELETE', `/assets/${id}`)).status, 500)
    assert.deepEqual(await ctx.history(), before)
  },

  'E3 kept history is private and disappears with its owner': async (ctx) => {
    const id = await ctx.add('bank', 10_000)
    await ctx.add('bank', 777, undefined, 'auth-b')
    today('2026-12-10')
    assert.equal((await ctx.call('DELETE', `/assets/${id}`, undefined, 'auth-b')).status, 404)
    assert.equal((await ctx.call('DELETE', `/assets/${id}?removeHistory=true`, undefined, 'auth-b')).status, 404)
    assert.deepEqual(await ctx.history(), { '2026-11': 10_000, '2026-12': 10_000 })
    await ctx.ok('DELETE', `/assets/${id}`)
    assert.deepEqual(await ctx.history('auth-b'), { '2026-11': 777, '2026-12': 777 })

    ctx.sqlite.run(`DELETE FROM transactions`)
    ctx.sqlite.run(`DELETE FROM user_profiles WHERE id = 'pa'`)
    const tables = ctx.sqlite.query(`SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'user_id' WHERE m.type = 'table'`).all() as { name: string }[]
    for (const { name } of tables) assert.equal((ctx.sqlite.query(`SELECT COUNT(*) AS n FROM "${name}" WHERE user_id = 'pa'`).get() as any).n, 0, name)
    assert.deepEqual(await ctx.history('auth-b'), { '2026-11': 777, '2026-12': 777 })
  },
}

async function runIsolated(name: string) {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-net-worth-'))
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
  describe('net worth history and monthly figures', () => {
    for (const name of Object.keys(scenarios)) test(name, () => runIsolated(name), 20_000)
  })
}
