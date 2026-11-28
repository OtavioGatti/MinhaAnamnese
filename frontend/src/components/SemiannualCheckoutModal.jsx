import { useEffect, useRef, useState } from 'react';
import { loadMercadoPagoSdk, loadMercadoPagoSecurity } from '../lib/cardCheckout';
import CheckoutOutcome from './CheckoutOutcome';
import OfferCountdown from './OfferCountdown';

const CONTAINER_ID = 'semiannual-checkout-brick';

function formatCurrencyBRL(value) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value) || 0);
}

function formatDate(value) {
  const data = new Date(value || '');
  return Number.isNaN(data.getTime()) ? '' : data.toLocaleDateString('pt-BR');
}

function formatHour(value) {
  const data = new Date(value || '');
  return Number.isNaN(data.getTime())
    ? ''
    : data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Pagamento do plano semestral aqui mesmo: cartão de crédito à vista ou Pix.
 *
 * O formulário é o Payment Brick do Mercado Pago (aplicação só do semestral).
 * Cartão vira token no navegador; Pix vira QR Code gerado pelo servidor.
 * `onSubmitPayment` recebe o que o Brick devolve e resolve com o resultado do
 * servidor (describeSemiannualResult).
 */
function SemiannualCheckoutModal({
  open,
  publicKey,
  email,
  amount,
  listPrice,
  stage,
  message,
  pix,
  onSubmitPayment,
  onClose,
  onFallback,
  offerHostedCheckout = false,
  onRestart,
  accessUntil = null,
  metodo = null,
  // Semestral ou anual: o mesmo formulário serve aos dois.
  plan = null,
  // Oferta do anual: cronômetro acima do pagamento.
  offer = null,
  // Depois de pago: leva direto para a área de anamnese.
  onGoToApp = null,
}) {
  const anual = plan?.key === 'annual';
  const nomeDoPlano = anual ? 'Plano anual — única vez' : 'Plano Profissional Semestral';
  const tituloDoPlano = anual ? 'Plano anual' : 'Plano semestral';
  const periodoDoPlano = anual ? '12 meses' : '6 meses';
  const controllerRef = useRef(null);
  const codigoPixRef = useRef(null);
  // O Brick guarda o callback da hora em que foi criado.
  const onSubmitRef = useRef(onSubmitPayment);
  onSubmitRef.current = onSubmitPayment;
  const [carregando, setCarregando] = useState(true);
  const [falhaAoCarregar, setFalhaAoCarregar] = useState(false);
  // '' | 'copiado' | 'selecionado' (sem permissão para a área de transferência)
  const [copia, setCopia] = useState('');
  const mostraFormulario = stage === 'formulario' || stage === 'enviando';

  useEffect(() => {
    if (!open || !mostraFormulario) {
      return undefined;
    }

    let cancelado = false;
    setCarregando(true);
    setFalhaAoCarregar(false);

    // Identificação do aparelho para o antifraude; independe do formulário.
    loadMercadoPagoSecurity();

    loadMercadoPagoSdk()
      .then(async (MercadoPago) => {
        if (cancelado) {
          return;
        }

        const mp = new MercadoPago(publicKey, { locale: 'pt-BR' });
        const controller = await mp.bricks().create('payment', CONTAINER_ID, {
          initialization: {
            amount: Number(amount) || 0,
            payer: { email },
          },
          customization: {
            paymentMethods: {
              // À vista: parcelado exige o valor já com os juros no pedido.
              creditCard: 'all',
              bankTransfer: 'all',
              maxInstallments: 1,
            },
            visual: {
              texts: {
                formSubmit: `Pagar ${formatCurrencyBRL(amount)}`,
              },
            },
          },
          callbacks: {
            onReady: () => {
              if (!cancelado) {
                setCarregando(false);
              }
            },
            // Rejeitar a promessa mantém o formulário na tela para tentar de novo.
            onSubmit: async (dados) => {
              const resultado = await onSubmitRef.current(dados);

              if (!['aprovado', 'pix', 'em_analise'].includes(resultado?.kind)) {
                throw new Error(resultado?.kind || 'erro');
              }
            },
            onError: () => {
              if (!cancelado) {
                setCarregando(false);
              }
            },
          },
        });

        if (cancelado) {
          controller?.unmount?.();
          return;
        }

        controllerRef.current = controller;
      })
      .catch(() => {
        if (!cancelado) {
          setCarregando(false);
          setFalhaAoCarregar(true);
        }
      });

    return () => {
      cancelado = true;
      controllerRef.current?.unmount?.();
      controllerRef.current = null;
    };
    // O formulário é montado uma vez por abertura; mudar valor ou e-mail no
    // meio exigiria recriar o Brick e perder o que a pessoa digitou.
  }, [open, mostraFormulario, publicKey]);

  if (!open) {
    return null;
  }

  // Alguns navegadores e celulares negam a área de transferência. Aí o código
  // fica selecionado no campo, para copiar à mão, em vez de falhar calado.
  const copiarCodigo = async () => {
    let resultado = 'copiado';

    try {
      await navigator.clipboard.writeText(pix?.qr_code || '');
    } catch {
      codigoPixRef.current?.focus();
      codigoPixRef.current?.select();
      resultado = typeof document.execCommand === 'function' && document.execCommand('copy') ? 'copiado' : 'selecionado';
    }

    setCopia(resultado);
    setTimeout(() => setCopia(''), 4000);
  };

  const temDesconto = Number(listPrice) > Number(amount);

  // Pix direto, sem passar pelo formulário do Mercado Pago: o servidor só
  // precisa saber que o meio é Pix (valor e plano são definidos lá).
  const pagarComPix = () => {
    onSubmitRef.current({ selectedPaymentMethod: 'bank_transfer', formData: { payment_method_id: 'pix' } });
  };

  const resultados = {
    confirmado: {
      tom: 'sucesso',
      titulo: 'Pagamento confirmado!',
      // Espaço que não quebra: "meses" sozinho na segunda linha fica feio.
      subtitulo: `Seu acesso profissional está liberado por ${periodoDoPlano}.`,
      detalhes: [
        { rotulo: 'Valor pago', valor: formatCurrencyBRL(amount) },
        { rotulo: 'Forma de pagamento', valor: metodo === 'pix' ? 'Pix' : metodo === 'cartao' ? 'Cartão de crédito à vista' : '' },
        { rotulo: 'Acesso até', valor: formatDate(accessUntil) },
        { rotulo: 'Renovação', valor: 'Não renova sozinho' },
      ],
      nota: email ? `Enviamos a confirmação para ${email}.` : '',
      acaoPrincipal: anual ? 'Ir para a anamnese' : 'Começar a usar',
      onAcaoPrincipal: anual && onGoToApp ? onGoToApp : onClose,
    },
    em_analise: {
      tom: 'aguardando',
      titulo: 'Pagamento em análise',
      subtitulo: 'O banco está analisando o pagamento. Isso costuma levar poucos minutos.',
      detalhes: [{ rotulo: 'Valor', valor: formatCurrencyBRL(amount) }],
      nota: 'Pode fechar esta janela: o acesso é liberado sozinho e você recebe um e-mail quando for aprovado.',
      acaoPrincipal: 'Continuar usando o site',
      onAcaoPrincipal: onClose,
    },
    encerrado: {
      tom: 'neutro',
      titulo: 'O código Pix expirou',
      subtitulo: 'Nenhuma cobrança foi feita. Gere um novo código ou pague com cartão.',
      acaoPrincipal: 'Gerar novo código',
      onAcaoPrincipal: onRestart,
      acaoSecundaria: 'Fechar',
      onAcaoSecundaria: onClose,
    },
  };
  const resultado = resultados[stage];

  if (resultado) {
    return (
      <div className="app-modal-backdrop" role="presentation" onClick={onClose}>
        <div
          className="app-modal-card card-checkout-modal checkout-outcome-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="semiannual-checkout-title"
          onClick={(event) => event.stopPropagation()}
        >
          <CheckoutOutcome
            {...resultado}
            tituloId="semiannual-checkout-title"
            plano={nomeDoPlano}
            onClose={onClose}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="app-modal-backdrop" role="presentation" onClick={stage === 'enviando' ? undefined : onClose}>
      <div
        className="app-modal-card card-checkout-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="semiannual-checkout-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="app-modal-header">
          <div>
            <span className="workspace-kicker">{nomeDoPlano}</span>
            <h2 id="semiannual-checkout-title">{stage === 'pix' ? 'Pague com Pix' : tituloDoPlano}</h2>
            {mostraFormulario ? (
              <p>
                {temDesconto ? <s className="card-checkout-list-price">{formatCurrencyBRL(listPrice)}</s> : null}
                {' '}
                <strong>{formatCurrencyBRL(amount)}</strong> à vista, por {periodoDoPlano} de acesso. Pagamento único, sem
                renovação automática.
              </p>
            ) : null}
          </div>
          <button type="button" className="btn btn-secundario" onClick={onClose} disabled={stage === 'enviando'}>
            Fechar
          </button>
        </div>

        {stage === 'pix' && pix ? (
          <div className="pix-checkout">
            <span className="pix-checkout-chip" role="status">
              <span className="pix-checkout-dot" aria-hidden="true" />
              Aguardando pagamento
            </span>
            <p className="pix-checkout-amount">{formatCurrencyBRL(amount)}</p>
            {pix.qr_code_base64 ? (
              <img
                className="pix-checkout-qr"
                src={`data:image/png;base64,${pix.qr_code_base64}`}
                alt="QR Code do Pix"
                width="220"
                height="220"
              />
            ) : null}
            <ol className="pix-checkout-steps">
              <li>Abra o app do seu banco e escolha <strong>Pix</strong>.</li>
              <li>Leia o QR Code ou use o <strong>copia e cola</strong> abaixo.</li>
              <li>Pronto: esta tela confirma sozinha quando o Pix cair.</li>
            </ol>
            <label className="pix-checkout-label" htmlFor="pix-copia-e-cola">Pix copia e cola</label>
            <textarea
              ref={codigoPixRef}
              id="pix-copia-e-cola"
              className="pix-checkout-code"
              readOnly
              value={pix.qr_code}
              rows={3}
            />
            <button type="button" className="btn btn-primario pix-checkout-copy" onClick={copiarCodigo}>
              {copia === 'copiado' ? 'Código copiado' : 'Copiar código Pix'}
            </button>
            {copia === 'selecionado' ? (
              <p className="card-checkout-footnote" role="status">
                O código está selecionado acima: copie com Ctrl+C, ou toque e segure no celular.
              </p>
            ) : null}
            {pix.expires_at ? (
              <p className="card-checkout-footnote">O código vale até {formatHour(pix.expires_at)}.</p>
            ) : null}
          </div>
        ) : null}

        {mostraFormulario ? (
          <>
            {message ? <div className="templates-inline-error" role="alert">{message}</div> : null}
            {offerHostedCheckout && stage === 'formulario' ? (
              <div className="card-checkout-status">
                <button type="button" className="btn btn-primario" onClick={() => onFallback('pagina_mp_apos_recusa')}>
                  Pagar pela página do Mercado Pago
                </button>
              </div>
            ) : null}

            {falhaAoCarregar ? (
              <div className="card-checkout-status">
                <p>Não foi possível carregar o formulário de pagamento.</p>
                <button type="button" className="btn btn-primario" onClick={() => onFallback()}>
                  Pagar pela página do Mercado Pago
                </button>
              </div>
            ) : null}

            {anual && offer?.open ? (
              <p className="card-checkout-offer-deadline" role="status">
                Esse preço acaba em <OfferCountdown offer={offer} />
              </p>
            ) : null}

            {/* Anual: Pix em destaque, antes do formulário. O cartão continua logo abaixo. */}
            {anual && !falhaAoCarregar ? (
              <div className="card-checkout-pix-first">
                <button
                  type="button"
                  className="btn btn-primario"
                  onClick={pagarComPix}
                  disabled={stage === 'enviando'}
                >
                  {stage === 'enviando' ? 'Gerando o Pix...' : `Pagar ${formatCurrencyBRL(amount)} com Pix`}
                </button>
                <p className="card-checkout-footnote">
                  Ao continuar, você concorda com os{' '}
                  <a href="/termos" target="_blank" rel="noreferrer">Termos de uso</a>, que trazem as condições de
                  cancelamento e arrependimento.
                </p>
                <span className="card-checkout-divider">ou pague com cartão de crédito</span>
              </div>
            ) : null}

            {carregando && !falhaAoCarregar ? (
              <div className="card-checkout-status" role="status">Carregando pagamento seguro...</div>
            ) : null}

            <div id={CONTAINER_ID} className="card-checkout-brick" />

            <p className="card-checkout-footnote">
              Cartão de crédito à vista ou Pix. Os dados do cartão são digitados no formulário seguro do Mercado
              Pago e não passam pelos nossos servidores. Não é preciso ter conta no Mercado Pago.
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}

export default SemiannualCheckoutModal;
