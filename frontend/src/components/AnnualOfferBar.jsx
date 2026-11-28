import { useState } from 'react';
import OfferCountdown from './OfferCountdown';

const FUSO = 'America/Sao_Paulo';

function formatarDia(value) {
  const data = new Date(value || '');
  return Number.isNaN(data.getTime())
    ? ''
    : data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO });
}

/**
 * Barra fixa da oferta do anual, no topo da área logada, para quem não tem
 * plano pago vigente. Textos fechados com o dono.
 *
 * Pode ser recolhida, mas o estado não é guardado: a cada novo acesso ela
 * volta aberta. O prazo mostrado é sempre o real, igual para todos.
 */
function AnnualOfferBar({ offer, isTrialAccess = false, trialEndsAt = null, onCta, onCountdownClick }) {
  const [recolhida, setRecolhida] = useState(false);

  if (!offer?.open) {
    return null;
  }

  // "O anual acaba antes" só é verdade se o teste for além do fim da oferta.
  const testeVaiAlemDaOferta = isTrialAccess
    && trialEndsAt
    && new Date(trialEndsAt).getTime() > new Date(offer.endsAt).getTime();
  const cronometro = <OfferCountdown offer={offer} onClick={onCountdownClick} />;

  if (recolhida) {
    return (
      <div className={`offer-bar offer-bar-collapsed${offer.lastDay ? ' offer-bar-last-day' : ''}`} role="status">
        <p>Anual por R$ 149,90 acaba em {cronometro}</p>
        <button type="button" className="offer-bar-toggle" onClick={() => setRecolhida(false)}>
          Mostrar
        </button>
      </div>
    );
  }

  let texto;
  let botao = 'Garantir meu ano';

  if (offer.lastDay) {
    texto = <>Último dia: o anual por R$ 149,90 acaba hoje às 23h59. {cronometro}</>;
    botao = 'Garantir agora';
  } else if (testeVaiAlemDaOferta) {
    texto = <>Seu teste vai até {formatarDia(trialEndsAt)}. O anual por R$ 149,90 acaba antes, em {cronometro}.</>;
  } else {
    texto = <>Seu ano inteiro por R$ 149,90 acaba em {cronometro}. Esse preço não volta.</>;
  }

  return (
    <div className={`offer-bar${offer.lastDay ? ' offer-bar-last-day' : ''}`} role="status">
      <p>{texto}</p>
      <div className="offer-bar-actions">
        <button type="button" className="btn btn-primario" onClick={onCta}>
          {botao}
        </button>
        <button type="button" className="offer-bar-toggle" onClick={() => setRecolhida(true)} aria-label="Recolher a barra da oferta">
          Recolher
        </button>
      </div>
    </div>
  );
}

export default AnnualOfferBar;
