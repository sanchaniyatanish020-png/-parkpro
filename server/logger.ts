import { env } from './env'

type LogLevel = 'info' | 'warn' | 'error'

export function logEvent(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  if (env.isProd) {
    process.stdout.write(`${JSON.stringify({ level, event, time: new Date().toISOString(), ...fields })}\n`)
    return
  }
  const details = Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : ''
  const message = `${new Date().toISOString()} ${level.toUpperCase()} ${event}${details}`
  if (level === 'error') console.error(message)
  else if (level === 'warn') console.warn(message)
  else console.info(message)
}
