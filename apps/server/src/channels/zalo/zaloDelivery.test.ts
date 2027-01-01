import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Zalo treo không được làm kẹt hàng đợi (B18); lỗi DB lúc chống trùng không được nuốt tin (B19). */
const CHILD = 'PF_ZALO_DELIVERY_CHILD'

function applyMigrations(sqlite: any) {
  const directory = fileURLToPath(new URL('../../db/migrations/', import.meta.url))
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    for (const statement of readFileSync(join(directory, file), 'utf8').split('--> statement-breakpoint')) if (statement.trim()) sqlite.run(statement)
  }
}

async function runChild() {
  const { sqlite } = await import('../../db')
  applyMigrations(sqlite)
  sqlite.run(`INSERT INTO user_profiles (id,auth_user_id,currency,theme) VALUES ('pa','auth-a','VND','system')`)
  sqlite.run(`INSERT INTO zalo_links (id,user_id,zalo_user_id) VALUES ('l','pa','zalo-1')`)
  const { createZaloWebhook } = await import('./webhook')
  const sent: string[] = []
  const handled: string[] = []
  const { route, waitIdle } = createZaloWebhook({
    runAgent: async ({ text }) => { handled.push(text); return 'xong' },
    sendMessage: async (_chatId, text) => { sent.push(text) },
    sendTyping: async () => {},
    secret: () => 's',
  })
  const post = async (id: string, text: string) => {
    const response = await route.request('/', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-bot-api-secret-token': 's' },
      body: JSON.stringify({ event_name: 'message.text.received', message: { message_id: id, text, from: { id: 'zalo-1' }, chat: { id: 'zalo-1' } } }),
    })
    await waitIdle()
    return response.status
  }

  assert.equal(await post('m1', 'một'), 200)
  assert.equal(await post('m1', 'một'), 200)
  assert.deepEqual([handled, sent], [['một'], ['xong']], 'a real duplicate is ignored silently')

  sqlite.run('ALTER TABLE zalo_processed_messages RENAME TO hidden')
  // 200: Zalo không gửi lại, chỉ người dùng gửi lại, nên một tin không bị ghi hai lần.
  assert.equal(await post('m2', 'hai'), 200)
  assert.deepEqual(handled, ['một'], 'without duplicate protection the message must not be processed')
  assert.equal(sent.length, 2, 'the user is told')
  assert.match(sent[1], /chưa xử lý được/i)
  assert.match(sent[1], /gửi lại/)

  sqlite.run('ALTER TABLE hidden RENAME TO zalo_processed_messages')
  assert.equal(await post('m3', 'hai'), 200)
  assert.deepEqual([handled, sent.at(-1)], [['một', 'hai'], 'xong'], 'sending it again works after the database recovers')
  console.log(JSON.stringify({ ok: true }))
  sqlite.close()
}

async function runIsolated() {
  const directory = mkdtempSync(join(tmpdir(), 'personal-finance-zalo-delivery-'))
  const filePath = fileURLToPath(import.meta.url)
  const child = Bun.spawn(['bun', 'run', filePath], { cwd: dirname(dirname(dirname(dirname(filePath)))), env: { ...process.env, DATABASE_URL: `file:${join(directory, 'test.db')}`, NODE_ENV: 'test', [CHILD]: '1' }, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  try { assert.equal(exitCode, 0, `${stdout}\n${stderr}`); assert(stdout.includes('"ok":true')) } finally { rmSync(directory, { recursive: true, force: true }) }
}

if (process.env[CHILD] === '1') await runChild()
else {
  const { describe, expect, test } = await import('bun:test')
  const { sendMessage, sendTyping } = await import('./zaloClient')
  describe('Zalo delivery', () => {
    test('B18 calls to Zalo give up when Zalo never answers', async () => {
      const hanging = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) })
      const env = { token: process.env.ZALO_BOT_TOKEN, base: process.env.ZALO_API_BASE }
      const realTimeout = AbortSignal.timeout
      const limits: number[] = []
      process.env.ZALO_BOT_TOKEN = 'token'
      process.env.ZALO_API_BASE = `http://localhost:${hanging.port}`
      // Rút ngắn thời gian chờ thật để test chạy nhanh, nhưng ghi lại giới hạn mà code yêu cầu.
      AbortSignal.timeout = (ms) => { limits.push(ms); return realTimeout.call(AbortSignal, 50) }
      const settled = (promise: Promise<unknown>) => Promise.race([promise.then(() => 'resolved', () => 'rejected'), Bun.sleep(2_000).then(() => 'stuck')])
      try {
        expect(await settled(sendMessage('chat', 'xin chào'))).toBe('rejected')
        expect(await settled(sendTyping('chat'))).toBe('resolved') // "đang soạn tin" lỗi thì bỏ qua, vẫn trả lời tiếp
        expect(limits).toHaveLength(2)
        for (const limit of limits) expect(limit >= 5_000 && limit <= 30_000).toBe(true)
      } finally {
        AbortSignal.timeout = realTimeout
        for (const [key, value] of [['ZALO_BOT_TOKEN', env.token], ['ZALO_API_BASE', env.base]] as const) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
        hanging.stop(true)
      }
    })

    test('B19 a database error is not treated as a duplicate message', runIsolated, 20_000)
  })
}
