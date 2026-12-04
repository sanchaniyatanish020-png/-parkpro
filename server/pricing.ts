import type { Pass, PlanId, VehicleType } from '../src/types'
import { PLAN_MONTHS, PLAN_PRICE, planEndDate, proratedMonthlyPrice } from '../src/lib/utils'
import type { SiteRecord } from './repository'

export function vehicleMonthlyRate(site: SiteRecord, vehicleType: VehicleType): number {
  if (vehicleType === 'suv') return site.rateSuv || site.monthlyRate
  if (vehicleType === 'bike') return site.rateBike || site.monthlyRate
  if (vehicleType === 'ev') return site.rateEv || site.monthlyRate
  return site.rateCar || site.monthlyRate
}

export function priceForPlan(plan: PlanId, startDate: string, monthlyRate: number): number {
  if (plan === 'daily') return PLAN_PRICE.daily
  if (plan === 'monthly') return proratedMonthlyPrice(startDate, monthlyRate)
  return Math.round(monthlyRate * PLAN_MONTHS[plan])
}

export function applyAuthoritativePassTerms(
  pass: Pass,
  monthlyRate: number,
  pricingMode: 'prorated' | 'fixed' = 'prorated',
): Pass {
  pass.endDate = planEndDate(pass.plan, pass.startDate)
  pass.amount =
    pricingMode === 'fixed' && pass.plan === 'monthly'
      ? Math.round(monthlyRate)
      : priceForPlan(pass.plan, pass.startDate, monthlyRate)
  return pass
}
