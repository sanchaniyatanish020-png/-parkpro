import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { runMigrations } from '../server/migrate'

test('migrations are idempotent, verified, and protect the ledger', () => {
  const directory = mkdtempSync(join(tmpdir(), 'parkpro-migrations-'))
  const database = new DatabaseSync(join(directory, 'test.db'))
  try {
    runMigrations(database)
    runMigrations(database)

    const versions = database.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]
    assert.deepEqual(versions.map((row) => row.version), [1, 2, 3, 4])
    assert.equal(String(database.prepare('PRAGMA integrity_check').get()?.integrity_check), 'ok')

    database.prepare(`
      INSERT INTO payments (
        id, source_type, source_id, kind, amount_minor, payment_mode,
        occurred_at, captured_at, received_at, origin
      ) VALUES ('pay_test', 'adjustment', 'adjustment_test', 'payment', 100, 'cash', ?, ?, ?, 'server')
    `).run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString())

    assert.throws(() => database.prepare("UPDATE payments SET note = 'changed' WHERE id = 'pay_test'").run(), /append-only/)
    assert.throws(() => database.prepare("DELETE FROM payments WHERE id = 'pay_test'").run(), /append-only/)

    database.prepare("UPDATE schema_migrations SET checksum = 'tampered' WHERE version = 1").run()
    assert.throws(() => runMigrations(database), /checksum changed/)
  } finally {
    database.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
