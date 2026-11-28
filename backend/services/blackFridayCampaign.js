// Campanha de e-mail da Black Friday 2026 (plano anual por R$ 149,90).
//
// Cinco envios, com textos fechados pelo dono (não reescrever):
//   1a, 1b  → sáb 28/11 9h, grupo A (já usou) e grupo B (nunca usou)
//   pessoal → sáb 28/11 15h, lista quente, texto simples
//   2       → seg 30/11 8h, A e B
//   3       → seg 30/11 20h, A e B
//
// Regras que não podem se perder:
// - nada sai sem ser pedido: a rota roda em SIMULAÇÃO por padrão;
// - a lista é recalculada a cada chamada: quem comprou (deixa de ser teste
//   vencido) ou pediu descadastro sai sozinho dos envios seguintes;
// - um e-mail por pessoa por envio: a reserva em marketing_email_sends
//   (restrição única) acontece ANTES de mandar, então rodar de novo não repete;
// - só entre 8h e 21h de Brasília, nunca antes do horário de cada envio, e só
//   com a oferta do anual aberta;
// - todo e-mail leva o link de descadastro; sem ele, não envia;
// - no máximo 1 e-mail por segundo, em lotes: a rota manda um lote por chamada
//   e diz quantos faltam, para o agendador chamar de novo.
//
// Nenhuma lista de e-mails fica em arquivo: tudo vem do banco na hora.

const { BILLING_PLANS, getBillingPlan, isPlanOnSale } = require('../config/billingPlans');
const { buildOptOutUrl } = require('./marketingOptOut');
const { recordServerEvent } = require('./serverEvents');

const CAMPANHA = 'bf26';
const FUSO = 'America/Sao_Paulo';
const RESEND_API_URL = 'https://api.resend.com/emails';
const RESEND_USAGE_URL = 'https://api.resend.com/usage';
// Teto diário da campanha: a conta do provedor entrega 100 e-mails por dia, e a
// confirmação de cadastro usa a mesma cota. Parando em 90, sobram 10 para quem
// está criando conta. O "dia" é o do provedor (zera às 00h UTC, 21h de
// Brasília), e o número usado vem dele, não de uma conta nossa.
const TETO_DIARIO = 90;
const DEFAULT_FROM = 'Minha Anamnese <onboarding@resend.dev>';
const DEFAULT_REPLY_TO = 'minhaanamnese@gmail.com';
const LINK_BASE = 'https://minhaanamnese.com.br/assinar/anual?utm_source=email&utm_medium=base&utm_campaign=';
const INTERVALO_ENTRE_ENVIOS_MS = 1100;
const LOTE_PADRAO = 40;
const LOTE_MAXIMO = 60;
const HORA_INICIAL = 8;
const HORA_FINAL = 21;
const PAGINA = 1000;
// Contas de teste do dono, pelo primeiro nome do perfil.
const CONTAS_DE_TESTE = /^\s*(lucas|enrico)(\s|$)/i;

// `naoAntesDe`: horário combinado de cada envio. Chamada adiantada não envia.
const ENVIOS = {
  '1a': { grupo: 'a', utm: 'bf26_1a', naoAntesDe: '2026-11-28T09:00:00-03:00' },
  // 1B no domingo: com o teto de 90 por dia, o sábado é do 1A (decisão do
  // dono em 27/11: priorizar os mais quentes).
  '1b': { grupo: 'b', utm: 'bf26_1b', naoAntesDe: '2026-11-29T09:00:00-03:00' },
  pessoal: { grupo: 'quente', utm: 'bf26_pessoal', naoAntesDe: '2026-11-28T15:00:00-03:00' },
  2: { grupo: 'ab', utm: 'bf26_2', naoAntesDe: '2026-11-30T08:00:00-03:00' },
  3: { grupo: 'ab', utm: 'bf26_3', naoAntesDe: '2026-11-30T20:00:00-03:00' },
};

