import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Tool đã ghi vào DB nhưng lượt gọi AI sau đó lỗi: bot phải nói thật là đã làm gì (không mời gửi lại)
 * và lưu lượt đó vào lịch sử. Chưa ghi gì thì giữ câu báo lỗi cũ và không lưu.
 * API giả bằng Bun.serve, DB tạm trong process con.
 */
const CHILD = 'PF_AI_WRITE_FAILURE_CHILD'

function applyMigrations(sqlite: any) {
  const directory = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(join(directory, file), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) sqlite.run(statement)
  }
}

async function runChild() {
  const scripted: any[] = []
  const requests: any[] = []
  const mock = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = await request.json()
      requests.push(body)
      const next = scripted.shift()
      assert(next, 'mock model received an unexpected request')
      // 400 để SDK không tự gửi lại.
      if (next.fail) return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'boom' } }, { status: 400 })
      return Response.json({ id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...next })
    },
  })
  process.env.AI_PROVIDER = 'openrouter'
  process.env.OPENROUTER_API_KEY = 'test-key'
  process.env.AI_BASE_URL = `http://localhost:${mock.port}`
  const FAIL = { fail: true }
  const say = (text: string) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' })
  let toolId = 0
  const callTools = (...calls: Array<[string, unknown]>) => ({
    content: calls.map(([name, input]) => ({ type: 'tool_use', id: `toolu_${++toolId}`, name, input })),
    stop_reason: 'tool_use',
  })

  const { sqlite } = await import('../db')
  applyMigrations(sqlite)
  const { runAgent } = await import('./agent')

  const authA = '20000000-0000-4000-8000-00000000000a'
  const authB = '20000000-0000-4000-8000-00000000000b'
  const profileA = '10000000-0000-4000-8000-00000000000a'
  const profileB = '10000000-0000-4000-8000-00000000000b'
  const group = '30000000-0000-4000-8000-00000000000a'
  const food = '40000000-0000-4000-8000-00000000000a'
  const bank = '60000000-0000-4000-8000-00000000000a'
  const cash = '60000000-0000-4000-8000-0000000000a2'
  const run = (sql: string, ...args: any[]) => sqlite.run(sql, ...args)
  run(`INSERT INTO user_profiles (id,auth_user_id,display_name,currency,theme) VALUES (?,?,'A','VND','system'),(?,?,'B','VND','system')`, profileA, authA, profileB, authB)
  run(`INSERT INTO category_groups (id,user_id,name,type,sort_order,is_default) VALUES (?,?,'Chung','expense',1,1)`, group, profileA)
  run(`INSERT INTO categories (id,user_id,group_id,name,type,sort_order,is_default) VALUES (?,?,?,'Ăn uống','expense',1,1)`, food, profileA, group)
  run(`INSERT INTO assets (id,user_id,type,name,current_value) VALUES (?,?,'bank','VPB',1000000000),(?,?,'cash','Tiền mặt',1000000000)`, bank, profileA, cash, profileA)

  const count = (sql: string, ...args: any[]) => (sqlite.query(sql).get(...args) as any).n as number
  const txCount = () => count('SELECT COUNT(*) AS n FROM transactions')
  const savedCount = (profile = profileA) => count('SELECT COUNT(*) AS n FROM ai_messages WHERE user_id = ?', profile)
  const lastSaved = () => (sqlite.query('SELECT role, content FROM ai_messages WHERE user_id = ? ORDER BY rowid DESC LIMIT 2').all(profileA) as any[]).reverse()
  const ask = async (text: string, script: any[]) => {
    scripted.push(...script)
    const reply = await runAgent({ authUserId: authA, text, channel: 'cli' })
    assert.equal(scripted.length, 0, `mock responses left over for "${text}"`)
    return reply
  }
  const INVITES_RESEND = /thử lại|chia nhỏ|nhắn lại|nói rõ hơn|gửi lại giúp/i
  const coffee: [string, unknown] = ['create_transaction', { type: 'expense', amountVnd: 45000, categoryId: food, note: 'Cà phê' }]

  /** Câu trả lời đúng sự thật + lượt được lưu đủ 2 dòng kèm ghi chú hành động. */
  const assertHonest = (label: string, userText: string, reply: string, savedBefore: number, toolName: string, ...patterns: RegExp[]) => {
    for (const pattern of patterns) assert.match(reply, pattern, `${label}: reply must describe what was done`)
    assert.doesNotMatch(reply, INVITES_RESEND, `${label}: reply must not invite the user to resend`)
    assert.doesNotMatch(reply, /Hệ thống ghi nhận/, `${label}: action note must stay hidden`)
    assert.equal(savedCount(), savedBefore + 2, `${label}: turn must be saved`)
    const [user, assistant] = lastSaved()
    assert.equal(user.role, 'user')
    assert.equal(user.content, userText)
    assert.equal(assistant.role, 'assistant')
    assert(assistant.content.startsWith(reply), `${label}: saved text must be what the user saw`)
    assert(assistant.content.includes(`${toolName} thành công`), `${label}: saved text must carry the action note`)
  }

  // ─── 1. create_transaction thành công rồi API lỗi ───
  let before = savedCount()
  const first = await ask('cà phê 45k', [callTools(coffee), FAIL])
  assertHonest('create', 'cà phê 45k', first, before, 'create_transaction', /45\.000đ/, /Ăn uống/)
  assert.equal(txCount(), 1)
  assert.equal(savedCount(profileB), 0, 'turn must be saved for its owner only')

  // Lượt sau: model nhìn thấy lượt vừa rồi trong lịch sử.
  await ask('ghi chưa vậy?', [say('Rồi nhé.')])
  const sent = JSON.stringify(requests.at(-1).messages)
  assert.match(sent, /cà phê 45k/)
  assert.match(sent, /create_transaction thành công/)
  assert.equal(txCount(), 1)

  // ─── 2. Các tool ghi khác ───
  before = savedCount()
  const transfer = await ask('rút 2 củ', [
    callTools(['create_transfer', { fromAccountId: `asset-${bank}`, toAccountId: `asset-${cash}`, amountVnd: 2_000_000 }]), FAIL,
  ])
  assertHonest('transfer', 'rút 2 củ', transfer, before, 'create_transfer', /2\.000\.000đ/, /VPB/, /Tiền mặt/)

  before = savedCount()
  const undone = await ask('hoàn tác', [callTools(['undo_last_action', {}]), FAIL])
  assertHonest('undo', 'hoàn tác', undone, before, 'undo_last_action', /hoàn tác/i, /2\.000\.000đ/)
  assert.equal(txCount(), 1)

  before = savedCount()
  const remembered = await ask('nhớ là lương về ngày 5', [callTools(['remember_fact', { content: 'Lương về ngày 5' }]), FAIL])
  assertHonest('remember', 'nhớ là lương về ngày 5', remembered, before, 'remember_fact', /nhớ/i, /Lương về ngày 5/)

  const factId = (sqlite.query('SELECT id FROM ai_user_facts').get() as any).id
  before = savedCount()
  const forgotten = await ask('quên ngày lương đi', [callTools(['forget_fact', { factId }]), FAIL])
  assertHonest('forget', 'quên ngày lương đi', forgotten, before, 'forget_fact', /quên/i, /Lương về ngày 5/)

  // ─── 3. Ghi được một phần: chỉ kể khoản thành công và nói rõ phần còn lại chưa ghi ───
  before = savedCount()
  const partial = await ask('ăn sáng 30k, xăng 50k', [
    callTools(
      ['create_transaction', { type: 'expense', amountVnd: 30000, categoryId: food }],
      ['create_transaction', { type: 'expense', amountVnd: 50000, categoryId: 'khong-ton-tai' }],
    ), FAIL,
  ])
  assertHonest('partial', 'ăn sáng 30k, xăng 50k', partial, before, 'create_transaction', /30\.000đ/, /chưa/i)
  assert.doesNotMatch(partial, /50\.000/, 'a failed write must not be reported as done')
  assert.equal(txCount(), 2)

  // ─── 4. Lỗi ở lượt guard retry: lần đầu đã ghi thật nhưng nói thêm câu không có thật ───
  before = savedCount()
  const retry = await ask('cà phê 45k, nhớ là tôi thích cà phê', [
    callTools(coffee), say('Đã ghi: chi 45.000đ – Ăn uống. Đã ghi nhớ sở thích của bạn.'), FAIL,
  ])
  assertHonest('guard retry', 'cà phê 45k, nhớ là tôi thích cà phê', retry, before, 'create_transaction', /45\.000đ/)
  assert.doesNotMatch(retry, /đã ghi nhớ/i, 'must not claim the memory was saved')
  assert.equal(txCount(), 3)

  // ─── 5. Hết số vòng gọi tool sau khi đã ghi: không mời "chia nhỏ câu hỏi" ───
  before = savedCount()
  const exhausted = await ask('cà phê 45k rồi thống kê', [
    callTools(coffee), ...Array.from({ length: 5 }, () => callTools(['get_net_worth', {}])),
  ])
  assertHonest('max iterations', 'cà phê 45k rồi thống kê', exhausted, before, 'create_transaction', /45\.000đ/)
  assert.equal(txCount(), 4)

  // Model im lặng sau khi ghi: không trả "chưa hiểu ý bạn".
  before = savedCount()
  const silent = await ask('cà phê 45k nữa', [callTools(coffee), { content: [], stop_reason: 'end_turn' }])
  assertHonest('empty reply', 'cà phê 45k nữa', silent, before, 'create_transaction', /45\.000đ/)
  assert.equal(txCount(), 5)

  // ─── 6. Chưa ghi gì: giữ hành vi cũ (mời thử lại, không lưu) ───
  before = savedCount()
  assert.match(await ask('cà phê 45k', [FAIL]), /thử lại/)
  assert.match(await ask('tổng tài sản', [callTools(['get_net_worth', {}]), FAIL]), /thử lại/, 'read tools are not writes')
  assert.match(
    await ask('xăng 50k', [callTools(['create_transaction', { type: 'expense', amountVnd: 50000, categoryId: 'khong-ton-tai' }]), FAIL]),
    /thử lại/,
    'a failed write is not a write',
  )
  assert.equal(savedCount(), before, 'turns without any write must not be saved when they fail')
  assert.equal(txCount(), 5)

  // Lượt bình thường không đổi: trả nguyên câu của model.
  assert.equal(await ask('cà phê 45k', [callTools(coffee), say('Đã ghi: chi 45.000đ – Ăn uống.')]), 'Đã ghi: chi 45.000đ – Ăn uống.')

  // ─── 7. B17: chuyển tiền cho người khác đã ghi là khoản chi thì không hỏi lại model, không ghi lần hai ───
  const gift: [string, unknown] = ['create_transaction', { type: 'expense', amountVnd: 2_000_000, categoryId: food, note: 'Cho mẹ' }]
  assert.equal(await ask('chuyển cho mẹ 2 củ', [callTools(gift), say('Đã chuyển 2.000.000đ cho mẹ.')]), 'Đã chuyển 2.000.000đ cho mẹ.')
  assert.equal(txCount(), 7)
  // Câu không đối chiếu được: lời nhắc gửi cho model nêu khoản đã ghi, không bảo ghi thêm.
  assert.equal(await ask('nộp học phí 2 củ', [callTools(gift), say('Đã nộp 2.000.000đ học phí.'), say('Đã ghi: chi 2.000.000đ – Ăn uống.')]), 'Đã ghi: chi 2.000.000đ – Ăn uống.')
  const nudge = requests.at(-1).messages.at(-1).content
  assert.match(JSON.stringify(nudge), /Chi 2\.000\.000đ - Ăn uống/)
  assert.doesNotMatch(JSON.stringify(nudge), /ngay bây giờ/)
  assert.equal(txCount(), 8)

  // ─── 8. E7: lỗi DB quanh lúc ghi. Người dùng chỉ được mời gửi lại khi thật sự chưa ghi gì. ───
  const balance = (id = cash) => count('SELECT current_value AS n FROM assets WHERE id = ?', id)
  const failInserts = (table: string) => sqlite.run(`CREATE TRIGGER broken BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'boom'); END`)
  const repair = () => sqlite.run('DROP TRIGGER broken')

  // Không lưu được lịch sử chat: giao dịch đã ghi, nên vẫn trả lời như thường thay vì ném lỗi.
  failInserts('ai_messages')
  before = savedCount()
  assert.equal(await ask('cà phê 45k', [callTools(coffee), say('Đã ghi: chi 45.000đ – Ăn uống.')]), 'Đã ghi: chi 45.000đ – Ăn uống.')
  assert.equal(txCount(), 9)
  assert.equal(savedCount(), before)
  repair()

  // Không ghi được nhật ký hành động: giao dịch cũng không được giữ lại, vì bot sẽ báo là chưa ghi.
  failInserts('ai_actions')
  const untouched = [txCount(), balance(), balance(bank)]
  assert.match(await ask('cà phê 45k', [callTools(coffee), FAIL]), /thử lại/)
  assert.match(await ask('rút 2 củ', [callTools(['create_transfer', { fromAccountId: `asset-${bank}`, toAccountId: `asset-${cash}`, amountVnd: 2_000_000 }]), FAIL]), /thử lại/)
  assert.deepEqual([txCount(), balance(), balance(bank)], untouched, 'a write the bot reports as failed must leave nothing behind')
  repair()

  // ─── 9. Q2: chi vượt số dư vẫn được ghi, và câu trả lời luôn có cảnh báo dù model không nhắc ───
  const WARNING = /số dư Tiền mặt đang âm/i
  const spend = (amountVnd: number): [string, unknown] => ['create_transaction', { type: 'expense', amountVnd, categoryId: food }]
  sqlite.run('UPDATE assets SET current_value = 10000000 WHERE id = ?', [cash]) // 100.000đ
  assert.equal(await ask('ăn 100k', [callTools(spend(100_000)), say('Đã ghi: chi 100.000đ.')]), 'Đã ghi: chi 100.000đ.', 'exactly zero is not negative')
  const overdrawn = await ask('ăn sáng 30k, xăng 50k', [callTools(spend(30_000), spend(50_000)), say('Đã ghi 2 khoản: 30.000đ và 50.000đ.')])
  assert(overdrawn.startsWith('Đã ghi 2 khoản: 30.000đ và 50.000đ.'))
  assert.match(overdrawn, WARNING)
  assert.match(overdrawn, /80\.000đ/, 'shows the balance after the last expense')
  assert.equal(overdrawn.match(/đang âm/g)?.length, 1, 'one warning per account')
  assert.equal(balance(), -8_000_000)
  assert(lastSaved()[1].content.startsWith(overdrawn), 'history keeps what the user saw')
  const failedLater = await ask('ăn 20k', [callTools(spend(20_000)), FAIL])
  assert.match(failedLater, /Chi 20\.000đ/)
  assert.match(failedLater, WARNING)
  // Số dư được bù trong cùng lượt thì không còn gì để cảnh báo.
  const topUp: [string, unknown] = ['create_transfer', { fromAccountId: `asset-${bank}`, toAccountId: `asset-${cash}`, amountVnd: 1_000_000 }]
  assert.doesNotMatch(await ask('ăn 20k rồi rút 1 củ', [callTools(spend(20_000)), callTools(topUp), say('Đã ghi và đã rút 1.000.000đ.')]), /đang âm/)
  assert.equal(balance(), 88_000_000)
  // Hoàn tác trong cùng lượt: khoản chi không còn.
  assert.doesNotMatch(await ask('ăn 2 củ, à thôi', [callTools(spend(2_000_000)), callTools(['undo_last_action', {}]), say('Đã hoàn tác.')]), /đang âm/)
  // Chỉ xem số liệu thì không cảnh báo.
  sqlite.run('UPDATE assets SET current_value = -5000000 WHERE id = ?', [cash])
  assert.equal(await ask('tổng tài sản', [callTools(['get_net_worth', {}]), say('Tổng tài sản ròng 1.000đ.')]), 'Tổng tài sản ròng 1.000đ.')

  console.log(JSON.stringify({ ok: true }))
  mock.stop(true)
  sqlite.close()
}

