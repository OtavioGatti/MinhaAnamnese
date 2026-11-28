// Campanha de e-mail da Black Friday 2026: listas, textos, janela de envio e
// descadastro. Nada aqui fala com o banco nem com o provedor.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

process.env.ADMIN_SYNC_SECRET = 'segredo-de-teste';
delete process.env.PUBLIC_API_URL;
delete process.env.RENDER_EXTERNAL_URL;

const {
  ENVIOS,
  TETO_DIARIO,
  computeDailyRoom,
  buildCampaignContent,
  buildCampaignEmail,
  buildCheckoutLink,
  getFirstName,
  getSendBlock,
  selectRecipients,
} = require('../services/blackFridayCampaign');
const { buildOptOutUrl, signOptOut, verifyOptOut } = require('../services/marketingOptOut');
const { buildServerEventRow } = require('../services/serverEvents');

const CONTA = '11111111-2222-4333-8444-555555555555';
const OUTRA = '99999999-2222-4333-8444-555555555555';
const DESCADASTRO = buildOptOutUrl(CONTA);
const lerFonte = (relativo) => fs.readFileSync(path.join(__dirname, relativo), 'utf8');
const TODOS = ['1a', '1b', 'pessoal', '2', '3'];

// --- nome -----------------------------------------------------------------------

test('primeiro nome: primeira palavra, inicial maiúscula; vazio se não for nome', () => {
  assert.equal(getFirstName('marina souza'), 'Marina');
  assert.equal(getFirstName('  ÁLVARO  Galdino'), 'Álvaro');
  assert.equal(getFirstName('Naty'), 'Naty');
  assert.equal(getFirstName(''), '');
  assert.equal(getFirstName(null), '');
  assert.equal(getFirstName('fulano@gmail.com'), '');
  assert.equal(getFirstName('Dra. Amanda'), '');
  assert.equal(getFirstName('user123'), '');
  assert.equal(getFirstName('J'), '');
});

test('sem nome: "Oi," e assunto sem a vírgula que sobraria', () => {
  assert.equal(buildCampaignContent('1a', { firstName: '' }).subject, 'Seu acesso de volta por 1 ano: R$ 149,90');
  assert.equal(buildCampaignContent('1b', { firstName: '' }).subject, '1 ano de Minha Anamnese por R$ 149,90 (só até segunda)');
  assert.equal(buildCampaignContent('pessoal', { firstName: '' }).subject, 'Uma pergunta rápida');
  assert.equal(buildCampaignContent('1a', { firstName: '' }).before[0], 'Oi,');
  assert.equal(buildCampaignContent('pessoal', { firstName: '' }).before[0], 'Oi, aqui é o Otávio, que criou o Minha Anamnese.');
  TODOS.forEach((envio) => {
    const email = buildCampaignEmail(envio, { firstName: '', optOutUrl: DESCADASTRO });
    assert.doesNotMatch(email.subject + (email.html || email.text), /\{primeiro_nome\}|undefined|null|Oi, \.|, ,/, envio);
  });
});

// --- textos (fechados pelo dono) ------------------------------------------------------

test('assuntos e pré-visualizações com nome, como combinados', () => {
  const com = (envio) => buildCampaignContent(envio, { firstName: 'Marina' });

  assert.equal(com('1a').subject, 'Marina, seu acesso de volta por 1 ano: R$ 149,90');
  assert.equal(com('1a').preheader, 'Em vez de R$ 298,80. Só até segunda, e esse preço não volta.');
  assert.equal(com('1b').subject, 'Marina, 1 ano de Minha Anamnese por R$ 149,90 (só até segunda)');
  assert.equal(com('1b').preheader, 'Você digita corrido. Ela devolve a anamnese pronta.');
  assert.equal(com('2').subject, 'Amanhã o mesmo ano custa R$ 298,80');
  assert.equal(com('2').preheader, 'Hoje, até 23h59, ele ainda sai por R$ 149,90.');
  assert.equal(com('3').subject, 'Últimas 4 horas: R$ 149,90 pelo ano inteiro');
  assert.equal(com('3').preheader, 'À meia-noite esse preço sai do ar. Não volta.');
  assert.equal(com('pessoal').subject, 'Marina, uma pergunta rápida');
});