function getConfig() {
  return {
    url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    resendKey: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM_EMAIL || DEFAULT_FROM,
    replyTo: String(process.env.SUPPORT_EMAIL || '').trim() || DEFAULT_REPLY_TO,
  };
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatMoney(value) {
  return `R$ ${Number(value).toFixed(2).replace('.', ',')}`;
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- nome e link -----------------------------------------------------------------

/**
 * Primeiro nome para o "Oi, Fulano": primeira palavra do display_name, com a
 * inicial maiúscula. Vazio se não houver nome, se parecer e-mail ou se for só
 * um título ("Dra.").
 */
function getFirstName(displayName) {
  const primeira = String(displayName || '').trim().split(/\s+/)[0] || '';

  if (!primeira || primeira.includes('@') || /\d/.test(primeira) || /\.$/.test(primeira) || primeira.length < 2) {
    return '';
  }

  return primeira.charAt(0).toLocaleUpperCase('pt-BR') + primeira.slice(1).toLocaleLowerCase('pt-BR');
}

// "{primeiro_nome}, seu acesso..." → sem nome, tira o nome e a vírgula que
// sobraria, e sobe a inicial.
function comNomeNoInicio(nome, resto) {
  if (nome) {
    return `${nome}, ${resto}`;
  }

  return resto.charAt(0).toLocaleUpperCase('pt-BR') + resto.slice(1);
}

// "Oi, Fulano." / sem nome: "Oi,".
function saudacao(nome) {
  return nome ? `Oi, ${nome}.` : 'Oi,';
}

function buildCheckoutLink(envio) {
  return `${LINK_BASE}${ENVIOS[envio].utm}`;
}

// --- textos (fechados pelo dono) -----------------------------------------------------

function numerosDaOferta() {
  const mensal12 = Math.round(BILLING_PLANS.monthly.price * 12 * 100) / 100;
  const anual = BILLING_PLANS.annual.price;

  return {
    mensal12: formatMoney(mensal12),
    anual: formatMoney(anual),
    economia: formatMoney(Math.round((mensal12 - anual) * 100) / 100),
    // Diferença real entre o anual e o semestral de tabela.
    aMaisQueSemestral: formatMoney(Math.round((anual - BILLING_PLANS.semiannual.price) * 100) / 100).replace(',00', ''),
  };
}

const ASSINATURA = ['Otávio Gatti', 'Minha Anamnese'];

/**
 * Conteúdo de cada envio, sem HTML: assunto, pré-visualização, parágrafos antes
 * e depois do botão. Linhas de um mesmo parágrafo vêm em array.
 */
function buildCampaignContent(envio, { firstName = '' } = {}) {
  const n = numerosDaOferta();
  const oi = saudacao(firstName);

  if (envio === '1a') {
    return {
      subject: comNomeNoInicio(firstName, `seu acesso de volta por 1 ano: ${n.anual}`),
      preheader: `Em vez de ${n.mensal12}. Só até segunda, e esse preço não volta.`,
      before: [
        oi,
        'Você já organizou anamnese no Minha Anamnese. Depois o teste acabou e o acesso travou.',
        'Até segunda dá para destravar por um ano inteiro pagando praticamente a metade:',
        [`12 meses no plano mensal: ${n.mensal12}`, `Plano anual, até segunda: ${n.anual}`, `Você economiza ${n.economia}.`],
        'São 41 centavos por dia para ter de volta, em todo atendimento, a anamnese organizada, as hipóteses, a prescrição por protocolo e os escores somados.',
        'No internato e no primeiro ano de formado, isso faz diferença todo dia: é quando você mais atende, mais escreve e menos tempo tem.',
        `É a primeira Black Friday do Minha Anamnese, e por isso é a única vez. Depois das 23h59 de segunda, 30/11, o plano anual nunca mais sai por ${n.anual}.`,
        'Pagamento único. O acesso volta assim que o pagamento é aprovado.',
      ],
      button: 'Reativar meu acesso por 1 ano',
      after: [
        ASSINATURA,
        `P.S.: se você pensou no semestral, faça a conta: o anual custa só ${n.aMaisQueSemestral} a mais e dura o dobro. Mas só até segunda.`,
      ],
    };
  }

  if (envio === '1b') {
    return {
      subject: comNomeNoInicio(firstName, `1 ano de Minha Anamnese por ${n.anual} (só até segunda)`),
      preheader: 'Você digita corrido. Ela devolve a anamnese pronta.',
      before: [
        oi,
        'Você criou sua conta no Minha Anamnese e não chegou a usar. Normal: no meio do plantão ninguém tem tempo de testar ferramenta.',
        'Então deixa eu mostrar em três linhas o que ela faz:',
        [
          'Você digita do seu jeito: "fem 34a, disuria e polaciuria ha 2d, nega febre, alergia a sulfa".',
          'Ela devolve a anamnese organizada, com queixa, história, antecedentes e exame cada um no seu lugar.',
          'E ainda sugere hipóteses, traz a prescrição por protocolo e soma os escores.',
        ],
        'No internato e no primeiro ano de formado, é isso que falta: tempo. É o ano em que você mais atende e mais escreve.',
        'Até segunda, o ano inteiro sai por praticamente a metade:',
        [`12 meses no plano mensal: ${n.mensal12}`, `Plano anual, até segunda: ${n.anual}`, 'São 41 centavos por dia.'],
        `É a primeira Black Friday do Minha Anamnese, e por isso é a única vez. Depois das 23h59 de segunda, 30/11, o plano anual nunca mais sai por ${n.anual}.`,
        'Pagamento único. O acesso é liberado assim que o pagamento é aprovado.',
      ],
      button: 'Quero garantir meu ano',
      after: [ASSINATURA],
    };
  }

  if (envio === '2') {
    return {
      subject: `Amanhã o mesmo ano custa ${n.mensal12}`,
      preheader: `Hoje, até 23h59, ele ainda sai por ${n.anual}.`,
      before: [
        oi,
        'Hoje é o último dia.',
        `Até as 23h59, um ano inteiro de Minha Anamnese custa ${n.anual}. A partir de amanhã, os mesmos 12 meses custam ${n.mensal12} no plano mensal.`,
        `Esperar até terça custa ${n.economia}.`,
        'E não é promoção que volta no mês que vem: o plano anual nunca mais vai ser vendido por esse preço.',
        'Pense no seu próximo plantão cheio com a anamnese organizada, as hipóteses, a prescrição e os escores prontos. Por 41 centavos por dia.',
      ],
      button: 'Quero garantir meu ano',
      after: [ASSINATURA],
    };
  }

  if (envio === '3') {
    return {
      subject: `Últimas 4 horas: ${n.anual} pelo ano inteiro`,
      preheader: 'À meia-noite esse preço sai do ar. Não volta.',
      before: [
        oi,
        'Faltam menos de 4 horas.',
        `À meia-noite, o plano anual do Minha Anamnese deixa de custar ${n.anual}. Não vou prorrogar e esse preço não volta.`,
        'Um ano inteiro. Pagamento único. Acesso liberado na hora.',
      ],
      button: 'Garantir agora',
      after: [ASSINATURA],
    };
  }

  if (envio === 'pessoal') {
    return {
      subject: comNomeNoInicio(firstName, 'uma pergunta rápida'),
      preheader: '',
      plain: true,
      before: [
        firstName
          ? `Oi, ${firstName}, aqui é o Otávio, que criou o Minha Anamnese.`
          : 'Oi, aqui é o Otávio, que criou o Minha Anamnese.',
        'Vi que você passou pela plataforma há pouco tempo e não assinou. Posso saber o que faltou?',
        `Pergunto porque até segunda o plano anual está por ${n.anual}, em vez dos ${n.mensal12} que os mesmos 12 meses custam no mensal. É a única vez que esse preço vai existir, e eu não queria que você perdesse por uma dúvida que eu consigo resolver.`,
        'Se quiser garantir, o link é este: {link}',
        'Se tiver qualquer dúvida, responde aqui que eu mesmo leio.',
        'Otávio',
      ],
      button: null,
      after: [],
    };
  }

  return null;
}

const RODAPE_DESCADASTRO = 'Você recebeu este e-mail porque criou uma conta no Minha Anamnese. Para não receber mais novidades,';

function paragrafoHtml(item) {
  const linhas = (Array.isArray(item) ? item : [item]).map(escapeHtml).join('<br />');
  return `<p style="color:#374151; font-size:16px; line-height:1.7;">${linhas}</p>`;
}

/**
 * E-mail pronto: { subject, html } ou, na mensagem pessoal, { subject, text }.
 * Mesmo molde visual dos outros e-mails do produto (emailTemplates.js), com a
 * pré-visualização escondida no topo e o descadastro no rodapé.
 */
function buildCampaignEmail(envio, { firstName = '', optOutUrl }) {
  const conteudo = buildCampaignContent(envio, { firstName });

  if (!conteudo || !optOutUrl) {
    return null;
  }

  const link = buildCheckoutLink(envio);

  if (conteudo.plain) {
    const corpo = conteudo.before.map((linha) => linha.replace('{link}', link)).join('\n\n');

    return {
      subject: conteudo.subject,
      text: `${corpo}\n\n--\n${RODAPE_DESCADASTRO} acesse: ${optOutUrl}`,
    };
  }

  const html = `<div style="display:none; max-height:0; overflow:hidden; opacity:0; color:transparent;">${escapeHtml(conteudo.preheader)}</div>
<div style="font-family: Arial, Helvetica, sans-serif; background:#f5f7fb; padding:40px 20px;">
  <div style="max-width:600px; margin:0 auto; background:white; border-radius:16px; padding:40px; border:1px solid #e5e7eb;">

    <div style="text-align:center; margin-bottom:32px;">
      <h1 style="margin:0; color:#111827; font-size:32px;">
        Minha Anamnese
      </h1>

      <p style="color:#6b7280; margin-top:8px; font-size:16px;">
        Workspace clínico inteligente
      </p>
    </div>

    ${conteudo.before.map(paragrafoHtml).join('\n    ')}

    <div style="text-align:center; margin:40px 0;">
      <a
        href="${link}"
        style="
          background:#2563eb;
          color:white;
          text-decoration:none;
          padding:16px 28px;
          border-radius:12px;
          font-weight:600;
          display:inline-block;
          font-size:16px;
        "
      >
        ${escapeHtml(conteudo.button)}
      </a>
    </div>

    ${conteudo.after.map(paragrafoHtml).join('\n    ')}

    <hr style="border:none; border-top:1px solid #e5e7eb; margin:32px 0;" />

    <p style="color:#9ca3af; font-size:13px; text-align:center; line-height:1.6;">
      ${RODAPE_DESCADASTRO} <a href="${escapeHtml(optOutUrl)}" style="color:#9ca3af;">clique aqui</a>.
    </p>

  </div>
</div>`;

  return { subject: conteudo.subject, html };
}

// --- quem recebe -----------------------------------------------------------------------

/**
 * Separa a base nos grupos. Puro, para testar.
 * Base: teste vencido, com e-mail, sem descadastro, fora afiliados e contas de
 * teste. Quem comprou deixa de ser `access_source = 'trial'` e sai sozinho.
 *
 * Afiliado NUNCA recebe (pedido do dono em 27/11/2026). Duas travas, porque uma
 * só poderia falhar se o perfil mudasse: o plano do perfil (`affiliate`) e o
 * cadastro de afiliados (`afiliados`: ids da tabela affiliates, em qualquer
 * situação — ativo, pausado ou encerrado).
 */
function selectRecipients({ profiles = [], organizou = new Set(), abriuPlanos = new Set(), afiliados = new Set(), now = new Date() }) {
  const agora = now.getTime();
  const haTrintaDias = agora - 30 * 24 * 60 * 60 * 1000;
  const base = profiles.filter((profile) => {
    const vence = new Date(profile.plan_expires_at || '').getTime();
    const plano = String(profile.current_plan || 'basic').toLowerCase();

    return profile.access_source === 'trial'
      && Number.isFinite(vence) && vence <= agora
      && typeof profile.email === 'string' && profile.email.includes('@')
      && !profile.marketing_email_opt_out_at
      && plano !== 'affiliate' && plano !== 'afiliado'
      && !afiliados.has(profile.id)
      && !CONTAS_DE_TESTE.test(String(profile.display_name || ''));
  });
  const ehQuente = (profile) => {
    const visto = new Date(profile.last_seen_at || '').getTime();
    return (Number.isFinite(visto) && visto >= haTrintaDias) || abriuPlanos.has(profile.id);
  };
  // Do mais quente para o mais frio. Com o teto diário, quem fica para depois
  // (ou de fora) é sempre a ponta fria da lista: primeiro a lista quente,
  // depois quem entrou por último no site, depois o teste que venceu há menos
  // tempo. O id desempata, para a ordem ser sempre a mesma.
  const tempo = (value) => {
    const marca = new Date(value || '').getTime();
    return Number.isFinite(marca) ? marca : 0;
  };
  const ordenada = [...base].sort((x, y) => (
    (Number(ehQuente(y)) - Number(ehQuente(x)))
    || (tempo(y.last_seen_at) - tempo(x.last_seen_at))
    || (tempo(y.plan_expires_at) - tempo(x.plan_expires_at))
    || String(x.id).localeCompare(String(y.id))
  ));
  const a = ordenada.filter((profile) => organizou.has(profile.id));
  const b = ordenada.filter((profile) => !organizou.has(profile.id));
  const quente = ordenada.filter(ehQuente);

  return { a, b, ab: ordenada, quente };
}

async function supabaseGet(path) {
  const { url, serviceRoleKey } = getConfig();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
  });

  if (!response.ok) {
    throw new Error(`leitura falhou (${path.split('?')[0]}: ${response.status})`);
  }

  const rows = await response.json();
  return Array.isArray(rows) ? rows : [];
}

