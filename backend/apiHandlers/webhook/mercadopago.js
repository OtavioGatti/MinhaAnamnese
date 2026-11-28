const crypto = require('crypto');
const {
  calculateCommissionAmount,
  getBillingPlan,
  getBillingPlanByAmount,
  getBillingPlanByProduct,
  isExpectedChargedAmount,
  normalizeDiscountRate,
  normalizePlanKey,
  planAllowsAffiliate,
} = require('../../config/billingPlans');
const { recordServerEvent } = require('../../services/serverEvents');
const {
  cancelAffiliateCommissionForRefund,
  createAffiliateCommission,
  getAffiliateByCode,
  registerAffiliateCommissionLimit,
  resolveAffiliateCommissionEligibility,
  resolveStoredAffiliateForBuyer,
} = require('../../services/affiliates');
const { cancelMercadoPagoPreapproval } = require('../../services/mercadoPagoPreapprovals');
const {
  getBillingPaymentByPaymentId,
  upsertBillingPayment,
} = require('../../services/billingPayments');
const {
  getBillingSubscriptionByPreapprovalId,
  upsertBillingSubscription,
} = require('../../services/billingSubscriptions');
const { upsertProfile, getProfileByUserId: getStoredProfileByUserId } = require('../../services/profiles');
const { notifyApprovedPayment, notifyRejectedPayment } = require('../../services/billingNotifications');
const { isOnPagePayment } = require('../../services/cardCheckout');
const {
  buildOrderMetadata,
  findOrderPaymentId,
  getOrder,
  getOrderReference,
  getOrdersApplicationId,
  isOrdersConfigured,
} = require('../../services/mercadoPagoOrders');
const { isValidUserId } = require('../../utils/idValidation');

const MERCADO_PAGO_PAYMENT_API = 'https://api.mercadopago.com/v1/payments';
const MERCADO_PAGO_PREAPPROVAL_API = 'https://api.mercadopago.com/preapproval';
const MERCADO_PAGO_AUTHORIZED_PAYMENT_API = 'https://api.mercadopago.com/authorized_payments';
const DEBUG_BILLING = process.env.DEBUG_BILLING === 'true';

function logBillingError(message, context = {}) {
  if (!DEBUG_BILLING) {
    return;
  }

  console.error('billing:', message, context);
}

function getMercadoPagoToken() {
  return (
    process.env.MERCADO_PAGO_ACCESS_TOKEN ||
    process.env.MP_ACCESS_TOKEN ||
    process.env.MERCADOPAGO_ACCESS_TOKEN
  );
}

function getMercadoPagoWebhookSecret() {
  return (
    process.env.MERCADO_PAGO_WEBHOOK_SECRET ||
    process.env.MP_WEBHOOK_SECRET ||
    process.env.MERCADOPAGO_WEBHOOK_SECRET
  );
}

// Cada aplicação do Mercado Pago assina os avisos com o próprio segredo: a
// principal (Checkout Pro + Assinaturas) e a do semestral na página (Orders).
function getMercadoPagoWebhookSecrets() {
  return [getMercadoPagoWebhookSecret(), process.env.MERCADO_PAGO_ORDERS_WEBHOOK_SECRET]
    .filter((secret) => typeof secret === 'string' && secret.trim());
}

function isProductionEnvironment() {
  return process.env.NODE_ENV === 'production';
}

function getSupabaseConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

function parseMercadoPagoSignature(signatureHeader) {
  if (typeof signatureHeader !== 'string' || !signatureHeader.trim()) {
    return {
      ts: '',
      v1: '',
    };
  }

  return signatureHeader
    .split(',')
    .map((part) => part.trim())
    .reduce(
      (accumulator, part) => {
        const [key, value] = part.split('=');

        if (!key || !value) {
          return accumulator;
        }

        accumulator[key.trim()] = value.trim();
        return accumulator;
      },
      { ts: '', v1: '' },
    );
}

function getWebhookResourceId(req) {
  const body = req.body || {};
  const query = req.query || {};

  return (
    body?.data?.id ||
    body?.resource?.id ||
    body?.id ||
    query['data.id'] ||
    query.id ||
    null
  );
}

function getWebhookTopic(req) {
  const body = req.body || {};
  const query = req.query || {};

  return String(
    body.type ||
      body.topic ||
      body.action ||
      query.type ||
      query.topic ||
      '',
  ).toLowerCase();
}

function isAuthorizedPaymentWebhook(req) {
  // Pagamento gerado por uma assinatura (recorrência ou primeira cobrança).
  return getWebhookTopic(req).includes('authorized_payment');
}

// Status de pagamento em que o dinheiro voltou ao comprador: o acesso concedido
// por ele deixa de valer e a assinatura vinculada é cancelada automaticamente.
const REVOKED_PAYMENT_STATUSES = ['refunded', 'charged_back'];

function isRevokedPaymentStatus(status) {
  return REVOKED_PAYMENT_STATUSES.includes(String(status || '').toLowerCase());
}

function isSubscriptionWebhook(req) {
  const topic = getWebhookTopic(req);
  return topic.includes('preapproval') || topic.includes('subscription');
}

