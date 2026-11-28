// Descadastro dos e-mails de novidades, por link assinado, sem login.
//
// GET  → página pedindo a confirmação (um botão). Não grava nada: leitores de
//        e-mail e antivírus abrem os links sozinhos, e gravar no GET
//        descadastraria gente que nunca clicou.
// POST → grava profiles.marketing_email_opt_out_at e mostra "pronto". É também
//        o destino do descadastro em um clique dos provedores de e-mail
//        (cabeçalho List-Unsubscribe-Post).
//
// A página não mostra e-mail, nome nem nada da conta.

const { isOptOutAvailable, recordOptOut, verifyOptOut } = require('../services/marketingOptOut');
const { consumeRateLimit, sendRateLimitResponse } = require('../utils/rateLimit');

const RATE_LIMIT = { limit: 30, windowMs: 60 * 60 * 1000 };

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function pagina({ titulo, texto, formulario = '' }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${titulo} — Minha Anamnese</title>
</head>
<body style="font-family: Arial, Helvetica, sans-serif; background:#f5f7fb; margin:0; padding:40px 20px;">
  <div style="max-width:520px; margin:0 auto; background:#fff; border:1px solid #e5e7eb; border-radius:16px; padding:32px; text-align:center;">
    <h1 style="margin:0 0 8px; color:#111827; font-size:24px;">Minha Anamnese</h1>
    <h2 style="margin:24px 0 12px; color:#111827; font-size:20px;">${titulo}</h2>
    <p style="color:#374151; font-size:16px; line-height:1.6;">${texto}</p>
    ${formulario}
  </div>
</body>
</html>`;
}

function enviarPagina(res, status, html) {
  if (typeof res.setHeader === 'function') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
  }

  return res.status(status).send(html);
}

function getParam(req, nome) {
  const daQuery = req.query?.[nome];

  if (typeof daQuery === 'string') {
    return daQuery;
  }

  return new URL(req.url || '/', 'http://localhost').searchParams.get(nome) || '';
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Método não permitido' });
  }

  const rateLimit = await consumeRateLimit({ req, scope: 'email_descadastro', ...RATE_LIMIT });

  if (!rateLimit.allowed) {
    return sendRateLimitResponse(res, rateLimit);
  }

  const userId = getParam(req, 'u');
  const assinatura = getParam(req, 's');

  if (!isOptOutAvailable() || !verifyOptOut(userId, assinatura)) {
    return enviarPagina(res, 400, pagina({
      titulo: 'Link inválido',
      texto: 'Este link de descadastro não é válido. Se quiser parar de receber nossos e-mails, responda qualquer um deles pedindo para sair.',
    }));
  }

  if (req.method === 'GET') {
    const acao = `/api/email/descadastro?u=${encodeURIComponent(userId)}&s=${encodeURIComponent(assinatura)}`;

    return enviarPagina(res, 200, pagina({
      titulo: 'Parar de receber novidades?',
      texto: 'Você deixa de receber e-mails de novidades e ofertas do Minha Anamnese. Avisos da sua conta e de pagamento continuam chegando.',
      formulario: `<form method="post" action="${escapeHtml(acao)}" style="margin-top:24px;">
      <button type="submit" style="background:#2563eb; color:#fff; border:0; padding:14px 24px; border-radius:12px; font-size:16px; font-weight:600; cursor:pointer;">Confirmar descadastro</button>
    </form>`,
    }));
  }

  const resultado = await recordOptOut(userId).catch(() => ({ ok: false }));

  if (!resultado.ok) {
    return enviarPagina(res, 500, pagina({
      titulo: 'Não deu certo agora',
      texto: 'Não conseguimos registrar o descadastro. Tente de novo em alguns minutos, ou responda o e-mail pedindo para sair.',
    }));
  }

  return enviarPagina(res, 200, pagina({
    titulo: 'Pronto, você saiu da lista',
    texto: 'Você não vai mais receber e-mails de novidades e ofertas do Minha Anamnese.',
  }));
};