// O projeto corta as respostas em 1000 linhas: lê em páginas até acabar.
async function supabaseGetAll(path) {
  const todas = [];

  for (let pagina = 0; pagina < 20; pagina += 1) {
    const rows = await supabaseGet(`${path}&limit=${PAGINA}&offset=${pagina * PAGINA}`);
    todas.push(...rows);

    if (rows.length < PAGINA) {
      break;
    }
  }

  return todas;
}

async function loadRecipients(now = new Date()) {
  const [profiles, eventos, cadastroDeAfiliados] = await Promise.all([
    supabaseGetAll(`profiles?select=id,email,display_name,current_plan,access_source,plan_expires_at,last_seen_at,marketing_email_opt_out_at&access_source=eq.trial&plan_expires_at=lt.${encodeURIComponent(now.toISOString())}&order=id.asc`),
    supabaseGetAll('events?select=user_id,event_name&event_name=in.(anamnese_gerada,planos_abertos)&user_id=not.is.null&order=created_at.asc'),
    // Sem esta lista não dá para garantir que nenhum afiliado recebe: se a
    // leitura falhar, o envio inteiro falha (supabaseGetAll lança).
    supabaseGetAll('affiliates?select=user_id&order=user_id.asc'),
  ]);
  const afiliados = new Set(cadastroDeAfiliados.map((afiliado) => afiliado.user_id).filter(Boolean));
  const organizou = new Set();
  const abriuPlanos = new Set();

  eventos.forEach((evento) => {
    (evento.event_name === 'anamnese_gerada' ? organizou : abriuPlanos).add(evento.user_id);
  });

  return selectRecipients({ profiles, organizou, abriuPlanos, afiliados, now });
}

