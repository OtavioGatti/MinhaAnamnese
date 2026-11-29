// Plano anual da Black Friday 2026: R$ 149,90, pagamento único, 365 dias, à
// venda até 30/11/2026 23h59 (Brasília), sem desconto nem comissão de afiliado.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

// Token no formato do Mercado Pago: o número da aplicação é o segundo trecho.
process.env.MERCADO_PAGO_ORDERS_ACCESS_TOKEN = 'APP_USR-6088065196949330-092314-abc123-3341712080';

const {
  ANNUAL_OFFER_ENDS_AT,
  BILLING_PLANS,
  ONE_TIME_PLAN_KEYS,
  getBillingPlan,
  getBillingPlanByAmount,
  getBillingPlanByProduct,
  getDiscountedPlanAmount,
  getExpectedChargeAmounts,
  isExpectedChargedAmount,
  isOneTimePlanKey,
  isPlanOnSale,
  normalizePlanKey,
  planAllowsAffiliate,
} = require('../config/billingPlans');
const orders = require('../services/mercadoPagoOrders');
const webhook = require('../apiHandlers/webhook/mercadopago');
const { decidePlanNotice } = require('../services/planNotices');
const { ORIGENS_DA_OFERTA, buildServerEventRow, normalizeOfferOrigin } = require('../services/serverEvents');
const { ESPERA_MS, findAbandonedCheckouts } = require('../services/checkoutAbandonment');
const { buildOfferState } = require('../apiHandlers/offer');
const { pathToFileURL } = require('node:url');

// Contas puras do cronômetro (ESM do frontend), testadas daqui porque o
// frontend não tem suíte própria.
const MODULO_RELOGIO = pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'offerClock.js')).href;
const {
  buildPlanEndingSoonEmail,
  buildPlanExpiredEmail,
  buildWelcomeEmail,
} = require('../services/billingEmails');

const CONTA = '11111111-2222-4333-8444-555555555555';
const AFILIADO = { id: 'af-1', code: 'matheus', commission_rate: 0.3, discount_rate: 0.1 };
const lerFonte = (relativo) => fs.readFileSync(path.join(__dirname, relativo), 'utf8');
const pedido = (extra = {}) => ({
  id: 'ORDTST01ANUAL',
  status: 'processed',
  integration_data: { application_id: '6088065196949330' },
  external_reference: CONTA,
  ...extra,
});

// --- plano ---------------------------------------------------------------------

test('plano anual: R$ 149,90, pagamento único, 365 dias', () => {
  const anual = getBillingPlan('annual');

  assert.equal(anual.key, 'annual');
  assert.equal(anual.billingKind, 'one_time');
  assert.equal(anual.days, 365);
  assert.equal(anual.price, 149.9);
  assert.equal(anual.title, 'Minha Anamnese — plano anual');
  assert.equal(normalizePlanKey('ANNUAL'), 'annual');
  assert.equal(getBillingPlanByProduct('professional_plan_annual')?.key, 'annual');
  assert.equal(getBillingPlanByAmount(149.9, 'one_time')?.key, 'annual');
  assert.equal(getBillingPlanByAmount(149.9, 'subscription'), null);
});

test('mensal e semestral continuam como antes', () => {
  assert.equal(BILLING_PLANS.monthly.price, 24.9);
  assert.equal(BILLING_PLANS.monthly.billingKind, 'subscription');
  assert.equal(BILLING_PLANS.semiannual.price, 129.9);
  assert.equal(BILLING_PLANS.semiannual.days, 180);
  assert.equal(getDiscountedPlanAmount(BILLING_PLANS.semiannual, 0.1), 116.91);
  assert.equal(getDiscountedPlanAmount(BILLING_PLANS.monthly, 0.5), 12.45);
  assert.equal(planAllowsAffiliate(BILLING_PLANS.monthly), true);
  assert.equal(planAllowsAffiliate(BILLING_PLANS.semiannual), true);
  assert.equal(isPlanOnSale(BILLING_PLANS.monthly, new Date('2030-01-01T00:00:00Z')), true);
  assert.equal(isPlanOnSale(BILLING_PLANS.semiannual, new Date('2030-01-01T00:00:00Z')), true);
});

test('planos de pagamento único: semestral e anual, nunca o mensal', () => {
  assert.deepEqual([...ONE_TIME_PLAN_KEYS].sort(), ['annual', 'semiannual']);
  assert.equal(isOneTimePlanKey('annual'), true);
  assert.equal(isOneTimePlanKey('monthly'), false);
  assert.equal(isOneTimePlanKey(null), false);
});

