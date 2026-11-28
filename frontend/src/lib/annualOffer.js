// Oferta do plano anual (Black Friday 2026): prazo, cronômetro e origem.
//
// O cronômetro é verdadeiro por construção:
// - o fim do prazo e a hora de agora vêm do servidor (GET /api/offer); o
//   relógio do aparelho só anima os segundos a partir daí. Relógio adiantado
//   ou atrasado não muda o tempo restante;
// - o prazo é o mesmo para todos: não reinicia nem é individual;
// - ao zerar, `open` vira false na hora e a oferta some sem recarregar. Quem
//   recusa o pagamento fora do prazo é o servidor (create-checkout).
import { useEffect, useRef, useState } from 'react';
import { ANNUAL_OFFER_ENDS_AT } from '../billingPlans';
import { API_BASE_URL } from '../config';

import { DIA_MS, computeRemainingMs } from './offerClock';

export {
  OFFER_ORIGINS,
  computeRemainingMs,
  formatCountdown,
  normalizeOfferOrigin,
  offerOriginFromSearch,
} from './offerClock';

const DIA = DIA_MS;

async function fetchOfferState() {
  const antes = Date.now();
  const response = await fetch(`${API_BASE_URL}/offer`, { cache: 'no-store' });
  const json = await response.json();
  const depois = Date.now();

  if (!response.ok || !json?.success || !json?.data?.serverNow) {
    throw new Error('oferta indisponível');
  }

  // Meio do caminho entre o envio e a resposta: desconta a demora da rede.
  return { ...json.data, deviceNowAtLoad: Math.round((antes + depois) / 2) };
}

/**
 * Estado da oferta do anual.
 * - `open`: a oferta está no ar. Antes de o servidor responder vale a data
 *   espelhada no frontend, só para a tela não piscar; quem manda é o servidor.
 * - `ready`: a hora do servidor já chegou, o cronômetro pode mostrar números.
 * - `getRemainingMs()`: tempo restante agora, calculado pela hora do servidor.
 * - `lastDay`: últimas 24 horas.
 *
 * O estado só muda nas viradas (resposta do servidor, início do último dia,
 * fim do prazo). Quem redesenha a cada segundo é só o cronômetro
 * (OfferCountdown), não a tela inteira.
 */
export function useAnnualOffer() {
  const [servidor, setServidor] = useState(null);
  // Muda nas viradas, para recalcular `open` e `lastDay`.
  const [, setVirada] = useState(0);
  const tentativasRef = useRef(0);

  useEffect(() => {
    let cancelado = false;
    let timer = null;

    // O servidor (plano gratuito) pode estar acordando: tenta de novo algumas vezes.
    const carregar = () => {
      fetchOfferState()
        .then((dados) => {
          if (!cancelado) {
            setServidor(dados);
          }
        })
        .catch(() => {
          tentativasRef.current += 1;

          if (!cancelado && tentativasRef.current < 5) {
            timer = setTimeout(carregar, 4000 * tentativasRef.current);
          }
        });
    };

    carregar();

    return () => {
      cancelado = true;
      clearTimeout(timer);
    };
  }, []);

  const endsAt = servidor?.annual?.endsAt || ANNUAL_OFFER_ENDS_AT;
  const getRemainingMs = () => (servidor
    ? computeRemainingMs({
      endsAt,
      serverNowAtLoad: servidor.serverNow,
      deviceNowAtLoad: servidor.deviceNowAtLoad,
      deviceNow: Date.now(),
    })
    : Math.max(0, new Date(endsAt).getTime() - Date.now()));
  const remainingMs = getRemainingMs();
  const open = remainingMs > 0 && (servidor ? servidor.annual?.open !== false : true);

  // Acorda na virada para o último dia e no fim do prazo: a oferta some na
  // hora, sem recarregar a página.
  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const restante = getRemainingMs();
    const timers = [setTimeout(() => setVirada((n) => n + 1), restante + 50)];

    if (restante > DIA) {
      timers.push(setTimeout(() => setVirada((n) => n + 1), restante - DIA + 50));
    }

    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, servidor]);

  return {
    open,
    ready: Boolean(servidor),
    lastDay: open && remainingMs <= DIA,
    endsAt,
    getRemainingMs,
  };
}
