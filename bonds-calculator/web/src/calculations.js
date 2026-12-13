const DAY = 86_400_000;
const available = value => typeof value === 'number' && Number.isFinite(value);
const positive = value => available(value) && value > 0;

export const DEFAULT_SETTINGS = { commission: '0.0004', taxPercent: '15', applyLdv: false };
const STORAGE_KEY = 'invest.calculator.settings.v1';

export function parseSettings(settings) {
  if (!settings || typeof settings !== 'object') return null;
  const read = value => !['string', 'number'].includes(typeof value) || String(value).trim() === '' ? NaN : Number(value);
  const commission = read(settings.commission);
  const taxPercent = read(settings.taxPercent);
  if (!available(commission) || commission < 0 || commission > 1) return null;
  if (!available(taxPercent) || taxPercent < 0 || taxPercent > 100) return null;
  return { commission, taxRate: taxPercent / 100, applyLdv: settings.applyLdv === true };
}

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && parseSettings(saved)) return { ...DEFAULT_SETTINGS, ...saved };
  } catch { /* Настройки доступны и без localStorage. */ }
  return { ...DEFAULT_SETTINGS };
}

export function saveSettings(settings) {
  if (!parseSettings(settings)) return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch { /* Приватный режим. */ }
}

export function moscowToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = type => parts.find(item => item.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function dateMs(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
}

export function thirdAnniversary(today) {
  const ms = dateMs(today);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const year = d.getUTCFullYear() + 3;
  const month = d.getUTCMonth();
  const day = Math.min(d.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

// Единственный исходящий поток сегодня и неотрицательные будущие выплаты:
// NPV строго убывает, поэтому бисекция имеет единственный корень.
// Ищем log(1+r), чтобы устойчиво работать и с отрицательными ставками.
export function effectiveYield(cost, payments, today) {
  const start = dateMs(today);
  if (!positive(cost) || !Number.isFinite(start) || !payments.length) return null;
  const flows = payments.map(p => ({ amount: p.amount, years: (dateMs(p.date) - start) / DAY / 365 }));
  if (flows.some(p => !available(p.amount) || p.amount < 0 || !positive(p.years)) || !flows.some(p => p.amount > 0)) return null;
  const npv = logRate => flows.reduce((sum, p) => sum + (p.amount === 0 ? 0 : p.amount * Math.exp(-logRate * p.years)), 0) - cost;
  let low = -32, high = 32;
  if (!(npv(low) >= 0 && npv(high) <= 0)) return null;
  for (let i = 0; i < 160; i++) {
    const mid = (low + high) / 2;
    if (npv(mid) > 0) low = mid; else high = mid;
  }
  const result = Math.expm1((low + high) / 2) * 100;
  return Number.isFinite(result) ? result : null;
}

export function calculateBond(bond, settings, today = moscowToday()) {
  const result = {
    commissionAmount: null, purchasePrice: null, dirtyPurchasePrice: null,
    netCoupon: null, netCouponRate: null, annualCouponYield: null,
    yieldToMaturity: null, effectiveYieldToMaturity: null, totalProfit: null,
    holdingPeriodYears: null, totalReturnPercent: null,
    ldvApplied: false, redemptionTax: null, ytmReason: '', effectiveYieldReason: '',
  };
  if (!settings || !available(settings.commission) || settings.commission < 0 || settings.commission > 1 || !available(settings.taxRate) || settings.taxRate < 0 || settings.taxRate > 1) {
    return { ...result, ytmReason: 'Проверьте комиссию и НДФЛ в настройках.' };
  }
  const netFactor = 1 - settings.taxRate;
  if (available(bond.couponValue)) result.netCoupon = bond.couponValue * netFactor;
  if (available(bond.couponRate)) result.netCouponRate = bond.couponRate * netFactor;
  if (!positive(bond.currentPrice)) return { ...result, ytmReason: 'Нет текущей котировки.' };
  result.commissionAmount = bond.currentPrice * settings.commission;
  result.purchasePrice = bond.currentPrice + result.commissionAmount;
  if (available(bond.accruedInterest)) result.dirtyPurchasePrice = result.purchasePrice + bond.accruedInterest;
  if (result.netCoupon != null && positive(bond.couponFrequency)) result.annualCouponYield = result.netCoupon * bond.couponFrequency / result.purchasePrice * 100;

  const maturity = dateMs(bond.maturityDate);
  const start = dateMs(today);
  if (!Number.isFinite(maturity) || !Number.isFinite(start) || maturity <= start) return { ...result, ytmReason: 'Нет будущей даты погашения.' };
  result.ldvApplied = settings.applyLdv && bond.maturityDate >= thirdAnniversary(today);
  if (!Array.isArray(bond.cashFlows)) return { ...result, ytmReason: bond.cashFlowError || 'Обновите облигацию, чтобы загрузить расписание выплат.' };
  const future = bond.cashFlows.filter(p => p.date > today && p.date <= bond.maturityDate);
  if (future.some(p => !Number.isFinite(dateMs(p.date)) || !available(p.amount) || p.amount < 0 || p.currency !== bond.currency || !['coupon', 'principal'].includes(p.kind))) {
    return { ...result, ytmReason: 'В расписании есть неизвестные суммы или валюты выплат.' };
  }
  const principal = future.filter(p => p.kind === 'principal');
  // Налоговая модель пользователя предполагает единственное погашение в конце.
  if (principal.some(p => p.date !== bond.maturityDate)) return { ...result, ytmReason: 'Для амортизируемой облигации требуется отдельная налоговая модель.' };
  const redemption = principal.reduce((sum, p) => sum + p.amount, 0);
  if (!positive(redemption)) return { ...result, ytmReason: 'Нет подтверждённой суммы погашения.' };
  if (!available(bond.accruedInterest) || bond.accruedInterest < 0) return { ...result, ytmReason: 'Для расчёта доходности нужен НКД.' };
  const coupons = future.filter(p => p.kind === 'coupon');
  if (positive(bond.couponValue) && !coupons.some(p => p.date === bond.maturityDate)) {
    return { ...result, ytmReason: 'Расписание купонов не подтверждено до даты погашения.' };
  }
  result.redemptionTax = result.ldvApplied ? 0 : Math.max(redemption - bond.currentPrice, 0) * settings.taxRate;
  const payments = coupons.map(p => ({ date: p.date, amount: p.amount * netFactor }));
  payments.push({ date: bond.maturityDate, amount: redemption - result.redemptionTax });
  // Комиссия — расход в доходности, но не уменьшает налоговую базу спреда
  // и не прибавляется к номиналу, получаемому при погашении.
  // Купоны остаются деньгами без дополнительного дохода до погашения.
  // Прибыль за весь срок делится на первоначальные затраты и срок в годах.
  result.holdingPeriodYears = (maturity - start) / DAY / 365;
  result.totalProfit = payments.reduce((sum, p) => sum + p.amount, 0) - result.dirtyPurchasePrice;
  result.totalReturnPercent = result.totalProfit / result.dirtyPurchasePrice * 100;
  result.yieldToMaturity = result.totalReturnPercent / result.holdingPeriodYears;
  result.effectiveYieldToMaturity = effectiveYield(result.dirtyPurchasePrice, payments, today);
  if (result.effectiveYieldToMaturity == null) result.effectiveYieldReason = 'Не удалось определить эффективную ставку по этим выплатам.';
  return result;
}