async function loadSends(envio) {
  const rows = await supabaseGetAll(`marketing_email_sends?select=user_id,status&campanha=eq.${CAMPANHA}&envio=eq.${encodeURIComponent(envio)}&order=user_id.asc`);
  return new Map(rows.map((row) => [row.user_id, row.status]));
}

// --- janela de envio ----------------------------------------------------------------------

function horaEmBrasilia(now = new Date()) {
  const hora = new Intl.DateTimeFormat('en-GB', { timeZone: FUSO, hour: '2-digit', hour12: false }).format(now);
  return Number(hora) % 24;
}

/**
 * Pode enviar agora? Devolve null se sim, ou o motivo do bloqueio.
 * Vale para os cinco envios: horário permitido (8h às 21h), não antes do
 * horário combinado e só com a oferta do anual aberta.
 */
function getSendBlock(envio, now = new Date()) {
  const config = ENVIOS[envio];

  if (!config) {
    return 'envio_desconhecido';
  }

  if (!isPlanOnSale(getBillingPlan('annual'), now)) {
    return 'oferta_encerrada';
  }

  if (now.getTime() < new Date(config.naoAntesDe).getTime()) {
    return 'antes_do_horario_combinado';
  }

  const hora = horaEmBrasilia(now);

  if (hora < HORA_INICIAL || hora >= HORA_FINAL) {
    return 'fora_do_horario_permitido';
  }

  return null;
}