// --- janela da oferta ------------------------------------------------------------

test('a oferta do anual termina em 30/11/2026 às 23h59min59 de Brasília', () => {
  const anual = getBillingPlan('annual');

  assert.equal(ANNUAL_OFFER_ENDS_AT, '2026-11-30T23:59:59-03:00');
  assert.equal(anual.saleEndsAt, ANNUAL_OFFER_ENDS_AT);
  assert.equal(isPlanOnSale(anual, new Date('2026-11-27T12:00:00-03:00')), true);
  assert.equal(isPlanOnSale(anual, new Date('2026-11-30T23:59:59-03:00')), true);
  assert.equal(isPlanOnSale(anual, new Date('2026-12-01T00:00:00-03:00')), false);
  // 23h59 de Brasília é 02h59 do dia seguinte em UTC: o servidor roda em UTC.
  assert.equal(isPlanOnSale(anual, new Date('2026-12-01T02:59:59Z')), true);
  assert.equal(isPlanOnSale(anual, new Date('2026-12-01T03:00:00Z')), false);
  assert.equal(isPlanOnSale(null), false);
});

test('o checkout recusa o plano fora do prazo antes de falar com o Mercado Pago', () => {
  const fonte = lerFonte('../apiHandlers/create-checkout.js');
  const recusa = fonte.indexOf('if (!isPlanOnSale(plan))');

  assert.ok(recusa > 0, 'a trava de prazo saiu do checkout');
  assert.match(fonte.slice(recusa, recusa + 300), /status\(410\)[\s\S]*OFFER_ENDED/);
  assert.ok(recusa < fonte.indexOf('createOrder('), 'a trava precisa vir antes de criar o pedido');
  assert.ok(recusa < fonte.indexOf('resolveAffiliateForCheckout({'), 'a trava precisa vir antes do afiliado');
});

test('o webhook não olha o prazo: Pix gerado antes e pago depois é aceito', () => {
  const fonte = lerFonte('../apiHandlers/webhook/mercadopago.js');

  assert.doesNotMatch(fonte, /isPlanOnSale|saleEndsAt|ANNUAL_OFFER_ENDS_AT/);
});

// --- afiliados: sem desconto e sem comissão --------------------------------------

test('desconto de indicação não se aplica ao anual: o valor aceito é só R$ 149,90', () => {
  const anual = getBillingPlan('annual');

  assert.equal(planAllowsAffiliate(anual), false);
  assert.equal(getDiscountedPlanAmount(anual, 0.5), 149.9);
  assert.equal(getDiscountedPlanAmount(anual, 0.1), 149.9);
  assert.deepEqual(getExpectedChargeAmounts(anual, { affiliateDiscountRate: 0.5, metadataDiscountRate: 0.1 }), [149.9]);
  assert.equal(isExpectedChargedAmount(anual, 149.9, { affiliateDiscountRate: 0.5 }), true);
  assert.equal(isExpectedChargedAmount(anual, 74.95, { affiliateDiscountRate: 0.5 }), false);
  assert.equal(isExpectedChargedAmount(anual, 134.91, { metadataDiscountRate: 0.1 }), false);
});

test('pagamento do anual grava comissão zero e nenhum afiliado, mesmo com indicação', () => {
  const pagamento = { id: 'pay-anual', status: 'approved', transaction_amount: 149.9 };
  const linha = webhook.buildPaymentSnapshot(pagamento, CONTA, getBillingPlan('annual'), null, AFILIADO, null);

  assert.equal(linha.commissionAmount, 0);
  assert.equal(linha.affiliateId, null);
  assert.equal(linha.affiliateCode, null);
});

test('pagamento do semestral com indicação continua gerando comissão', () => {
  const pagamento = { id: 'pay-sem', status: 'approved', transaction_amount: 116.91 };
  const linha = webhook.buildPaymentSnapshot(pagamento, CONTA, getBillingPlan('semiannual'), null, AFILIADO, null);

  assert.equal(linha.commissionAmount, 35.07);
  assert.equal(linha.affiliateId, 'af-1');
});

test('no webhook, plano sem indicação nunca chega ao trecho que cria a comissão', () => {
  const fonte = lerFonte('../apiHandlers/webhook/mercadopago.js');

  assert.match(fonte, /affiliateCode && !\(plan && !planAllowsAffiliate\(plan\)\)/);
});

