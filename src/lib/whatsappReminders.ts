import type { Pass, ReminderWindowType } from '@/types'
import { dictionaries } from '@/lib/i18n'
import { formatDate } from '@/lib/utils'

export interface WhatsappCustomerItem {
  pass: Pass
  windowType: ReminderWindowType
  daysRemaining: number
  phoneValid: boolean
  formattedPhone: string
  message: string
  waUrl: string | null
}

/** Format Indian phone number as 91XXXXXXXXXX or null if invalid */
export function formatWhatsappPhone(raw: string): string | null {
  if (!raw) return null
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `91${digits}`
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return digits
  }
  if (digits.length === 11 && digits.startsWith('0') && /^[6-9]\d{9}$/.test(digits.slice(1))) {
    return `91${digits.slice(1)}`
  }
  return null
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000
const DAY_MS = 86_400_000

function istDayKey(value: string | Date): number {
  const shifted = new Date(new Date(value).getTime() + IST_OFFSET_MS)
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate())
}

/** Calculate calendar day difference between now and pass endDate in IST */
export function getExpiryDaysRemaining(endDate: string, now: Date = new Date()): number {
  return Math.round((istDayKey(endDate) - istDayKey(now)) / DAY_MS)
}

export function classifyExpiryWindow(daysRemaining: number): ReminderWindowType | null {
  if (daysRemaining < 0) return 'expired'
  if (daysRemaining === 0) return 'today'
  if (daysRemaining === 1) return '1_day'
  if (daysRemaining <= 3) return '3_days'
  return null
}

export function buildWhatsappTemplate(
  pass: Pass,
  windowType: ReminderWindowType,
  _siteName: string,
  _lang: 'en' | 'hi' | 'gu' = 'gu',
): string {
  const gu = 'gu' as const
  const customerName = pass.name?.trim() || dictionaries[gu]['whatsapp.valuedCustomer']
  const expiryDate = formatDate(pass.endDate, gu)
  const key =
    windowType === '3_days'
      ? 'whatsapp.template3Days'
      : windowType === '1_day'
        ? 'whatsapp.template1Day'
        : windowType === 'today'
          ? 'whatsapp.templateToday'
          : 'whatsapp.templateExpired'

  return dictionaries[gu][key]
    .replace('{name}', customerName)
    .replace('{date}', expiryDate)
}

export function buildWhatsappClickToChatUrl(phone: string, text: string): string | null {
  const formatted = formatWhatsappPhone(phone)
  if (!formatted) return null
  return `https://wa.me/${formatted}?text=${encodeURIComponent(text)}`
}