function isMercadoPagoWebhookSignatureValid(req, resourceId) {
  const secrets = getMercadoPagoWebhookSecrets();

  if (secrets.length === 0) {
    return {
      valid: !isProductionEnvironment(),
      enforced: false,
      missingSecret: true,
    };
  }

  const signatureHeader =
    req.headers['x-signature'] ||
    req.headers['X-Signature'] ||
    '';
  const requestId =
    req.headers['x-request-id'] ||
    req.headers['X-Request-Id'] ||
    '';
  const { ts, v1 } = parseMercadoPagoSignature(signatureHeader);

  if (!resourceId || !requestId || !ts || !v1) {
    return {
      valid: false,
      enforced: true,
      missingSecret: false,
    };
  }

  const actual = String(v1).toLowerCase();
  // O pedido da Orders API tem id alfanumérico (ORD...), que o Mercado Pago
  // assina em minúsculas; o id numérico de pagamento não muda.
  const ids = [...new Set([String(resourceId), String(resourceId).toLowerCase()])];
  const valid = secrets.some((secret) => ids.some((id) => {
    const expected = crypto
      .createHmac('sha256', secret)
      .update(`id:${id};request-id:${requestId};ts:${ts};`)
      .digest('hex')
      .toLowerCase();

    return actual.length === expected.length
      && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
  }));

  return {
    valid,
    enforced: true,
    missingSecret: false,
  };
}

async function getPaymentDetails(paymentId, accessToken) {
  const response = await fetch(`${MERCADO_PAGO_PAYMENT_API}/${paymentId}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error('failed to fetch payment');
  }

  return response.json();
}

async function getPreapprovalDetails(preapprovalId, accessToken) {
  const response = await fetch(`${MERCADO_PAGO_PREAPPROVAL_API}/${preapprovalId}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error('failed to fetch preapproval');
  }

  return response.json();
}

async function getAuthorizedPaymentDetails(authorizedPaymentId, accessToken) {
  const response = await fetch(`${MERCADO_PAGO_AUTHORIZED_PAYMENT_API}/${authorizedPaymentId}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error('failed to fetch authorized payment');
  }

  return response.json();
}

async function searchAuthorizedPayments(preapprovalId, accessToken) {
  const query = new URLSearchParams({ preapproval_id: preapprovalId });
  const response = await fetch(`${MERCADO_PAGO_AUTHORIZED_PAYMENT_API}/search?${query.toString()}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) {
    throw new Error('failed to search authorized payments');
  }

  const json = await response.json();
  return Array.isArray(json?.results) ? json.results : [];
}

// Entre vários pagamentos gerados pela mesma assinatura (recorrência), pega o
// mais recente com um payment.id resolvível.
function pickMostRecentAuthorizedPayment(results = []) {
  return results
    .filter((item) => item?.payment?.id || item?.payment_id)
    .reduce((latest, item) => {
      if (!latest) {
        return item;
      }

      const latestDate = new Date(latest.date_created || 0).getTime();
      const itemDate = new Date(item.date_created || 0).getTime();
      return itemDate > latestDate ? item : latest;
    }, null);
}

async function getSupabaseUserById(userId, { url, serviceRoleKey }) {
  const response = await fetch(`${url}/auth/v1/admin/users/${userId}`, {
    method: 'GET',
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    },
  });

  if (!response.ok) {
    throw new Error('failed to fetch user by id');
  }

  return response.json();
}

function normalizeBillingMetadata(currentMetadata, payment, plan, subscription = null, affiliateCode = null) {
  return {
    ...(currentMetadata || {}),
    last_payment_id: String(payment.id),
    last_payment_status: payment.status || null,
    last_approved_at: payment.date_approved || null,
    last_transaction_amount: Number(payment.transaction_amount) || null,
    last_currency_id: payment.currency_id || null,
    product: plan.product,
    plan_key: plan.key,
    billing_kind: plan.billingKind,
    plan_days: plan.days,
    preapproval_id: subscription?.preapproval_id || getPaymentPreapprovalId(payment) || null,
    affiliate_code: affiliateCode || null,
  };
}

function getNextPlanExpirationDate(currentPlanExpiresAt, planDays) {
  const days = Number(planDays) > 0 ? Number(planDays) : 30;
  const now = Date.now();
  const currentExpiry = currentPlanExpiresAt ? new Date(currentPlanExpiresAt).getTime() : 0;
  const baseTimestamp = Number.isFinite(currentExpiry) && currentExpiry > now ? currentExpiry : now;
  return new Date(baseTimestamp + (days * 24 * 60 * 60 * 1000)).toISOString();
}

