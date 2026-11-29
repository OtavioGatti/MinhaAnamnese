// Eventos de medição gravados pelo próprio servidor na tabela `events`.
//
// Existe para o que não tem navegador aberto na hora, ou não pode depender do
// aceite de cookies: o pagamento criado (checkout_iniciado), o pagamento
// aprovado, que chega pelo webhook do Mercado Pago muitas vezes com a pessoa
// já fora do site (Pix), e o pagamento que ficou pelo caminho
// (checkout_abandonado). Os eventos do navegador continuam passando por
// apiHandlers/analytics.js, com a lista de permitidos de lá.
//
// Só metadados de medição: nunca e-mail, nome, valor digitado ou texto clínico.
// Melhor esforço: falha aqui nunca derruba quem chamou.

const EVENTOS_DO_SERVIDOR = new Set([
  'checkout_iniciado',
  'checkout_abandonado',
  'pagamento_aprovado',
  // E-mail de campanha entregue ao provedor; `envio` diz qual (ex.: bf26_1a).
  'email_campanha_enviado',
]);
const CHAVES_PERMITIDAS = ['plan_key', 'billing_kind', 'origem', 'envio'];
// Por onde a pessoa chegou à oferta. Lista fechada, espelhada no frontend
// (OFFER_ORIGINS em src/lib/annualOffer.js).
const ORIGENS_DA_OFERTA = ['email', 'whatsapp', 'barra', 'cartao', 'bloqueio', 'post', 'anuncio'];

function normalizeOfferOrigin(value) {
  const origem = String(value || '').trim().toLowerCase();
  return ORIGENS_DA_OFERTA.includes(origem) ? origem : null;
}

function getConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

// Linha a gravar, ou null se o evento não for do servidor. Puro, para testar.
function buildServerEventRow({ eventName, userId = null, metadata = {} }) {
  if (!EVENTOS_DO_SERVIDOR.has(eventName)) {
    return null;
  }

  const limpo = {};

  CHAVES_PERMITIDAS.forEach((chave) => {
    const valor = chave === 'origem' ? normalizeOfferOrigin(metadata?.[chave]) : metadata?.[chave];

    if (typeof valor === 'string' && valor) {
      limpo[chave] = valor.slice(0, 120);
    }
  });

  return {
    event_name: eventName,
    user_id: userId || null,
    metadata: Object.keys(limpo).length > 0 ? limpo : null,
  };
}

async function recordServerEvent({ eventName, userId = null, metadata = {} }) {
  const row = buildServerEventRow({ eventName, userId, metadata });
  const { url, serviceRoleKey } = getConfig();

  if (!row || !url || !serviceRoleKey) {
    return { ok: false };
  }

  try {
    const response = await fetch(`${url}/rest/v1/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(row),
    });

    return { ok: response.ok };
  } catch (_error) {
    return { ok: false };
  }
}

module.exports = {
  ORIGENS_DA_OFERTA,
  buildServerEventRow,
  normalizeOfferOrigin,
  recordServerEvent,
};
