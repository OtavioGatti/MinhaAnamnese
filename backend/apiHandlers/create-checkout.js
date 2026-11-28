const crypto = require('crypto');
const MERCADO_PAGO_PREFERENCES_URL = 'https://api.mercadopago.com/checkout/preferences';
const MERCADO_PAGO_PREAPPROVAL_URL = 'https://api.mercadopago.com/preapproval';
const BILLING_VERSION = 'v2';
const DEBUG_CHECKOUT = process.env.DEBUG_CHECKOUT === 'true';
const {
  DEFAULT_PLAN_KEY,
  getBillingPlan,
  getDiscountedPlanAmount,
  isPlanOnSale,
  normalizeDiscountRate,
  normalizePlanKey,
  planAllowsAffiliate,
} = require('../config/billingPlans');
const { resolveAffiliateForCheckout } = require('../services/affiliates');
const { recordServerEvent } = require('../services/serverEvents');
const {
  getActiveBillingSubscriptionByUserId,
  upsertBillingSubscription,
} = require('../services/billingSubscriptions');
const {
  buildDeviceHeaders,
  describeCardSubscriptionFailure,
  isCardCheckoutEnabled,
  isSemiannualPageCheckoutEnabled,
  normalizeCardToken,
  normalizeDeviceId,
} = require('../services/cardCheckout');
const {
  buildOrderPayload,
  createOrder,
  describeOrderResponse,
  isOrdersConfigured,
  normalizeOrderPaymentInput,
} = require('../services/mercadoPagoOrders');
const { describeDeclineReason } = require('../utils/paymentDeclineReasons');
const { consumeRateLimit } = require('../utils/rateLimit');
const { resolveSupabaseUser } = require('../utils/supabaseAuth');
const { reconcileOrderById } = require('./webhook/mercadopago');

// O caminho do cartão faz uma cobrança de validação: é alvo de quem testa
// cartão roubado. Limite por conta e por IP (várias contas na mesma máquina).
const CARD_RATE_LIMITS = [
  { scope: 'card_checkout', porConta: true, limit: 5, windowMs: 30 * 60 * 1000 },
  { scope: 'card_checkout_ip', porConta: false, limit: 10, windowMs: 30 * 60 * 1000 },
  // Clique duplo: as duas requisições passariam juntas pela checagem de
  // assinatura ativa e criariam duas assinaturas no mesmo cartão.
  { scope: 'card_checkout_burst', porConta: true, limit: 1, windowMs: 15 * 1000 },
];

function logCheckoutError(message, context = {}) {
  if (!DEBUG_CHECKOUT) {
    return;
  }

  console.error('checkout:', message, context);
}

function getMercadoPagoAccessToken() {
  return (
    process.env.MERCADO_PAGO_ACCESS_TOKEN ||
    process.env.MP_ACCESS_TOKEN ||
    process.env.MERCADOPAGO_ACCESS_TOKEN
  );
}

function normalizeBaseUrl(value) {
  const rawValue = String(value || '').trim();

  if (!rawValue) {
    return '';
  }

  return rawValue.startsWith('http://') || rawValue.startsWith('https://')
    ? rawValue.replace(/\/+$/, '')
    : `https://${rawValue.replace(/\/+$/, '')}`;
}

function buildApiRouteUrl(baseUrl, routePath) {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);

  if (!normalizedBaseUrl) {
    return '';
  }

  const normalizedRoutePath = String(routePath || '').replace(/^\/+/, '');

  if (normalizedBaseUrl.endsWith('/api')) {
    return `${normalizedBaseUrl}/${normalizedRoutePath.replace(/^api\//, '')}`;
  }

  return `${normalizedBaseUrl}/${normalizedRoutePath}`;
}

function getConfiguredAppBaseUrl() {
  return normalizeBaseUrl(
    process.env.PUBLIC_APP_URL ||
      process.env.APP_BASE_URL ||
      process.env.FRONTEND_APP_URL ||
      process.env.VERCEL_PROJECT_PRODUCTION_URL ||
      process.env.VERCEL_URL,
  );
}

function getConfiguredApiBaseUrl() {
  return normalizeBaseUrl(
    process.env.PUBLIC_API_URL ||
      process.env.BACKEND_PUBLIC_URL ||
      process.env.API_BASE_URL ||
      process.env.VITE_API_URL,
  );
}

