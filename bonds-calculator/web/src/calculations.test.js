import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateBond, DEFAULT_SETTINGS, effectiveYield, moscowToday, parseSettings, thirdAnniversary } from './calculations.js';

const today = '2026-01-01';
const settings = { commission: 0.0004, taxRate: 0.15, applyLdv: false };
const payment = (date, kind, amount) => ({ date, kind, amount, currency: 'RUB' });
const bond = (overrides = {}) => ({
  currentPrice: 850, faceValue: 1000, accruedInterest: 0, currency: 'RUB',
  maturityDate: '2027-01-01', couponValue: 100, couponRate: 10, couponFrequency: 1,
  cashFlows: [payment('2027-01-01', 'coupon', 100), payment('2027-01-01', 'principal', 1000)],
  ...overrides,
});
const near = (actual, expected) => { assert.equal(typeof actual, 'number'); assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`); };

test('defaults, units and invalid input: 0.0004 means 0.04%, tax 15 means 15%', () => {
  assert.deepEqual(parseSettings(DEFAULT_SETTINGS), settings);
  assert.equal(parseSettings(null), null);
  assert.equal(parseSettings({ ...DEFAULT_SETTINGS, commission: null }), null);
  for (const override of [{ commission: '' }, { commission: '-0.1' }, { commission: 'NaN' }, { commission: '1.01' }, { taxPercent: '' }, { taxPercent: '-1' }, { taxPercent: '101' }, { taxPercent: 'Infinity' }]) assert.equal(parseSettings({ ...DEFAULT_SETTINGS, ...override }), null);
  assert.deepEqual(parseSettings({ commission: '0', taxPercent: '0', applyLdv: true }), { commission: 0, taxRate: 0, applyLdv: true });
});

test('commission in purchase cost; coupons after tax; commission excluded from taxable spread', () => {
  const result = calculateBond(bond(), settings, today);
  near(result.commissionAmount, 0.34);
  near(result.purchasePrice, 850.34);
  near(result.netCoupon, 85);
  near(result.netCouponRate, 8.5);
  near(result.annualCouponYield, 85 / 850.34 * 100);
  near(result.redemptionTax, (1000 - 850) * 0.15);
  // One exact year: all net receipts / actual expenses - 1.
  near(result.yieldToMaturity, ((1000 - 22.5 + 85) / 850.34 - 1) * 100);
  near(result.effectiveYieldToMaturity, result.yieldToMaturity);
});

test('commission lowers both yields but does not change tax on redemption', () => {
  const low = calculateBond(bond(), { ...settings, commission: 0 }, today);
  const high = calculateBond(bond(), { ...settings, commission: 0.01 }, today);
  assert.ok(high.annualCouponYield < low.annualCouponYield);
  assert.ok(high.yieldToMaturity < low.yieldToMaturity);
  assert.ok(high.effectiveYieldToMaturity < low.effectiveYieldToMaturity);
  near(low.redemptionTax, high.redemptionTax);
});

test('LDV boundary: day before third anniversary, exact anniversary, and day after', () => {
  const now = '2026-10-27';
  for (const [maturity, eligible] of [['2029-10-26', false], ['2029-10-27', true], ['2029-10-28', true]]) {
    const b = bond({ maturityDate: maturity, cashFlows: [payment(maturity, 'coupon', 100), payment(maturity, 'principal', 1000)] });
    const off = calculateBond(b, settings, now);
    const on = calculateBond(b, { ...settings, applyLdv: true }, now);
    assert.equal(on.ldvApplied, eligible);
    near(on.redemptionTax, eligible ? 0 : 22.5);
    near(on.netCoupon, 85);
    near(on.annualCouponYield, off.annualCouponYield);
    if (eligible) {
      assert.ok(on.yieldToMaturity > off.yieldToMaturity);
      assert.ok(on.effectiveYieldToMaturity > off.effectiveYieldToMaturity);
    } else {
      near(on.yieldToMaturity, off.yieldToMaturity);
      near(on.effectiveYieldToMaturity, off.effectiveYieldToMaturity);
    }
  }
});

test('calendar years, leap date and Moscow date boundary', () => {
  assert.equal(thirdAnniversary('2024-02-29'), '2027-02-28');
  assert.equal(thirdAnniversary('2026-10-27'), '2029-10-27');
  assert.equal(thirdAnniversary('invalid'), '');
  assert.equal(moscowToday(new Date('2026-10-26T21:01:00Z')), '2026-10-27');
});

test('premium purchase does not produce negative tax or refund', () => {
  const result = calculateBond(bond({ currentPrice: 1100 }), settings, today);
  near(result.redemptionTax, 0);
  assert.ok(result.yieldToMaturity < 0);
});

test('NКД is an initial expense, not a returned addition to principal', () => {
  const result = calculateBond(bond({ accruedInterest: 20 }), settings, today);
  near(result.dirtyPurchasePrice, 870.34);
  near(result.yieldToMaturity, ((1000 - 22.5 + 85) / 870.34 - 1) * 100);
  near(result.redemptionTax, 22.5);
});

test('zero and 100% tax, zero commission', () => {
  const taxFree = calculateBond(bond(), { commission: 0, taxRate: 0, applyLdv: false }, today);
  near(taxFree.netCoupon, 100); near(taxFree.redemptionTax, 0);
  near(taxFree.yieldToMaturity, (1100 / 850 - 1) * 100);
  const fullTax = calculateBond(bond(), { commission: 0, taxRate: 1, applyLdv: false }, today);
  near(fullTax.netCoupon, 0); near(fullTax.annualCouponYield, 0); near(fullTax.yieldToMaturity, 0);
  // Zero coupons must not produce 0 * Infinity during root bracketing.
  const longDate = '2066-01-01';
  const longBond = bond({ maturityDate: longDate, cashFlows: [payment(longDate, 'coupon', 100), payment(longDate, 'principal', 1000)] });
  near(calculateBond(longBond, { commission: 0, taxRate: 1, applyLdv: false }, today).yieldToMaturity, 0);
});

test('effective yield respects actual cashflow dates and supports negative yields', () => {
  const flows = [{ date: '2026-07-01', amount: 50 }, { date: '2027-01-01', amount: 1050 }];
  const result = effectiveYield(1000, flows, today);
  const npv = flows.reduce((sum, p) => sum + p.amount / (1 + result / 100) ** ((Date.parse(p.date) - Date.parse(today)) / 86_400_000 / 365), 0);
  near(npv, 1000);
  near(effectiveYield(1100, [{ date: '2027-01-01', amount: 1000 }], today), (1000 / 1100 - 1) * 100);
  assert.equal(effectiveYield(0, flows, today), null);
  assert.equal(effectiveYield(1000, [{ date: today, amount: 1000 }], today), null);
});

test('missing data, incomplete schedules and amortization are not silently estimated', () => {
  for (const override of [
    { currentPrice: null }, { accruedInterest: null }, { maturityDate: '2025-01-01' }, { cashFlows: null },
    { cashFlows: [] }, { cashFlows: [payment('2027-01-01', 'principal', 1000)] },
    { cashFlows: [payment('2027-01-01', 'coupon', null), payment('2027-01-01', 'principal', 1000)] },
    { cashFlows: [payment('2026-07-01', 'principal', 500), payment('2027-01-01', 'principal', 500)] },
  ]) {
    const result = calculateBond(bond(override), settings, today);
    assert.equal(result.yieldToMaturity, null); assert.ok(result.ytmReason);
    assert.equal(result.effectiveYieldToMaturity, null);
    assert.equal(result.totalProfit, null);
  }
  assert.equal(calculateBond(bond(), null, today).annualCouponYield, null);
});

test('past payments do not count and unknown future amounts block YTM', () => {
  const b = bond(); b.cashFlows.push(payment('2025-12-01', 'coupon', 100));
  near(calculateBond(b, settings, today).yieldToMaturity, calculateBond(bond(), settings, today).yieldToMaturity);
  b.cashFlows.push(payment('2026-07-01', 'coupon', null));
  assert.equal(calculateBond(b, settings, today).yieldToMaturity, null);
});

test('primary yield is simple: doubling 500 over exactly five Actual/365 years gives 20%, not 14.87%', () => {
  const maturityDate = '2030-12-31'; // Exactly 1825 days after 2026-01-01.
  const b = bond({ currentPrice: 500, couponValue: 0, couponRate: 0, maturityDate,
    cashFlows: [payment(maturityDate, 'principal', 1000)] });
  const result = calculateBond(b, { commission: 0, taxRate: 0, applyLdv: false }, today);
  near(result.holdingPeriodYears, 5);
  near(result.totalProfit, 500);
  near(result.totalReturnPercent, 100);
  near(result.yieldToMaturity, 20);
  near(result.effectiveYieldToMaturity, (2 ** (1 / 5) - 1) * 100);
});

test('simple yield uses actual net coupon count and all initial costs, without reinvestment', () => {
  const maturityDate = '2029-01-01';
  const b = bond({ maturityDate, accruedInterest: 20, cashFlows: [
    payment('2027-01-01', 'coupon', 100), payment('2028-01-01', 'coupon', 100),
    payment(maturityDate, 'coupon', 100), payment(maturityDate, 'principal', 1000),
  ] });
  const result = calculateBond(b, settings, today);
  const cost = 850 + 20 + 850 * 0.0004;
  const profit = 3 * 100 * 0.85 + 1000 - (1000 - 850) * 0.15 - cost;
  const years = 1096 / 365;
  near(result.totalProfit, profit);
  near(result.totalReturnPercent, profit / cost * 100);
  near(result.yieldToMaturity, profit / cost / years * 100);
  assert.ok(Math.abs(result.yieldToMaturity - result.effectiveYieldToMaturity) > 0.1);
});

test('coupon timing changes effective yield but not simple profit or yield', () => {
  const maturityDate = '2029-01-01';
  const b = bond({ maturityDate, cashFlows: [
    payment('2027-01-01', 'coupon', 100), payment(maturityDate, 'coupon', 100),
    payment(maturityDate, 'principal', 1000),
  ] });
  const late = calculateBond(b, settings, today);
  const early = calculateBond({ ...b, cashFlows: [
    payment('2026-02-01', 'coupon', 100), ...b.cashFlows.slice(1),
  ] }, settings, today);
  near(early.yieldToMaturity, late.yieldToMaturity);
  near(early.totalProfit, late.totalProfit);
  assert.ok(early.effectiveYieldToMaturity > late.effectiveYieldToMaturity);
});