test('no checkout, o anual não resolve afiliado (sem desconto, sem registro na conta dele)', () => {
  const fonte = lerFonte('../apiHandlers/create-checkout.js');

  assert.match(fonte, /const affiliate = planAllowsAffiliate\(plan\)\s*\? await resolveAffiliateForCheckout/);
});

// --- pedido (Orders API) -----------------------------------------------------------

test('o pedido do anual é reconhecido pela descrição ou pelo valor', () => {
  assert.equal(
    orders.resolveOrderPlan(pedido({ description: 'Minha Anamnese — plano anual', total_amount: '149.90' })).key,
    'annual',
  );
  assert.equal(orders.resolveOrderPlan(pedido({ total_amount: '149.90' })).key, 'annual');
  assert.equal(orders.resolveOrderPlan(pedido({ total_amount: '149.90' }), AFILIADO).key, 'annual');
  assert.equal(
    orders.resolveOrderPlan(pedido({ description: 'Plano Profissional Semestral', total_amount: '129.90' })).key,
    'semiannual',
  );
  assert.equal(orders.resolveOrderPlan(pedido({ total_amount: '116.91' }), AFILIADO).key, 'semiannual');
});

test('pedido antigo, sem descrição e sem valor conhecido, continua sendo do semestral', () => {
  assert.equal(orders.resolveOrderPlan(pedido()).key, 'semiannual');
  assert.equal(orders.resolveOrderPlan(pedido({ total_amount: '12.34' })).key, 'semiannual');
});

test('o metadata do pedido anual libera 365 dias e não leva afiliado', () => {
  const metadata = orders.buildOrderMetadata({
    order: pedido({ description: 'Minha Anamnese — plano anual', total_amount: '149.90' }),
    affiliate: AFILIADO,
  });

  assert.equal(metadata.plan_key, 'annual');
  assert.equal(metadata.plan_days, 365);
  assert.equal(metadata.product, 'professional_plan_annual');
  assert.equal(metadata.billing_kind, 'one_time');
  assert.equal(metadata.list_price, 149.9);
  assert.equal(metadata.affiliate_id, null);
  assert.equal(metadata.affiliate_code, null);
  assert.equal(metadata.discount_rate, null);
  assert.equal(metadata.user_id, CONTA);
});

test('o metadata do pedido semestral continua levando o afiliado e o desconto', () => {
  const metadata = orders.buildOrderMetadata({
    order: pedido({ description: 'Plano Profissional Semestral', total_amount: '116.91' }),
    affiliate: AFILIADO,
  });

  assert.equal(metadata.plan_key, 'semiannual');
  assert.equal(metadata.affiliate_id, 'af-1');
  assert.equal(metadata.discount_rate, 0.1);
});

test('o pedido criado para o anual leva a descrição e o valor definidos no servidor', () => {
  const payload = orders.buildOrderPayload({
    userId: CONTA,
    email: 'a@b.com',
    plan: getBillingPlan('annual'),
    chargeAmount: getDiscountedPlanAmount(getBillingPlan('annual'), 0.5),
    input: { kind: 'pix' },
  });

  assert.equal(payload.description, 'Minha Anamnese — plano anual');
  assert.equal(payload.total_amount, '149.90');
  assert.equal(orders.resolveOrderPlan({ ...pedido(), ...payload }).key, 'annual');
});

// --- acesso: 365 dias, somados ao que já está pago ----------------------------------

test('365 dias a partir de hoje, ou a partir do vencimento atual se ainda vigente', () => {
  const DIA = 86400000;
  const agora = Date.now();
  const semPlano = new Date(webhook.getNextPlanExpirationDate(null, 365)).getTime();
  const vencido = new Date(webhook.getNextPlanExpirationDate(new Date(agora - 10 * DIA).toISOString(), 365)).getTime();
  const vigenteAte = agora + 40 * DIA;
  const vigente = new Date(webhook.getNextPlanExpirationDate(new Date(vigenteAte).toISOString(), 365)).getTime();

  assert.ok(Math.abs(semPlano - (agora + 365 * DIA)) < 5000);
  assert.ok(Math.abs(vencido - (agora + 365 * DIA)) < 5000);
  assert.equal(vigente, vigenteAte + 365 * DIA);
});

test('o mesmo aviso de pagamento não é processado duas vezes', () => {
  const fonte = lerFonte('../apiHandlers/webhook/mercadopago.js');

  assert.match(fonte, /existingPayment\?\.processed_at && !isRevokedPaymentStatus\(payment\?\.status\)[\s\S]{0,40}return \{ alreadyProcessed: true \}/);
});

// --- avisos e e-mails -----------------------------------------------------------------

