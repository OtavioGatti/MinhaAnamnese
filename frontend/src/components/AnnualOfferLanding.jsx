import OfferCountdown from './OfferCountdown';

/**
 * Tela da oferta para quem abre /assinar/anual SEM sessão (anúncio, e-mail,
 * WhatsApp): vem antes de qualquer formulário. Textos fechados com o dono.
 *
 * - "Criar conta e garantir meu ano": cadastro e, depois dele, o pagamento do
 *   anual direto;
 * - "Já tenho conta. Entrar": login e o pagamento direto;
 * - "Quero testar antes": cadastro normal do teste de 7 dias.
 * Depois do prazo ela não aparece (o link volta ao comportamento antigo).
 */
function AnnualOfferLanding({ open, offer, onCreateAccount, onLogin, onTryFirst }) {
  if (!open || !offer?.open) {
    return null;
  }

  return (
    <div className="app-modal-backdrop offer-landing-backdrop" role="presentation">
      <div
        className="app-modal-card offer-welcome-modal offer-landing-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="offer-landing-title"
      >
        <span className="workspace-kicker">Black Friday</span>
        <h1 id="offer-landing-title" className="offer-landing-title">Seu ano inteiro por <span className="offer-landing-price">R$ 149,90</span></h1>
        <p className="offer-welcome-support">Em vez de R$ 298,80 no mensal. Só até segunda, 30/11.</p>
        <p className="offer-welcome-countdown">
          <OfferCountdown offer={offer} />
        </p>
        <button type="button" className="btn btn-primario offer-welcome-primary" onClick={onCreateAccount}>
          Criar conta e garantir meu ano
        </button>
        <button type="button" className="offer-landing-login" onClick={onLogin}>
          Já tenho conta. Entrar
        </button>
        <button type="button" className="offer-welcome-secondary offer-landing-try" onClick={onTryFirst}>
          Quero testar antes
        </button>
        <p className="offer-welcome-note">O teste dura 7 dias, mas este preço acaba na segunda, às 23h59.</p>
      </div>
    </div>
  );
}

export default AnnualOfferLanding;
