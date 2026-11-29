import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const source = resolve(process.argv[2] ?? process.env.DB_PATH ?? 'data/parkpro.db')
const backupDir = resolve(process.argv[3] ?? process.env.BACKUP_DIR ?? 'backups')
const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
const target = join(backupDir, `parkpro-${timestamp}.sqlite`)

mkdirSync(backupDir, { recursive: true })

const db = new DatabaseSync(source)
try {
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
} finally {
  db.close()
}

console.log(target)