function getBaseUrl(req) {
  const configuredBaseUrl = getConfiguredAppBaseUrl();

  if (configuredBaseUrl) {
    return configuredBaseUrl;
  }

  const forwardedProto = Array.isArray(req.headers['x-forwarded-proto'])
    ? req.headers['x-forwarded-proto'][0]
    : req.headers['x-forwarded-proto'];
  const host = req.headers.host || '';

  if (host.startsWith('localhost:') || host.startsWith('127.0.0.1:')) {
    return 'http://localhost:3000';
  }

  const protocol = forwardedProto || 'https';
  return host ? `${protocol}://${host}` : '';
}

function getWebhookUrl(req) {
  const configuredWebhookUrl = normalizeBaseUrl(process.env.MERCADO_PAGO_WEBHOOK_URL);

  if (configuredWebhookUrl) {
    return configuredWebhookUrl;
  }

  const configuredApiBaseUrl = getConfiguredApiBaseUrl();

  if (configuredApiBaseUrl) {
    return buildApiRouteUrl(configuredApiBaseUrl, 'api/webhook/mercadopago');
  }

  return buildApiRouteUrl(getBaseUrl(req), 'api/webhook/mercadopago');
}

function getMissingCheckoutConfigKeys() {
  const missing = [];

  if (!getMercadoPagoAccessToken()) {
    missing.push('MERCADO_PAGO_ACCESS_TOKEN');
  }

  if (!getConfiguredAppBaseUrl()) {
    missing.push('PUBLIC_APP_URL');
  }

  return missing;
}

function createConfigError(message) {
  const error = new Error(message);
  error.code = 'CHECKOUT_CONFIG_ERROR';
  return error;
}

function createProviderError(message, statusCode = 502) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function getCheckoutBaseUrl(req) {
  const baseUrl = getBaseUrl(req);

  if (!baseUrl) {
    throw createConfigError(
      'Checkout indisponivel: configure PUBLIC_APP_URL ou APP_BASE_URL no servidor.',
    );
  }

  return baseUrl;
}

// Metadata do pagamento avulso. É por ela que o webhook reconhece o plano
// (product/plan_key), o dono e o desconto do afiliado — o checkout do Mercado
// Pago e o pagamento criado na nossa página mandam exatamente a mesma.
function buildOneTimeMetadata({ email, userId, plan, affiliate, discountRate, chargeAmount }) {
  return {
    userId,
    user_id: userId,
    email,
    plan: 'pro',
    product: plan.product,
    plan_key: plan.key,
    plan_days: plan.days,
    billing_kind: plan.billingKind,
    billing_version: BILLING_VERSION,
    affiliate_id: affiliate?.id || null,
    affiliate_code: affiliate?.code || null,
    discount_rate: discountRate > 0 ? discountRate : null,
    list_price: plan.price,
    charged_amount: chargeAmount,
  };
}

function buildOneTimeCheckoutPayload({ baseUrl, webhookUrl, email, userId, plan, affiliate, discountRate, chargeAmount }) {
  return {
    items: [
      {
        title: plan.title,
        quantity: 1,
        unit_price: chargeAmount,
        currency_id: plan.currencyId,
      },
    ],
    payer: {
      email,
    },
    metadata: buildOneTimeMetadata({ email, userId, plan, affiliate, discountRate, chargeAmount }),
    external_reference: userId,
    notification_url: webhookUrl,
    back_urls: {
      success: `${baseUrl}/?checkout=success`,
      pending: `${baseUrl}/?checkout=pending`,
      failure: `${baseUrl}/?checkout=failure`,
    },
    auto_return: 'approved',
  };
}

// Sem cardTokenId: a assinatura nasce "pending" e a pessoa autoriza na página
// do Mercado Pago (init_point). Com cardTokenId (cartão digitado na nossa
// página): já nasce "authorized" e o Mercado Pago agenda a primeira cobrança.
function buildSubscriptionPayload({ baseUrl, webhookUrl, email, userId, plan, chargeAmount, cardTokenId = null }) {
  return {
    reason: plan.reason,
    external_reference: userId,
    payer_email: email,
    // Sem notification_url o Mercado Pago não avisa os pagamentos da assinatura
    // e o usuário nunca é promovido a Pro.
    notification_url: webhookUrl || undefined,
    auto_recurring: {
      frequency: 1,
      frequency_type: 'months',
      transaction_amount: chargeAmount,
      currency_id: plan.currencyId,
    },
    back_url: `${baseUrl}/?checkout=success`,
    ...(cardTokenId ? { card_token_id: cardTokenId, status: 'authorized' } : { status: 'pending' }),
  };
}