// --- envio ------------------------------------------------------------------------------------

async function supabaseWrite(method, path, body, prefer) {
  const { url, serviceRoleKey } = getConfig();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      Prefer: prefer,
    },
    body: JSON.stringify(body),
  });
  const rows = response.ok ? await response.json().catch(() => []) : [];

  return { ok: response.ok, rows: Array.isArray(rows) ? rows : [] };
}

/**
 * Reserva o envio ANTES de mandar. true só para quem conseguiu a reserva:
 * linha nova, ou linha que tinha ficado em 'erro' (nova tentativa). Linha
 * 'enviado' ou 'enviando' não é reservada de novo — é isso que impede o
 * e-mail em dobro quando a rotina roda duas vezes.
 */
async function claimSend(userId, envio) {
  const nova = await supabaseWrite(
    'POST',
    'marketing_email_sends?on_conflict=user_id,campanha,envio',
    { user_id: userId, campanha: CAMPANHA, envio, status: 'enviando' },
    'resolution=ignore-duplicates,return=representation',
  );

  if (nova.ok && nova.rows.length === 1) {
    return true;
  }

  const retomada = await supabaseWrite(
    'PATCH',
    `marketing_email_sends?user_id=eq.${userId}&campanha=eq.${CAMPANHA}&envio=eq.${encodeURIComponent(envio)}&status=eq.erro`,
    { status: 'enviando', erro: null, atualizado_em: new Date().toISOString() },
    'return=representation',
  );

  return retomada.ok && retomada.rows.length === 1;
}