async function updateSupabaseUserPlan(userId, currentMetadata, payment, plan, subscription, affiliateCode, { url, serviceRoleKey }) {
  const response = await fetch(`${url}/auth/v1/admin/users/${userId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify({
      user_metadata: {
        ...(currentMetadata || {}),
        plan: 'pro',
        billing: normalizeBillingMetadata(currentMetadata?.billing, payment, plan, subscription, affiliateCode),
      },
    }),
  });

  if (!response.ok) {
    throw new Error('failed to update user plan');
  }
}

function hasExpectedCurrency(payment, plan) {
  return payment?.currency_id === plan.currencyId;
}

function getPaymentMetadata(payment) {
  return payment?.metadata && typeof payment.metadata === 'object' ? payment.metadata : {};
}

function getPaymentPreapprovalId(payment) {
  const metadata = getPaymentMetadata(payment);
  return (
    payment?.preapproval_id ||
    metadata.preapproval_id ||
    metadata.preapprovalId ||
    // É aqui que a cobrança da assinatura diz de qual assinatura é (visto no
    // sandbox em 23/09/2026): metadata vem vazia. Sem ler este campo o aviso
    // comum de pagamento era descartado como "sem vínculo", e o Pro dependia
    // do aviso de fatura ou da busca de faturas, que demora a indexar.
    payment?.point_of_interaction?.transaction_data?.subscription_id ||
    null
  );
}

function getPaymentUserId(payment, subscription = null) {
  const metadata = getPaymentMetadata(payment);
  const candidate =
    metadata.userId ||
    metadata.user_id ||
    payment?.external_reference ||
    subscription?.user_id ||
    null;

  return isValidUserId(candidate) ? candidate : null;
}

function resolvePlanForPayment(payment, subscription = null) {
  const metadata = getPaymentMetadata(payment);
  const explicitPlanKey = metadata.plan_key || metadata.planKey || subscription?.plan_key || null;

  if (explicitPlanKey) {
    return getBillingPlan(normalizePlanKey(explicitPlanKey));
  }

  const productPlan = getBillingPlanByProduct(metadata.product || null);

  if (productPlan) {
    return productPlan;
  }

  return getBillingPlanByAmount(
    payment?.transaction_amount,
    subscription?.preapproval_id ? 'subscription' : null,
  );
}

function hasExpectedProduct(payment, plan, subscription = null) {
  if (subscription?.preapproval_id && plan.billingKind === 'subscription') {
    return true;
  }

  const metadata = getPaymentMetadata(payment);
  return metadata.product === plan.product;
}

function isApprovedPlanPayment(payment, plan, subscription = null, discountContext = {}) {
  return (
    payment?.status === 'approved' &&
    Boolean(payment?.date_approved) &&
    Boolean(plan) &&
    // Aceita preço cheio ou com desconto de afiliado. As taxas vêm de fontes
    // server-side (registro do afiliado, metadata criada pelo nosso checkout e
    // valor persistido da assinatura) — nunca do valor informado pelo cliente.
    isExpectedChargedAmount(plan, payment?.transaction_amount, {
      affiliateDiscountRate: discountContext.affiliateDiscountRate,
      metadataDiscountRate: discountContext.metadataDiscountRate,
      subscriptionAmount: subscription?.amount,
    }) &&
    hasExpectedCurrency(payment, plan) &&
    hasExpectedProduct(payment, plan, subscription)
  );
}

function getAffiliateCodeForPayment(payment, subscription = null) {
  const metadata = getPaymentMetadata(payment);
  return metadata.affiliate_code || metadata.affiliateCode || subscription?.affiliate_code || null;
}

// Valor como veio do Mercado Pago. Zero continua zero: o antigo
// `Number(x) || null` deixou ambíguo o "aprovado sem valor" de 13/09/2026, sem
// dizer se era validação de cartão (zero) ou dado que não veio.
function toProviderAmount(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const numero = Number(value);
  return Number.isFinite(numero) ? numero : null;
}

// Comissão só em pagamento aprovado, ou estornado (o estorno precisa do valor
// para cancelar). Na linha recusada ela aparecia sem nunca ter existido.
function shouldRecordCommission(status) {
  return status === 'approved' || isRevokedPaymentStatus(status);
}

// Montagem pura da linha de billing_payments, separada da gravação para ser
// testável sem banco.
function buildPaymentSnapshot(payment, userId, plan = null, subscription = null, affiliate = null, processedAt = null) {
  const status = payment.status || 'unknown';
  const amount = toProviderAmount(payment.transaction_amount);
  // Plano sem indicação (anual): a comissão é zero por regra, e fica gravada
  // como 0 (não vazio) para a linha dizer isso sozinha.
  const planoSemIndicacao = Boolean(plan) && !planAllowsAffiliate(plan);
  const comissaoDoAfiliado = affiliate && amount !== null && shouldRecordCommission(status)
    ? calculateCommissionAmount(amount, affiliate.commission_rate)
    : null;
  const commissionAmount = planoSemIndicacao
    ? (shouldRecordCommission(status) ? 0 : null)
    : comissaoDoAfiliado;

  return {
    paymentId: payment.id,
    userId,
    status,
    // Motivo técnico do resultado (ex.: cc_rejected_insufficient_amount).
    statusDetail: payment.status_detail || null,
    amount,
    currencyId: payment.currency_id || null,
    product: getPaymentMetadata(payment).product || plan?.product || null,
    planKey: plan?.key || null,
    billingKind: plan?.billingKind || null,
    preapprovalId: subscription?.preapproval_id || getPaymentPreapprovalId(payment) || null,
    affiliateId: planoSemIndicacao ? null : (affiliate?.id || null),
    affiliateCode: planoSemIndicacao
      ? null
      : (affiliate?.code || getAffiliateCodeForPayment(payment, subscription) || null),
    commissionAmount,
    externalReference: payment.external_reference || null,
    payerEmail: getPaymentMetadata(payment).email || payment?.payer?.email || subscription?.payer_email || null,
    providerCreatedAt: payment.date_created || null,
    processedAt,
  };
}

async function persistPaymentSnapshot(payment, userId, plan = null, subscription = null, affiliate = null, processedAt = null) {
  return upsertBillingPayment(buildPaymentSnapshot(payment, userId, plan, subscription, affiliate, processedAt));
}

// Aprovado no Mercado Pago que não conseguimos ligar a conta ou plano: ninguém
// recebe o Pro e nenhuma comissão é gerada. Precisa deixar rastro mesmo sem
// DEBUG_BILLING, porque em 13/09/2026 um caso assim passou sem log nenhum.
// Sem e-mail nem dado pessoal: só o que permite achar o pagamento no Mercado Pago.
function describeUnlinkedApprovedPayment({ payment, plan, userId, subscription, approvedPlanPayment }) {
  if (payment?.status !== 'approved') {
    return null;
  }

  let motivo = null;

  if (!plan) {
    motivo = 'plano_nao_identificado';
  } else if (!approvedPlanPayment) {
    motivo = 'valor_moeda_produto_ou_data_inesperados';
  } else if (!userId) {
    motivo = 'conta_nao_identificada';
  }

  if (!motivo) {
    return null;
  }

  return {
    paymentId: String(payment.id),
    status: payment.status,
    amount: toProviderAmount(payment.transaction_amount),
    viaAssinatura: Boolean(subscription?.preapproval_id || getPaymentPreapprovalId(payment)),
    motivo,
  };
}

async function persistPreapprovalSnapshot(preapproval, fallbackSubscription = null) {
  const userId = isValidUserId(preapproval?.external_reference)
    ? preapproval.external_reference
    : fallbackSubscription?.user_id || null;
  const plan = fallbackSubscription?.plan_key
    ? getBillingPlan(fallbackSubscription.plan_key)
    : getBillingPlanByAmount(preapproval?.auto_recurring?.transaction_amount, 'subscription') || getBillingPlan('monthly');

  return upsertBillingSubscription({
    preapprovalId: preapproval.id,
    userId,
    status: preapproval.status || fallbackSubscription?.status || 'pending',
    planKey: plan.key,
    amount: Number(preapproval?.auto_recurring?.transaction_amount) || fallbackSubscription?.amount || plan.price,
    currencyId: preapproval?.auto_recurring?.currency_id || fallbackSubscription?.currency_id || plan.currencyId,
    payerEmail: preapproval?.payer_email || fallbackSubscription?.payer_email || null,
    externalReference: preapproval?.external_reference || fallbackSubscription?.external_reference || null,
    nextPaymentDate: preapproval?.next_payment_date || fallbackSubscription?.next_payment_date || null,
    affiliateId: fallbackSubscription?.affiliate_id || null,
    affiliateCode: fallbackSubscription?.affiliate_code || null,
    providerCreatedAt: preapproval?.date_created || fallbackSubscription?.provider_created_at || null,
  });
}

async function handleSubscriptionWebhook(resourceId, accessToken) {
  const existingSubscription = await getBillingSubscriptionByPreapprovalId(resourceId).catch(() => null);
  const preapproval = await getPreapprovalDetails(resourceId, accessToken);

  await persistPreapprovalSnapshot(preapproval, existingSubscription).catch((error) => {
    logBillingError('failed to persist preapproval webhook snapshot', {
      preapprovalId: String(resourceId),
      message: error?.message || 'unknown_error',
    });
  });
}

async function handleAuthorizedPaymentWebhook(resourceId, accessToken, supabase) {
  const authorizedPayment = await getAuthorizedPaymentDetails(resourceId, accessToken);
  const paymentId = authorizedPayment?.payment?.id || authorizedPayment?.payment_id || null;
  const preapprovalId = authorizedPayment?.preapproval_id || null;

  if (!paymentId) {
    return { skipped: true };
  }

  // Reaproveita todo o fluxo de pagamento (validação, upgrade, comissão),
  // passando o preapproval como dica para resolver a assinatura/usuário.
  return handlePaymentWebhook(paymentId, accessToken, supabase, preapprovalId);
}

// Confirmação ativa (chamada pelo frontend ao voltar do checkout de sucesso),
// independente do webhook chegar. Assinaturas do Mercado Pago às vezes não
// notificam via notification_url — exigem Webhooks configurados a nível de
// Aplicação no painel do MP — então esta é a rede de segurança que evita
// depender só disso.
async function reconcileSubscriptionByPreapprovalId(preapprovalId, { expectedUserId = null } = {}) {
  const accessToken = getMercadoPagoToken();
  const supabase = getSupabaseConfig();

  if (!accessToken || !supabase.url || !supabase.serviceRoleKey) {
    const error = new Error('billing reconciliation unavailable');
    error.code = 'CONFIG_UNAVAILABLE';
    throw error;
  }

  const existingSubscription = await getBillingSubscriptionByPreapprovalId(preapprovalId).catch(() => null);
  const preapproval = await getPreapprovalDetails(preapprovalId, accessToken);

  if (
    expectedUserId &&
    isValidUserId(preapproval?.external_reference) &&
    preapproval.external_reference !== expectedUserId
  ) {
    const error = new Error('preapproval does not belong to the requesting user');
    error.code = 'FORBIDDEN';
    throw error;
  }

  await persistPreapprovalSnapshot(preapproval, existingSubscription).catch(() => null);

  if (preapproval?.status !== 'authorized') {
    return { status: preapproval?.status || 'unknown', reconciled: false };
  }

  const authorizedPayments = await searchAuthorizedPayments(preapprovalId, accessToken).catch(() => []);
  const latestAuthorizedPayment = pickMostRecentAuthorizedPayment(authorizedPayments);
  const paymentId = latestAuthorizedPayment?.payment?.id || latestAuthorizedPayment?.payment_id;

  if (!paymentId) {
    return { status: 'authorized', reconciled: false, reason: 'no_payment_found_yet' };
  }

  const result = await handlePaymentWebhook(paymentId, accessToken, supabase, preapprovalId);

  return { status: 'authorized', reconciled: true, ...result };
}

// Na assinatura com o cartão digitado na nossa página, o Mercado Pago valida o
// cartão com uma cobrança de valor mínimo e devolve em seguida. Essa devolução
// chega aqui como estorno ligado à assinatura — e o estorno cancela a
// assinatura. Só é estorno de verdade o de uma cobrança que liberou acesso
// (registrada como aprovada) ou do valor da mensalidade (aprovada cujo aviso
// se perdeu). Pagamento avulso (semestral) não passa por aqui.
function isCardValidationRefund({ existingPayment, payment, subscription, preapprovalId }) {
  if (!preapprovalId) {
    return false;
  }

  if (existingPayment?.processed_at && String(existingPayment.status || '').toLowerCase() === 'approved') {
    return false;
  }

  const mensalidade = Number(subscription?.amount);
  const valor = Number(payment?.transaction_amount);

  // Sem saber o valor da assinatura, mantém o comportamento de estorno.
  if (!(mensalidade > 0) || !Number.isFinite(valor)) {
    return false;
  }

  return Math.abs(valor - mensalidade) >= 0.01;
}

// Reembolso/chargeback: cancela a comissão do afiliado, cancela a assinatura
// vinculada no Mercado Pago e revoga o acesso concedido por ESTE pagamento
// (não mexe no acesso se ele veio de outro pagamento mais recente).
async function handleRevokedPayment({ payment, plan, subscription, userId, affiliate, accessToken }) {
  const paymentId = String(payment.id);

  await cancelAffiliateCommissionForRefund(paymentId).catch((error) => {
    logBillingError('failed to cancel affiliate commissions after refund', {
      paymentId,
      message: error?.message || 'unknown_error',
    });
  });

  const preapprovalId = subscription?.preapproval_id || getPaymentPreapprovalId(payment);

  if (preapprovalId) {
    const cancelledPreapproval = await cancelMercadoPagoPreapproval(preapprovalId).catch((error) => {
      logBillingError('failed to cancel preapproval after refund', {
        paymentId,
        preapprovalId,
        message: error?.message || 'unknown_error',
      });
      return null;
    });

    const preapprovalSnapshot = cancelledPreapproval ||
      (await getPreapprovalDetails(preapprovalId, accessToken).catch(() => null)) ||
      { id: preapprovalId, status: 'cancelled' };

    await persistPreapprovalSnapshot(preapprovalSnapshot, subscription).catch(() => null);
  }

  if (userId) {
    const profile = await getStoredProfileByUserId(userId).catch(() => null);

    if (profile?.last_payment_id === paymentId) {
      await upsertProfile({
        id: userId,
        billing_status: 'expired',
        plan_expires_at: new Date().toISOString(),
      }).catch((error) => {
        logBillingError('failed to revoke access after refund', {
          paymentId,
          userId,
          message: error?.message || 'unknown_error',
        });
      });
    }
  }

  // Marca como processado com o status de estorno: notificações repetidas
  // caem no guard de idempotência.
  await persistPaymentSnapshot(payment, userId, plan, subscription, affiliate, new Date().toISOString());

  return { refunded: true };
}

// E-mail do pagamento aprovado (boas-vindas ou renovação). A próxima cobrança
// vem do Mercado Pago ao vivo: o retrato salvo da assinatura pode ser de antes
// desta cobrança.
async function notifyApprovedPaymentSafely({ payment, plan, subscription, targetUser, accessUntil, accessToken }) {
  const preapprovalId = subscription?.preapproval_id || getPaymentPreapprovalId(payment) || null;
  const preapproval = preapprovalId && plan.billingKind === 'subscription'
    ? await getPreapprovalDetails(preapprovalId, accessToken).catch(() => null)
    : null;

  return notifyApprovedPayment({
    paymentId: payment.id,
    userId: targetUser.id,
    to: targetUser.email || null,
    plan,
    amount: toProviderAmount(payment.transaction_amount),
    preapprovalId,
    accessUntil,
    nextPaymentDate: preapproval?.next_payment_date || null,
  });
}

// E-mail de pagamento não aprovado, com o motivo do Mercado Pago. Quem ainda
// está em teste fica sabendo que nada muda até o fim do teste.
async function notifyRejectedPaymentSafely({ payment, userId, subscription, supabase }) {
  const [usuario, perfil] = await Promise.all([
    getSupabaseUserById(userId, supabase).catch(() => null),
    getStoredProfileByUserId(userId).catch(() => null),
  ]);
  const fimDoTeste = perfil?.access_source === 'trial' && perfil?.plan_expires_at
    && new Date(perfil.plan_expires_at).getTime() > Date.now()
    ? perfil.plan_expires_at
    : null;

  return notifyRejectedPayment({
    paymentId: payment.id,
    userId,
    to: usuario?.email || null,
    amount: toProviderAmount(payment.transaction_amount),
    statusDetail: payment.status_detail || null,
    preapprovalId: subscription?.preapproval_id || getPaymentPreapprovalId(payment) || null,
    trialEndsAt: fimDoTeste,
    paymentCreatedAt: payment.date_created || null,
  });
}

// Semestral na nossa página (Orders API): o pagamento chega sem metadata, só
// apontando para o pedido. Pedido desta aplicação ganha o metadata que o
// Checkout Pro mandaria (ver services/mercadoPagoOrders.js); o resto do fluxo
// não muda. Pagamento que já tem metadata, ou de pedido de outra aplicação,
// passa intacto.
async function enrichOrderPayment(payment) {
  const orderId = getOrderReference(payment);

  if (!orderId || Object.keys(getPaymentMetadata(payment)).length > 0 || !isOrdersConfigured()) {
    return payment;
  }

  const order = await getOrder(orderId).catch(() => null);
  const affiliate = isValidUserId(order?.external_reference)
    ? await resolveStoredAffiliateForBuyer(order.external_reference)
    : null;
  const metadata = buildOrderMetadata({ order, affiliate });

  return metadata ? { ...payment, metadata } : payment;
}

// Pedido com o dinheiro devolvido ao comprador, no pedido ou no pagamento dele.
function isRevokedOrder(order) {
  return isRevokedPaymentStatus(order?.status)
    || (order?.transactions?.payments || []).some((payment) => isRevokedPaymentStatus(payment?.status));
}

// Reprocessa um pagamento pelo número, com a mesma lógica do webhook — para
// quando um aviso do Mercado Pago se perdeu. Só pela rota administrativa.
async function reprocessPaymentById(paymentId) {
  const accessToken = getMercadoPagoToken();
  const supabase = getSupabaseConfig();

  if (!accessToken || !supabase.url || !supabase.serviceRoleKey) {
    const error = new Error('billing reconciliation unavailable');
    error.code = 'CONFIG_UNAVAILABLE';
    throw error;
  }

  return handlePaymentWebhook(String(paymentId), accessToken, supabase);
}

// Confirmação ativa de um pedido do semestral: cartão aprovado na hora e a tela
// do Pix perguntando se já foi pago. Também é o caminho do aviso "order".
// Idempotente com o webhook de pagamento — quem chegar primeiro libera o Pro.
async function reconcileOrderById(orderId, { expectedUserId = null } = {}) {
  const accessToken = getMercadoPagoToken();
  const supabase = getSupabaseConfig();

  if (!accessToken || !supabase.url || !supabase.serviceRoleKey || !isOrdersConfigured()) {
    const error = new Error('billing reconciliation unavailable');
    error.code = 'CONFIG_UNAVAILABLE';
    throw error;
  }

  const order = await getOrder(orderId);

  // Pedido de outra aplicação, ou de outra conta: não é para processar aqui.
  if (order.integration_data?.application_id !== getOrdersApplicationId()
    || (expectedUserId && order.external_reference !== expectedUserId)) {
    const error = new Error('order does not belong to the requesting user');
    error.code = 'FORBIDDEN';
    throw error;
  }

  // Estorno ou chargeback do pedido: o pagamento por baixo passa pelo mesmo
  // tratamento de estorno do webhook de pagamento (comissão cancelada, acesso
  // revogado se foi este pagamento que o liberou). Caso real de 23/09/2026: o
  // aviso "order" do estorno era respondido com ok e ignorado, e o Mercado
  // Pago não reenvia.
  if (isRevokedOrder(order)) {
    const paymentId = await findOrderPaymentId(order);

    if (!paymentId) {
      return { status: order.status, reconciled: false, reason: 'pagamento_ainda_nao_indexado' };
    }

    const result = await handlePaymentWebhook(paymentId, accessToken, supabase);
    return { status: order.status, reconciled: true, ...result };
  }

  if (order.status !== 'processed') {
    return { status: order.status || 'unknown', reconciled: false };
  }

  const paymentId = await findOrderPaymentId(order);

  if (!paymentId) {
    return { status: 'processed', reconciled: false, reason: 'pagamento_ainda_nao_indexado' };
  }

  const result = await handlePaymentWebhook(paymentId, accessToken, supabase);

  return { status: 'approved', reconciled: true, ...result };
}

// Aviso da Orders API: tipo "order" (ação "order.processed" etc.). O
// "merchant_order" do Checkout Pro também contém "order" e não é isto.
function isOrderWebhook(req) {
  const topic = getWebhookTopic(req);
  return topic === 'order' || topic.startsWith('order.');
}

async function handlePaymentWebhook(resourceId, accessToken, supabase, preapprovalIdHint = null) {
  const existingPayment = await getBillingPaymentByPaymentId(resourceId);

  // Estorno já tratado: nada a fazer.
  if (existingPayment?.processed_at && isRevokedPaymentStatus(existingPayment.status)) {
    return { alreadyProcessed: true };
  }

  const payment = await enrichOrderPayment(await getPaymentDetails(resourceId, accessToken));

  // Pagamento processado e sem estorno novo: idempotência (sem re-persistir,
  // para não zerar processed_at nem reprocessar upgrade/comissão).
  if (existingPayment?.processed_at && !isRevokedPaymentStatus(payment?.status)) {
    return { alreadyProcessed: true };
  }

  const preapprovalId = getPaymentPreapprovalId(payment) || preapprovalIdHint;
  let subscription = preapprovalId
    ? await getBillingSubscriptionByPreapprovalId(preapprovalId).catch(() => null)
    : null;

  if (preapprovalId && !subscription) {
    const preapproval = await getPreapprovalDetails(preapprovalId, accessToken).catch(() => null);

    if (preapproval) {
      subscription = await persistPreapprovalSnapshot(preapproval, null).catch(() => null);
    }
  }

  const plan = resolvePlanForPayment(payment, subscription);
  const userId = getPaymentUserId(payment, subscription);
  const affiliateCode = getAffiliateCodeForPayment(payment, subscription);
  // Plano sem indicação (anual): mesmo que o pagamento traga um código, não há
  // desconto aceito nem comissão criada.
  const affiliate = affiliateCode && !(plan && !planAllowsAffiliate(plan))
    ? await getAffiliateByCode(affiliateCode).catch(() => null)
    : null;

  if (isRevokedPaymentStatus(payment?.status)) {
    if (isCardValidationRefund({ existingPayment, payment, subscription, preapprovalId })) {
      // Não liberou acesso nem gerou comissão: não há nada a desfazer, e
      // cancelar aqui encerraria a assinatura que acabou de nascer.
      return { skipped: true, reason: 'validacao_do_cartao' };
    }

    return handleRevokedPayment({ payment, plan, subscription, userId, affiliate, accessToken });
  }

  await persistPaymentSnapshot(payment, userId, plan, subscription, affiliate, null);

  // Depois de gravado: o e-mail nunca atrasa nem derruba o processamento.
  // No checkout na página a pessoa já viu o motivo na tela e pode ter pago com
  // outro cartão no minuto seguinte: o e-mail de recusa chegaria depois do de
  // boas-vindas.
  if (payment?.status === 'rejected' && userId && !isOnPagePayment(payment)) {
    await notifyRejectedPaymentSafely({ payment, userId, subscription, supabase }).catch(() => null);
  }

  const discountContext = {
    affiliateDiscountRate: normalizeDiscountRate(affiliate?.discount_rate),
    metadataDiscountRate: normalizeDiscountRate(getPaymentMetadata(payment).discount_rate),
  };

  const approvedPlanPayment = Boolean(plan) && isApprovedPlanPayment(payment, plan, subscription, discountContext);
  const semVinculo = describeUnlinkedApprovedPayment({ payment, plan, userId, subscription, approvedPlanPayment });

  if (semVinculo) {
    console.warn('billing: pagamento aprovado sem vínculo', JSON.stringify(semVinculo));
  }

  if (!approvedPlanPayment) {
    return { skipped: true };
  }

  if (!userId) {
    logBillingError('payment missing deterministic user link', {
      paymentId: String(payment.id),
    });

    return { skipped: true };
  }

  const targetUser = await getSupabaseUserById(userId, supabase);

  if (!targetUser?.id) {
    throw new Error('user not found');
  }

  const existingProfile = await getStoredProfileByUserId(targetUser.id).catch(() => null);
  const safeAffiliate = affiliate?.user_id === targetUser.id ? null : affiliate;

  await updateSupabaseUserPlan(targetUser.id, targetUser.user_metadata, payment, plan, subscription, safeAffiliate?.code || null, supabase);
  const accessUntil = getNextPlanExpirationDate(existingProfile?.plan_expires_at, plan.days);

  await upsertProfile({
    id: targetUser.id,
    email: targetUser.email || payment?.payer?.email || subscription?.payer_email || null,
    current_plan: 'pro',
    billing_status: 'active',
    access_source: 'paid',
    plan_expires_at: accessUntil,
    last_payment_id: String(payment.id),
  });

  if (safeAffiliate) {
    // Teto de comissões por indicado. Falha na checagem (SQL ainda não aplicado,
    // Supabase fora) degrada para o comportamento anterior e paga a comissão:
    // bloquear por erro de infraestrutura tiraria dinheiro do afiliado.
    const commissionLimit = await resolveAffiliateCommissionEligibility({
      affiliate: safeAffiliate,
      buyerUserId: targetUser.id,
    }).catch((error) => {
      logBillingError('failed to resolve affiliate commission limit', {
        paymentId: String(payment.id),
        affiliateCode: safeAffiliate.code,
        message: error?.message || 'unknown_error',
      });

      return { allowed: true, shouldRegister: false, reason: 'check_failed' };
    });

    if (commissionLimit.allowed) {
      // Marca o par ANTES de criar a comissão: se a criação falhar, o par já
      // está sob contagem (com zero comissões). Registrar depois arriscaria
      // perder o marcador e transformar a relação em vitalícia por engano.
      if (commissionLimit.shouldRegister) {
        await registerAffiliateCommissionLimit(safeAffiliate.id, targetUser.id).catch((error) => {
          logBillingError('failed to register affiliate commission limit', {
            paymentId: String(payment.id),
            affiliateCode: safeAffiliate.code,
            message: error?.message || 'unknown_error',
          });
        });
      }

      await createAffiliateCommission({
        affiliate: safeAffiliate,
        buyerUserId: targetUser.id,
        paymentId: payment.id,
        planKey: plan.key,
        billingKind: plan.billingKind,
        grossAmount: Number(payment.transaction_amount) || null,
        currencyId: payment.currency_id || plan.currencyId,
      }).catch((error) => {
        logBillingError('failed to create affiliate commission', {
          paymentId: String(payment.id),
          affiliateCode: safeAffiliate.code,
          message: error?.message || 'unknown_error',
        });
      });
    }
  }

  await persistPaymentSnapshot(payment, targetUser.id, plan, subscription, safeAffiliate, new Date().toISOString());

  // Só depois de acesso liberado e pagamento gravado como processado.
  await notifyApprovedPaymentSafely({ payment, plan, subscription, targetUser, accessUntil, accessToken }).catch(() => null);

  // Medição: só chega aqui uma vez por pagamento (a idempotência é lá em cima).
  await recordServerEvent({
    eventName: 'pagamento_aprovado',
    userId: targetUser.id,
    metadata: { plan_key: plan.key, billing_kind: plan.billingKind },
  }).catch(() => null);

  return { processed: true };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false });
  }

  const accessToken = getMercadoPagoToken();
  const supabase = getSupabaseConfig();

  if (!accessToken || !supabase.url || !supabase.serviceRoleKey) {
    return res.status(200).json({ success: true, skipped: true });
  }

  const resourceId = getWebhookResourceId(req);

  if (!resourceId) {
    return res.status(200).json({ success: true });
  }

  const signatureCheck = isMercadoPagoWebhookSignatureValid(req, resourceId);

  if (signatureCheck.missingSecret && isProductionEnvironment()) {
    logBillingError('mercado pago webhook secret missing in production', {
      resourceId: String(resourceId),
    });

    return res.status(503).json({ success: false, error: 'webhook_config_unavailable' });
  }

  if (!signatureCheck.valid) {
    logBillingError('invalid mercado pago webhook signature', {
      resourceId: String(resourceId),
      enforced: signatureCheck.enforced,
    });

    return res.status(401).json({ success: false });
  }

  try {
    // Pedido do semestral na página (aplicação da Orders API).
    if (isOrderWebhook(req)) {
      const result = await reconcileOrderById(String(resourceId));
      return res.status(200).json({ success: true, ...result });
    }

    // Ordem importa: 'subscription_authorized_payment' contém 'subscription',
    // então o pagamento autorizado precisa ser checado antes da assinatura.
    if (isAuthorizedPaymentWebhook(req)) {
      const result = await handleAuthorizedPaymentWebhook(resourceId, accessToken, supabase);
      return res.status(200).json({ success: true, ...result });
    }

    if (isSubscriptionWebhook(req)) {
      await handleSubscriptionWebhook(resourceId, accessToken);
      return res.status(200).json({ success: true });
    }

    const result = await handlePaymentWebhook(resourceId, accessToken, supabase);
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    logBillingError('mercado pago webhook processing failed', {
      resourceId: String(resourceId),
      message: error?.message || 'unknown_error',
    });

    return res.status(500).json({ success: false });
  }
};

// Exportados para testes de regressão do roteamento (a ordem de classificação
// é o que faz a assinatura promover o usuário corretamente) e para o endpoint
// de reconciliação ativa (/api/reconcile-subscription).
module.exports.getWebhookTopic = getWebhookTopic;
module.exports.isAuthorizedPaymentWebhook = isAuthorizedPaymentWebhook;
module.exports.isRevokedPaymentStatus = isRevokedPaymentStatus;
module.exports.isSubscriptionWebhook = isSubscriptionWebhook;
module.exports.pickMostRecentAuthorizedPayment = pickMostRecentAuthorizedPayment;
module.exports.reconcileSubscriptionByPreapprovalId = reconcileSubscriptionByPreapprovalId;
module.exports.buildPaymentSnapshot = buildPaymentSnapshot;
module.exports.getNextPlanExpirationDate = getNextPlanExpirationDate;
module.exports.describeUnlinkedApprovedPayment = describeUnlinkedApprovedPayment;
module.exports.isCardValidationRefund = isCardValidationRefund;
module.exports.getPaymentPreapprovalId = getPaymentPreapprovalId;
module.exports.reconcileOrderById = reconcileOrderById;
module.exports.reprocessPaymentById = reprocessPaymentById;
module.exports.isRevokedOrder = isRevokedOrder;
module.exports.enrichOrderPayment = enrichOrderPayment;
module.exports.isOrderWebhook = isOrderWebhook;
module.exports.isApprovedPlanPayment = isApprovedPlanPayment;
module.exports.resolvePlanForPayment = resolvePlanForPayment;
module.exports.getPaymentUserId = getPaymentUserId;
module.exports.isMercadoPagoWebhookSignatureValid = isMercadoPagoWebhookSignatureValid;
