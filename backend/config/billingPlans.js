const PLAN_CURRENCY = 'BRL';
const COMMISSION_RATE = 0.3;
const MAX_AFFILIATE_DISCOUNT_RATE = 0.5;
const AMOUNT_EPSILON = 0.0001;
// Fim da oferta do plano anual (Black Friday 2026), horário de Brasília. Único
// lugar do servidor com essa data; o frontend espelha em src/billingPlans.js.
const ANNUAL_OFFER_ENDS_AT = '2026-11-30T23:59:59-03:00';

const BILLING_PLANS = {
  monthly: {
    key: 'monthly',
    title: 'Plano Profissional Mensal',
    // Mercado Pago rejeita preapproval (assinatura) com "reason" acima de 40 caracteres.
    reason: 'Minha Anamnese - Profissional Mensal',
    product: 'professional_plan_monthly',
    billingKind: 'subscription',
    price: 24.9,
    days: 30,
    currencyId: PLAN_CURRENCY,
  },
  semiannual: {
    key: 'semiannual',
    title: 'Plano Profissional Semestral',
    reason: 'Minha Anamnese - Plano Profissional Semestral',
    product: 'professional_plan_semiannual',
    billingKind: 'one_time',
    price: 129.9,
    days: 180,
    currencyId: PLAN_CURRENCY,
  },
  // Oferta de Black Friday 2026 (pedido do dono em 27/11/2026): pagamento
  // único, como o semestral — mesma página (Orders API), cartão à vista ou Pix.
  // - `saleEndsAt`: depois disso o checkout recusa criar pagamento novo. O
  //   webhook NÃO olha o prazo: Pix gerado antes e pago depois é aceito.
  // - `affiliateEligible: false`: preço sempre cheio (sem desconto de
  //   indicação) e sem comissão.
  annual: {
    key: 'annual',
    title: 'Minha Anamnese — plano anual',
    reason: 'Minha Anamnese - Plano Profissional Anual',
    product: 'professional_plan_annual',
    billingKind: 'one_time',
    price: 149.9,
    days: 365,
    currencyId: PLAN_CURRENCY,
    saleEndsAt: ANNUAL_OFFER_ENDS_AT,
    affiliateEligible: false,
  },
};

// Plano ainda à venda? Sem `saleEndsAt` (mensal, semestral), sempre.
function isPlanOnSale(plan, now = new Date()) {
  if (!plan) {
    return false;
  }

  if (!plan.saleEndsAt) {
    return true;
  }

  const fim = new Date(plan.saleEndsAt).getTime();
  const agora = now instanceof Date ? now.getTime() : new Date(now).getTime();

  return Number.isFinite(fim) && Number.isFinite(agora) && agora <= fim;
}

// Plano que aceita desconto de indicação e gera comissão.
function planAllowsAffiliate(plan) {
  return Boolean(plan) && plan.affiliateEligible !== false;
}

// Planos de pagamento único vendidos na nossa página (não renovam sozinhos).
const ONE_TIME_PLAN_KEYS = Object.values(BILLING_PLANS)
  .filter((plan) => plan.billingKind === 'one_time')
  .map((plan) => plan.key);

function isOneTimePlanKey(value) {
  return ONE_TIME_PLAN_KEYS.includes(String(value || '').trim().toLowerCase());
}

const LEGACY_BILLING_PLANS = {
  legacy_monthly_v1: {
    key: 'legacy_monthly_v1',
    title: 'Plano Profissional',
    reason: 'Minha Anamnese - Plano Profissional',
    product: 'professional_plan',
    billingKind: 'one_time',
    price: 9.9,
    days: 30,
    currencyId: PLAN_CURRENCY,
    legacy: true,
  },
};

const DEFAULT_PLAN_KEY = 'monthly';

function normalizePlanKey(value) {
  const candidate = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(BILLING_PLANS, candidate)
    ? candidate
    : DEFAULT_PLAN_KEY;
}

function getBillingPlan(planKey) {
  return BILLING_PLANS[normalizePlanKey(planKey)];
}

function getBillingPlanByProduct(product) {
  const normalizedProduct = String(product || '').trim();
  return [...Object.values(BILLING_PLANS), ...Object.values(LEGACY_BILLING_PLANS)].find(
    (plan) => plan.product === normalizedProduct,
  ) || null;
}

