-- E-mails de novidades/campanha (Black Friday 2026 em diante).
-- Idempotente: pode rodar mais de uma vez.
--
-- 1) Saída dos e-mails de novidades. Nulo = recebe. Preenchido = não recebe
--    mais nenhum e-mail de campanha. Gravado só pelo backend (link assinado de
--    descadastro). Não afeta e-mails de conta e de pagamento.
alter table public.profiles
  add column if not exists marketing_email_opt_out_at timestamptz;

-- 2) Registro de cada envio de campanha. A restrição única em
--    (user_id, campanha, envio) é o que impede mandar duas vezes o mesmo
--    e-mail para a mesma pessoa, mesmo que a rotina rode de novo.
--    status: 'enviando' (reservado), 'enviado', 'erro'.
create table if not exists public.marketing_email_sends (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  campanha text not null,
  envio text not null,
  status text not null default 'enviando',
  enviado_em timestamptz,
  erro text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  constraint marketing_email_sends_unico unique (user_id, campanha, envio)
);

create index if not exists marketing_email_sends_campanha_idx
  on public.marketing_email_sends (campanha, envio, status);

-- Só o backend (service role) lê e grava: RLS ligada e nenhuma policy.
alter table public.marketing_email_sends enable row level security;

revoke all on public.marketing_email_sends from anon, authenticated;
