import type { AuditLog, LedgerPayment, Pass, ScanEvent, WalkIn } from '@/types'

const DB_VERSION = 2
const STORES = ['passes', 'scans', 'walkins', 'logs', 'payments', 'metadata'] as const

let cacheIdentity: string | null = null
let dbName = 'parkpro-cache-v2-empty'
let dbPromise: Promise<IDBDatabase> | null = null
let activeDatabase: IDBDatabase | null = null

try {
  indexedDB.deleteDatabase('parkpro')
  indexedDB.deleteDatabase('parkpro-cache')
} catch {
  /* older browser or private mode — nothing to clean */
}

export function configureCacheIdentity(identity: string | null): void {
  const nextIdentity = identity?.trim() || null
  if (nextIdentity === cacheIdentity) return
  activeDatabase?.close()
  activeDatabase = null
  dbPromise = null
  cacheIdentity = nextIdentity
  const safeIdentity = (nextIdentity ?? 'empty').replace(/[^a-z0-9_-]/gi, '_')
  dbName = `parkpro-cache-v2-${safeIdentity}`
}

function openDatabase(): Promise<IDBDatabase> {
  if (!cacheIdentity) return Promise.reject(new Error('No authenticated cache identity'))
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      for (const store of STORES) {
        if (!database.objectStoreNames.contains(store)) {
          database.createObjectStore(store, { keyPath: store === 'metadata' ? 'key' : 'id' })
        }
      }
    }
    request.onsuccess = () => {
      activeDatabase = request.result
      activeDatabase.onversionchange = () => activeDatabase?.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
  return dbPromise
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDatabase().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(store, mode)
        const request = run(transaction.objectStore(store))
        request.onsuccess = () => resolve(request.result as T)
        request.onerror = () => reject(request.error)
      }),
  )
}

function getAll<T>(store: string): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>)
}

function replaceStore<T>(store: string, items: T[]): Promise<void> {
  return openDatabase().then(
    (database) =>
      new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(store, 'readwrite')
        const objectStore = transaction.objectStore(store)
        objectStore.clear()
        for (const item of items) objectStore.put(item)
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
      }),
  )
}

function clearStore(store: string): Promise<void> {
  return tx(store, 'readwrite', (s) => s.clear())
}

export const db = {
  getPasses: () => getAll<Pass>('passes'),
  putPass: (pass: Pass) => tx('passes', 'readwrite', (s) => s.put(pass)),
  deletePass: (id: string) => tx('passes', 'readwrite', (s) => s.delete(id)),
  replacePasses: (passes: Pass[]) => replaceStore('passes', passes),

  getScans: () => getAll<ScanEvent>('scans'),
  putScan: (scan: ScanEvent) => tx('scans', 'readwrite', (s) => s.put(scan)),
  replaceScans: (scans: ScanEvent[]) => replaceStore('scans', scans),

  getWalkIns: () => getAll<WalkIn>('walkins'),
  putWalkIn: (entry: WalkIn) => tx('walkins', 'readwrite', (s) => s.put(entry)),
  replaceWalkIns: (walkins: WalkIn[]) => replaceStore('walkins', walkins),

  getLogs: () => getAll<AuditLog>('logs'),
  putLog: (log: AuditLog) => tx('logs', 'readwrite', (s) => s.put(log)),
  clearLogs: () => clearStore('logs'),
  replaceLogs: (logs: AuditLog[]) => replaceStore('logs', logs),

  getPayments: () => getAll<LedgerPayment>('payments'),
  putPayment: (payment: LedgerPayment) => tx('payments', 'readwrite', (s) => s.put(payment)),
  replacePayments: (payments: LedgerPayment[]) => replaceStore('payments', payments),

  getMeta: async <T>(key: string) => {
    const row = await tx<{ key: string; value: T } | undefined>('metadata', 'readonly', (s) => s.get(key) as IDBRequest<{ key: string; value: T } | undefined>)
    return row?.value
  },
  putMeta: <T>(key: string, value: T) => tx('metadata', 'readwrite', (s) => s.put({ key, value })),

  clearAll: async () => {
    await Promise.all(STORES.map(clearStore))
  },
}