async function finishSend(userId, envio, { ok, erro = null }) {
  const agora = new Date().toISOString();

  await supabaseWrite(
    'PATCH',
    `marketing_email_sends?user_id=eq.${userId}&campanha=eq.${CAMPANHA}&envio=eq.${encodeURIComponent(envio)}`,
    ok
      ? { status: 'enviado', enviado_em: agora, erro: null, atualizado_em: agora }
      : { status: 'erro', erro: String(erro || 'falha').slice(0, 300), atualizado_em: agora },
    'return=minimal',
  ).catch(() => null);
}

// Um destinatário por chamada: ninguém vê o endereço de ninguém. Cabeçalhos de
// descadastro em um clique, que Gmail e Outlook mostram ao lado do remetente.
async function deliver({ to, email, optOutUrl }) {
  const { resendKey, from, replyTo } = getConfig();

  try {
    const response = await fetch(RESEND_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${resendKey}` },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: replyTo,
        subject: email.subject,
        ...(email.html ? { html: email.html } : { text: email.text }),
        headers: {
          'List-Unsubscribe': `<${optOutUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),
    });

    if (!response.ok) {
      const corpo = await response.text().catch(() => '');
      return { ok: false, status: response.status, error: `Resend respondeu ${response.status}: ${corpo.slice(0, 200)}` };
    }

    return { ok: true };
  } catch (error) {
    return { ok: false, status: 0, error: error?.message || 'Falha de conexão com o Resend.' };
  }
}