function getBillingPlanByAmount(amount, billingKind = null) {
  const numericAmount = Number(amount);

  if (!Number.isFinite(numericAmount)) {
    return null;
  }

  return [...Object.values(BILLING_PLANS), ...Object.values(LEGACY_BILLING_PLANS)].find((plan) => {
    if (billingKind && plan.billingKind !== billingKind) {
      return false;
    }

    return Math.abs(numericAmount - plan.price) < 0.0001;
  }) || null;
}

function isExpectedPlanAmount(plan, amount) {
  const numericAmount = Number(amount);
  return Boolean(plan) && Number.isFinite(numericAmount) && Math.abs(numericAmount - plan.price) < AMOUNT_EPSILON;
}

function roundCurrency(value) {
  if (value == null || value === '') {
    return null;
  }

  const numericValue = Number(value);

  if (!Number.isFinite(numericValue)) {
    return null;
  }

  return Math.round(numericValue * 100) / 100;
}

function normalizeDiscountRate(value) {
  const numericRate = Number(value);

  if (!Number.isFinite(numericRate) || numericRate <= 0) {
    return 0;
  }

  return Math.min(numericRate, MAX_AFFILIATE_DISCOUNT_RATE);
}

// Único ponto de arredondamento do preço com desconto: checkout e webhook
// PRECISAM usar esta função para o valor cobrado e o valor esperado baterem.
function getDiscountedPlanAmount(plan, discountRate) {
  if (!plan || !Number.isFinite(Number(plan.price))) {
    return null;
  }

  // Plano sem desconto de indicação (anual): preço cheio, sempre. Como
  // checkout e webhook passam por aqui, o valor aceito também é só o cheio.
  if (!planAllowsAffiliate(plan)) {
    return plan.price;
  }

  const normalizedRate = normalizeDiscountRate(discountRate);

  if (normalizedRate === 0) {
    return plan.price;
  }

  return roundCurrency(plan.price * (1 - normalizedRate));
}

// Valores aceitos para um pagamento do plano: preço cheio, preço com desconto
// (taxa atual do afiliado e/ou taxa registrada na metadata criada pelo nosso
// checkout) e o valor persistido da assinatura (gravado server-side na criação).
function getExpectedChargeAmounts(plan, { affiliateDiscountRate = 0, metadataDiscountRate = 0, subscriptionAmount = null } = {}) {
  if (!plan) {
    return [];
  }

  const amounts = new Set([plan.price]);

  if (!planAllowsAffiliate(plan)) {
    return [...amounts];
  }

  for (const rate of [affiliateDiscountRate, metadataDiscountRate]) {
    const discounted = getDiscountedPlanAmount(plan, rate);

    if (discounted != null) {
      amounts.add(discounted);
    }
  }

  const normalizedSubscriptionAmount = roundCurrency(subscriptionAmount);

  if (normalizedSubscriptionAmount != null && normalizedSubscriptionAmount > 0) {
    amounts.add(normalizedSubscriptionAmount);
  }

  return [...amounts];
}

function isExpectedChargedAmount(plan, amount, discountContext = {}) {
  const numericAmount = Number(amount);

  if (!plan || !Number.isFinite(numericAmount)) {
    return false;
  }

  return getExpectedChargeAmounts(plan, discountContext).some(
    (expected) => Math.abs(numericAmount - expected) < AMOUNT_EPSILON,
  );
}

function calculateCommissionAmount(amount, rate = COMMISSION_RATE) {
  const numericAmount = Number(amount);
  const numericRate = Number(rate);

  if (!Number.isFinite(numericAmount) || !Number.isFinite(numericRate)) {
    return null;
  }

  return Math.round(numericAmount * numericRate * 100) / 100;
}

module.exports = {
  ANNUAL_OFFER_ENDS_AT,
  BILLING_PLANS,
  COMMISSION_RATE,
  DEFAULT_PLAN_KEY,
  LEGACY_BILLING_PLANS,
  MAX_AFFILIATE_DISCOUNT_RATE,
  ONE_TIME_PLAN_KEYS,
  PLAN_CURRENCY,
  isOneTimePlanKey,
  isPlanOnSale,
  planAllowsAffiliate,
  calculateCommissionAmount,
  getBillingPlan,
  getBillingPlanByAmount,
  getBillingPlanByProduct,
  getDiscountedPlanAmount,
  getExpectedChargeAmounts,
  isExpectedChargedAmount,
  isExpectedPlanAmount,
  normalizeDiscountRate,
  roundCurrency,
  normalizePlanKey,
};