async function postMercadoPagoJson(url, payload, userId, label, extraHeaders = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${getMercadoPagoAccessToken()}`,
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  });

  if (response.status === 401 || response.status === 403) {
    logCheckoutError(`${label} auth failed`, {
      status: response.status,
      userId,
    });

    throw createProviderError(
      'Checkout indisponivel: token do Mercado Pago ausente ou invalido no servidor.',
      503,
    );
  }

  if (!response.ok) {
    const providerBody = await response.text();

    logCheckoutError(`${label} request failed`, {
      status: response.status,
      userId,
      providerBody,
    });

    const error = createProviderError('Nao foi possivel iniciar o pagamento com o provedor.');
    // Motivo do provedor para o caminho do cartão, que precisa dizer à pessoa
    // se o problema é o cartão (ex.: não aceita recorrência).
    const providerJson = parseJsonSafely(providerBody);
    error.providerStatus = response.status;
    error.providerMessage = providerJson?.message || null;
    error.providerCode = providerJson?.code || null;
    throw error;
  }

  return response.json();
}

// Código e mensagem do Mercado Pago, curtos e só com caracteres comuns: vão
// para o log e para o evento do painel.
function describeProviderDetail(error) {
  const bruto = [error?.providerCode, error?.providerMessage].filter(Boolean).join(': ');
  return bruto.replace(/[^\w .:,()/-]/g, '').slice(0, 100) || null;
}

function parseJsonSafely(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function getInitPointOrThrow(providerResponse, userId, label) {
  const checkoutUrl = providerResponse?.init_point;

  if (!checkoutUrl) {
    logCheckoutError(`${label} missing init_point`, {
      userId,
      responseKeys: providerResponse && typeof providerResponse === 'object'
        ? Object.keys(providerResponse)
        : [],
    });

    throw createProviderError('O provedor de pagamento nao retornou um link valido.');
  }

  return checkoutUrl;
}

// Limites de tentativa do pagamento na página (mensal e semestral dividem os
// mesmos: quem testa cartão roubado não escolhe plano).
async function consumeCardRateLimits({ req, userId }) {
  for (const regra of CARD_RATE_LIMITS) {
    const rateLimit = await consumeRateLimit({
      req,
      scope: regra.scope,
      userId: regra.porConta ? userId : null,
      limit: regra.limit,
      windowMs: regra.windowMs,
    });

    if (!rateLimit.allowed) {
      return {
        statusCode: 429,
        body: {
          success: false,
          error: 'Muitas tentativas de pagamento em sequência. Aguarde alguns minutos e tente de novo.',
        },
        retryAfterSeconds: rateLimit.retryAfterSeconds,
      };
    }
  }

  return null;
}

// Medição da oferta do anual: o pagamento foi criado no Mercado Pago (Pix
// gerado, cartão enviado ou página do Mercado Pago aberta). Gravado aqui, e não
// no navegador, para valer também para quem recusou cookies — é a base do
// checkout_abandonado. Mensal e semestral ficam como estavam.
async function registrarCheckoutIniciado({ plan, userId, origem }) {
  if (plan?.key !== 'annual') {
    return;
  }

  await recordServerEvent({
    eventName: 'checkout_iniciado',
    userId,
    metadata: { plan_key: plan.key, billing_kind: plan.billingKind, origem },
  }).catch(() => null);
}

// Travas do semestral na página. Sem checagem de assinatura ativa: é
// pagamento avulso, como no checkout do Mercado Pago.
async function checkOnPagePaymentRequest({ req, userId, plan, input }) {
  if (!isSemiannualPageCheckoutEnabled() || !isOrdersConfigured()) {
    return {
      statusCode: 503,
      body: {
        success: false,
        code: 'CARD_CHECKOUT_DISABLED',
        error: 'Pagamento nesta página está indisponível no momento.',
      },
    };
  }

  if (plan.billingKind !== 'one_time') {
    return {
      statusCode: 400,
      body: { success: false, error: 'Este pagamento vale só para os planos semestral e anual.' },
    };
  }

  if (!input) {
    return {
      statusCode: 400,
      body: { success: false, code: 'CARD_TOKEN_INVALID', error: 'Os dados do pagamento expiraram. Preencha de novo.' },
    };
  }

  return consumeCardRateLimits({ req, userId });
}

// Travas do pagamento com cartão, antes de qualquer chamada ao Mercado Pago.
// Devolve a resposta de recusa, ou null para seguir.
async function checkCardCheckoutRequest({ req, userId, plan, cardTokenId }) {
  if (!isCardCheckoutEnabled()) {
    return {
      statusCode: 503,
      body: {
        success: false,
        code: 'CARD_CHECKOUT_DISABLED',
        error: 'Pagamento com cartão nesta página está indisponível no momento.',
      },
    };
  }

  // Só a assinatura mensal é recorrente; o semestral segue pelo checkout do
  // Mercado Pago, que também aceita Pix.
  if (plan.billingKind !== 'subscription') {
    return {
      statusCode: 400,
      body: { success: false, error: 'O pagamento com cartão nesta página vale só para o plano mensal.' },
    };
  }

  if (!cardTokenId) {
    return {
      statusCode: 400,
      body: { success: false, code: 'CARD_TOKEN_INVALID', error: 'Os dados do cartão expiraram. Digite o cartão de novo.' },
    };
  }

  const limite = await consumeCardRateLimits({ req, userId });

  if (limite) {
    return limite;
  }

  // A assinatura com cartão nasce autorizada: uma segunda cobraria o mesmo
  // cartão todo mês. Sem conseguir consultar, recusa em vez de arriscar.
  const ativa = await getActiveBillingSubscriptionByUserId(userId).catch(() => undefined);

  if (ativa === undefined) {
    return {
      statusCode: 503,
      body: { success: false, error: 'Não foi possível confirmar sua assinatura agora. Tente de novo em instantes.' },
    };
  }

  if (ativa) {
    return {
      statusCode: 409,
      body: {
        success: false,
        code: 'SUBSCRIPTION_ALREADY_ACTIVE',
        error: 'Você já tem uma assinatura mensal ativa. Nenhuma nova cobrança foi feita.',
      },
    };
  }

  return null;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Metodo nao permitido.',
    });
  }

  const missingConfigKeys = getMissingCheckoutConfigKeys();

  if (missingConfigKeys.length > 0) {
    return res.status(503).json({
      success: false,
      error: `Checkout indisponivel: configure ${missingConfigKeys.join(' e ')} no Render.`,
    });
  }

  try {
    const auth = await resolveSupabaseUser(req);

    if (!auth.user) {
      return res.status(auth.statusCode).json({
        success: false,
        error: auth.error,
      });
    }

    const userId = auth.user.id;
    const email = auth.user.email;

    if (!email || typeof email !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'E-mail invalido para iniciar o checkout.',
      });
    }

    const body = req.body || {};
    const plan = getBillingPlan(normalizePlanKey(body.planKey || DEFAULT_PLAN_KEY));

    // Oferta com prazo (plano anual): a trava é aqui, no relógio do servidor.
    // Esconder o cartão na tela não basta. Pagamento já criado antes do prazo
    // segue valendo: o webhook não olha esta data.
    if (!isPlanOnSale(plan)) {
      return res.status(410).json({
        success: false,
        code: 'OFFER_ENDED',
        error: 'Esta oferta terminou. Os planos mensal e semestral continuam disponíveis.',
      });
    }

    const pagamentoComCartao = body.cardToken !== undefined && body.cardToken !== null;
    const cardTokenId = pagamentoComCartao ? normalizeCardToken(body.cardToken) : null;
    // Só nos pagamentos digitados na nossa página: no redirecionamento quem
    // coleta o aparelho é a página do próprio Mercado Pago.
    const deviceHeaders = buildDeviceHeaders(normalizeDeviceId(body.deviceId));

    if (pagamentoComCartao) {
      const recusa = await checkCardCheckoutRequest({ req, userId, plan, cardTokenId });

      if (recusa) {
        if (recusa.retryAfterSeconds && typeof res.setHeader === 'function') {
          res.setHeader('Retry-After', String(recusa.retryAfterSeconds));
        }

        return res.status(recusa.statusCode).json(recusa.body);
      }
    }

    // Semestral na nossa página (cartão ou Pix), em vez do checkout do Mercado Pago.
    const pagamentoNaPagina = !pagamentoComCartao && body.payment !== undefined && body.payment !== null;
    const dadosDoPagamento = pagamentoNaPagina ? normalizeOrderPaymentInput(body.payment) : null;

    if (pagamentoNaPagina) {
      const recusa = await checkOnPagePaymentRequest({ req, userId, plan, input: dadosDoPagamento });

      if (recusa) {
        if (recusa.retryAfterSeconds && typeof res.setHeader === 'function') {
          res.setHeader('Retry-After', String(recusa.retryAfterSeconds));
        }

        return res.status(recusa.statusCode).json(recusa.body);
      }
    }

    const baseUrl = getCheckoutBaseUrl(req);
    // A indicação salva na conta vale mais que o código do navegador. Chama
    // SEMPRE, não só quando vem código: a conta pode ter indicação mesmo sem
    // código no navegador (link aberto em outro dispositivo, vínculo manual).
    // Plano sem indicação (anual): nem desconto, nem comissão, nem registro
    // de checkout na conta do afiliado.
    const affiliate = planAllowsAffiliate(plan)
      ? await resolveAffiliateForCheckout({
        affiliateCode: body.affiliateCode,
        affiliateCodeSource: body.affiliateCodeSource,
        buyerUserId: userId,
        sourceUrl: body.sourceUrl,
      }).catch(() => null)
      : null;

    // Desconto sempre resolvido server-side a partir do afiliado registrado;
    // o cliente envia apenas o código. Sem afiliado ou desconto: preço cheio.
    const discountRate = normalizeDiscountRate(affiliate?.discount_rate);
    const chargeAmount = getDiscountedPlanAmount(plan, discountRate);

    if (plan.billingKind === 'subscription') {
      const payload = buildSubscriptionPayload({
        baseUrl,
        webhookUrl: getWebhookUrl(req),
        email,
        userId,
        plan,
        chargeAmount,
        cardTokenId,
      });
      let providerResponse;

      try {
        providerResponse = await postMercadoPagoJson(
          MERCADO_PAGO_PREAPPROVAL_URL,
          payload,
          userId,
          'mercado pago preapproval',
          pagamentoComCartao ? deviceHeaders : {},
        );
      } catch (error) {
        // No cartão, a recusa do provedor é sobre o cartão: a pessoa precisa
        // saber o motivo para corrigir ou trocar. O fluxo antigo segue igual.
        if (pagamentoComCartao && error?.providerStatus) {
          const falha = describeCardSubscriptionFailure(error);
          const detalhe = describeProviderDetail(error);

          // Sempre no log: a tradução para a pessoa é ampla, e sem a resposta
          // original não dá para saber por que um cartão não passou (caso real
          // de 23/09/2026: "dados do cartão expiraram" sem causa conhecida).
          // A resposta do Mercado Pago não traz dado do cartão.
          console.warn('checkout cartão: Mercado Pago recusou', JSON.stringify({
            status: error.providerStatus,
            codigo: falha.code,
            detalhe,
          }));

          return res.status(falha.statusCode).json({
            success: false,
            code: falha.code,
            error: falha.error,
            detalhe,
          });
        }

        throw error;
      }

      // Com cartão não há página do Mercado Pago para abrir: a assinatura já
      // vem autorizada.
      const checkoutUrl = pagamentoComCartao
        ? null
        : getInitPointOrThrow(providerResponse, userId, 'mercado pago preapproval');
      const preapprovalId = providerResponse?.id || null;

      if (preapprovalId) {
        await upsertBillingSubscription({
          preapprovalId,
          userId,
          status: providerResponse?.status || 'pending',
          planKey: plan.key,
          amount: chargeAmount,
          currencyId: plan.currencyId,
          payerEmail: email,
          externalReference: userId,
          nextPaymentDate: providerResponse?.next_payment_date || null,
          affiliateId: affiliate?.id || null,
          affiliateCode: affiliate?.code || null,
          providerCreatedAt: providerResponse?.date_created || null,
        }).catch((error) => {
          logCheckoutError('failed to persist preapproval snapshot', {
            userId,
            preapprovalId,
            message: error?.message || 'unknown_error',
          });
        });
      }

      if (pagamentoComCartao) {
        return res.status(200).json({
          success: true,
          data: {
            preapproval_id: preapprovalId,
            status: providerResponse?.status || null,
            plan_key: plan.key,
            billing_kind: plan.billingKind,
            charged_amount: chargeAmount,
            discount_rate: discountRate,
          },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          init_point: checkoutUrl,
          plan_key: plan.key,
          billing_kind: plan.billingKind,
          charged_amount: chargeAmount,
          discount_rate: discountRate,
        },
      });
    }

    if (dadosDoPagamento) {
      let pedido;

      try {
        // Chave de idempotência obrigatória: a mesma requisição repetida (rede
        // instável) não vira duas cobranças.
        pedido = await createOrder(
          buildOrderPayload({ userId, email, plan, chargeAmount, input: dadosDoPagamento }),
          crypto.randomUUID(),
          { extraHeaders: deviceHeaders },
        );
      } catch (error) {
        if (error?.providerStatus) {
          const falha = describeCardSubscriptionFailure(error);
          const detalhe = describeProviderDetail(error);
          console.warn('checkout semestral: Mercado Pago recusou o pedido', JSON.stringify({
            status: error.providerStatus,
            codigo: falha.code,
            detalhe,
          }));
          return res.status(falha.statusCode).json({ success: false, code: falha.code, error: falha.error, detalhe });
        }

        throw error;
      }

      const resposta = describeOrderResponse(pedido, { describeDecline: describeDeclineReason });

      await registrarCheckoutIniciado({ plan, userId, origem: body.origem });

      if (resposta.statusCode === 422) {
        console.warn('checkout semestral: pagamento recusado', JSON.stringify({ detalhe: resposta.body.detalhe || null }));
      }

      // Aprovado no cartão: libera o Pro agora, sem esperar o webhook (os dois
      // são idempotentes; quem chegar primeiro processa). Se o pagamento ainda
      // não apareceu na busca do Mercado Pago, a tela confirma em seguida.
      if (resposta.processar) {
        const confirmacao = await reconcileOrderById(resposta.body.data.order_id, { expectedUserId: userId }).catch((error) => {
          logCheckoutError('failed to process approved on-page order', {
            userId,
            orderId: resposta.body.data.order_id,
            message: error?.message || 'unknown_error',
          });
          return null;
        });

        resposta.body.data.reconciled = Boolean(confirmacao?.reconciled);
      }

      return res.status(resposta.statusCode).json(resposta.body);
    }

    const payload = buildOneTimeCheckoutPayload({
      baseUrl,
      webhookUrl: getWebhookUrl(req),
      email,
      userId,
      plan,
      affiliate,
      discountRate,
      chargeAmount,
    });
    const providerResponse = await postMercadoPagoJson(
      MERCADO_PAGO_PREFERENCES_URL,
      payload,
      userId,
      'mercado pago preference',
    );
    const checkoutUrl = getInitPointOrThrow(providerResponse, userId, 'mercado pago preference');

    await registrarCheckoutIniciado({ plan, userId, origem: body.origem });

    return res.status(200).json({
      success: true,
      data: {
        init_point: checkoutUrl,
        plan_key: plan.key,
        billing_kind: plan.billingKind,
        charged_amount: chargeAmount,
        discount_rate: discountRate,
      },
    });
  } catch (error) {
    if (error?.code === 'CHECKOUT_CONFIG_ERROR') {
      return res.status(503).json({
        success: false,
        error: error.message,
      });
    }

    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        error: error.message,
      });
    }

    logCheckoutError('unexpected create-checkout failure', {
      message: error?.message || 'unknown_error',
    });

    return res.status(500).json({
      success: false,
      error: 'Nao foi possivel iniciar o pagamento no momento.',
    });
  }
};

// Exportados para os testes do pagamento com cartão.
module.exports.buildSubscriptionPayload = buildSubscriptionPayload;
module.exports.checkCardCheckoutRequest = checkCardCheckoutRequest;
module.exports.describeProviderDetail = describeProviderDetail;
module.exports.checkOnPagePaymentRequest = checkOnPagePaymentRequest;
