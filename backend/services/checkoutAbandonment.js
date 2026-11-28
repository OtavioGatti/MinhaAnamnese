// Checkout abandonado: pagamento criado (checkout_iniciado, gravado pelo
// servidor em create-checkout) que não virou pagamento aprovado em 30 minutos.
//
// Roda por agendador, na rota /api/admin/checkout-abandoned/run. Só lê e grava
// na tabela `events`; não manda e-mail nem mexe em conta. Um abandono por
// pagamento iniciado: a marca é o próprio evento checkout_abandonado, então
// rodar de novo não duplica.

const { recordServerEvent } = require('./serverEvents');

const ESPERA_MS = 30 * 60 * 1000;
// Janela de leitura: o que ficou para trás há mais de 3 dias não é mais notícia.
const JANELA_MS = 3 * 24 * 60 * 60 * 1000;
const EVENTOS = ['checkout_iniciado', 'pagamento_aprovado', 'checkout_abandonado'];

function getConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

function toTime(value) {
  const marca = new Date(value || '').getTime();
  return Number.isFinite(marca) ? marca : null;
}

/**
 * Quem abandonou. Puro, para testar sem banco.
 *
 * Por conta, olha o ÚLTIMO pagamento iniciado: é abandono se já passaram 30
 * minutos e, depois dele, não há pagamento aprovado nem abandono já marcado.
 * Quem tentou de novo e pagou não é abandono, mesmo com tentativas anteriores.
 */
function findAbandonedCheckouts(events = [], now = new Date(), esperaMs = ESPERA_MS) {
  const agora = now.getTime();
  const porConta = new Map();

  events.forEach((event) => {
    const marca = toTime(event?.created_at);

    if (!event?.user_id || marca === null || !EVENTOS.includes(event.event_name)) {
      return;
    }

    const lista = porConta.get(event.user_id) || [];
    lista.push({ ...event, marca });
    porConta.set(event.user_id, lista);
  });

  const abandonos = [];

  porConta.forEach((lista, userId) => {
    const iniciados = lista
      .filter((event) => event.event_name === 'checkout_iniciado')
      .sort((a, b) => a.marca - b.marca);
    const ultimo = iniciados[iniciados.length - 1];

    if (!ultimo || agora - ultimo.marca < esperaMs) {
      return;
    }

    const resolvido = lista.some((event) => event.event_name !== 'checkout_iniciado' && event.marca >= ultimo.marca);

    if (!resolvido) {
      abandonos.push({
        userId,
        planKey: ultimo.metadata?.plan_key || null,
        origem: ultimo.metadata?.origem || null,
      });
    }
  });

  return abandonos;
}

async function fetchRecentEvents(now = new Date()) {
  const { url, serviceRoleKey } = getConfig();
  const query = new URLSearchParams({
    select: 'user_id,event_name,metadata,created_at',
    event_name: `in.(${EVENTOS.join(',')})`,
    created_at: `gte.${new Date(now.getTime() - JANELA_MS).toISOString()}`,
    user_id: 'not.is.null',
    order: 'created_at.asc',
    limit: '1000',
  });
  const response = await fetch(`${url}/rest/v1/events?${query.toString()}`, {
    headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
  });

  if (!response.ok) {
    throw new Error(`leitura de eventos falhou (${response.status})`);
  }

  const rows = await response.json();
  return Array.isArray(rows) ? rows : [];
}

async function runCheckoutAbandonment({ dryRun = false, now = new Date() } = {}) {
  const { url, serviceRoleKey } = getConfig();

  if (!url || !serviceRoleKey) {
    return { disponivel: false, abandonos: 0, gravados: 0 };
  }

  const abandonos = findAbandonedCheckouts(await fetchRecentEvents(now), now);
  let gravados = 0;

  if (!dryRun) {
    for (const abandono of abandonos) {
      const resultado = await recordServerEvent({
        eventName: 'checkout_abandonado',
        userId: abandono.userId,
        metadata: { plan_key: abandono.planKey, origem: abandono.origem },
      });

      if (resultado.ok) {
        gravados += 1;
      }
    }
  }

  // Sem conta nem e-mail no resumo: a resposta pode parar em log de agendador.
  return { disponivel: true, simulacao: dryRun, abandonos: abandonos.length, gravados };
}

module.exports = {
  ESPERA_MS,
  findAbandonedCheckouts,
  runCheckoutAbandonment,
};
