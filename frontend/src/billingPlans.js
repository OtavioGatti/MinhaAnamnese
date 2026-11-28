// `price` espelha o valor canônico de backend/config/billingPlans.js e serve
// apenas para exibição (ex.: preço com desconto de indicação). A cobrança real
// é sempre calculada no backend.
export const BILLING_PLANS = {
  monthly: {
    key: 'monthly',
    label: 'Mensal',
    title: 'Plano mensal',
    price: 24.9,
    priceCopy: 'R$ 24,90',
    periodCopy: 'por mês',
    daysCopy: '30 dias',
    description: 'Recorrente, para manter o acesso sem lembrar de pagar todo mês.',
    badge: 'Recorrente',
  },
  semiannual: {
    key: 'semiannual',
    label: 'Semestral',
    title: 'Plano semestral',
    price: 129.9,
    priceCopy: 'R$ 129,90',
    periodCopy: '6 meses',
    daysCopy: '180 dias',
    description: 'Pagamento único com melhor custo para continuar usando por mais tempo.',
    badge: 'Recomendado · Melhor custo',
    savingsCopy: 'Economize R$ 19,50',
  },
  // Oferta de Black Friday 2026: some sozinha depois de ANNUAL_OFFER_ENDS_AT.
  // Sem desconto de indicação: o preço é sempre este.
  annual: {
    key: 'annual',
    label: 'Anual',
    title: 'Plano anual — única vez',
    price: 149.9,
    priceCopy: 'R$ 149,90',
    periodCopy: 'à vista',
    daysCopy: '365 dias',
    // Preço de referência: 12 mensalidades de R$ 24,90. O anual nunca foi
    // vendido por esse valor, então o riscado SEMPRE leva o rótulo ao lado.
    referencePriceCopy: 'R$ 298,80',
    referenceLabelCopy: '12 meses no mensal',
    badge: 'ECONOMIA DE R$ 148,90',
    supportCopy: 'R$ 12,49 por mês · 41 centavos por dia',
    features: ['Tudo liberado por 12 meses', 'Pagamento único, sem mensalidade', 'Acesso liberado na hora'],
    deadlineCopy: 'Só até segunda, 30/11, às 23h59. Depois disso, esse preço não volta.',
    buttonCopy: 'Quero garantir meu ano',
  },
};

// Fim da oferta do anual, horário de Brasília. Espelha ANNUAL_OFFER_ENDS_AT de
// backend/config/billingPlans.js — quem recusa o pagamento fora do prazo é o
// servidor; aqui é só para o cartão sumir da tela.
export const ANNUAL_OFFER_ENDS_AT = '2026-11-30T23:59:59-03:00';

export function isAnnualOfferOpen(now = new Date()) {
  return now.getTime() <= new Date(ANNUAL_OFFER_ENDS_AT).getTime();
}

// Pagamento único na nossa página (cartão à vista ou Pix); espelha
// ONE_TIME_PLAN_KEYS de backend/config/billingPlans.js.
export const ONE_TIME_PLAN_KEYS = ['semiannual', 'annual'];

export const DEFAULT_PLAN_KEY = 'monthly';
export const PRO_PLAN_PRICE_COPY = BILLING_PLANS.monthly.priceCopy;
export const PRO_PLAN_PERIOD_COPY = BILLING_PLANS.monthly.periodCopy;
