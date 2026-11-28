import OfferCountdown from './OfferCountdown';

/**
 * Tela da oferta para quem acabou de criar a conta vindo do link da campanha:
 * aparece antes das boas-vindas. Textos fechados com o dono.
 *
 * O teste de 7 dias continua existindo ("Quero testar antes"), e o prazo da
 * oferta não acompanha o teste: o preço acaba na segunda para todo mundo.
 */
function AnnualOfferWelcome({ open, offer, onBuy, onTryFirst }) {
  if (!open || !offer?.open) {
    return null;
  }

  return (
    <div className="app-modal-backdrop" role="presentation">
      <div
        className="app-modal-card offer-welcome-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="offer-welcome-title"
      >
        <span className="workspace-kicker">Black Friday</span>
        <h2 id="offer-welcome-title">Seu ano inteiro por R$ 149,90</h2>
        <p className="offer-welcome-support">Em vez de R$ 298,80 no mensal. Só até segunda, 30/11.</p>
        <p className="offer-welcome-countdown">
          <OfferCountdown offer={offer} />
        </p>
        <button type="button" className="btn btn-primario offer-welcome-primary" onClick={onBuy}>
          Quero garantir meu ano
        </button>
        <button type="button" className="offer-welcome-secondary" onClick={onTryFirst}>
          Quero testar antes
        </button>
        <p className="offer-welcome-note">O teste dura 7 dias, mas este preço acaba na segunda, às 23h59.</p>
      </div>
    </div>
  );
}

export default AnnualOfferWelcome;
