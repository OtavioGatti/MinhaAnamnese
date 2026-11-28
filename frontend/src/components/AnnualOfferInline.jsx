import OfferCountdown from './OfferCountdown';

/**
 * Oferta do anual dentro do cartão de teste vencido / recurso bloqueado.
 * Só aparece com a oferta no ar; o prazo é o real.
 */
function AnnualOfferInline({ offer, onCta, onCountdownClick }) {
  if (!offer?.open) {
    return null;
  }

  return (
    <div className="offer-inline" role="status">
      <p>
        Seu ano inteiro por R$ 149,90 acaba em <OfferCountdown offer={offer} onClick={onCountdownClick} />. Esse preço não volta.
      </p>
      <button type="button" className="btn btn-primario" onClick={onCta}>
        Garantir meu ano
      </button>
    </div>
  );
}

export default AnnualOfferInline;