test('botões e trechos-chave de cada e-mail', () => {
  const html = (envio) => buildCampaignEmail(envio, { firstName: 'Marina', optOutUrl: DESCADASTRO }).html;

  assert.match(html('1a'), /Reativar meu acesso por 1 ano/);
  assert.match(html('1a'), /Você já organizou anamnese no Minha Anamnese\. Depois o teste acabou e o acesso travou\./);
  assert.match(html('1a'), /12 meses no plano mensal: R\$ 298,80<br \/>Plano anual, até segunda: R\$ 149,90<br \/>Você economiza R\$ 148,90\./);
  assert.match(html('1a'), /Otávio Gatti<br \/>Minha Anamnese/);
  assert.match(html('1b'), /Quero garantir meu ano/);
  assert.match(html('1b'), /&quot;fem 34a, disuria e polaciuria ha 2d, nega febre, alergia a sulfa&quot;/);
  assert.match(html('2'), /Esperar até terça custa R\$ 148,90\./);
  assert.match(html('3'), /Garantir agora/);
  assert.match(html('3'), /Faltam menos de 4 horas\./);
  TODOS.filter((envio) => envio !== 'pessoal').forEach((envio) => {
    assert.match(html(envio), /^<div style="display:none;/, `${envio} sem pré-visualização no topo`);
    assert.match(html(envio), /Workspace clínico inteligente/, `${envio} fora do molde visual`);
  });
});

test('P.S. do 1A usa a diferença real para o semestral (R$ 149,90 − R$ 129,90 = R$ 20)', () => {
  const html = buildCampaignEmail('1a', { firstName: 'Marina', optOutUrl: DESCADASTRO }).html;

  assert.match(html, /o anual custa só R\$ 20 a mais e dura o dobro\. Mas só até segunda\./);
  assert.doesNotMatch(html, /R\$ 30/);
});

test('nenhum e-mail promete o que a oferta não tem', () => {
  TODOS.forEach((envio) => {
    const email = buildCampaignEmail(envio, { firstName: 'Marina', optOutUrl: DESCADASTRO });
    const texto = email.html || email.text;

    assert.doesNotMatch(texto, /12x|parcel|vagas|compradores|garantia de|reembolso/i, envio);
  });
});

test('mensagem pessoal: texto simples, sem botão nem imagem, com o link e o descadastro', () => {
  const email = buildCampaignEmail('pessoal', { firstName: 'Marina', optOutUrl: DESCADASTRO });

  assert.equal(email.html, undefined);
  assert.doesNotMatch(email.text, /<[a-z]/i);
  assert.match(email.text, /^Oi, Marina, aqui é o Otávio, que criou o Minha Anamnese\./);
  assert.match(email.text, /Se quiser garantir, o link é este: https:\/\/minhaanamnese\.com\.br\/assinar\/anual\?utm_source=email&utm_medium=base&utm_campaign=bf26_pessoal/);
  assert.match(email.text, /responde aqui que eu mesmo leio\.\n\nOtávio\n\n--\n/);
  assert.ok(email.text.includes(DESCADASTRO));
});

// --- links ------------------------------------------------------------------------------

test('link de cada envio: domínio sem www, direto no pagamento, só utm', () => {
  const esperado = { '1a': 'bf26_1a', '1b': 'bf26_1b', pessoal: 'bf26_pessoal', 2: 'bf26_2', 3: 'bf26_3' };

  TODOS.forEach((envio) => {
    const link = buildCheckoutLink(envio);
    const url = new URL(link);

    assert.equal(url.origin, 'https://minhaanamnese.com.br');
    assert.equal(url.pathname, '/assinar/anual');
    assert.deepEqual([...url.searchParams.keys()], ['utm_source', 'utm_medium', 'utm_campaign']);
    assert.equal(url.searchParams.get('utm_source'), 'email');
    assert.equal(url.searchParams.get('utm_medium'), 'base');
    assert.equal(url.searchParams.get('utm_campaign'), esperado[envio]);

    const email = buildCampaignEmail(envio, { firstName: 'Marina', optOutUrl: DESCADASTRO });
    assert.ok((email.html || email.text).includes(link), `${envio} sem o link`);
  });
});

// --- descadastro ---------------------------------------------------------------------------

test('todo e-mail leva o descadastro; sem link de descadastro, não há e-mail', () => {
  TODOS.forEach((envio) => {
    const email = buildCampaignEmail(envio, { firstName: 'Marina', optOutUrl: DESCADASTRO });

    assert.ok((email.html || email.text).includes('Você recebeu este e-mail porque criou uma conta no Minha Anamnese.'), envio);
    assert.ok((email.html || email.text).includes(DESCADASTRO.replace(/&/g, email.html ? '&amp;' : '&')), envio);
    assert.equal(buildCampaignEmail(envio, { firstName: 'Marina', optOutUrl: null }), null);
  });
});

test('link de descadastro é assinado: não dá para descadastrar outra conta', () => {
  const url = new URL(DESCADASTRO);

  assert.equal(url.origin, 'https://minhaanamnese.onrender.com');
  assert.equal(url.pathname, '/api/email/descadastro');
  assert.equal(url.searchParams.get('u'), CONTA);
  assert.equal(verifyOptOut(CONTA, url.searchParams.get('s')), true);
  assert.equal(verifyOptOut(OUTRA, url.searchParams.get('s')), false);
  assert.equal(verifyOptOut(CONTA, 'x'.repeat(url.searchParams.get('s').length)), false);
  assert.equal(verifyOptOut(CONTA, ''), false);
  assert.equal(signOptOut('nao-e-uuid'), null);
  // E-mail e nome nunca entram no link.
  assert.doesNotMatch(DESCADASTRO, /@|email=|nome=/);
});

test('a página de descadastro só grava no POST (leitor de e-mail abre links sozinho)', () => {
  const fonte = lerFonte('../apiHandlers/email-descadastro.js');
  const get = fonte.slice(fonte.indexOf("if (req.method === 'GET')"), fonte.indexOf('const resultado = await recordOptOut'));

  assert.doesNotMatch(get, /recordOptOut/);
  assert.match(get, /Confirmar descadastro/);
  assert.match(fonte, /Pronto, você saiu da lista/);
});

// --- quem recebe ----------------------------------------------------------------------------

test('listas: teste vencido, com e-mail, sem descadastro, fora cortesia e contas de teste', () => {
  const agora = new Date('2026-11-28T12:00:00Z');
  const ha = (dias) => new Date(agora.getTime() - dias * 86400000).toISOString();
  const perfil = (id, extra = {}) => ({
    id, email: `${id}@x.com`, display_name: '', current_plan: 'pro', access_source: 'trial', plan_expires_at: ha(40), last_seen_at: null, marketing_email_opt_out_at: null, ...extra,
  });
  const profiles = [
    perfil('usou'),
    perfil('nunca'),
    perfil('quente-visto', { last_seen_at: ha(5) }),
    perfil('quente-planos'),
    perfil('saiu', { marketing_email_opt_out_at: ha(1) }),
    perfil('comprou', { access_source: 'paid', plan_expires_at: new Date(agora.getTime() + 365 * 86400000).toISOString() }),
    perfil('em-teste', { plan_expires_at: new Date(agora.getTime() + 3 * 86400000).toISOString() }),
    perfil('afiliado', { current_plan: 'affiliate' }),
    // Afiliado cujo perfil parece o de qualquer teste vencido: só o cadastro
    // de afiliados denuncia. Não pode receber.
    perfil('afiliado-so-no-cadastro', { last_seen_at: ha(2) }),
    perfil('lucas', { display_name: 'Lucas Teste' }),
    perfil('enrico', { display_name: 'enrico' }),
    perfil('lucasreal', { display_name: 'Marina', email: 'lucas.silva@x.com' }),
    perfil('sem-email', { email: null }),
  ];
  const grupos = selectRecipients({
    profiles,
    organizou: new Set(['usou', 'comprou', 'saiu']),
    abriuPlanos: new Set(['quente-planos', 'afiliado-so-no-cadastro']),
    afiliados: new Set(['afiliado-so-no-cadastro']),
    now: agora,
  });
  const ids = (lista) => lista.map((p) => p.id).sort();

  assert.deepEqual(ids(grupos.a), ['usou']);
  assert.deepEqual(ids(grupos.b), ['lucasreal', 'nunca', 'quente-planos', 'quente-visto']);
  assert.deepEqual(ids(grupos.ab), ['lucasreal', 'nunca', 'quente-planos', 'quente-visto', 'usou']);
  assert.deepEqual(ids(grupos.quente), ['quente-planos', 'quente-visto']);
  // Afiliado não entra em nenhuma lista, por nenhuma das duas travas.
  Object.values(grupos).forEach((lista) => {
    assert.ok(!lista.some((p) => p.id.startsWith('afiliado')));
  });
  // A lista quente está dentro de A e B: não é um terceiro grupo.
  grupos.quente.forEach((p) => assert.ok(grupos.ab.includes(p)));
});

// --- quando pode enviar ------------------------------------------------------------------------

test('janela de envio: não antes do horário combinado, só das 8h às 21h, só com a oferta aberta', () => {
  const em = (iso) => new Date(iso);

  // 1A: sábado 28/11, a partir das 9h. 1B: domingo 29/11, a partir das 9h
  // (teto de 90 por dia: o sábado é do 1A).
  assert.equal(getSendBlock('1a', em('2026-11-28T08:59:00-03:00')), 'antes_do_horario_combinado');
  assert.equal(getSendBlock('1a', em('2026-11-28T09:00:00-03:00')), null);
  assert.equal(getSendBlock('1b', em('2026-11-28T20:59:00-03:00')), 'antes_do_horario_combinado');
  assert.equal(getSendBlock('1b', em('2026-11-29T09:00:00-03:00')), null);
  // Atrasou: não manda de madrugada, mas pode no dia seguinte a partir das 8h.
  assert.equal(getSendBlock('1a', em('2026-11-28T21:00:00-03:00')), 'fora_do_horario_permitido');
  assert.equal(getSendBlock('1a', em('2026-11-29T03:00:00-03:00')), 'fora_do_horario_permitido');
  assert.equal(getSendBlock('1a', em('2026-11-29T08:00:00-03:00')), null);
  // Pessoal: sábado a partir das 15h.
  assert.equal(getSendBlock('pessoal', em('2026-11-28T14:59:00-03:00')), 'antes_do_horario_combinado');
  assert.equal(getSendBlock('pessoal', em('2026-11-28T15:00:00-03:00')), null);
  // 2 e 3: segunda 30/11, 8h e 20h.
  assert.equal(getSendBlock('2', em('2026-11-29T10:00:00-03:00')), 'antes_do_horario_combinado');
  assert.equal(getSendBlock('2', em('2026-11-30T08:00:00-03:00')), null);
  assert.equal(getSendBlock('3', em('2026-11-30T19:59:00-03:00')), 'antes_do_horario_combinado');
  assert.equal(getSendBlock('3', em('2026-11-30T20:00:00-03:00')), null);
  assert.equal(getSendBlock('3', em('2026-11-30T21:00:00-03:00')), 'fora_do_horario_permitido');
  // Oferta encerrada: nenhum envio sai mais.
  ['1a', '1b', 'pessoal', '2', '3'].forEach((envio) => {
    assert.equal(getSendBlock(envio, em('2026-12-01T09:00:00-03:00')), 'oferta_encerrada');
  });
  assert.equal(getSendBlock('nao-existe', em('2026-11-28T10:00:00-03:00')), 'envio_desconhecido');
  assert.deepEqual(Object.keys(ENVIOS).sort(), ['1a', '1b', '2', '3', 'pessoal']);
});

// --- como envia -----------------------------------------------------------------------------------

test('envio: simulação por padrão, reserva antes de mandar, um destinatário por e-mail', () => {
  const servico = lerFonte('../services/blackFridayCampaign.js');
  const rota = lerFonte('../apiHandlers/admin/campanha-bf26-run.js');
  const laco = servico.slice(servico.indexOf('for (const profile of lote)'), servico.indexOf('return {\n    ...resumo,\n    enviados,'));

  assert.match(servico, /async function runCampaignSend\(envio, \{ dryRun = true,/);
  assert.match(rota, /dryRun: body\.send !== true/);
  // A reserva (restrição única no banco) vem antes da entrega.
  assert.ok(laco.indexOf('claimSend(') > 0 && laco.indexOf('claimSend(') < laco.indexOf('deliver('));
  assert.match(servico, /resolution=ignore-duplicates,return=representation/);
  // Um destinatário por chamada ao provedor; sem cópia nem cópia oculta.
  assert.match(servico, /to: \[to\],/);
  assert.doesNotMatch(servico, /\bcc:|\bbcc:/);
  assert.match(servico, /const INTERVALO_ENTRE_ENVIOS_MS = 1100;/);
  // Sem rastreador de terceiros nem imagem no HTML.
  assert.doesNotMatch(servico, /<img|pixel|track/i);
  // Nenhuma lista de e-mails no código.
  assert.doesNotMatch(servico + rota, /[a-z0-9._-]+@(gmail|hotmail|outlook|yahoo)\.com(?!')/i);
});

test('cada lista sai do mais quente para o mais frio, sempre na mesma ordem', () => {
  const agora = new Date('2026-11-28T12:00:00Z');
  const ha = (dias) => new Date(agora.getTime() - dias * 86400000).toISOString();
  const perfil = (id, extra = {}) => ({
    id, email: `${id}@x.com`, display_name: '', current_plan: 'pro', access_source: 'trial', plan_expires_at: ha(70), last_seen_at: null, marketing_email_opt_out_at: null, ...extra,
  });
  const profiles = [
    perfil('frio-antigo', { plan_expires_at: ha(90) }),
    perfil('frio-recente', { plan_expires_at: ha(35) }),
    perfil('visto-ha-20', { last_seen_at: ha(20) }),
    perfil('visto-ontem', { last_seen_at: ha(1) }),
    perfil('abriu-planos', { last_seen_at: ha(50) }),
    perfil('visto-ha-45', { last_seen_at: ha(45) }),
  ];
  const args = { profiles, organizou: new Set(), abriuPlanos: new Set(['abriu-planos']), now: agora };
  const ordem = selectRecipients(args).ab.map((p) => p.id);

  assert.deepEqual(ordem, ['visto-ontem', 'visto-ha-20', 'abriu-planos', 'visto-ha-45', 'frio-recente', 'frio-antigo']);
  assert.deepEqual(selectRecipients(args).quente.map((p) => p.id), ['visto-ontem', 'visto-ha-20', 'abriu-planos']);
  // Mesma entrada em outra ordem, mesma saída: rodar de novo não embaralha quem fica de fora.
  assert.deepEqual(selectRecipients({ ...args, profiles: [...profiles].reverse() }).ab.map((p) => p.id), ordem);
});

test('o envio lê o cadastro de afiliados e falha inteiro se não conseguir', () => {
  const servico = lerFonte('../services/blackFridayCampaign.js');
  const carga = servico.slice(servico.indexOf('async function loadRecipients'), servico.indexOf('async function loadSends'));

  assert.match(carga, /supabaseGetAll\('affiliates\?select=user_id/);
  assert.match(carga, /selectRecipients\(\{ profiles, organizou, abriuPlanos, afiliados, now \}\)/);
  // A leitura não tem "catch": erro aqui interrompe o envio, em vez de seguir sem a lista.
  assert.doesNotMatch(carga, /catch/);
});

test('teto de 90 e-mails por dia, pelo contador do provedor, com folga para o cadastro', () => {
  assert.equal(TETO_DIARIO, 90);
  assert.equal(computeDailyRoom({ usados: 0 }).restante, 90);
  assert.equal(computeDailyRoom({ usados: 2 }).restante, 88);
  assert.equal(computeDailyRoom({ usados: 90 }).restante, 0);
  assert.equal(computeDailyRoom({ usados: 97 }).restante, 0);
  // Se o limite do provedor for menor, a folga de 10 continua valendo.
  assert.equal(computeDailyRoom({ usados: 0, limiteDoProvedor: 50 }).restante, 40);

  const servico = lerFonte('../services/blackFridayCampaign.js');
  const envio = servico.slice(servico.indexOf('// Teto diário: lê o contador do provedor antes de cada lote.'), servico.indexOf('for (const profile of lote)'));

  // O lote nunca passa do que resta no dia, e sem contador não sai nada.
  assert.match(envio, /Math\.min\(Number\(limit\) \|\| LOTE_PADRAO, LOTE_MAXIMO, cota\.restante\)/);
  assert.match(envio, /if \(cota\.restante <= 0\) \{/);
  assert.match(servico, /return \{ usados: null, teto: TETO_DIARIO, restante: 0, zeraEm: null \};/);
});

test('evento email_campanha_enviado leva só qual envio foi', () => {
  const linha = buildServerEventRow({
    eventName: 'email_campanha_enviado',
    userId: CONTA,
    metadata: { envio: 'bf26_1a', email: 'a@b.com' },
  });

  assert.deepEqual(linha, { event_name: 'email_campanha_enviado', user_id: CONTA, metadata: { envio: 'bf26_1a' } });
});

test('os e-mails de fim de teste e de reengajamento não foram alterados por esta campanha', () => {
  const campanha = lerFonte('../services/blackFridayCampaign.js');

  assert.doesNotMatch(campanha, /require\('\.\/(reengagementEmails|trialReminders|emailTemplates|emailNotifications)'\)/);
});