async function runIsolated() {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-ai-write-failure-'))
  const dbPath = join(directory, 'ai-test.db')
  const filePath = fileURLToPath(import.meta.url)
  const child = Bun.spawn(['bun', 'run', filePath], { cwd: dirname(dirname(dirname(filePath))), env: { ...process.env, DATABASE_URL: `file:${dbPath}`, NODE_ENV: 'test', [CHILD]: '1' }, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  try { assert.equal(exitCode, 0, `AI write failure child failed\n${stdout}\n${stderr}`); assert(stdout.includes('"ok":true')) } finally { rmSync(directory, { recursive: true, force: true }) }
}

if (process.env[CHILD] === '1') await runChild()
else {
  const { describe, expect, test } = await import('bun:test')
  const { finalizeReply } = await import('./guard')
  describe('agent after a successful write', () => {
    test('reports what was written and saves the turn when the model call fails afterwards', runIsolated, 20_000)

    test('a blocked claim does not hide a write that did succeed', () => {
      const log = [{ name: 'create_transaction', ok: true, refId: 'tx-1', summary: 'Đã ghi: Chi 2.000.000đ - Quà tặng' }]
      const reply = finalizeReply('Đã rút 2.000.000đ về tiền mặt.', log)
      expect(reply).toContain('Chi 2.000.000đ - Quà tặng')
      expect(reply).not.toMatch(/nhắn lại|gửi lại giúp/i)
      // Không có gì được ghi thì vẫn chặn như cũ.
      expect(finalizeReply('Đã chuyển 2.000.000đ cho mẹ.', [])).toMatch(/CHƯA chuyển/)
    })
  })
}
