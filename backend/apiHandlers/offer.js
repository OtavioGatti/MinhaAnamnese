// Oferta com prazo (plano anual, Black Friday 2026): o fim do prazo e a hora
// do servidor, para o cronômetro da tela.
//
// O cronômetro calcula o tempo restante a partir de `serverNow`; o relógio do
// aparelho só anima os segundos. Assim o prazo é o mesmo para todo mundo, e
// relógio adiantado ou atrasado não muda o que a pessoa vê. Rota pública, sem
// dado de conta: a mesma resposta para qualquer um. Quem recusa o pagamento
// fora do prazo continua sendo o create-checkout.

const { ANNUAL_OFFER_ENDS_AT, getBillingPlan, isPlanOnSale } = require('../config/billingPlans');

function buildOfferState(now = new Date()) {
  const plan = getBillingPlan('annual');

  return {
    serverNow: now.toISOString(),
    annual: {
      open: isPlanOnSale(plan, now),
      endsAt: ANNUAL_OFFER_ENDS_AT,
    },
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Método não permitido' });
  }

  // A hora do servidor não pode vir de cache.
  if (typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store');
  }

  return res.status(200).json({ success: true, data: buildOfferState() });
};

module.exports.buildOfferState = buildOfferState;
