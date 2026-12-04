import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

interface Migration {
  version: number
  name: string
  run: (database: DatabaseSync) => void
}

function ensureColumn(database: DatabaseSync, table: string, name: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  if (!columns.some((column) => column.name === name)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
  }
}

const baseline = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
    name TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    permissions TEXT,
    hourly_rate REAL NOT NULL DEFAULT 0,
    monthly_salary REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS site (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL,
    capacity INTEGER NOT NULL DEFAULT 120,
    monthly_rate INTEGER NOT NULL DEFAULT 1800,
    rate_car INTEGER NOT NULL DEFAULT 1800,
    rate_suv INTEGER NOT NULL DEFAULT 1800,
    rate_bike INTEGER NOT NULL DEFAULT 1200,
    rate_ev INTEGER NOT NULL DEFAULT 1800,
    upi_id TEXT NOT NULL DEFAULT '',
    upi_name TEXT NOT NULL DEFAULT '',
    reminders_enabled INTEGER NOT NULL DEFAULT 0,
    reminder_days INTEGER NOT NULL DEFAULT 3,
    whatsapp_template TEXT NOT NULL DEFAULT '',
    whatsapp_lang TEXT NOT NULL DEFAULT 'en',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS passes (
    id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    vehicle TEXT NOT NULL,
    vehicle_type TEXT NOT NULL,
    plan TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    amount REAL NOT NULL,
    payment_mode TEXT NOT NULL DEFAULT 'cash',
    transaction_id TEXT,
    collected_by TEXT,
    collected_by_username TEXT,
    slot TEXT,
    photo TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_passes_token ON passes(token);
  CREATE INDEX IF NOT EXISTS idx_passes_vehicle ON passes(vehicle);
  CREATE INDEX IF NOT EXISTS idx_passes_end ON passes(end_date);

  CREATE TABLE IF NOT EXISTS pass_reminders (
    id TEXT PRIMARY KEY,
    pass_id TEXT NOT NULL REFERENCES passes(id) ON DELETE CASCADE,
    end_date TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('manual', 'whatsapp', 'click_to_chat')),
    status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'opened', 'skipped')),
    reminder_type TEXT NOT NULL DEFAULT 'expiring',
    message TEXT NOT NULL DEFAULT '',
    error TEXT,
    at TEXT NOT NULL,
    by_name TEXT,
    by_username TEXT,
    UNIQUE(pass_id, end_date, reminder_type)
  );
  CREATE INDEX IF NOT EXISTS idx_reminders_at ON pass_reminders(at);
  CREATE INDEX IF NOT EXISTS idx_reminders_pass ON pass_reminders(pass_id, end_date);

  CREATE TABLE IF NOT EXISTS scans (
    id TEXT PRIMARY KEY,
    pass_id TEXT,
    token TEXT,
    name TEXT,
    phone TEXT,
    vehicle TEXT,
    photo TEXT,
    direction TEXT NOT NULL,
    outcome TEXT NOT NULL,
    at TEXT NOT NULL,
    source TEXT NOT NULL,
    synced INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS idx_scans_at ON scans(at);
  CREATE INDEX IF NOT EXISTS idx_scans_pass ON scans(pass_id);

  CREATE TABLE IF NOT EXISTS walkins (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    vehicle TEXT,
    vehicle_type TEXT NOT NULL,
    photo TEXT,
    amount REAL NOT NULL,
    payment_mode TEXT NOT NULL DEFAULT 'cash',
    transaction_id TEXT,
    collected_by TEXT,
    collected_by_username TEXT,
    at TEXT NOT NULL,
    synced INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS idx_walkins_at ON walkins(at);

  CREATE TABLE IF NOT EXISTS logs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    at TEXT NOT NULL,
    level TEXT NOT NULL,
    meta TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_logs_at ON logs(at);

  CREATE TABLE IF NOT EXISTS employee_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    login_at TEXT NOT NULL,
    logout_at TEXT,
    notes TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_emp_sessions_user ON employee_sessions(user_id, login_at);

  CREATE TABLE IF NOT EXISTS employee_leaves (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    leave_date TEXT NOT NULL,
    leave_type TEXT NOT NULL DEFAULT 'full' CHECK (leave_type IN ('full', 'half')),
    status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
    reason TEXT,
    created_by TEXT,
    reviewed_by TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, leave_date)
  );
  CREATE INDEX IF NOT EXISTS idx_emp_leaves_user ON employee_leaves(user_id, leave_date);

  CREATE TABLE IF NOT EXISTS login_lockouts (
    account_key TEXT PRIMARY KEY,
    failed_count INTEGER NOT NULL DEFAULT 0,
    last_failed_at TEXT,
    locked_until TEXT,
    last_success_at TEXT,
    last_ip TEXT
  );

  CREATE TABLE IF NOT EXISTS login_events (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    user_id TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed', 'locked')),
    ip TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_login_events_at ON login_events(at);
`

const migrations: Migration[] = [
  {
    version: 1,
    name: 'baseline',
    run: (database) => {
      database.exec(baseline)
      ensureColumn(database, 'users', 'active', 'INTEGER NOT NULL DEFAULT 1')
      ensureColumn(database, 'users', 'permissions', 'TEXT')
      ensureColumn(database, 'users', 'hourly_rate', 'REAL NOT NULL DEFAULT 0')
      ensureColumn(database, 'users', 'monthly_salary', 'REAL NOT NULL DEFAULT 0')
      ensureColumn(database, 'passes', 'payment_mode', "TEXT NOT NULL DEFAULT 'cash'")
      ensureColumn(database, 'passes', 'transaction_id', 'TEXT')
      ensureColumn(database, 'passes', 'collected_by', 'TEXT')
      ensureColumn(database, 'passes', 'collected_by_username', 'TEXT')
      ensureColumn(database, 'walkins', 'payment_mode', "TEXT NOT NULL DEFAULT 'cash'")
      ensureColumn(database, 'walkins', 'transaction_id', 'TEXT')
      ensureColumn(database, 'walkins', 'collected_by', 'TEXT')
      ensureColumn(database, 'walkins', 'collected_by_username', 'TEXT')
      ensureColumn(database, 'employee_leaves', 'status', "TEXT NOT NULL DEFAULT 'approved'")
      ensureColumn(database, 'employee_leaves', 'reviewed_by', 'TEXT')
      ensureColumn(database, 'employee_leaves', 'reviewed_at', 'TEXT')
      ensureColumn(database, 'site', 'monthly_rate', 'INTEGER NOT NULL DEFAULT 1800')
      ensureColumn(database, 'site', 'rate_car', 'INTEGER NOT NULL DEFAULT 1800')
      ensureColumn(database, 'site', 'rate_suv', 'INTEGER NOT NULL DEFAULT 1800')
      ensureColumn(database, 'site', 'rate_bike', 'INTEGER NOT NULL DEFAULT 1200')
      ensureColumn(database, 'site', 'rate_ev', 'INTEGER NOT NULL DEFAULT 1800')
      ensureColumn(database, 'site', 'upi_id', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(database, 'site', 'upi_name', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(database, 'site', 'reminders_enabled', 'INTEGER NOT NULL DEFAULT 0')
      ensureColumn(database, 'site', 'reminder_days', 'INTEGER NOT NULL DEFAULT 3')
      ensureColumn(database, 'site', 'whatsapp_template', "TEXT NOT NULL DEFAULT ''")
      ensureColumn(database, 'site', 'whatsapp_lang', "TEXT NOT NULL DEFAULT 'en'")
      ensureColumn(database, 'pass_reminders', 'reminder_type', "TEXT NOT NULL DEFAULT 'expiring'")
    },
  },
  {
    version: 2,
    name: 'auth_sessions',
    run: (database) => {
      ensureColumn(database, 'users', 'token_version', 'INTEGER NOT NULL DEFAULT 0')
      database.exec(`
        CREATE TABLE IF NOT EXISTS auth_sessions (
          jti TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);
      `)
    },
  },
  {
    version: 3,
    name: 'payment_ledger',
    run: (database) => {
      ensureColumn(database, 'passes', 'deleted_at', 'TEXT')
      database.exec(`
        CREATE TABLE IF NOT EXISTS payments (
          id TEXT PRIMARY KEY,
          pass_id TEXT REFERENCES passes(id) ON DELETE SET NULL,
          source_type TEXT NOT NULL CHECK (source_type IN ('pass', 'renewal', 'walkin', 'adjustment')),
          source_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('payment', 'reversal')),
          amount_minor INTEGER NOT NULL CHECK (amount_minor <> 0),
          payment_mode TEXT NOT NULL DEFAULT 'cash',
          transaction_id TEXT,
          collected_by TEXT,
          collected_by_username TEXT,
          collected_by_user_id TEXT,
          occurred_at TEXT NOT NULL,
          captured_at TEXT NOT NULL,
          received_at TEXT NOT NULL,
          origin TEXT NOT NULL CHECK (origin IN ('server', 'offline_sync', 'legacy_reconstruction')),
          note TEXT,
          UNIQUE(source_type, source_id, kind)
        );
        CREATE INDEX IF NOT EXISTS idx_payments_occurred ON payments(occurred_at);
        CREATE INDEX IF NOT EXISTS idx_payments_pass ON payments(pass_id);
        CREATE INDEX IF NOT EXISTS idx_payments_collector ON payments(collected_by_user_id);

        INSERT OR IGNORE INTO payments (
          id, pass_id, source_type, source_id, kind, amount_minor, payment_mode, transaction_id,
          collected_by, collected_by_username, collected_by_user_id, occurred_at, captured_at, received_at, origin
        )
        SELECT
          'legacy_p_' || p.id, p.id, 'pass', p.id, 'payment', CAST(ROUND(p.amount * 100) AS INTEGER),
          p.payment_mode, p.transaction_id, p.collected_by, p.collected_by_username,
          (SELECT id FROM users WHERE LOWER(username) = LOWER(p.collected_by_username) LIMIT 1),
          p.created_at, p.created_at, p.created_at, 'legacy_reconstruction'
        FROM passes p
        WHERE p.amount > 0;

        INSERT OR IGNORE INTO payments (
          id, source_type, source_id, kind, amount_minor, payment_mode, transaction_id,
          collected_by, collected_by_username, collected_by_user_id, occurred_at, captured_at, received_at, origin
        )
        SELECT
          'legacy_w_' || w.id, 'walkin', w.id, 'payment', CAST(ROUND(w.amount * 100) AS INTEGER),
          w.payment_mode, w.transaction_id, w.collected_by, w.collected_by_username,
          (SELECT id FROM users WHERE LOWER(username) = LOWER(w.collected_by_username) LIMIT 1),
          w.at, w.at, w.at, 'legacy_reconstruction'
        FROM walkins w
        WHERE w.amount > 0;

        CREATE TRIGGER IF NOT EXISTS payments_no_update
        BEFORE UPDATE ON payments
        BEGIN
          SELECT RAISE(ABORT, 'payments are append-only');
        END;
        CREATE TRIGGER IF NOT EXISTS payments_no_delete
        BEFORE DELETE ON payments
        BEGIN
          SELECT RAISE(ABORT, 'payments are append-only');
        END;
      `)
    },
  },
  {
    version: 4,
    name: 'offline_receipt_time',
    run: (database) => {
      ensureColumn(database, 'scans', 'received_at', 'TEXT')
      ensureColumn(database, 'walkins', 'received_at', 'TEXT')
      database.exec('UPDATE scans SET received_at = at WHERE received_at IS NULL')
      database.exec('UPDATE walkins SET received_at = at WHERE received_at IS NULL')
    },
  },
  {
    version: 5,
    name: 'pass_payment_tracking',
    run: (database) => {
      ensureColumn(database, 'passes', 'payment_status', "TEXT NOT NULL DEFAULT 'paid'")
      ensureColumn(database, 'passes', 'paid_amount', 'REAL NOT NULL DEFAULT 0')
      database.exec("UPDATE passes SET paid_amount = amount WHERE paid_amount = 0 AND amount > 0 AND payment_status = 'paid'")
    },
  },
  {
    version: 6,
    name: 'pass_company_name',
    run: (database) => {
      ensureColumn(database, 'passes', 'company_name', 'TEXT')
    },
  },
]

export function runMigrations(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `)

  for (const migration of migrations) {
    const applied = database.prepare('SELECT checksum FROM schema_migrations WHERE version = ?').get(migration.version) as
      | { checksum: string }
      | undefined
    const checksum = createHash('sha256').update(`${migration.name}:${migration.run.toString()}`).digest('hex')
    if (applied) {
      if (applied.checksum !== checksum) {
        throw new Error(`Migration ${migration.version} checksum changed; restore a matching release before starting`)
      }
      continue
    }

    database.exec('BEGIN IMMEDIATE')
    try {
      migration.run(database)
      database
        .prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
        .run(migration.version, migration.name, checksum, new Date().toISOString())
      database.exec('COMMIT')
    } catch (error) {
      try {
        database.exec('ROLLBACK')
      } catch {
        // Preserve the migration failure.
      }
      throw error
    }
  }
}
