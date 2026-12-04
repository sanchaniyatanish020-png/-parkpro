import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const source = resolve(process.argv[2] ?? process.env.DB_PATH ?? 'data/parkpro.db')
const backupDir = resolve(process.argv[3] ?? process.env.BACKUP_DIR ?? 'backups')
const retention = Math.max(1, Number(process.env.BACKUP_RETENTION ?? 14) || 14)

if (!existsSync(source) || !statSync(source).isFile()) {
  throw new Error(`Source database does not exist: ${source}`)
}

mkdirSync(backupDir, { recursive: true })

const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
const target = join(backupDir, `parkpro-${timestamp}.sqlite`)
const sourceDb = new DatabaseSync(source, { readOnly: true })
try {
  const sourceCheck = sourceDb.prepare('PRAGMA quick_check').get()
  if (String(sourceCheck?.quick_check) !== 'ok') throw new Error('Source database failed quick_check')
  sourceDb.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
} finally {
  sourceDb.close()
}

const backupDb = new DatabaseSync(target, { readOnly: true })
try {
  const backupCheck = backupDb.prepare('PRAGMA quick_check').get()
  if (String(backupCheck?.quick_check) !== 'ok') throw new Error(`Backup failed quick_check: ${target}`)
} finally {
  backupDb.close()
}

const backups = readdirSync(backupDir)
  .filter((name) => /^parkpro-\d{4}-\d{2}-\d{2}T.*\.sqlite$/.test(name))
  .sort()
for (const name of backups.slice(0, Math.max(0, backups.length - retention))) {
  unlinkSync(join(backupDir, name))
}

console.log(target)