test('anual também avisa do vencimento, citando o plano certo', () => {
  const agora = new Date('2027-11-20T12:00:00Z');
  const em = (n) => new Date(agora.getTime() + n * 86400000).toISOString();
  const perfil = { id: 'u1', email: 'a@b.com', plan_expires_at: em(5) };

  assert.deepEqual(
    decidePlanNotice({ profile: perfil, lastPayment: { plan_key: 'annual' }, now: agora }),
    { kind: 'semestral_vencendo', field: 'plan_ending_notice_for', planKey: 'annual' },
  );
  assert.equal(
    decidePlanNotice({ profile: { ...perfil, plan_expires_at: em(-1) }, lastPayment: { plan_key: 'annual' }, now: agora }).kind,
    'semestral_terminou',
  );
});

test('e-mails do anual dizem "anual"; os do semestral não mudaram', () => {
  const vencendo = buildPlanEndingSoonEmail({ expiresAt: '2027-11-27T00:00:00Z', planKey: 'annual' });
  const terminou = buildPlanExpiredEmail({ expiredAt: '2027-11-27T00:00:00Z', planKey: 'annual' });
  const boasVindas = buildWelcomeEmail({ planKey: 'annual', amount: 149.9, accessUntil: '2027-11-27T00:00:00Z' });

  assert.equal(vencendo.subject, 'Seu plano anual vence em 7 dias');
  assert.equal(terminou.subject, 'Seu plano anual terminou');
  assert.doesNotMatch(vencendo.html + terminou.html + boasVindas.html, /semestral/i);
  assert.match(boasVindas.html, /Anual/);
  assert.match(boasVindas.html, /149,90/);
  assert.match(boasVindas.html, /sem renovação automática/);
  assert.equal(buildPlanEndingSoonEmail({}).subject, 'Seu plano semestral vence em 7 dias');
  assert.equal(buildPlanExpiredEmail({}).subject, 'Seu plano semestral terminou');
  assert.equal(buildWelcomeEmail({ planKey: 'semiannual', amount: 129.9 }).kind, 'boas_vindas_semestral');
  assert.equal(buildWelcomeEmail({ planKey: 'monthly', amount: 24.9 }).kind, 'boas_vindas_mensal');
});

// --- medição ----------------------------------------------------------------------------

test('eventos do servidor levam só plano, tipo de cobrança e origem da lista fechada', () => {
  const linha = buildServerEventRow({
    eventName: 'pagamento_aprovado',
    userId: CONTA,
    metadata: { plan_key: 'annual', billing_kind: 'one_time', email: 'a@b.com', valor: 149.9 },
  });

  assert.deepEqual(linha, {
    event_name: 'pagamento_aprovado',
    user_id: CONTA,
    metadata: { plan_key: 'annual', billing_kind: 'one_time' },
  });
  assert.equal(
    buildServerEventRow({ eventName: 'checkout_iniciado', userId: CONTA, metadata: { plan_key: 'annual', origem: 'barra' } }).metadata.origem,
    'barra',
  );
  assert.equal(
    buildServerEventRow({ eventName: 'checkout_iniciado', userId: CONTA, metadata: { plan_key: 'annual', origem: 'fulano@x.com' } }).metadata.origem,
    undefined,
  );
  assert.ok(buildServerEventRow({ eventName: 'checkout_abandonado', userId: CONTA, metadata: { plan_key: 'annual' } }));
  assert.equal(buildServerEventRow({ eventName: 'qualquer_outro', userId: CONTA }), null);
  assert.deepEqual(ORIGENS_DA_OFERTA, ['email', 'whatsapp', 'barra', 'cartao', 'bloqueio', 'post', 'anuncio']);
  assert.equal(normalizeOfferOrigin('WhatsApp'), 'whatsapp');
  assert.equal(normalizeOfferOrigin('outro'), null);
});

test('os eventos da oferta que vêm do navegador estão na lista de permitidos', () => {
  const fonte = lerFonte('../apiHandlers/analytics.js');
  const lista = fonte.slice(fonte.indexOf('const ALLOWED_EVENTS'), fonte.indexOf(']);'));

  [
    'oferta_anual_exibida',
    'oferta_anual_click',
    'oferta_checkout_direto_aberto',
    'cronometro_click',
    'cadastro_campanha_pagou_direto',
    'cadastro_campanha_testar_antes',
  ].forEach((evento) => {
    assert.ok(lista.includes(`'${evento}'`), `${evento} fora da lista de eventos`);
  });
  // Estes três são do servidor: o navegador não pode gravá-los.
  ['checkout_iniciado', 'checkout_abandonado', 'pagamento_aprovado'].forEach((evento) => {
    assert.ok(!lista.includes(`'${evento}',`), `${evento} não deveria ser aceito do navegador`);
  });
  assert.ok(fonte.includes("'origem'") && fonte.includes("'local'"), 'origem/local fora da metadata permitida');
});

