import type { LedgerPayment, Pass, TodayPaymentItem } from '@/types'

export interface PaymentRecord extends TodayPaymentItem {
  vehicleType?: Pass['vehicleType']
}

export function buildPaymentRecords(payments: LedgerPayment[]): PaymentRecord[] {
  const reversedKeys = new Set<string>()
  for (const payment of payments) {
    if (payment.entryType === 'reversal' && payment.sourceType !== 'adjustment') {
      reversedKeys.add(`${payment.sourceType}:${payment.sourceId}`)
    }
  }
  return payments
    .filter(
      (payment) =>
        !reversedKeys.has(`${payment.sourceType}:${payment.sourceId}`) &&
        (payment.entryType !== 'reversal' || payment.sourceType === 'adjustment'),
    )
    .map((payment) => ({
      id: payment.id,
      kind:
        payment.sourceType === 'walkin'
          ? ('walkin' as const)
          : payment.sourceType === 'renewal'
            ? ('renewal' as const)
            : ('pass' as const),
      customerName: payment.customerName ?? 'Deleted record',
      phone: payment.phone ?? '',
      vehicle: payment.vehicle,
      vehicleType: payment.vehicleType,
      photo: payment.photo,
      amount: payment.amount,
      paymentMode: payment.paymentMode,
      transactionId: payment.transactionId,
      at: payment.occurredAt,
      collectedBy: payment.collectedBy,
      collectedByUsername: payment.collectedByUsername,
    }))
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
}