/**
 * Quantos e-mails ainda cabem hoje, pelo contador do próprio provedor (que
 * inclui tudo: campanha, rotinas e confirmação de cadastro).
 * Sem conseguir ler o contador, devolve 0: melhor não enviar do que arriscar
 * travar o cadastro de quem está chegando.
 */
async function getDailyRoom() {
  const { resendKey } = getConfig();

  try {
    const response = await fetch(RESEND_USAGE_URL, { headers: { Authorization: `Bearer ${resendKey}` } });
    const json = response.ok ? await response.json() : null;
    const diario = json?.emails?.daily;
    const usados = Number(diario?.used);

    if (!Number.isFinite(usados)) {
      return { usados: null, teto: TETO_DIARIO, restante: 0, zeraEm: null };
    }

    return computeDailyRoom({ usados, limiteDoProvedor: Number(diario.limit), zeraEm: diario.resets_at || null });
  } catch (_error) {
    return { usados: null, teto: TETO_DIARIO, restante: 0, zeraEm: null };
  }
}

// Puro, para testar. O teto nunca passa do limite do provedor menos a folga.
function computeDailyRoom({ usados, limiteDoProvedor = 100, zeraEm = null }) {
  const limite = Number.isFinite(limiteDoProvedor) && limiteDoProvedor > 0 ? limiteDoProvedor : 100;
  const teto = Math.min(TETO_DIARIO, Math.max(0, limite - 10));

  return { usados, teto, restante: Math.max(0, teto - usados), zeraEm };
}

function isCampaignAvailable() {
  const { url, serviceRoleKey } = getConfig();
  return Boolean(url && serviceRoleKey);
}

/**
 * Roda um envio.
 * - Simulação (padrão): só contagens e três primeiros nomes de exemplo.
 * - Envio real (`dryRun: false`): um lote de até `limit` e-mails, 1 por
 *   segundo. `restantes` diz quantos ficaram para a próxima chamada.
 * A resposta nunca traz e-mail nem id de conta.
 */
