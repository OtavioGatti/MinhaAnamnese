import { useEffect, useState } from 'react';
import { formatCountdown } from '../lib/annualOffer';

/**
 * Cronômetro da oferta do anual: "2d 04h 31min 12s", atualizado a cada segundo.
 *
 * Só mostra números depois que a hora do servidor chegou (`offer.ready`):
 * antes disso o tempo viria do relógio do aparelho, que pode estar errado.
 * Com `onClick`, vira botão (o clique é medido como `cronometro_click`).
 */
function OfferCountdown({ offer, onClick, className = '' }) {
  const [, setTique] = useState(0);
  const aberto = Boolean(offer?.open);

  useEffect(() => {
    if (!aberto) {
      return undefined;
    }

    const intervalo = setInterval(() => setTique((n) => n + 1), 1000);
    return () => clearInterval(intervalo);
  }, [aberto]);

  if (!aberto) {
    return null;
  }

  const texto = offer.ready ? formatCountdown(offer.getRemainingMs()) : '…';
  const classes = `offer-countdown ${className}`.trim();

  if (onClick) {
    return (
      <button type="button" className={classes} onClick={onClick} aria-label={`Oferta acaba em ${texto}. Ver o plano anual`}>
        <span role="timer" aria-live="off">{texto}</span>
      </button>
    );
  }

  return <span className={classes} role="timer" aria-live="off">{texto}</span>;
}

export default OfferCountdown;
