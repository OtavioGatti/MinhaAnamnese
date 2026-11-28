// Marca os checkouts abandonados (pagamento iniciado e não aprovado em 30 min)
// na tabela de eventos. Protegida pelo ADMIN_SYNC_SECRET; pensada para um
// agendador chamar a cada 10 minutos. `{ "simular": true }` só conta.

const { runCheckoutAbandonment } = require('../../services/checkoutAbandonment');
const { isAuthorizedAdminRequest, hasAdminSecretConfigured } = require('../../utils/adminAuth');
const { consumeRateLimit, sendRateLimitResponse } = require('../../utils/rateLimit');

const RATE_LIMIT = { limit: 30, windowMs: 60 * 60 * 1000 };

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Método não permitido' });
  }

  const rateLimit = await consumeRateLimit({ req, scope: 'checkout_abandoned_run', ...RATE_LIMIT });

  if (!rateLimit.allowed) {
    return sendRateLimitResponse(res, rateLimit);
  }

  if (!hasAdminSecretConfigured()) {
    return res.status(503).json({ success: false, error: 'Rotas administrativas não configuradas.' });
  }

  if (!isAuthorizedAdminRequest(req)) {
    return res.status(401).json({ success: false, error: 'Acesso não autorizado.' });
  }

  try {
    const data = await runCheckoutAbandonment({ dryRun: req.body?.simular === true });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: 'Não foi possível conferir os checkouts abandonados agora.',
      details: String(error?.message || '').slice(0, 300),
    });
  }
};