async function runCampaignSend(envio, { dryRun = true, limit = LOTE_PADRAO, now = new Date() } = {}) {
  const config = ENVIOS[envio];

  if (!config) {
    const erro = new Error('envio desconhecido');
    erro.statusCode = 400;
    throw erro;
  }

  const grupos = await loadRecipients(now);
  const destinatarios = grupos[config.grupo];
  const registros = await loadSends(envio);
  const jaEnviados = destinatarios.filter((profile) => registros.get(profile.id) === 'enviado').length;
  const emAndamento = destinatarios.filter((profile) => registros.get(profile.id) === 'enviando').length;
  const pendentes = destinatarios.filter((profile) => !['enviado', 'enviando'].includes(registros.get(profile.id)));
  const bloqueio = getSendBlock(envio, now);
  const resumo = {
    envio,
    simulacao: dryRun,
    bloqueio,
    base: { grupoA: grupos.a.length, grupoB: grupos.b.length, total: grupos.ab.length, listaQuente: grupos.quente.length },
    destinatarios: destinatarios.length,
    jaEnviados,
    emAndamento,
    pendentes: pendentes.length,
    comNome: destinatarios.filter((profile) => getFirstName(profile.display_name)).length,
    exemplosDeNome: destinatarios.map((profile) => getFirstName(profile.display_name)).filter(Boolean).slice(0, 3),
    enviados: 0,
    falhas: 0,
    motivosDeFalha: [],
    restantes: pendentes.length,
  };

  if (dryRun || bloqueio) {
    return resumo;
  }

  const { resendKey } = getConfig();

  if (!resendKey) {
    return { ...resumo, bloqueio: 'envio_nao_configurado' };
  }

  // Teto diário: lê o contador do provedor antes de cada lote.
  const cota = await getDailyRoom();

  if (cota.restante <= 0) {
    return { ...resumo, bloqueio: cota.usados === null ? 'cota_do_provedor_indisponivel' : 'teto_diario_atingido', cotaDoDia: cota };
  }

  const tamanhoDoLote = Math.min(Number(limit) || LOTE_PADRAO, LOTE_MAXIMO, cota.restante);
  const lote = pendentes.slice(0, Math.max(1, tamanhoDoLote));
  const motivos = new Map();
  let enviados = 0;
  let falhas = 0;

  for (const profile of lote) {
    const optOutUrl = buildOptOutUrl(profile.id);
    const email = buildCampaignEmail(envio, { firstName: getFirstName(profile.display_name), optOutUrl });

    // Sem link de descadastro não sai e-mail de campanha.
    if (!email) {
      return { ...resumo, enviados, falhas, bloqueio: 'descadastro_nao_configurado', restantes: pendentes.length - enviados };
    }

    if (!(await claimSend(profile.id, envio))) {
      continue;
    }

    if (enviados + falhas > 0) {
      await pause(INTERVALO_ENTRE_ENVIOS_MS);
    }

    const entrega = await deliver({ to: profile.email, email, optOutUrl });
    await finishSend(profile.id, envio, { ok: entrega.ok, erro: entrega.error });

    if (entrega.ok) {
      enviados += 1;
      await recordServerEvent({
        eventName: 'email_campanha_enviado',
        userId: profile.id,
        metadata: { envio: `${CAMPANHA}_${envio}` },
      }).catch(() => null);
      continue;
    }

    falhas += 1;
    const motivo = entrega.status === 429 ? 'limite do provedor (429)' : `provedor respondeu ${entrega.status || 'sem resposta'}`;
    motivos.set(motivo, (motivos.get(motivo) || 0) + 1);

    // Limite do provedor: insistir só queima as próximas tentativas. Para o
    // lote; quem ficou em 'erro' é retomado na próxima chamada.
    if (entrega.status === 429) {
      break;
    }
  }

  return {
    ...resumo,
    enviados,
    falhas,
    motivosDeFalha: [...motivos.entries()].map(([motivo, vezes]) => ({ motivo, vezes })),
    restantes: pendentes.length - enviados,
    cotaDoDia: { ...cota, usados: cota.usados + enviados, restante: Math.max(0, cota.restante - enviados) },
  };
}

/**
 * Os cinco e-mails para UM endereço de conferência, com um nome de exemplo.
 * Não toca a base nem a tabela de envios. O descadastro do teste aponta para
 * a conta indicada (a do próprio dono), para o link poder ser conferido.
 */
async function sendCampaignTest({ to, firstName = 'Marina', optOutUserId }) {
  const optOutUrl = buildOptOutUrl(optOutUserId);
  const resultados = [];

  for (const envio of Object.keys(ENVIOS)) {
    const email = buildCampaignEmail(envio, { firstName, optOutUrl });

    if (!email) {
      resultados.push({ envio, ok: false, erro: 'descadastro não configurado' });
      continue;
    }

    if (resultados.length > 0) {
      await pause(INTERVALO_ENTRE_ENVIOS_MS);
    }

    // Assunto igual ao real, para a conferência valer para o assunto também.
    const entrega = await deliver({ to, email, optOutUrl });
    resultados.push({ envio, ok: entrega.ok, erro: entrega.ok ? null : entrega.error });
  }

  return resultados;
}

module.exports = {
  CAMPANHA,
  ENVIOS,
  TETO_DIARIO,
  computeDailyRoom,
  getDailyRoom,
  buildCampaignContent,
  buildCampaignEmail,
  buildCheckoutLink,
  getFirstName,
  getSendBlock,
  isCampaignAvailable,
  runCampaignSend,
  selectRecipients,
  sendCampaignTest,
};
