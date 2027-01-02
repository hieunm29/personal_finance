import { expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runMigrations } from './migrate'

/** A6, A7: dữ liệu có trước bản sửa phải có mốc ban đầu, để lần đổi giá trị đầu tiên không thành cú nhảy giả. */
const MIGRATION = '0007_asset_history_baseline.sql'

/** DB đã chạy hết migration, nạp dữ liệu cũ, rồi chạy lại riêng migration này trên dữ liệu đó. */
function migrateExistingData(seed: (database: Database) => void, check: (database: Database) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'pf-history-migration-'))
  const path = join(directory, 'app.db')
  try {
    runMigrations(path)
    const before = new Database(path)
    before.run("INSERT INTO user_profiles (id,auth_user_id) VALUES ('p','auth')")
    before.run("INSERT INTO category_groups (id,user_id,name,type) VALUES ('g','p','Chi','expense')")
    before.run("INSERT INTO categories (id,user_id,group_id,name,type) VALUES ('c','p','g','Nhà','expense')")
    seed(before)
    before.query('DELETE FROM _pf_migrations WHERE name = ?').run(MIGRATION)
    before.close()
    expect(runMigrations(path).applied).toEqual([MIGRATION])
    const after = new Database(path)
    check(after)
    after.close()
  } finally { rmSync(directory, { recursive: true, force: true }) }
}

const addAsset = (database: Database, id: string, value: number, createdAt: string) =>
  database.query("INSERT INTO assets (id,user_id,type,name,current_value,created_at) VALUES (?,'p','bank',?,?,?)").run(id, id, value, createdAt)
const addHistory = (database: Database, id: string, assetId: string, date: string, value: number, createdAt: string) =>
  database.query('INSERT INTO asset_history (id,asset_id,date,value,created_at) VALUES (?,?,?,?,?)').run(id, assetId, date, value, createdAt)
const addTransaction = (database: Database, id: string, assetId: string, date: string, templateId: string | null) =>
  database.query("INSERT INTO transactions (id,user_id,type,amount,category_id,asset_id,recurring_template_id,date) VALUES (?,'p','expense',100,'c',?,?,?)").run(id, assetId, templateId, date)
const historyOf = (database: Database, assetId: string) =>
  database.query('SELECT date, value FROM asset_history WHERE asset_id = ? ORDER BY date, created_at, rowid').all(assetId) as { date: string; value: number }[]

test('A6 an asset without history gets its current value on the day it was created (Vietnam time)', () => migrateExistingData(
  (database) => {
    addAsset(database, 'plain', 5000, '2026-03-10 03:00:00')
    addAsset(database, 'late-evening', 7000, '2026-03-31 18:30:00') // 01:30 ngày 01/04 giờ VN
  },
  (database) => {
    expect(historyOf(database, 'plain')).toEqual([{ date: '2026-03-10', value: 5000 }])
    expect(historyOf(database, 'late-evening')).toEqual([{ date: '2026-04-01', value: 7000 }])
    const ids = database.query('SELECT id FROM asset_history').all() as { id: string }[]
    expect(new Set(ids.map((row) => row.id)).size).toBe(2)
  },
))

test('A6 history that starts months after creation is extended back with its first known value', () => migrateExistingData(
  (database) => {
    addAsset(database, 'bank', 9000, '2026-01-10 03:00:00')
    addHistory(database, 'h1', 'bank', '2026-03-05', 8000, '2026-03-05 03:00:00')
    addHistory(database, 'h2', 'bank', '2026-04-05', 9000, '2026-04-05 03:00:00')
  },
  (database) => expect(historyOf(database, 'bank')).toEqual([
    { date: '2026-01-10', value: 8000 }, { date: '2026-03-05', value: 8000 }, { date: '2026-04-05', value: 9000 },
  ]),
))

test('A6 an asset whose history already covers the month it was created in is left alone', () => migrateExistingData(
  (database) => {
    addAsset(database, 'bank', 9000, '2026-01-10 03:00:00')
    addHistory(database, 'h1', 'bank', '2026-01-25', 9000, '2026-01-25 03:00:00')
  },
  (database) => expect(historyOf(database, 'bank')).toEqual([{ date: '2026-01-25', value: 9000 }]),
))

test('A6 a value edited without history is recorded on the day of the last edit', () => migrateExistingData(
  (database) => {
    for (const id of ['edited', 'changed-since']) {
      addAsset(database, id, 9000, '2026-01-10 03:00:00')
      addHistory(database, `${id}-1`, id, '2026-01-10', 4000, '2026-01-10 03:00:00')
    }
    addHistory(database, 'late', 'changed-since', '2026-04-02', 5000, '2026-04-02 03:00:00')
    database.run("UPDATE assets SET updated_at = '2026-03-15 03:00:00'")
  },
  (database) => {
    expect(historyOf(database, 'edited')).toEqual([{ date: '2026-01-10', value: 4000 }, { date: '2026-03-15', value: 9000 }])
    // Mốc mới phải là mốc cuối cùng, không chen vào trước mốc đã có.
    expect(historyOf(database, 'changed-since').at(-1)).toEqual({ date: '2026-04-02', value: 9000 })
  },
))

test('A7 balances that a recurring catch-up wrote into past months move to the day they were written', () => migrateExistingData(
  (database) => {
    addAsset(database, 'bank', 6900, '2026-01-10 03:00:00')
    addHistory(database, 'h0', 'bank', '2026-01-10', 10000, '2026-01-10 03:00:00')
    addHistory(database, 'h1', 'bank', '2026-02-20', 4000, '2026-02-20 03:00:00')
    // Ngày 31/03 mới chạy bù kỳ tháng 1 và tháng 2.
    addTransaction(database, 't1', 'bank', '2026-01-31', 'template')
    addTransaction(database, 't2', 'bank', '2026-02-28', 'template')
    addHistory(database, 'h2', 'bank', '2026-01-31', 8000, '2026-03-31 03:00:00')
    addHistory(database, 'h3', 'bank', '2026-02-28', 7000, '2026-03-31 03:00:00')
    // Kỳ ghi đúng ngày, kể cả khi created_at theo UTC còn là hôm trước.
    addTransaction(database, 't4', 'bank', '2026-04-30', 'template')
    addHistory(database, 'h4', 'bank', '2026-04-30', 6900, '2026-04-29 17:30:00')
  },
  (database) => {
    expect(historyOf(database, 'bank')).toEqual([
      { date: '2026-01-10', value: 10000 }, { date: '2026-02-20', value: 4000 },
      { date: '2026-03-31', value: 8000 }, { date: '2026-03-31', value: 7000 }, { date: '2026-04-30', value: 6900 },
    ])
    expect(database.query('SELECT date FROM transactions ORDER BY date').all()).toEqual([{ date: '2026-01-31' }, { date: '2026-02-28' }, { date: '2026-04-30' }])
  },
))

test('A7 other past-dated history is not touched', () => migrateExistingData(
  (database) => {
    addAsset(database, 'bank', 5000, '2026-01-10 03:00:00')
    addHistory(database, 'h1', 'bank', '2026-01-05', 5000, '2026-03-31 03:00:00')
    addTransaction(database, 't1', 'bank', '2026-01-05', null)
  },
  (database) => expect(historyOf(database, 'bank')).toEqual([{ date: '2026-01-05', value: 5000 }]),
))
