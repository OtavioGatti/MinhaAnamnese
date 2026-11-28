// Descadastro dos e-mails de novidades/campanha, por link assinado.
//
// O link vai no rodapé de todo e-mail de campanha e funciona sem login. Leva o
// id da conta (opaco, não é e-mail nem nome) e uma assinatura HMAC: ninguém
// descadastra outra pessoa trocando o id. A chave é derivada do
// ADMIN_SYNC_SECRET, com prefixo próprio — não precisa de variável nova, e a
// assinatura não serve para nenhuma rota administrativa.
//
// Grava profiles.marketing_email_opt_out_at. Não afeta e-mails de conta nem
// de pagamento.

const crypto = require('crypto');
const { isValidUserId } = require('../utils/idValidation');

const PREFIXO = 'marketing-email-opt-out:v1:';
const DEFAULT_API_URL = 'https://minhaanamnese.onrender.com';

function getConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    secret: process.env.ADMIN_SYNC_SECRET || '',
  };
}

function getPublicApiUrl() {
  const base = String(process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL || DEFAULT_API_URL).trim();
  return base.replace(/\/+$/, '');
}

function isOptOutAvailable() {
  const { url, serviceRoleKey, secret } = getConfig();
  return Boolean(url && serviceRoleKey && secret);
}

function signOptOut(userId) {
  const { secret } = getConfig();

  if (!secret || !isValidUserId(userId)) {
    return null;
  }

  return crypto.createHmac('sha256', secret).update(`${PREFIXO}${userId}`).digest('base64url');
}

function verifyOptOut(userId, signature) {
  const esperado = signOptOut(userId);

  if (!esperado || typeof signature !== 'string' || signature.length !== esperado.length) {
    return false;
  }

  return crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(signature));
}

// Link do rodapé. null sem segredo configurado: quem monta o e-mail não envia
// campanha sem link de descadastro.
function buildOptOutUrl(userId) {
  const assinatura = signOptOut(userId);

  if (!assinatura) {
    return null;
  }

  return `${getPublicApiUrl()}/api/email/descadastro?u=${encodeURIComponent(userId)}&s=${assinatura}`;
}

// Grava a saída. Quem já saiu continua com a data original.
async function recordOptOut(userId, now = new Date()) {
  const { url, serviceRoleKey } = getConfig();

  if (!url || !serviceRoleKey || !isValidUserId(userId)) {
    return { ok: false };
  }

  const query = new URLSearchParams({ id: `eq.${userId}`, marketing_email_opt_out_at: 'is.null' });
  const response = await fetch(`${url}/rest/v1/profiles?${query.toString()}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ marketing_email_opt_out_at: now.toISOString() }),
  });

  return { ok: response.ok };
}

module.exports = {
  buildOptOutUrl,
  isOptOutAvailable,
  recordOptOut,
  signOptOut,
  verifyOptOut,
};
