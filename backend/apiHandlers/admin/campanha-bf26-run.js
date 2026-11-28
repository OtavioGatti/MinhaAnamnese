// Campanha de e-mail da Black Friday 2026. Protegida pelo ADMIN_SYNC_SECRET.
//
// Uma rota por envio (pensadas para o agendador):
//   POST /api/admin/campanha-bf26/1a/run
//   POST /api/admin/campanha-bf26/1b/run
//   POST /api/admin/campanha-bf26/pessoal/run
//   POST /api/admin/campanha-bf26/2/run
//   POST /api/admin/campanha-bf26/3/run
// Padrão é SIMULAÇÃO: sem `{ "send": true }` devolve só contagens. Com
// `send: true` manda UM LOTE (até `limite`, padrão 40, 1 por segundo) e devolve
// `restantes`; o agendador chama de novo até zerar. Rodar a mais não repete
// e-mail: cada pessoa recebe cada envio uma vez só.
//
//   POST /api/admin/campanha-bf26/teste  { "para": "<e-mail de uma conta>" }
// manda os cinco e-mails só para esse endereço, que precisa ser o de uma conta
// existente (é dela o link de descadastro do teste). Não toca a base.

const {
  ENVIOS,
  isCampaignAvailable,
  runCampaignSend,
  sendCampaignTest,
} = require('../../services/blackFridayCampaign');
const { isOptOutAvailable } = require('../../services/marketingOptOut');
const { isAuthorizedAdminRequest, hasAdminSecretConfigured } = require('../../utils/adminAuth');
const { consumeRateLimit, sendRateLimitResponse } = require('../../utils/rateLimit');

const RATE_LIMIT = { limit: 120, windowMs: 60 * 60 * 1000 };
const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function autorizar(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Método não permitido' });
    return false;
  }

  const rateLimit = await consumeRateLimit({ req, scope: 'campanha_bf26_run', ...RATE_LIMIT });

  if (!rateLimit.allowed) {
    sendRateLimitResponse(res, rateLimit);
    return false;
  }

  if (!hasAdminSecretConfigured()) {
    res.status(503).json({ success: false, error: 'Rotas administrativas não configuradas.' });
    return false;
  }

  if (!isAuthorizedAdminRequest(req)) {
    res.status(401).json({ success: false, error: 'Acesso não autorizado.' });
    return false;
  }

  if (!isCampaignAvailable() || !isOptOutAvailable()) {
    res.status(503).json({ success: false, error: 'Campanha indisponível: banco ou descadastro não configurados.' });
    return false;
  }

  return true;
}

function paraEnvio(envio) {
  if (!ENVIOS[envio]) {
    throw new Error(`envio desconhecido: ${envio}`);
  }

  return async function handler(req, res) {
    if (!(await autorizar(req, res))) {
      return undefined;
    }

    const body = req.body || {};

    try {
      const data = await runCampaignSend(envio, {
        dryRun: body.send !== true,
        limit: Number(body.limite) || undefined,
      });

      return res.status(200).json({ success: true, data });
    } catch (error) {
      return res.status(error?.statusCode || 500).json({
        success: false,
        error: 'Não foi possível rodar o envio agora.',
        details: String(error?.message || '').slice(0, 300),
      });
    }
  };
}

async function findProfileIdByEmail(email) {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const query = new URLSearchParams({ select: 'id', email: `eq.${email}`, limit: '1' });
  const response = await fetch(`${url}/rest/v1/profiles?${query.toString()}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  const rows = response.ok ? await response.json().catch(() => []) : [];

  return rows[0]?.id || null;
}

async function teste(req, res) {
  if (!(await autorizar(req, res))) {
    return undefined;
  }

  const para = String(req.body?.para || '').trim().toLowerCase();

  if (!EMAIL_VALIDO.test(para)) {
    return res.status(400).json({ success: false, error: 'Informe em "para" o e-mail de conferência.' });
  }

  const profileId = await findProfileIdByEmail(para).catch(() => null);

  if (!profileId) {
    return res.status(400).json({ success: false, error: 'O e-mail de conferência precisa ser o de uma conta existente.' });
  }

  const resultados = await sendCampaignTest({
    to: para,
    firstName: typeof req.body?.nome === 'string' ? req.body.nome.slice(0, 40) : undefined,
    optOutUserId: profileId,
  });

  return res.status(200).json({ success: true, data: { enviados: resultados.filter((r) => r.ok).length, resultados } });
}

module.exports = { paraEnvio, teste };
