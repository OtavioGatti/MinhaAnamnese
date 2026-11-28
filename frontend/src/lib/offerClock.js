// Contas puras da oferta do anual (cronômetro e origem), sem React nem rede,
// para serem testadas de fora (backend/tests/annualPlan.test.js). O estado da
// oferta na tela fica em annualOffer.js.

const SEGUNDO = 1000;
const MINUTO = 60 * SEGUNDO;
const HORA = 60 * MINUTO;
export const DIA_MS = 24 * HORA;

// Por onde a pessoa chegou à oferta. Espelha ORIGENS_DA_OFERTA de
// backend/services/serverEvents.js.
export const OFFER_ORIGINS = ['email', 'whatsapp', 'barra', 'cartao', 'bloqueio', 'post', 'anuncio'];

export function normalizeOfferOrigin(value) {
  const origem = String(value || '').trim().toLowerCase();
  return OFFER_ORIGINS.includes(origem) ? origem : null;
}

// Origem pela utm do link. Valor desconhecido não é guardado.
export function offerOriginFromSearch(search = '') {
  const params = new URLSearchParams(search);
  const source = String(params.get('utm_source') || '').trim().toLowerCase();
  const medium = String(params.get('utm_medium') || '').trim().toLowerCase();

  if (source === 'email' || medium === 'email') {
    return 'email';
  }

  if (source === 'whatsapp' || medium === 'whatsapp') {
    return 'whatsapp';
  }

  // Anúncio pago (Meta, Google): utm_medium de mídia paga ou a fonte do anúncio.
  if (['ads', 'cpc', 'paid', 'paid_social'].includes(medium) || source === 'meta') {
    return 'anuncio';
  }

  if (['instagram', 'facebook', 'tiktok', 'post'].includes(source) || medium === 'social') {
    return 'post';
  }

  return null;
}

const doisDigitos = (n) => String(n).padStart(2, '0');

// "2d 04h 31min 12s". Sem dias, começa nas horas.
export function formatCountdown(ms) {
  const restante = Math.max(0, Math.floor(Number(ms) || 0));
  const dias = Math.floor(restante / DIA_MS);
  const horas = Math.floor((restante % DIA_MS) / HORA);
  const minutos = Math.floor((restante % HORA) / MINUTO);
  const segundos = Math.floor((restante % MINUTO) / SEGUNDO);
  const base = `${doisDigitos(horas)}h ${doisDigitos(minutos)}min ${doisDigitos(segundos)}s`;

  return dias > 0 ? `${dias}d ${base}` : base;
}

/**
 * Tempo restante, dado o fim do prazo, a hora do servidor medida na carga e o
 * relógio do aparelho naquele instante e agora. O relógio do aparelho só entra
 * como diferença (quanto tempo passou desde a carga), então dois aparelhos com
 * relógios diferentes chegam ao mesmo resultado.
 */
export function computeRemainingMs({ endsAt, serverNowAtLoad, deviceNowAtLoad, deviceNow }) {
  const fim = new Date(endsAt).getTime();
  const servidor = new Date(serverNowAtLoad).getTime();
  const decorrido = Number(deviceNow) - Number(deviceNowAtLoad);

  if (![fim, servidor, decorrido].every(Number.isFinite)) {
    return 0;
  }

  return Math.max(0, fim - (servidor + decorrido));
}