test('o checkout grava checkout_iniciado no servidor só para o anual', () => {
  const fonte = lerFonte('../apiHandlers/create-checkout.js');
  const funcao = fonte.slice(fonte.indexOf('async function registrarCheckoutIniciado'));

  assert.match(funcao.slice(0, 400), /if \(plan\?\.key !== 'annual'\) \{\s*return;/);
  assert.equal(fonte.split('await registrarCheckoutIniciado(').length - 1, 2);
});

test('checkout abandonado: pagamento iniciado há mais de 30 min, sem aprovação depois', () => {
  const agora = new Date('2026-11-28T15:00:00Z');
  const ha = (min) => new Date(agora.getTime() - min * 60000).toISOString();
  const eventos = [
    // A: iniciou há 45 min e não pagou → abandonou.
    { user_id: 'a', event_name: 'checkout_iniciado', created_at: ha(45), metadata: { plan_key: 'annual', origem: 'email' } },
    // B: iniciou há 45 min e pagou depois → não é abandono.
    { user_id: 'b', event_name: 'checkout_iniciado', created_at: ha(45), metadata: { plan_key: 'annual' } },
    { user_id: 'b', event_name: 'pagamento_aprovado', created_at: ha(40), metadata: { plan_key: 'annual' } },
    // C: iniciou há 10 min → ainda dentro dos 30.
    { user_id: 'c', event_name: 'checkout_iniciado', created_at: ha(10), metadata: { plan_key: 'annual' } },
    // D: abandono já marcado → não marca de novo.
    { user_id: 'd', event_name: 'checkout_iniciado', created_at: ha(90), metadata: { plan_key: 'annual' } },
    { user_id: 'd', event_name: 'checkout_abandonado', created_at: ha(50), metadata: { plan_key: 'annual' } },
    // E: abandonou uma vez, tentou de novo há 35 min e não pagou → abandono novo.
    { user_id: 'e', event_name: 'checkout_iniciado', created_at: ha(120), metadata: { plan_key: 'annual' } },
    { user_id: 'e', event_name: 'checkout_abandonado', created_at: ha(85), metadata: { plan_key: 'annual' } },
    { user_id: 'e', event_name: 'checkout_iniciado', created_at: ha(35), metadata: { plan_key: 'annual', origem: 'barra' } },
    // Sem conta: ignorado.
    { user_id: null, event_name: 'checkout_iniciado', created_at: ha(60), metadata: { plan_key: 'annual' } },
  ];
  const abandonos = findAbandonedCheckouts(eventos, agora);

  assert.deepEqual(abandonos.map((item) => item.userId).sort(), ['a', 'e']);
  assert.deepEqual(abandonos.find((item) => item.userId === 'a'), { userId: 'a', planKey: 'annual', origem: 'email' });
  assert.equal(ESPERA_MS, 30 * 60 * 1000);
  assert.deepEqual(findAbandonedCheckouts([], agora), []);
});

test('a compra do anual não é enviada ao Pixel do Meta', () => {
  const fonte = lerFonte('../../frontend/src/App.jsx');
  const inicio = fonte.indexOf('const reportarAssinaturaAoMeta');

  assert.match(fonte.slice(inicio, inicio + 300), /if \(planKey === 'annual'\) \{\s*return;/);
  // Nada da oferta ou do cronômetro fala com o Pixel.
  ['lib/annualOffer.js', 'lib/offerClock.js', 'components/OfferCountdown.jsx', 'components/AnnualOfferBar.jsx',
    'components/AnnualOfferWelcome.jsx', 'components/AnnualOfferInline.jsx'].forEach((arquivo) => {
    assert.doesNotMatch(lerFonte(`../../frontend/src/${arquivo}`), /fbq|metaPixel|trackMeta/i, arquivo);
  });
});

// --- prazo visto pela tela: hora do servidor, cronômetro -------------------------------------

test('a rota da oferta devolve a hora do servidor e fecha depois do prazo', () => {
  const antes = buildOfferState(new Date('2026-11-28T12:00:00-03:00'));
  const depois = buildOfferState(new Date('2026-12-01T00:00:00-03:00'));

  assert.equal(antes.annual.open, true);
  assert.equal(antes.annual.endsAt, ANNUAL_OFFER_ENDS_AT);
  assert.equal(antes.serverNow, new Date('2026-11-28T12:00:00-03:00').toISOString());
  assert.equal(depois.annual.open, false);
  // Rota pública: nada de conta, só prazo e hora.
  assert.deepEqual(Object.keys(antes).sort(), ['annual', 'serverNow']);
});

test('cronômetro: mesmo tempo restante em dois aparelhos com relógios diferentes', async () => {
  const { computeRemainingMs, formatCountdown } = await import(MODULO_RELOGIO);
  const servidor = '2026-11-28T19:28:47-03:00';
  // Aparelho 1 com o relógio certo; aparelho 2 adiantado 3 horas; aparelho 3
  // atrasado 2 dias. Os três carregaram a página no mesmo instante real.
  const certo = new Date(servidor).getTime();
  const aparelhos = [certo, certo + 3 * 3600000, certo - 2 * 86400000];
  const restantes = aparelhos.map((relogio) => computeRemainingMs({
    endsAt: ANNUAL_OFFER_ENDS_AT,
    serverNowAtLoad: servidor,
    deviceNowAtLoad: relogio,
    deviceNow: relogio + 5000, // 5 segundos depois da carga, em cada aparelho
  }));

  assert.equal(restantes[0], restantes[1]);
  assert.equal(restantes[0], restantes[2]);
  assert.equal(formatCountdown(restantes[0]), '2d 04h 31min 07s');
  assert.equal(formatCountdown(2 * 86400000 + 4 * 3600000 + 31 * 60000 + 12000), '2d 04h 31min 12s');
  assert.equal(formatCountdown(4 * 3600000 + 5000), '04h 00min 05s');
  assert.equal(formatCountdown(0), '00h 00min 00s');
  assert.equal(formatCountdown(-5000), '00h 00min 00s');
});

test('cronômetro: o prazo é o mesmo para todos e zera no fim, sem tempo extra', async () => {
  const { computeRemainingMs } = await import(MODULO_RELOGIO);
  const noFim = computeRemainingMs({
    endsAt: ANNUAL_OFFER_ENDS_AT,
    serverNowAtLoad: '2026-11-30T23:59:50-03:00',
    deviceNowAtLoad: 1000,
    deviceNow: 1000 + 9000,
  });
  const passou = computeRemainingMs({
    endsAt: ANNUAL_OFFER_ENDS_AT,
    serverNowAtLoad: '2026-11-30T23:59:50-03:00',
    deviceNowAtLoad: 1000,
    deviceNow: 1000 + 60000,
  });
  const voltouDepois = computeRemainingMs({
    endsAt: ANNUAL_OFFER_ENDS_AT,
    serverNowAtLoad: '2026-12-03T10:00:00-03:00',
    deviceNowAtLoad: 0,
    deviceNow: 0,
  });

  assert.equal(noFim, 0);
  assert.equal(passou, 0);
  assert.equal(voltouDepois, 0);

  // O estado da oferta na tela não guarda prazo por pessoa nem lê nada do navegador.
  const fonte = lerFonte('../../frontend/src/lib/annualOffer.js');
  assert.doesNotMatch(fonte, /localStorage|sessionStorage|cookie/i);
});

test('origem do link: só valores da lista, pela utm', async () => {
  const { offerOriginFromSearch, OFFER_ORIGINS } = await import(MODULO_RELOGIO);

  assert.deepEqual(OFFER_ORIGINS, ORIGENS_DA_OFERTA);
  assert.equal(offerOriginFromSearch('?utm_source=email&utm_campaign=bf26'), 'email');
  assert.equal(offerOriginFromSearch('?utm_source=whatsapp'), 'whatsapp');
  assert.equal(offerOriginFromSearch('?utm_source=instagram&utm_medium=social'), 'post');
  assert.equal(offerOriginFromSearch('?utm_source=meta&utm_medium=ads&utm_campaign=bf26'), 'anuncio');
  assert.equal(offerOriginFromSearch('?utm_source=joao@x.com'), null);
  assert.equal(offerOriginFromSearch(''), null);
});

// --- nenhum caminho reativa o preço ----------------------------------------------------------

test('depois do prazo nada reativa o preço: sem variável de ambiente, cupom ou parâmetro', () => {
  const planos = lerFonte('../config/billingPlans.js');
  const rota = lerFonte('../apiHandlers/offer.js');
  const checkout = lerFonte('../apiHandlers/create-checkout.js');
  const trava = checkout.slice(checkout.indexOf('if (!isPlanOnSale(plan))') - 600, checkout.indexOf('if (!isPlanOnSale(plan))') + 300);

  // O prazo é uma constante: nenhuma leitura de ambiente nos planos nem na rota.
  assert.doesNotMatch(planos, /process\.env/);
  assert.doesNotMatch(rota, /process\.env|req\.query|req\.body/);
  assert.equal(planos.split("'2026-11-30T23:59:59-03:00'").length - 1, 1, 'a data do prazo aparece em mais de um lugar');
  // A trava do checkout depende só do plano e do relógio do servidor.
  assert.doesNotMatch(trava, /req\.query|body\.(?!planKey)[a-zA-Z]+.*isPlanOnSale/);
  assert.match(checkout, /if \(!isPlanOnSale\(plan\)\) \{/);
  // Fora do prazo, o plano anual não é vendido por preço nenhum.
  const anual = getBillingPlan('annual');
  const depois = new Date('2027-06-01T12:00:00Z');
  assert.equal(isPlanOnSale(anual, depois), false);
  assert.equal(getDiscountedPlanAmount(anual, 0.5), 149.9);
});

// --- frontend espelha o servidor ------------------------------------------------------------

test('frontend: mesmo preço, mesmo prazo e os textos combinados do cartão', () => {
  const fonte = lerFonte('../../frontend/src/billingPlans.js');
  const bloco = fonte.slice(fonte.indexOf('annual: {'));

  assert.match(bloco, /price: 149\.9,/);
  assert.match(bloco, /priceCopy: 'R\$ 149,90'/);
  assert.match(bloco, /title: 'Plano anual — única vez'/);
  assert.match(bloco, /badge: 'ECONOMIA DE R\$ 148,90'/);
  assert.match(bloco, /referencePriceCopy: 'R\$ 298,80'/);
  assert.match(bloco, /referenceLabelCopy: '12 meses no mensal'/);
  assert.match(bloco, /R\$ 12,49 por mês · 41 centavos por dia/);
  assert.match(bloco, /Tudo liberado por 12 meses.*Pagamento único, sem mensalidade.*Acesso liberado na hora/);
  assert.match(bloco, /Só até segunda, 30\/11, às 23h59\. Depois disso, esse preço não volta\./);
  assert.match(bloco, /buttonCopy: 'Quero garantir meu ano'/);
  assert.ok(fonte.includes(`ANNUAL_OFFER_ENDS_AT = '${ANNUAL_OFFER_ENDS_AT}'`), 'prazo do frontend diverge do servidor');
  assert.match(fonte, /ONE_TIME_PLAN_KEYS = \['semiannual', 'annual'\]/);
});

test('os números da oferta fecham: referência, economia, por mês e por dia', () => {
  const mensal = BILLING_PLANS.monthly.price;
  const anual = BILLING_PLANS.annual.price;
  const centavos = (valor) => Math.round(valor * 100);

  assert.equal(centavos(mensal * 12), 29880); // R$ 298,80: 12 meses no mensal
  assert.equal(centavos(mensal * 12) - centavos(anual), 14890); // economia de R$ 148,90
  assert.equal(Math.floor((anual / 12) * 100) / 100, 12.49); // por mês
  assert.equal(Math.round((anual / 365) * 100), 41); // centavos por dia
  // Semestral cheio para o anual: R$ 20,00 de diferença (a tela calcula pelo
  // preço que a pessoa vê no semestral).
  assert.equal(centavos(anual) - centavos(BILLING_PLANS.semiannual.price), 2000);
});

test('frontend: o riscado sempre leva o rótulo, e não há vagas nem número de compradores', () => {
  const modal = lerFonte('../../frontend/src/components/PlanComparisonModal.jsx');
  const cartao = modal.slice(modal.indexOf('function AnnualOfferCard'), modal.indexOf('// O que a pessoa já usou no teste'));
  const telas = ['components/PlanComparisonModal.jsx', 'components/AnnualOfferBar.jsx', 'components/AnnualOfferWelcome.jsx',
    'components/AnnualOfferInline.jsx', 'components/SemiannualCheckoutModal.jsx'].map((arquivo) => lerFonte(`../../frontend/src/${arquivo}`)).join('\n');

  assert.match(cartao, /\{plan\.referencePriceCopy\}<\/s>[\s\S]{0,60}\{plan\.referenceLabelCopy\}/);
  assert.doesNotMatch(cartao, /discount/i);
  assert.doesNotMatch(telas, /vagas|compradores|já garantiram|restam/i);
  assert.match(modal, /a mais, o plano anual dura o dobro\. Só até segunda\./);
});

test('frontend: textos da barra, da tela do cadastro e do pagamento', () => {
  const barra = lerFonte('../../frontend/src/components/AnnualOfferBar.jsx');
  const cadastro = lerFonte('../../frontend/src/components/AnnualOfferWelcome.jsx');
  const pagamento = lerFonte('../../frontend/src/components/SemiannualCheckoutModal.jsx');

  assert.match(barra, /Seu ano inteiro por R\$ 149,90 acaba em \{cronometro\}\. Esse preço não volta\./);
  assert.match(barra, /Seu teste vai até \{formatarDia\(trialEndsAt\)\}\. O anual por R\$ 149,90 acaba antes, em \{cronometro\}\./);
  assert.match(barra, /Último dia: o anual por R\$ 149,90 acaba hoje às 23h59\./);
  assert.match(barra, /Garantir agora/);
  assert.match(barra, /offer-bar-last-day/);
  // Recolher não é guardado: volta a cada novo acesso.
  assert.doesNotMatch(barra, /localStorage|sessionStorage/);

  assert.match(cadastro, /Seu ano inteiro por R\$ 149,90/);
  assert.match(cadastro, /Em vez de R\$ 298,80 no mensal\. Só até segunda, 30\/11\./);
  assert.match(cadastro, /Quero garantir meu ano/);
  assert.match(cadastro, /Quero testar antes/);
  assert.match(cadastro, /O teste dura 7 dias, mas este preço acaba na segunda, às 23h59\./);

  assert.match(pagamento, /Ao continuar, você concorda com os/);
  assert.match(pagamento, /que trazem as condições de\s+cancelamento e arrependimento\./);
  assert.doesNotMatch(pagamento + cadastro + barra, /garantia|desist/i);
  // Parcelamento desligado: nenhum texto de parcelas na oferta.
  assert.doesNotMatch(lerFonte('../../frontend/src/billingPlans.js'), /12x/);
  assert.match(pagamento, /maxInstallments: 1/);
});

test('frontend: link direto /assinar/anual abre o pagamento e, fora do prazo, os planos', () => {
  const app = lerFonte('../../frontend/src/App.jsx');
  const efeito = app.slice(app.indexOf('// Links /assinar/anual e /planos.'), app.indexOf('// Cadastro novo vindo do link: escolheu pagar agora.'));

  assert.match(app, /const ANNUAL_DIRECT_PATH = '\/assinar\/anual';/);
  assert.match(efeito, /if \(direto && showAnnualOffer\) \{[\s\S]*openAnnualCheckout\(null\);[\s\S]*\}\s*(clearAnnualLandingIntent\(\);\s*)?handleUpgradeInsights\('home'\);/);
  assert.match(efeito, /setAuthPanelAberto\(true\);/);
  // Nenhum dado pessoal vai para o endereço: o link só lê utm.
  assert.doesNotMatch(efeito, /email=|user\.email|window\.location\.(href|search) =/);
});

test('tela da oferta sem sessão: aparece antes do login, guarda destino e utm e mede sem cookie', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../frontend/src/App.jsx'), 'utf8');
  const landing = fs.readFileSync(path.join(__dirname, '../../frontend/src/components/AnnualOfferLanding.jsx'), 'utf8');

  // Textos aprovados pelo dono.
  for (const texto of [
    'Seu ano inteiro por <span className="offer-landing-price">R$ 149,90</span>',
    'Em vez de R$ 298,80 no mensal. Só até segunda, 30/11.',
    'Criar conta e garantir meu ano',
    'Já tenho conta. Entrar',
    'Quero testar antes',
    'O teste dura 7 dias, mas este preço acaba na segunda, às 23h59.',
  ]) {
    assert.ok(landing.includes(texto), `faltou: ${texto}`);
  }

  // O link de confirmação do cadastro volta ao /assinar/anual com as utm.
  assert.match(app, /emailRedirectTo: buildSignupRedirectUrl\(\)/);
  assert.doesNotMatch(app, /emailRedirectTo: window\.location\.origin/);
  // A medição da tela não passa pelo aceite de cookies nem manda dado pessoal.
  const medicao = app.slice(app.indexOf('function trackOfferLandingEvent'), app.indexOf('function isPasswordRecoveryPath'));
  assert.doesNotMatch(medicao, /canTrackNonEssentialCookies|email|phone|user_id/);
  assert.match(medicao, /dispositivo: getDeviceKind\(\)/);
});
