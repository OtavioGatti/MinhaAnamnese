import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './apiClient';
import { classifyCheckoutFailure, normalizeCheckoutReturnStatus, waitAtMost } from './lib/checkoutTracking';
import {
  CARD_CHECKOUT_OVERRIDE_KEY,
  CARD_CONFIRMATION_DELAYS_MS,
  describeCardCheckoutResult,
  estimateMonthlyCharge,
  PIX_POLL_INTERVAL_MS,
  describeOrderStatus,
  describeSemiannualResult,
  isPaidAccessConfirmed,
  readMercadoPagoDeviceId,
  resolveCardCheckoutEnabled,
  resolveSemiannualPageCheckoutEnabled,
  toOrderPaymentInput,
} from './lib/cardCheckout';
import {
  API_BASE_URL,
  CARD_CHECKOUT_FLAG,
  DIAGNOSTIC_HYPOTHESES_ENABLED,
  MERCADO_PAGO_ORDERS_PUBLIC_KEY,
  MERCADO_PAGO_PUBLIC_KEY,
  ORGANIZE_LOGIN_REQUIRED_FLAG,
  PRODUCT_TIPS_FLAG,
  SEMIANNUAL_PAGE_CHECKOUT_FLAG,
} from './config';
import { formatBrazilianMobileInput, normalizeBrazilianMobile, PHONE_INVALID_MESSAGE } from './lib/phone';
import {
  canSkipPhonePrompt,
  isPendingOrganizeValid,
  ORGANIZE_LOGIN_OVERRIDE_KEY,
  PENDING_ORGANIZE_KEY,
  phonePromptSkipKey,
  resolveOrganizeLoginRequired,
  shouldAskForPhone,
} from './lib/signupGate';
import PhoneCaptureModal from './components/PhoneCaptureModal';
import { classifyTrafficOrigin, ORIGIN_STORAGE_KEY, parseStoredOrigin, resolveStoredOrigin } from './lib/trafficOrigin';
import { classifyConsentContext, createConsentStatsCounter, sendConsentStat } from './lib/consentStats';
import { isTrackingEnvironment } from './lib/gtag';
import DiagnosticHypothesesPanel from './components/DiagnosticHypothesesPanel';
import FocusedClinicalReview from './components/FocusedClinicalReview';
import InputSection from './components/InputSection';
import InsightBlock from './components/InsightBlock';
import PlanComparisonModal from './components/PlanComparisonModal';
import LetterGeneratorCard from './components/LetterGeneratorCard';
import SnippetsQuickModal from './components/SnippetsQuickModal';
import StructuralFeedback from './components/StructuralFeedback';
import StructuredOutput from './components/StructuredOutput';
import UserEvolution from './components/UserEvolution';
import WorkspaceSidebar from './components/WorkspaceSidebar';
import { useLinkedClinicalTools } from './components/LinkedClinicalTools';
import CancelSubscriptionModal from './components/CancelSubscriptionModal';
import OrganizeSourceModal from './components/OrganizeSourceModal';
import DeleteAccountModal from './components/DeleteAccountModal';
import CheckoutSuccessBanner from './components/CheckoutSuccessBanner';
import EmailConfirmedBanner from './components/EmailConfirmedBanner';
import CookieConsentBanner from './components/CookieConsentBanner';
import { initGoogleAnalytics, trackGoogleAnalyticsPageView } from './lib/googleAnalytics';
import { initGoogleAdsTag, trackSignupConversion } from './lib/googleAdsConversion';
import {
  disableMetaPixel,
  enableMetaPixel,
  trackMetaCompleteRegistration,
  trackMetaPageView,
  trackMetaSubscribe,
} from './lib/metaPixel';
import LegalConsentModal from './components/LegalConsentModal';
import LegalDocumentPage, { LEGAL_DOCUMENT_VERSION } from './components/LegalDocumentPage';
import WelcomeOnboardingModal from './components/WelcomeOnboardingModal';
import AnnualOfferBar from './components/AnnualOfferBar';
import AnnualOfferInline from './components/AnnualOfferInline';
import AnnualOfferLanding from './components/AnnualOfferLanding';
import AnnualOfferWelcome from './components/AnnualOfferWelcome';
import { normalizeOfferOrigin, offerOriginFromSearch, useAnnualOffer } from './lib/annualOffer';
import { BILLING_PLANS, isAnnualOfferOpen, ONE_TIME_PLAN_KEYS, DEFAULT_PLAN_KEY, PRO_PLAN_PERIOD_COPY, PRO_PLAN_PRICE_COPY } from './billingPlans';
import { describeTrialUsage, summarizeTrialUsage } from './lib/proOffer';
import { guides } from './data/guides';
import { supabase, consumeSignupConfirmationIntent } from './lib/supabaseClient';
import { applyOutputCaseStyle, toClinicalSentenceCase } from './lib/clinicalTextCase';
import useDiagnosticHypotheses from './hooks/useDiagnosticHypotheses';
import useProductTips from './hooks/useProductTips';
import ProductTip from './components/ProductTip';
import { PRODUCT_TIPS_OVERRIDE_KEY, countDrugMentions, resolveProductTipsEnabled } from './lib/productTips';

// Páginas fora da home são carregadas sob demanda (code splitting) para
// reduzir o bundle inicial do workspace clínico.
const AffiliatePage = lazy(() => import('./components/AffiliatePage'));
const CardCheckoutModal = lazy(() => import('./components/CardCheckoutModal'));
const SupportModal = lazy(() => import('./components/SupportModal'));
const SemiannualCheckoutModal = lazy(() => import('./components/SemiannualCheckoutModal'));
const ClinicalDrugPage = lazy(() => import('./components/ClinicalDrugPage'));
const ClinicalToolsPage = lazy(() => import('./components/ClinicalToolsPage'));
const MaterialsPage = lazy(() => import('./components/MaterialsPage'));
const EvolutionPage = lazy(() => import('./components/EvolutionPage'));
const PrescriptionGuidePage = lazy(() => import('./components/PrescriptionGuidePage'));
const ProfilePage = lazy(() => import('./components/ProfilePage'));
const TemplatesPage = lazy(() => import('./components/TemplatesPage'));

const TEMPLATE_WITH_CALCULATORS = 'obstetricia';
const CHECKOUT_RETURN_STATE_KEY = 'checkout-return-state';
const ANAMNESIS_DRAFT_KEY = 'minha-anamnese-draft';
// Espelha o teto do backend (MAX_ANAMNESIS_TEXT_LENGTH) para avisar antes do
// round-trip que seria rejeitado com 413.
const MAX_ANAMNESIS_TEXT_LENGTH = 20000;
const TRACKING_SESSION_ID_KEY = 'tracking-session-id';
const COOKIE_CONSENT_KEY = 'minha-anamnese-cookie-consent';
// Versão do consentimento de cookies, separada da versão dos Termos e da
// Política: mudar a Política (ex.: celular no cadastro, 14/10/2026) não pode
// reabrir o banner de cookies para todo mundo — até a pessoa clicar de novo, os
// eventos de uso deixariam de ser medidos. Só sobe se a parte de cookies mudar.
const COOKIE_CONSENT_VERSION = '2026-11-09';
const AFFILIATE_REFERRAL_KEY = 'minha-anamnese-affiliate-ref';
// Como o código chegou (link ou digitado): vai ao checkout para registro.
const AFFILIATE_REFERRAL_SOURCE_KEY = 'minha-anamnese-affiliate-ref-source';
const PASSWORD_RECOVERY_PATH = '/redefinir-senha';
const PASSWORD_RECOVERY_INTENT_KEY = 'minha-anamnese-password-recovery-intent';
// Segura o reenvio do e-mail de confirmação para não esbarrar no rate limit
// de e-mail do Supabase quando a pessoa clica em sequência.
const RESEND_CONFIRMATION_COOLDOWN_SECONDS = 20;
const PRODUCTION_APP_ORIGIN = 'https://www.minhaanamnese.com.br';
const DEBUG_MODE = false;
const TRIAL_DAYS_COPY = '7 dias';
const DEFAULT_TEXT_PLACEHOLDER =
  'Ex: Paciente feminina, 32 anos, com dor abdominal há 2 dias, associada a náuseas, sem vômitos...';
const TEMPLATE_TEXT_PLACEHOLDERS = {
  psiquiatria:
    'Ex: Paciente 37 anos, refere ansiedade diária há meses, insônia inicial, irritabilidade e prejuízo no trabalho...',
  pediatria:
    'Ex: Criança 4 anos, acompanhada pela mãe, com febre e tosse há 2 dias, redução do apetite e vacinação em dia...',
  clinica_medica:
    'Ex: Paciente feminina, 32 anos, com dor abdominal há 2 dias, associada a náuseas, sem vômitos...',
  obstetricia:
    'Ex: Gestante 30 anos, G2P1, 31 semanas pela DUM, refere contrações esporádicas e movimentos fetais presentes...',
  upa_emergencia:
    'Ex: Paciente masculino, 63 anos, dor torácica há 1 hora, sudorese, náusea, PA 170/100 e FC 102...',
  puerperio:
    'Ex: Puérpera 29 anos, 12 dias pós-cesárea, dor mamária esquerda há 2 dias, febre baixa e dificuldade na pega...',
  ginecologia:
    'Ex: Paciente 28 anos, corrimento vaginal há 1 semana, odor forte, dor pélvica leve, DUM há 40 dias...',
  triagem:
    'Ex: Paciente 36 anos, cefaleia intensa iniciada hoje, vômitos, fotofobia, PA 140/90 e relato de pior dor da vida...',
};

function formatBaseExamplePlaceholder(value) {
  const text = String(value || '').trim();

  if (!text) {
    return '';
  }

  return /^ex[:\s]/i.test(text) ? text : `Ex: ${text}`;
}

function normalizeContextualTab(value) {
  return value === 'calculator' ? 'calculator' : 'guide';
}

function isAbsentDisplayValue(value) {
  if (value == null) {
    return true;
  }

  const normalizedValue = String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  return (
    normalizedValue === '' ||
    normalizedValue === 'nao informado' ||
    normalizedValue === 'nao informado.' ||
    normalizedValue === 'nao refere' ||
    normalizedValue === 'nao refere.'
  );
}

function sanitizeAnamnesisForDisplay(content) {
  if (!content) {
    return '';
  }

  return content.trim();
}

// applyOutputCaseStyle / toClinicalSentenceCase vivem em lib/clinicalTextCase.

// Assinatura usada para detectar edição manual do texto base e do resultado.
// Ignora diferenças só de espaçamento, que não são edição de conteúdo.
function buildContentSignature(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function createOrganizeBaseline() {
  return { texto: '', resultado: '' };
}

async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fall back to the legacy path below.
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

function saveCheckoutReturnState(state) {
  sessionStorage.setItem(CHECKOUT_RETURN_STATE_KEY, JSON.stringify(state));
}

function getCheckoutReturnState() {
  const rawState = sessionStorage.getItem(CHECKOUT_RETURN_STATE_KEY);

  if (!rawState) {
    return null;
  }

  try {
    return JSON.parse(rawState);
  } catch {
    sessionStorage.removeItem(CHECKOUT_RETURN_STATE_KEY);
    return null;
  }
}

function clearCheckoutReturnState() {
  sessionStorage.removeItem(CHECKOUT_RETURN_STATE_KEY);
}

// Rascunho da anamnese em digitação: persistido por aba (sessionStorage) para
// sobreviver a refresh acidental, navegação interna e expiração de sessão, sem
// deixar o texto clínico no disco após a aba fechar.
function saveAnamnesisDraft(draft) {
  try {
    const texto = String(draft?.texto || '');
    const templateSelecionado = String(draft?.templateSelecionado || '');

    if (!texto.trim() && !templateSelecionado) {
      sessionStorage.removeItem(ANAMNESIS_DRAFT_KEY);
      return;
    }

    sessionStorage.setItem(
      ANAMNESIS_DRAFT_KEY,
      JSON.stringify({ texto, templateSelecionado }),
    );
  } catch {
    // sessionStorage pode estar indisponível (modo privado/quota); segue sem rascunho.
  }
}

function getAnamnesisDraft() {
  try {
    const rawDraft = sessionStorage.getItem(ANAMNESIS_DRAFT_KEY);

    if (!rawDraft) {
      return null;
    }

    return JSON.parse(rawDraft);
  } catch {
    return null;
  }
}

function clearAnamnesisDraft() {
  try {
    sessionStorage.removeItem(ANAMNESIS_DRAFT_KEY);
  } catch {
    // Ignora falha de storage.
  }
}

function createTrackingSessionId() {
  if (window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }

  return `session-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getOrCreateTrackingSessionId() {
  const existingSessionId = sessionStorage.getItem(TRACKING_SESSION_ID_KEY);

  if (existingSessionId) {
    return existingSessionId;
  }

  const nextSessionId = createTrackingSessionId();
  sessionStorage.setItem(TRACKING_SESSION_ID_KEY, nextSessionId);
  return nextSessionId;
}

function getLegalPageFromPath() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';

  if (path === '/termos') {
    return 'terms';
  }

  if (path === '/privacidade') {
    return 'privacy';
  }

  return null;
}

function getNormalizedPathname() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

// --- oferta do plano anual (Black Friday 2026) -------------------------------

// Link direto para o pagamento do anual (e-mail, WhatsApp, posts). Depois do
// prazo, cai na tela de planos normal.
const ANNUAL_DIRECT_PATH = '/assinar/anual';
// Quem chegou pelo link sem sessão pode estar criando a conta agora: a marca
// sobrevive à confirmação do e-mail e faz a tela da oferta aparecer antes das
// boas-vindas. Guarda só a origem (email, whatsapp, post) ou "link".
const ANNUAL_CAMPAIGN_SIGNUP_KEY = 'minha-anamnese-oferta-anual-2026-cadastro';

function isAnnualDirectLink() {
  return getNormalizedPathname() === ANNUAL_DIRECT_PATH;
}

// /planos abre a tela de planos (com o anual em destaque enquanto durar).
function isPlansLink() {
  return getNormalizedPathname() === '/planos';
}

function readCampaignSignupMarker() {
  try {
    return localStorage.getItem(ANNUAL_CAMPAIGN_SIGNUP_KEY);
  } catch {
    return null;
  }
}

function saveCampaignSignupMarker(origem) {
  try {
    localStorage.setItem(ANNUAL_CAMPAIGN_SIGNUP_KEY, origem || 'link');
  } catch {
    // Sem storage a pessoa só não vê a tela da oferta no cadastro.
  }
}

function clearCampaignSignupMarker() {
  try {
    localStorage.removeItem(ANNUAL_CAMPAIGN_SIGNUP_KEY);
  } catch {
    // nada a limpar
  }
}

// Tela da oferta para quem chega pelo link SEM sessão (anúncio, e-mail,
// WhatsApp). O botão escolhido vira uma intenção guardada no navegador:
// - 'comprar': depois do cadastro (ou do login), o pagamento do anual abre
//   direto, sem a tela de boas-vindas no meio;
// - 'testar': cadastro normal, com as boas-vindas do teste de 7 dias.
// Guarda só a intenção e as utm do link (nunca dado pessoal). Vale até o fim
// da oferta; depois é ignorada.
const ANNUAL_LANDING_INTENT_KEY = 'minha-anamnese-oferta-anual-2026-intencao';
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];

// utm vinda da URL: só letras, números, _ . - (sem espaço nem @), 60 caracteres.
function cleanUtmValue(value) {
  const texto = String(value || '').trim().toLowerCase().slice(0, 60);
  return /^[a-z0-9_.-]+$/.test(texto) ? texto : null;
}

function readUtmParams(search = window.location.search) {
  const params = new URLSearchParams(search);
  const utm = {};

  UTM_KEYS.forEach((key) => {
    const value = cleanUtmValue(params.get(key));

    if (value) {
      utm[key] = value;
    }
  });

  return utm;
}

function readAnnualLandingIntent() {
  if (!isAnnualOfferOpen()) {
    return null;
  }

  try {
    const salvo = JSON.parse(localStorage.getItem(ANNUAL_LANDING_INTENT_KEY) || 'null');
    return salvo && (salvo.intencao === 'comprar' || salvo.intencao === 'testar') ? salvo : null;
  } catch {
    return null;
  }
}

function saveAnnualLandingIntent(intencao, utm = {}) {
  try {
    localStorage.setItem(ANNUAL_LANDING_INTENT_KEY, JSON.stringify({ intencao, utm }));
  } catch {
    // Sem storage, o link de confirmação ainda traz o destino e as utm.
  }
}

function clearAnnualLandingIntent() {
  try {
    localStorage.removeItem(ANNUAL_LANDING_INTENT_KEY);
  } catch {
    // nada a limpar
  }
}

// Destino do link de confirmação do e-mail para quem escolheu "Criar conta e
// garantir meu ano": volta ao /assinar/anual com as mesmas utm. Fora disso,
// a raiz do site, como sempre foi.
function buildSignupRedirectUrl() {
  const intencao = readAnnualLandingIntent();

  if (intencao?.intencao !== 'comprar') {
    return window.location.origin;
  }

  const params = new URLSearchParams({ ...readUtmParams(), ...(intencao.utm || {}), intencao: 'comprar' });
  const query = params.toString();
  return `${window.location.origin}${ANNUAL_DIRECT_PATH}${query ? `?${query}` : ''}`;
}

// Escolheu pagar direto na tela da oferta: pela intenção guardada neste
// navegador ou pelo `intencao=comprar` do link de confirmação (aberto em outro
// aparelho, sem a intenção guardada).
function wantsAnnualDirectBuy() {
  if (readAnnualLandingIntent()?.intencao === 'comprar') {
    return true;
  }

  return isAnnualDirectLink() && new URLSearchParams(window.location.search).get('intencao') === 'comprar';
}

function getDeviceKind() {
  const mobileHint = navigator.userAgentData?.mobile;

  if (typeof mobileHint === 'boolean') {
    return mobileHint ? 'celular' : 'computador';
  }

  return /Mobi|Android|iPhone|iPod/i.test(navigator.userAgent || '') ? 'celular' : 'computador';
}

function createEphemeralId() {
  if (window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }

  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : ((r % 4) + 8)).toString(16);
  });
}

// Medição própria da tela da oferta, sem cookie e sem depender do aceite:
// nenhum identificador guardado (o id muda a cada carga de página, só porque a
// API exige um), nenhum dado pessoal, só utm do link e celular/computador.
const offerLandingLoadId = createEphemeralId();

function trackOfferLandingEvent(eventName) {
  if (window.location.hostname === 'localhost') {
    return;
  }

  const utm = readUtmParams();

  try {
    fetch(`${API_BASE_URL}/analytics`, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventName,
        metadata: {
          session_id: offerLandingLoadId,
          utm_source: utm.utm_source || null,
          utm_medium: utm.utm_medium || null,
          utm_campaign: utm.utm_campaign || null,
          dispositivo: getDeviceKind(),
        },
      }),
    }).catch(() => null);
  } catch {
    // medição nunca atrapalha a tela
  }
}

function isPasswordRecoveryPath() {
  return getNormalizedPathname() === PASSWORD_RECOVERY_PATH;
}

function getInitialWorkspacePageFromPath() {
  const path = getNormalizedPathname();

  if (path === '/afiliado') {
    return 'affiliate';
  }

  if (path === '/ferramentas') {
    return 'clinicalTools';
  }

  if (path === '/materiais') {
    return 'materials';
  }

  // Link de um medicamento: /bulario/<slug>. A página lê o slug do endereço.
  if (path === '/bulario' || path.startsWith('/bulario/')) {
    return 'clinicalDrugs';
  }

  // Um ?tool= válido leva para as ferramentas mesmo fora de /ferramentas, para
  // o link funcionar se alguém copiar só o domínio com o parâmetro.
  if (getClinicalToolSlugFromUrl()) {
    return 'clinicalTools';
  }

  return 'home';
}

// Link de divulgação: /ferramentas?tool=<slug> abre a calculadora já
// selecionada. O parâmetro NÃO é apagado da URL depois de lido (diferente do
// `checkout`), senão recarregar a página perderia a ferramenta — e o link
// existe justamente para ser compartilhado e reaberto.
function getClinicalToolSlugFromUrl() {
  if (typeof window === 'undefined') {
    return '';
  }

  const params = new URLSearchParams(window.location.search);

  return String(params.get('tool') || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 80);
}

function normalizeAffiliateReferralCode(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function getAffiliateReferralCodeFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return normalizeAffiliateReferralCode(params.get('ref'));
}

function readAffiliateReferralCode() {
  return normalizeAffiliateReferralCode(localStorage.getItem(AFFILIATE_REFERRAL_KEY));
}

function saveAffiliateReferralCode(code) {
  const normalizedCode = normalizeAffiliateReferralCode(code);

  if (!normalizedCode) {
    return '';
  }

  localStorage.setItem(AFFILIATE_REFERRAL_KEY, normalizedCode);
  return normalizedCode;
}

function saveAffiliateReferralSource(source) {
  try {
    localStorage.setItem(AFFILIATE_REFERRAL_SOURCE_KEY, source === 'codigo' ? 'codigo' : 'link');
  } catch (_error) {
    // Armazenamento bloqueado: a origem é só registro, o código segue valendo.
  }
}

function readAffiliateReferralSource() {
  try {
    return localStorage.getItem(AFFILIATE_REFERRAL_SOURCE_KEY) === 'codigo' ? 'codigo' : 'link';
  } catch (_error) {
    return 'link';
  }
}

function buildCookieConsent(status) {
  return {
    status,
    version: COOKIE_CONSENT_VERSION,
    decidedAt: new Date().toISOString(),
  };
}

function readCookieConsent() {
  const rawConsent = localStorage.getItem(COOKIE_CONSENT_KEY);

  if (!rawConsent) {
    return null;
  }

  try {
    const parsed = JSON.parse(rawConsent);

    if (
      (parsed?.status === 'accepted' || parsed?.status === 'rejected') &&
      parsed.version === COOKIE_CONSENT_VERSION
    ) {
      return parsed;
    }
  } catch {
    localStorage.removeItem(COOKIE_CONSENT_KEY);
  }

  return null;
}

function saveCookieConsent(consent) {
  localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify(consent));
}

function canTrackNonEssentialCookies(consent) {
  return consent?.status === 'accepted' && consent?.version === COOKIE_CONSENT_VERSION;
}

// Contagem anônima do banner (mostrado/aceitou/recusou) — ver lib/consentStats.js.
// Uma instância por carga de página; em localhost não conta.
const consentStatsCounter = createConsentStatsCounter({
  send: (evento, context) => {
    if (isTrackingEnvironment()) {
      sendConsentStat(supabase, evento, context);
    }
  },
});

function formatRelativeTime(value) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const diffMs = date.getTime() - Date.now();
  const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
  const minutes = Math.round(diffMs / 60000);

  if (Math.abs(minutes) < 60) {
    return rtf.format(minutes, 'minute');
  }

  const hours = Math.round(diffMs / 3600000);
  if (Math.abs(hours) < 24) {
    return rtf.format(hours, 'hour');
  }

  const days = Math.round(diffMs / 86400000);
  return rtf.format(days, 'day');
}

function isValidScoreValue(value) {
  return typeof value === 'number' && !Number.isNaN(value);
}

function createEmptyQualityScore() {
  return {
    shouldShowScore: false,
    score: null,
    message: '',
    justification: '',
    criticalInsight: '',
    otherGaps: [],
    sections: [],
  };
}

const QUALITY_SECTION_STATUSES = ['present', 'partial', 'missing', 'not_applicable'];

function normalizeQualityScoreSections(payload) {
  const rawSections = Array.isArray(payload?.unifiedAnalysis?.sections)
    ? payload.unifiedAnalysis.sections
    : Array.isArray(payload?.sections)
      ? payload.sections
      : [];

  return rawSections
    .map((section) => ({
      id: section?.id || '',
      label: String(section?.label || '').trim(),
      status: QUALITY_SECTION_STATUSES.includes(section?.status) ? section.status : 'missing',
      evidence: String(section?.evidence || '').trim(),
      issue: String(section?.issue || '').trim(),
      recommendation: String(section?.recommendation || '').trim(),
    }))
    .filter((section) => section.label);
}

// Aceita tanto o payload cru da API (interpretation/unifiedAnalysis) quanto um
// qualityScore já normalizado (ex.: restaurado do retorno de checkout) — antes,
// re-normalizar um estado salvo perdia message/justification/insight.
function normalizeQualityScorePayload(payload) {
  const score = isValidScoreValue(payload?.score) ? payload.score : null;

  return {
    shouldShowScore: isValidScoreValue(score),
    score,
    message: payload?.interpretation?.message || payload?.message || '',
    justification: payload?.interpretation?.justification || payload?.justification || '',
    criticalInsight: payload?.interpretation?.criticalInsight || payload?.criticalInsight || '',
    otherGaps: Array.isArray(payload?.interpretation?.otherGaps)
      ? payload.interpretation.otherGaps
      : Array.isArray(payload?.otherGaps)
        ? payload.otherGaps
        : [],
    sections: normalizeQualityScoreSections(payload),
  };
}

function normalizeBillingStatus(value) {
  return ['inactive', 'active', 'expired'].includes(value) ? value : 'inactive';
}

function normalizePlan(value) {
  if (value === 'pro') {
    return 'pro';
  }

  if (value === 'affiliate' || value === 'afiliado') {
    return 'affiliate';
  }

  return 'basic';
}

function normalizeAccessSource(value) {
  return ['none', 'trial', 'paid', 'legacy'].includes(value) ? value : 'none';
}

function normalizePlanExpiresAt(value) {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function deriveAccessState(profile) {
  if (profile?.access_state) {
    const serverAccessState = profile.access_state;

    return {
      effectivePlan: serverAccessState.effectivePlan || 'basic',
      hasActiveProAccess: Boolean(serverAccessState.hasActiveProAccess),
      hasActiveRecurringSubscription: Boolean(serverAccessState.hasActiveRecurringSubscription),
      subscription: serverAccessState.subscription || null,
      refundWindow: serverAccessState.refundWindow || null,
      isAffiliate: Boolean(serverAccessState.isAffiliate),
      isTrialAccess: Boolean(serverAccessState.isTrialAccess),
      isPaidProAccess: Boolean(serverAccessState.isPaidProAccess),
      isTrialExpired: Boolean(serverAccessState.isTrialExpired),
      accessSource: normalizeAccessSource(serverAccessState.accessSource),
      trialEndsAt: normalizePlanExpiresAt(serverAccessState.trialEndsAt),
      trialDaysRemaining: Math.max(0, Number(serverAccessState.trialDaysRemaining) || 0),
      hasFreeFullInsightAvailable: false,
      freeFullInsightsRemaining: 0,
      freeFullInsightsUsedCount: Math.max(0, Number(serverAccessState.freeFullInsightsUsedCount) || 0),
      billingStatus: normalizeBillingStatus(serverAccessState.billingStatus),
      planExpiresAt: normalizePlanExpiresAt(serverAccessState.planExpiresAt),
      isProExpired: Boolean(serverAccessState.isProExpired),
    };
  }

  const currentPlan = normalizePlan(profile?.current_plan);
  const billingStatus = normalizeBillingStatus(profile?.billing_status);
  const accessSource = normalizeAccessSource(profile?.access_source);
  const planExpiresAt = normalizePlanExpiresAt(profile?.plan_expires_at);
  const expiredByDate = planExpiresAt ? new Date(planExpiresAt).getTime() <= Date.now() : false;
  const isAffiliate = currentPlan === 'affiliate';
  const hasActiveProAccess =
    isAffiliate ||
    (currentPlan === 'pro' && billingStatus === 'active' && !expiredByDate);
  const freeFullInsightsUsedCount = Math.max(0, Number(profile?.free_full_insights_used_count) || 0);
  const effectiveAccessSource = hasActiveProAccess
    ? (accessSource === 'none' ? 'paid' : accessSource)
    : accessSource;
  const isTrialAccess = hasActiveProAccess && effectiveAccessSource === 'trial';

  return {
    effectivePlan: isAffiliate ? 'affiliate' : hasActiveProAccess ? 'pro' : 'basic',
    hasActiveProAccess,
    // Sem access_state do servidor não há como saber se existe assinatura
    // recorrente na Mercado Pago (dado não replicável a partir só do perfil).
    hasActiveRecurringSubscription: false,
    subscription: null,
    refundWindow: null,
    isAffiliate,
    isTrialAccess,
    isPaidProAccess: hasActiveProAccess && !isTrialAccess,
    isTrialExpired: effectiveAccessSource === 'trial' && (billingStatus === 'expired' || expiredByDate),
    accessSource: effectiveAccessSource,
    trialEndsAt: isTrialAccess ? planExpiresAt : null,
    trialDaysRemaining: isTrialAccess && planExpiresAt
      ? Math.max(0, Math.ceil((new Date(planExpiresAt).getTime() - Date.now()) / 86400000))
      : 0,
    hasFreeFullInsightAvailable: false,
    freeFullInsightsRemaining: 0,
    freeFullInsightsUsedCount,
    billingStatus: currentPlan === 'pro' && (billingStatus === 'expired' || expiredByDate) ? 'expired' : billingStatus,
    planExpiresAt,
    isProExpired: currentPlan === 'pro' && (billingStatus === 'expired' || expiredByDate),
  };
}

function getPaywallUiConfig(user, accessState, trialUsage = null) {
  if (!user) {
    return {
      title: 'Crie sua conta para testar o Profissional',
      description:
        `Seu resultado estruturado já está pronto. Entre para iniciar ${TRIAL_DAYS_COPY} de teste profissional completo, sem limites comerciais de uso.`,
      buttonLabel: 'Entrar para testar',
      highlights: ['Avaliação completa', 'Encaminhamentos com IA', 'Guias de prescrição'],
    };
  }

  if (accessState?.hasActiveProAccess) {
    if (accessState?.isTrialAccess) {
      return {
        title: 'Teste profissional ativo',
        description: `Você está testando o Profissional por ${TRIAL_DAYS_COPY}, com acesso completo durante o período gratuito.`,
        buttonLabel: 'Gerar análise do teste',
        highlights: ['Avaliação completa', 'Encaminhamentos com IA', 'Guias e templates Pro'],
      };
    }

    return {
      title: 'Análise completa liberada',
      description: 'Veja a leitura detalhada do caso e use o feedback para melhorar sua próxima coleta.',
      buttonLabel: 'Ver análise completa',
      highlights: ['Justificativa da nota', 'Ponto crítico do caso', 'Próximo passo clínico'],
    };
  }

  if (accessState?.billingStatus === 'expired') {
    // Quem acabou o teste vê o que usou nele: é o que deixa de ter sem assinar.
    const usedInTrial = accessState?.isTrialExpired
      ? describeTrialUsage(summarizeTrialUsage(trialUsage?.used))
      : '';

    return {
      title: accessState?.isTrialExpired ? 'Seu teste profissional terminou' : 'Seu acesso profissional expirou',
      description: usedInTrial
        ? `No seu teste você usou ${usedInTrial}. A organização básica continua liberada; o resto volta com o Profissional, a partir de ${PRO_PLAN_PRICE_COPY} ${PRO_PLAN_PERIOD_COPY}.`
        : `A organização básica continua liberada. Assine a partir de ${PRO_PLAN_PRICE_COPY} ${PRO_PLAN_PERIOD_COPY} para usar avaliações completas, encaminhamentos e prescrições.`,
      buttonLabel: `Assinar por ${PRO_PLAN_PRICE_COPY}`,
      highlights: ['Avaliações completas', 'Encaminhamentos com IA', 'Mensal ou semestral'],
    };
  }

  return {
    title: 'Desbloqueie o Plano Profissional',
    description:
      `Sua anamnese já está organizada. Assine a partir de ${PRO_PLAN_PRICE_COPY} ${PRO_PLAN_PERIOD_COPY} para usar avaliações completas, encaminhamentos, guias de prescrição e templates próprios.`,
    buttonLabel: `Assinar por ${PRO_PLAN_PRICE_COPY}`,
    highlights: ['Avaliações completas', 'Cartas de encaminhamento', `${PRO_PLAN_PRICE_COPY} ${PRO_PLAN_PERIOD_COPY}`],
  };
}

function isPlanExpiringSoon(value, thresholdInDays = 5) {
  if (!value) {
    return false;
  }

  const expiresAt = new Date(value);

  if (Number.isNaN(expiresAt.getTime())) {
    return false;
  }

  const diffMs = expiresAt.getTime() - Date.now();
  const diffDays = diffMs / 86400000;

  return diffDays > 0 && diffDays <= thresholdInDays;
}

function getTodayUtcDate() {
  return new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
}

function parseUtcDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }

  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function getWeekStartUtc(date) {
  const nextDate = new Date(date.getTime());
  const dayOfWeek = nextDate.getUTCDay();
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  nextDate.setUTCDate(nextDate.getUTCDate() + diffToMonday);
  nextDate.setUTCHours(0, 0, 0, 0);
  return nextDate;
}

function normalizeUiText(value) {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function areMessagesRedundant(primary, secondary) {
  const primaryTokens = normalizeUiText(primary)
    .split(/\W+/)
    .filter((token) => token.length >= 5);
  const secondaryTokens = new Set(
    normalizeUiText(secondary)
      .split(/\W+/)
      .filter((token) => token.length >= 5)
  );

  const overlapCount = primaryTokens.filter((token) => secondaryTokens.has(token)).length;
  return overlapCount >= 3;
}

function getPerformanceMessage(score) {
  if (!isValidScoreValue(score)) {
    return '';
  }

  if (score < 50) {
    return 'Existem falhas críticas que podem comprometer a avaliação clínica.';
  }

  if (score < 70) {
    return 'Há lacunas importantes que podem alterar sua conduta.';
  }

  if (score < 85) {
    return 'Pequenos ajustes podem aumentar a segurança da sua avaliação.';
  }

  return 'Sua anamnese já está bem estruturada, mas pode ficar ainda mais precisa.';
}

function getFriendlyInsightsError(response) {
  if (response?.status === 401) {
    return 'Entre na sua conta para visualizar a análise completa.';
  }

  if (response?.status === 402 && response?.data?.paywall) {
    return response.error || 'A análise completa está disponível no plano profissional.';
  }

  if (response?.status === 403) {
    return response?.error || 'A análise completa está disponível no plano profissional.';
  }

  if (response?.status >= 500) {
    return 'A análise não ficou disponível agora. Seu resultado estruturado continua pronto para uso.';
  }

  return response?.error || 'A análise não ficou disponível agora. Seu resultado estruturado continua pronto para uso.';
}

function getRelevantGapsCount(score) {
  if (!isValidScoreValue(score)) {
    return 2;
  }

  if (score >= 85) {
    return 1;
  }

  if (score >= 70) {
    return 2;
  }

  if (score >= 55) {
    return 3;
  }

  return 4;
}

function getUserDisplayName(user, profile) {
  // Nome escolhido pelo usuário tem prioridade; o heurístico do e-mail é só a
  // rede de segurança para quem nunca preencheu.
  const chosenName = String(profile?.display_name || '').trim();

  if (chosenName) {
    return chosenName;
  }

  const email = user?.email || '';

  if (!email.includes('@')) {
    return 'Olá';
  }

  const [rawName] = email.split('@');
  const normalizedName = rawName
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

  return normalizedName || 'Olá';
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((value || '').trim().toLowerCase());
}

function getAuthErrorMessage(error, fallbackMessage) {
  const message = String(error?.message || '').toLowerCase();
  const status = error?.status;

  if (message.includes('invalid login credentials')) {
    return 'E-mail ou senha incorretos.';
  }

  if (message.includes('email not confirmed')) {
    return 'Confirme seu e-mail antes de entrar.';
  }

  if (message.includes('user already registered') || message.includes('already been registered')) {
    return 'Este e-mail já está cadastrado. Tente entrar na sua conta.';
  }

  if (message.includes('signup is disabled')) {
    return 'O cadastro está indisponível no momento.';
  }

  if (message.includes('password should be at least')) {
    return 'A senha deve ter pelo menos 6 caracteres.';
  }

  if (message.includes('unable to validate email address')) {
    return 'Informe um e-mail válido.';
  }

  if (status === 429) {
    return 'Muitas tentativas em sequência. Aguarde um momento e tente novamente.';
  }

  return fallbackMessage;
}

function readAuthReturnParams() {
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const searchParams = new URLSearchParams(window.location.search);

  return {
    authFlow: hashParams.get('auth') || searchParams.get('auth') || '',
    type: hashParams.get('type') || searchParams.get('type') || '',
    error: hashParams.get('error') || searchParams.get('error') || '',
    errorCode: hashParams.get('error_code') || searchParams.get('error_code') || '',
    errorDescription:
      hashParams.get('error_description') || searchParams.get('error_description') || '',
  };
}

function safeDecodeUrlValue(value) {
  try {
    return decodeURIComponent(String(value || ''));
  } catch {
    return String(value || '');
  }
}

function getRecoveryLinkState() {
  const { authFlow, type, error, errorCode, errorDescription } = readAuthReturnParams();
  const isRecoveryPath = isPasswordRecoveryPath();
  const normalizedError = String(error || '').toLowerCase();
  const normalizedCode = String(errorCode || '').toLowerCase();
  const normalizedDescription = safeDecodeUrlValue(errorDescription).toLowerCase();

  const hasRecoveryError = Boolean(
    normalizedError ||
      normalizedCode ||
      normalizedDescription.includes('invalid or has expired') ||
      normalizedDescription.includes('expired') ||
      normalizedDescription.includes('already') ||
      normalizedDescription.includes('used')
  );

  if (hasRecoveryError) {
    return {
      kind: 'recovery_error',
      message: 'O link de recuperação expirou ou já foi utilizado. Solicite um novo e-mail.',
    };
  }

  if (isRecoveryPath || authFlow === 'recovery' || type === 'recovery') {
    return {
      kind: 'recovery',
      message: 'Defina uma nova senha para concluir a recuperação da sua conta.',
    };
  }

  return {
    kind: 'none',
    message: '',
  };
}

function clearAuthReturnStateFromUrl() {
  const url = new URL(window.location.href);
  const authSearchParams = [
    'auth',
    'type',
    'error',
    'error_code',
    'error_description',
    'code',
    'access_token',
    'refresh_token',
    'expires_in',
    'expires_at',
    'token_type',
  ];

  authSearchParams.forEach((param) => {
    url.searchParams.delete(param);
  });

  url.hash = '';
  window.history.replaceState({}, '', `${url.pathname}${url.search}`);
}

function clearRecoveryRoute() {
  if (isPasswordRecoveryPath()) {
    window.history.replaceState({}, '', '/');
  }
}

function rememberPasswordRecoveryIntent() {
  sessionStorage.setItem(PASSWORD_RECOVERY_INTENT_KEY, '1');
}

function clearPasswordRecoveryIntent() {
  sessionStorage.removeItem(PASSWORD_RECOVERY_INTENT_KEY);
}

function hasPasswordRecoveryIntent() {
  return sessionStorage.getItem(PASSWORD_RECOVERY_INTENT_KEY) === '1' || isPasswordRecoveryPath();
}

function getRecoveryRedirectUrl() {
  const isLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const origin = isLocalhost ? window.location.origin : PRODUCTION_APP_ORIGIN;
  const url = new URL(PASSWORD_RECOVERY_PATH, origin);
  return url.toString();
}

function openRecoveryResetFlow(message) {
  return {
    authMode: 'resetPassword',
    authPanelAberto: true,
    password: '',
    confirmPassword: '',
    authError: '',
    authFeedback: message,
  };
}

function openRecoveryRequestFlow(message) {
  return {
    authMode: 'forgotPassword',
    authPanelAberto: true,
    password: '',
    confirmPassword: '',
    authError: message,
    authFeedback: '',
  };
}

function App() {
  const emailInputRef = useRef(null);
  const passwordInputRef = useRef(null);
  const textoInputRef = useRef(null);
  const insightsSectionRef = useRef(null);
  const improveActionLockRef = useRef(false);
  const trackedEventsRef = useRef(new Set());
  // Identifica a anamnese organizada que está na tela. O evento da nota é
  // marcado por ela, e não pelo texto: a chave antiga incluía o tamanho do
  // resultado, então cada caractere editado disparava um evento novo. Em
  // 13/09/2026 uma conta gerou 40 disparos em 16 segundos só editando o texto,
  // tendo visto a nota uma única vez.
  const organizacaoIdRef = useRef(0);
  const trackingSessionIdRef = useRef(null);
  const cookieConsentSyncedRef = useRef('');
  const metaChargedAmountRef = useRef({});
  const profileHydratedUserRef = useRef(null);
  const lastSavedProfileSnapshotRef = useRef(null);
  const [templates, setTemplates] = useState([]);
  const [templateCategories, setTemplateCategories] = useState([]);
  const [templateSelecionado, setTemplateSelecionado] = useState(
    () => getAnamnesisDraft()?.templateSelecionado || '',
  );
  const [texto, setTexto] = useState(() => getAnamnesisDraft()?.texto || '');
  const [resultado, setResultado] = useState('');
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  // Estilo de escrita da saída: "mixed" (Aa, natural) ou "upper" (AA, tudo
  // maiúsculo). Estado local porque usuário anônimo não tem profile persistido.
  const [outputCaseStyle, setOutputCaseStyle] = useState('mixed');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // Celular do cadastro (contato) e aceite opcional de mensagens no WhatsApp.
  const [signupPhone, setSignupPhone] = useState('');
  const [signupWhatsappOptIn, setSignupWhatsappOptIn] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [signupLegalConsent, setSignupLegalConsent] = useState(null);
  const [legalConsentModalOpen, setLegalConsentModalOpen] = useState(false);
  const [cookieConsent, setCookieConsent] = useState(() => readCookieConsent());
  const [legalPage, setLegalPage] = useState(() => getLegalPageFromPath());
  const [authMode, setAuthMode] = useState('login');
  const [loading, setLoading] = useState(false);
  const [loadingUser, setLoadingUser] = useState(true);
  const [loadingInsights, setLoadingInsights] = useState(false);
  const [checkoutLoadingOrigin, setCheckoutLoadingOrigin] = useState(null);
  const [checkoutLoadingPlanKey, setCheckoutLoadingPlanKey] = useState(null);
  const [cancelSubscriptionModalOpen, setCancelSubscriptionModalOpen] = useState(false);
  const [loadingCancelSubscription, setLoadingCancelSubscription] = useState(false);
  const [cancelSubscriptionError, setCancelSubscriptionError] = useState('');
  const [cancelSubscriptionAccessUntil, setCancelSubscriptionAccessUntil] = useState(null);
  const [cancelSubscriptionRefund, setCancelSubscriptionRefund] = useState(null);
  const [snippetsModalOpen, setSnippetsModalOpen] = useState(false);
  const [savingPreference, setSavingPreference] = useState(false);
  const [exportingData, setExportingData] = useState(false);
  const [exportError, setExportError] = useState('');
  const [deleteAccountModalOpen, setDeleteAccountModalOpen] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState('');
  const [referralDiscount, setReferralDiscount] = useState(null);
  const referralClaimTriedRef = useRef(null);
  const [loadingAuth, setLoadingAuth] = useState(false);
  const [animatedScore, setAnimatedScore] = useState(0);
  const [erro, setErro] = useState('');
  const [insightError, setInsightError] = useState('');
  const [checkoutErrors, setCheckoutErrors] = useState({
    home: '',
    profile: '',
    prescriptionGuide: '',
    clinicalDrugs: '',
    clinicalTools: '',
    referralLetter: '',
    templates: '',
    affiliate: '',
  });
  const [authError, setAuthError] = useState('');
  const [authFeedback, setAuthFeedback] = useState('');
  const [signupConfirmationPending, setSignupConfirmationPending] = useState(false);
  const [resendConfirmationCooldown, setResendConfirmationCooldown] = useState(0);
  const [resendingConfirmation, setResendingConfirmation] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const [loadingTemplates, setLoadingTemplates] = useState(true);
  const [loadingAnamneseStats, setLoadingAnamneseStats] = useState(false);
  const [loadingAnamneseActivity, setLoadingAnamneseActivity] = useState(false);
  const [loadingRecentAnamneses, setLoadingRecentAnamneses] = useState(false);
  const [authPanelAberto, setAuthPanelAberto] = useState(false);
  const [activeSidebarTab, setActiveSidebarTab] = useState('guide');
  const [currentPage, setCurrentPage] = useState(() => getInitialWorkspacePageFromPath());
  const [prescriptionGuideTarget, setPrescriptionGuideTarget] = useState(null);
  // Semeado pela URL: é o que faz o link de divulgação abrir a calculadora
  // certa. O efeito de initialToolSlug na página já vence a seleção que ficou
  // guardada na sessão, então não é preciso limpar nada aqui.
  const [clinicalToolTarget, setClinicalToolTarget] = useState(getClinicalToolSlugFromUrl);
  const [maneuverTarget, setManeuverTarget] = useState('');
  const [examTarget, setExamTarget] = useState('');
  const [anamneseStats, setAnamneseStats] = useState(null);
  const [anamneseActivity, setAnamneseActivity] = useState([]);
  const [recentAnamneses, setRecentAnamneses] = useState([]);
  const [latestScoreComparison, setLatestScoreComparison] = useState(null);
  const [evolutionRefreshToken, setEvolutionRefreshToken] = useState(0);
  const [qualityScore, setQualityScore] = useState(() => createEmptyQualityScore());
  const [planComparisonState, setPlanComparisonState] = useState({ open: false, origin: 'home' });
  // Oferta do plano anual (Black Friday 2026).
  // - `annualOffer`: prazo e cronômetro, pela hora do servidor;
  // - links /assinar/anual (pagamento direto) e /planos: lembrados até a conta
  //   carregar (sem sessão, pede o login e continua na volta);
  // - origem (email, whatsapp, post, ou o lugar da tela): só para a medição.
  //   A do link vale mais que a do lugar clicado.
  const annualOffer = useAnnualOffer();
  // Quem escolheu "Criar conta e garantir meu ano" e voltou da confirmação do
  // e-mail em outra página (o Auth pode cair na raiz) continua indo ao
  // pagamento: a intenção guardada vale como o link direto.
  const pendingAnnualDirectRef = useRef(isAnnualDirectLink() || wantsAnnualDirectBuy());
  const pendingPlansLinkRef = useRef(isPlansLink());
  const annualLinkOriginRef = useRef(
    isAnnualDirectLink() || isPlansLink()
      ? offerOriginFromSearch(window.location.search)
      : (wantsAnnualDirectBuy() ? offerOriginFromSearch(`?${new URLSearchParams(readAnnualLandingIntent()?.utm || {})}`) : null),
  );
  // Tela da oferta para quem chega pelo link sem sessão.
  const [annualLandingOpen, setAnnualLandingOpen] = useState(false);
  const annualLandingChoiceRef = useRef(false);
  const annualLandingVisitTrackedRef = useRef(false);
  // O pagamento do anual já foi aberto direto nesta carga: as boas-vindas não
  // aparecem por cima.
  const annualDirectCheckoutOpenedRef = useRef(false);
  const annualOfferOriginRef = useRef(annualLinkOriginRef.current);
  // Tela da oferta para o cadastro novo vindo do link, antes das boas-vindas.
  const [annualWelcomeOpen, setAnnualWelcomeOpen] = useState(false);
  // Tamanho do catálogo para a lista do Profissional no quadro de planos. Busca
  // quando o quadro abre pela primeira vez; se falhar, a lista sai sem números
  // e a próxima abertura tenta de novo.
  const [catalogSummary, setCatalogSummary] = useState(null);
  const catalogRequestedRef = useRef(false);

  useEffect(() => {
    if (!planComparisonState.open || catalogRequestedRef.current) {
      return;
    }

    catalogRequestedRef.current = true;
    api
      .get('/catalog-summary')
      .then((response) => {
        if (response?.success && response.data) {
          setCatalogSummary(response.data);
          return;
        }

        catalogRequestedRef.current = false;
      })
      .catch(() => {
        catalogRequestedRef.current = false;
      });
  }, [planComparisonState.open]);
  // Mensal com o cartão digitado aqui, sem ir ao Mercado Pago. Etapas:
  // formulario → enviando → aguardando_cobranca → confirmado.
  const [cardCheckoutState, setCardCheckoutState] = useState({
    open: false,
    origin: 'home',
    stage: 'formulario',
    message: '',
  });
  // Semestral pago aqui (cartão à vista ou Pix). Etapas: formulario → enviando
  // → pix | em_analise → confirmado (ou encerrado, se o Pix expirar).
  const [semiannualState, setSemiannualState] = useState({
    open: false,
    origin: 'home',
    stage: 'formulario',
    message: '',
    pix: null,
    metodo: null,
  });
  // Cada abertura do semestral é uma rodada: fechar o modal encerra as
  // consultas ao servidor da rodada anterior.
  const semiannualRoundRef = useRef(0);
  // Qual plano de pagamento único está no modal (semestral ou anual).
  const semiannualPlanRef = useRef('semiannual');
  const [checkoutNaPagina] = useState(() => {
    let guardado = null;

    try {
      guardado = window.localStorage.getItem(CARD_CHECKOUT_OVERRIDE_KEY);
    } catch {
      guardado = null;
    }

    const decisao = resolveCardCheckoutEnabled({
      flag: CARD_CHECKOUT_FLAG,
      publicKey: MERCADO_PAGO_PUBLIC_KEY,
      search: window.location.search,
      stored: guardado,
    });

    try {
      if (decisao.stored) {
        window.localStorage.setItem(CARD_CHECKOUT_OVERRIDE_KEY, decisao.stored);
      } else {
        window.localStorage.removeItem(CARD_CHECKOUT_OVERRIDE_KEY);
      }
    } catch {
      // Sem armazenamento, vale só para esta visita.
    }

    return {
      mensal: decisao.enabled,
      semestral: resolveSemiannualPageCheckoutEnabled({
        flag: SEMIANNUAL_PAGE_CHECKOUT_FLAG,
        publicKey: MERCADO_PAGO_ORDERS_PUBLIC_KEY,
        stored: decisao.stored,
      }),
    };
  });
  // Dicas contextuais (VITE_PRODUCT_TIPS=on, ou ?dicas=1 neste navegador).
  const [productTipsMode] = useState(() => {
    let guardado = null;

    try {
      guardado = window.localStorage.getItem(PRODUCT_TIPS_OVERRIDE_KEY);
    } catch {
      guardado = null;
    }

    const decisao = resolveProductTipsEnabled({
      flag: PRODUCT_TIPS_FLAG,
      search: window.location.search,
      stored: guardado,
    });

    try {
      if (decisao.stored) {
        window.localStorage.setItem(PRODUCT_TIPS_OVERRIDE_KEY, decisao.stored);
      } else {
        window.localStorage.removeItem(PRODUCT_TIPS_OVERRIDE_KEY);
      }
    } catch {
      // Sem armazenamento, vale só para esta visita.
    }

    return decisao;
  });
  // Dicas fechadas nesta sessão (o perfil traz as de sempre em tips_seen).
  const [tipsSeenLocal, setTipsSeenLocal] = useState([]);
  const [lastTypedAt, setLastTypedAt] = useState(0);
  const drugMentionCountRef = useRef(0);
  // Organizar só com conta (VITE_ORGANIZE_LOGIN_REQUIRED=on, ou
  // ?exigir_login=1 neste navegador). O servidor tem a própria chave.
  const [organizeLoginRequired] = useState(() => {
    let guardado = null;

    try {
      guardado = window.localStorage.getItem(ORGANIZE_LOGIN_OVERRIDE_KEY);
    } catch {
      guardado = null;
    }

    const decisao = resolveOrganizeLoginRequired({
      flag: ORGANIZE_LOGIN_REQUIRED_FLAG,
      search: window.location.search,
      stored: guardado,
    });

    try {
      if (decisao.stored) {
        window.localStorage.setItem(ORGANIZE_LOGIN_OVERRIDE_KEY, decisao.stored);
      } else {
        window.localStorage.removeItem(ORGANIZE_LOGIN_OVERRIDE_KEY);
      }
    } catch {
      // Sem armazenamento, vale só para esta visita.
    }

    return decisao.required;
  });
  // Clicou em Organizar sem conta: na volta (já logado) o texto continua no
  // rascunho e um aviso diz isso.
  const [pendingOrganize, setPendingOrganize] = useState(() => {
    try {
      return isPendingOrganizeValid(window.localStorage.getItem(PENDING_ORGANIZE_KEY));
    } catch {
      return false;
    }
  });
  // De onde veio a visita (TikTok, Instagram…), para saber qual canal traz
  // cadastro. Calculada na chegada; vai para a visita, para o cadastro e para o
  // perfil (signup_origin). Guardada no navegador só com consentimento.
  const [trafficOrigin] = useState(() => {
    const current = classifyTrafficOrigin({
      search: window.location.search,
      referrer: document.referrer,
      userAgent: window.navigator.userAgent,
      ownHost: window.location.hostname,
    });
    let stored = null;

    try {
      stored = parseStoredOrigin(window.localStorage.getItem(ORIGIN_STORAGE_KEY));
    } catch {
      stored = null;
    }

    return resolveStoredOrigin({ current, stored });
  });
  // Só o que a contagem anônima do banner leva: origem pelo utm_source da
  // chegada, celular/desktop e o app do navegador interno. Calculado no aparelho.
  const [consentStatsContext] = useState(() => classifyConsentContext({
    search: window.location.search,
    userAgent: window.navigator.userAgent,
  }));
  const [phoneCaptureState, setPhoneCaptureState] = useState({ open: false, canSkip: true });
  const [supportOpen, setSupportOpen] = useState(false);
  const handleCloseSupport = useCallback(() => setSupportOpen(false), []);
  // Salvou o celular mas o perfil voltou sem ele (SQL ainda não aplicado):
  // não pergunta de novo nesta visita.
  const [phonePromptSuppressed, setPhonePromptSuppressed] = useState(false);
  const [checkoutSuccessBannerVisible, setCheckoutSuccessBannerVisible] = useState(false);
  const [emailConfirmedBanner, setEmailConfirmedBanner] = useState(null);
  const [welcomeOnboardingOpen, setWelcomeOnboardingOpen] = useState(false);
  const [currentInsightsUnlocked, setCurrentInsightsUnlocked] = useState(false);
  const [referralLetter, setReferralLetter] = useState('');
  const [templatesInitialTab, setTemplatesInitialTab] = useState('templates');
  const [referralError, setReferralError] = useState('');
  const [loadingReferralLetter, setLoadingReferralLetter] = useState(false);
  const [referralCopied, setReferralCopied] = useState(false);
  // Texto base e resultado como estavam na última organização bem-sucedida.
  // Serve para saber o que o médico editou à mão depois disso.
  const [organizeBaseline, setOrganizeBaseline] = useState(createOrganizeBaseline);
  const [organizeSourceConflict, setOrganizeSourceConflict] = useState(false);
  const diagnosticHypotheses = useDiagnosticHypotheses({
    templateId: templateSelecionado,
    structuredText: resultado,
    onProfileUpdate: setProfile,
  });

  // CIDs oferecidos no atestado: só os das hipóteses que casaram com um guia de
  // prescrição, porque é de lá que vem o código revisado — nunca da IA.
  const cidOptionsFromHypotheses = useMemo(() => {
    const hypotheses = Array.isArray(diagnosticHypotheses.data?.hypotheses)
      ? diagnosticHypotheses.data.hypotheses
      : [];
    const seen = new Set();

    return hypotheses.reduce((options, hypothesis) => {
      const code = hypothesis?.prescriptionGuide?.cid10Primary;

      if (code && !seen.has(code)) {
        seen.add(code);
        options.push({ code, condition: hypothesis.name });
      }

      return options;
    }, []);
  }, [diagnosticHypotheses.data]);

  const templateTemCalculadora = templateSelecionado === TEMPLATE_WITH_CALCULATORS;
  const accessState = useMemo(() => deriveAccessState(profile), [profile]);
  const isPro = Boolean(accessState?.hasActiveProAccess);
  const isAffiliate = Boolean(accessState?.isAffiliate);

  useEffect(() => {
    const referralCode = getAffiliateReferralCodeFromUrl();

    if (referralCode) {
      saveAffiliateReferralCode(referralCode);
      saveAffiliateReferralSource('link');
    }

    // Consulta o desconto do código de indicação (se houver) para exibição;
    // o valor cobrado é sempre recalculado no backend.
    const storedCode = referralCode || readAffiliateReferralCode();

    if (!storedCode) {
      return undefined;
    }

    let cancelled = false;

    api.get(`/affiliate/lookup?code=${encodeURIComponent(storedCode)}`)
      .then((response) => {
        if (cancelled || !response.success) {
          return;
        }

        const rate = Number(response.data?.discountRate) || 0;

        // Vale mesmo sem desconto (código válido de 0%): a tela mostra o código
        // aplicado. Nunca sobrepõe a indicação salva na conta (locked), que pode
        // ter chegado antes desta consulta.
        if (response.data?.valid) {
          setReferralDiscount((atual) => (atual?.locked ? atual : {
            rate,
            label: response.data?.discountLabel || null,
            code: response.data?.code || storedCode,
          }));
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  // Indicação salva na conta é a que o checkout vai usar (vence o código do
  // navegador no servidor). A tela mostra essa, travada, para não prometer um
  // desconto diferente do que será cobrado.
  useEffect(() => {
    const referral = profile?.referral;

    if (!referral?.code) {
      return;
    }

    setReferralDiscount({
      rate: Number(referral.discountRate) || 0,
      label: referral.discountLabel || null,
      code: referral.code,
      locked: true,
    });
  }, [profile?.referral?.code, profile?.referral?.discountRate]);

  // Topo do funil de afiliado. Sem isto só existia dado a partir do checkout,
  // então não dava para saber quantas pessoas o link trouxe.
  //
  // Depende do consentimento de propósito: quem chega pelo link ainda não
  // aceitou cookies, e trackEvent bloqueia antes disso. Por isso o evento sai
  // quando o consentimento chega, e não na chegada — quem recusa não é
  // rastreado, que é o comportamento correto. A contagem no painel é por
  // sessão distinta, então recarregar a página não infla o número.
  useEffect(() => {
    if (!canTrackNonEssentialCookies(cookieConsent)) {
      return;
    }

    const referralCode = readAffiliateReferralCode();

    if (!referralCode) {
      return;
    }

    trackEvent('afiliado_link_visita', { ref: referralCode }, {
      eventKey: `afiliado_link_visita:${referralCode}`,
    });
  }, [cookieConsent]);

  // Visita ao site, independente de a pessoa fazer qualquer coisa.
  //
  // Sem isto nenhuma sessao passiva existe: todos os eventos sao de acao, e
  // 120 das 133 sessoes registradas comecavam direto em `anamnese_gerada` —
  // quem entrava, olhava e saia era invisivel.
  //
  // Sai quando o consentimento chega, nao na chegada, pelo mesmo motivo do
  // evento de afiliado: o banner ainda esta na tela quando a visita acontece.
  // `logado` separa "o site atrai gente" de "a gente que atraiu volta".
  useEffect(() => {
    if (!canTrackNonEssentialCookies(cookieConsent)) {
      return;
    }

    if (loadingUser) {
      return;
    }

    try {
      window.localStorage.setItem(ORIGIN_STORAGE_KEY, JSON.stringify(trafficOrigin));
    } catch {
      // Sem armazenamento, a origem vale só para esta visita.
    }

    trackEvent('site_visita', {
      logado: Boolean(user),
      canal: trafficOrigin.canal,
      utm_source: trafficOrigin.utm_source,
      utm_campaign: trafficOrigin.utm_campaign,
      ref_host: trafficOrigin.ref_host,
    }, { eventKey: 'site_visita' });
  }, [cookieConsent, loadingUser, user]);

  useEffect(() => {
    if (currentPage !== 'affiliate') {
      return;
    }

    if (loadingUser) {
      return;
    }

    if (user && !profile) {
      return;
    }

    if (!user || !isAffiliate) {
      setCurrentPage('home');
    }
  }, [currentPage, isAffiliate, loadingUser, profile, user]);

  useEffect(() => {
    if (user && authMode !== 'resetPassword') {
      return;
    }

    if (!authPanelAberto) {
      return;
    }

    if (authMode === 'login' || authMode === 'signup' || authMode === 'forgotPassword') {
      emailInputRef.current?.focus();
      return;
    }

    passwordInputRef.current?.focus();
  }, [authMode, authPanelAberto, user]);

  useEffect(() => {
    function handlePopState() {
      setLegalPage(getLegalPageFromPath());
    }

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    async function carregarSessao() {
      setLoadingUser(true);
      const recoveryState = getRecoveryLinkState();
      const { data, error } = await supabase.auth.getSession();
      const hasRecoveryIntent = recoveryState.kind === 'recovery' || hasPasswordRecoveryIntent();

      if (error) {
        setErro('Não foi possível carregar sua sessão.');
      }

      setUser(data.session?.user || null);

      if (recoveryState.kind === 'recovery_error') {
        setAuthMode(openRecoveryRequestFlow(recoveryState.message).authMode);
        setAuthPanelAberto(true);
        setPassword('');
        setConfirmPassword('');
        setAuthError(recoveryState.message);
        setAuthFeedback('');
        clearAuthReturnStateFromUrl();
      } else if (hasRecoveryIntent && data.session?.user) {
        rememberPasswordRecoveryIntent();
        const nextState = openRecoveryResetFlow(
          recoveryState.kind === 'recovery'
            ? recoveryState.message
            : 'Defina uma nova senha para concluir a recuperação da sua conta.'
        );
        setAuthMode(nextState.authMode);
        setAuthPanelAberto(nextState.authPanelAberto);
        setPassword(nextState.password);
        setConfirmPassword(nextState.confirmPassword);
        setAuthError(nextState.authError);
        setAuthFeedback(nextState.authFeedback);
        clearAuthReturnStateFromUrl();
      }

      // Confirmação de cadastro: o intent só é consumido quando já existe
      // sessão, senão o sinal se perderia antes de o usuário estar autenticado.
      if (data.session?.user && consumeSignupConfirmationIntent()) {
        trackSignupConversion(data.session.user.id);
        setEmailConfirmedBanner({ email: data.session.user.email || '' });
      }

      setLoadingUser(false);
    }

    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const recoveryState = getRecoveryLinkState();
      const hasRecoveryIntent =
        recoveryState.kind === 'recovery' ||
        hasPasswordRecoveryIntent() ||
        event === 'PASSWORD_RECOVERY';
      setUser(session?.user || null);
      setLoadingUser(false);

      // Se a sessão só ficou pronta depois de carregarSessao, o disparo cai
      // aqui. Consumir o intent garante que só um dos dois caminhos dispara.
      if (session?.user && consumeSignupConfirmationIntent()) {
        trackSignupConversion(session.user.id);
        setEmailConfirmedBanner({ email: session.user.email || '' });
      }

      if (hasRecoveryIntent && session?.user) {
        rememberPasswordRecoveryIntent();
        const nextState = openRecoveryResetFlow(
          recoveryState.kind === 'recovery' ? recoveryState.message : 'Defina uma nova senha para concluir a recuperação da sua conta.'
        );
        setAuthMode(nextState.authMode);
        setAuthPanelAberto(nextState.authPanelAberto);
        setPassword(nextState.password);
        setConfirmPassword(nextState.confirmPassword);
        setAuthError(nextState.authError);
        setAuthFeedback(nextState.authFeedback);
        clearAuthReturnStateFromUrl();
        return;
      }

      if (recoveryState.kind === 'recovery_error') {
        clearPasswordRecoveryIntent();
        const nextState = openRecoveryRequestFlow(recoveryState.message);
        setAuthMode(nextState.authMode);
        setAuthPanelAberto(nextState.authPanelAberto);
        setPassword(nextState.password);
        setConfirmPassword(nextState.confirmPassword);
        setAuthError(nextState.authError);
        setAuthFeedback(nextState.authFeedback);
        clearAuthReturnStateFromUrl();
        return;
      }

      if (session?.user) {
        setEmail('');
        setPassword('');
        setConfirmPassword('');
        setTermsAccepted(false);
        setAuthMode('login');
        setAuthError('');
        setAuthFeedback('');
        setAuthPanelAberto(false);
      } else {
        setProfile(null);
        profileHydratedUserRef.current = null;
        lastSavedProfileSnapshotRef.current = null;
        trackingSessionIdRef.current = null;
        trackedEventsRef.current.clear();
      }
    });

    carregarSessao();

    return () => {
      data.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (resendConfirmationCooldown <= 0) {
      return undefined;
    }

    const timer = setTimeout(() => {
      setResendConfirmationCooldown((seconds) => Math.max(0, seconds - 1));
    }, 1000);

    return () => clearTimeout(timer);
  }, [resendConfirmationCooldown]);

  useEffect(() => {
    async function atualizarSessaoAposCheckout() {
      // O retorno de assinatura (preapproval) do Mercado Pago tem um bug
      // conhecido: anexa `?preapproval_id=...` à back_url em vez de
      // `&preapproval_id=...`, gerando algo como
      // "?checkout=success?preapproval_id=xxx". Isso quebra o parsing padrão
      // via URLSearchParams (o valor de `checkout` vira "success?preapproval_id=xxx").
      // Por isso lemos com tolerância a esse caso em vez de comparar igualdade estrita.
      const rawCheckoutStatus = new URLSearchParams(window.location.search).get('checkout');
      const checkoutStatus = rawCheckoutStatus?.startsWith('success') ? 'success' : rawCheckoutStatus;
      const preapprovalIdMatch = window.location.href.match(/preapproval_id=([^&?#]+)/);
      const preapprovalId = preapprovalIdMatch ? decodeURIComponent(preapprovalIdMatch[1]) : null;
      const returnState = getCheckoutReturnState();
      const retornoDoCheckout = normalizeCheckoutReturnStatus(rawCheckoutStatus);

      // Quem volta do Mercado Pago, e como volta. A assinatura mensal só tem
      // retorno de sucesso; pendente e falha vêm do semestral (pagamento único).
      if (retornoDoCheckout) {
        trackEvent('checkout_retorno', {
          result_status: retornoDoCheckout,
          plan_key: returnState?.planKey || null,
        }, { eventKey: `checkout_retorno:${window.location.search}` });
      }

      if (checkoutStatus !== 'success') {
        return;
      }

      if (returnState) {
        setTemplateSelecionado(returnState.templateSelecionado || '');
        setTexto(returnState.texto || '');
        organizacaoIdRef.current += 1;
        setResultado(returnState.resultado || '');
        // Volta do checkout: o par restaurado é o estado já organizado, não uma
        // edição manual pendente.
        setOrganizeBaseline({
          texto: returnState.texto || '',
          resultado: returnState.resultado || '',
        });
        setQualityScore(normalizeQualityScorePayload(returnState.qualityScore));
        setCurrentPage(returnState.page || 'home');
      }

      if (preapprovalId) {
        // Confirma ativamente a assinatura em vez de depender só do webhook do
        // Mercado Pago chegar (best-effort: falha aqui não deve travar o retorno).
        await api.post('/reconcile-subscription', { preapprovalId }).catch(() => null);
      }

      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (session) {
        const { data, error } = await supabase.auth.refreshSession();

        if (!error) {
          setUser(data.session?.user || session.user || null);
        }
      }

      if (preapprovalId) {
        const profileResponse = await api.get('/profile').catch(() => null);

        if (profileResponse?.success && profileResponse.data) {
          setProfile(profileResponse.data);
        }
      }

      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete('checkout');
      nextUrl.searchParams.delete('preapproval_id');
      window.history.replaceState({}, '', nextUrl.toString());
      setCheckoutSuccessBannerVisible(true);
      clearCheckoutReturnState();
    }

    atualizarSessaoAposCheckout();
  }, []);

  async function carregarTemplates() {
    setLoadingTemplates(true);
    const response = await api.get('/templates');

    if (response.success) {
      if (Array.isArray(response.data)) {
        setTemplates(response.data);
        setTemplateCategories([]);
      } else {
        setTemplates(Array.isArray(response.data?.templates) ? response.data.templates : []);
        setTemplateCategories(Array.isArray(response.data?.categories) ? response.data.categories : []);
      }
    } else {
      setErro(response.error || 'Não foi possível carregar os modelos clínicos.');
    }

    setLoadingTemplates(false);
  }

  useEffect(() => {
    carregarTemplates();
  }, [user?.id]);

  useEffect(() => {
    async function carregarPerfil() {
      if (!user?.id) {
        setProfile(null);
        profileHydratedUserRef.current = null;
        lastSavedProfileSnapshotRef.current = null;
        return;
      }

      const response = await api.get('/profile');

      if (!response.success || !response.data) {
        return;
      }

      const nextProfile = response.data;
      const nextContextualTab = normalizeContextualTab(nextProfile.default_contextual_tab);
      setProfile(nextProfile);

      // Chegou pelo LINK em outro dispositivo, ou antes de ter conta: grava a
      // indicação na conta agora, para valer no checkout de qualquer navegador.
      // Write-once no servidor — se a conta já tem indicação, nada muda.
      //
      // Só código de link. O código DIGITADO no modal de planos trava no
      // checkout, não aqui: antes, quem digitava e recarregava a página ficava
      // travado sem ter assinado, e perdia a chance de corrigir um erro de
      // digitação. Quem chegou por link antes da origem existir não tem a
      // marcação, e a leitura cai no padrão "link" — continua reivindicado.
      const codigoDoNavegador = readAffiliateReferralCode();
      const veioDeLink = readAffiliateReferralSource() === 'link';

      if (codigoDoNavegador && veioDeLink && !nextProfile.referral && referralClaimTriedRef.current !== user.id) {
        referralClaimTriedRef.current = user.id;
        api.post('/affiliate/claim', { code: codigoDoNavegador, source: 'link' })
          .then((claim) => {
            if (claim?.success && claim.data?.referral) {
              setProfile((atual) => (atual ? { ...atual, referral: claim.data.referral } : atual));
            }
          })
          .catch(() => {});
      }
      lastSavedProfileSnapshotRef.current = {
        current_plan: nextProfile.current_plan || 'basic',
        last_template_used: nextProfile.last_template_used || null,
        default_contextual_tab: nextContextualTab,
      };

      if (profileHydratedUserRef.current === user.id) {
        return;
      }

      if (!templateSelecionado && nextProfile.last_template_used) {
        setTemplateSelecionado(nextProfile.last_template_used);
      }

      if (activeSidebarTab === 'guide' && nextContextualTab) {
        setActiveSidebarTab(nextContextualTab);
      }

      profileHydratedUserRef.current = user.id;
    }

    carregarPerfil();
  }, [user?.id, user?.user_metadata?.plan]);

  useEffect(() => {
    if (!user?.id || profileHydratedUserRef.current !== user.id) {
      return;
    }

    const nextSnapshot = {
      current_plan: profile?.current_plan || (user?.user_metadata?.plan === 'pro' ? 'pro' : 'basic'),
      last_template_used: templateSelecionado || null,
      default_contextual_tab: normalizeContextualTab(activeSidebarTab),
    };

    const lastSnapshot = lastSavedProfileSnapshotRef.current;

    if (
      lastSnapshot &&
      lastSnapshot.current_plan === nextSnapshot.current_plan &&
      lastSnapshot.last_template_used === nextSnapshot.last_template_used &&
      lastSnapshot.default_contextual_tab === nextSnapshot.default_contextual_tab
    ) {
      return;
    }

    const timeoutId = window.setTimeout(async () => {
      const response = await api.post('/profile', {
        last_template_used: nextSnapshot.last_template_used,
        default_contextual_tab: nextSnapshot.default_contextual_tab,
      });

      if (response.success && response.data) {
        setProfile(response.data);
        lastSavedProfileSnapshotRef.current = {
          current_plan: response.data.current_plan || nextSnapshot.current_plan,
          last_template_used: response.data.last_template_used || null,
          default_contextual_tab: normalizeContextualTab(response.data.default_contextual_tab),
        };
      }
    }, 400);

    return () => window.clearTimeout(timeoutId);
  }, [user?.id, user?.user_metadata?.plan, profile?.current_plan, templateSelecionado, activeSidebarTab]);

  useEffect(() => {
    if (!user?.id || !cookieConsent?.status) {
      return;
    }

    const syncKey = `${user.id}:${cookieConsent.status}:${cookieConsent.version}`;

    if (cookieConsentSyncedRef.current === syncKey) {
      return;
    }

    if (
      profile?.cookie_consent_status === cookieConsent.status &&
      profile?.cookie_consent_version === cookieConsent.version
    ) {
      cookieConsentSyncedRef.current = syncKey;
      return;
    }

    cookieConsentSyncedRef.current = syncKey;

    api.post('/profile', {
      cookie_consent_status: cookieConsent.status,
      cookie_consent_version: cookieConsent.version,
    }).then((response) => {
      if (response.success && response.data) {
        setProfile(response.data);
      }
    }).catch(() => null);
  }, [cookieConsent?.status, cookieConsent?.version, profile?.cookie_consent_status, profile?.cookie_consent_version, user?.id]);

  useEffect(() => {
    if (canTrackNonEssentialCookies(cookieConsent)) {
      initGoogleAnalytics();
      // Sitewide de propósito: a tag do Ads precisa estar presente já no clique
      // do anúncio para gravar o cookie que liga aquele clique à conversão que
      // só acontece depois, na confirmação do e-mail.
      initGoogleAdsTag();
    }
  }, [cookieConsent]);

  useEffect(() => {
    if (!canTrackNonEssentialCookies(cookieConsent)) {
      return;
    }

    trackGoogleAnalyticsPageView(`/${currentPage === 'home' ? '' : currentPage}`, currentPage);
  }, [currentPage, cookieConsent]);

  // Pixel do Meta: só na vitrine — visitante sem conta logada, na home ou nas
  // páginas legais (login, cadastro e planos abrem por cima da home). Com
  // sessão, ou no bulário/ferramentas/prescrições, o script é removido: ali
  // circula dado clínico e o conjunto de dados é de "Saúde e bem-estar".
  const metaPixelAllowed =
    canTrackNonEssentialCookies(cookieConsent) &&
    !loadingUser &&
    !user &&
    (Boolean(legalPage) || currentPage === 'home');

  useEffect(() => {
    if (!metaPixelAllowed) {
      disableMetaPixel();
      return;
    }

    if (enableMetaPixel()) {
      trackMetaPageView();
    }
  }, [metaPixelAllowed, currentPage, legalPage]);

  // Banner na tela para visitante sem sessão (a mesma população do Pixel):
  // conta 1 "mostrado" nesta carga de página, sem esperar a resposta. É anônimo
  // por construção (lib/consentStats.js), por isso não depende do aceite.
  useEffect(() => {
    if (cookieConsent || loadingUser || user) {
      return;
    }

    consentStatsCounter.shown(consentStatsContext);
  }, [consentStatsContext, cookieConsent, loadingUser, user]);

  useEffect(() => {
    if (
      !user?.id ||
      profileHydratedUserRef.current !== user.id ||
      !profile ||
      authMode === 'resetPassword'
    ) {
      return;
    }

    if (!accessState?.isTrialAccess || profile.welcome_onboarding_seen_at) {
      setWelcomeOnboardingOpen(false);
      return;
    }

    // Escolheu "Criar conta e garantir meu ano" (ou "Entrar") na tela da
    // oferta: quem abre o pagamento é o efeito do link direto, sem as
    // boas-vindas nem a tela da oferta de novo no meio.
    if (annualOffer.open && (annualDirectCheckoutOpenedRef.current || wantsAnnualDirectBuy())) {
      setWelcomeOnboardingOpen(false);
      setAnnualWelcomeOpen(false);
      return;
    }

    // Cadastro novo vindo do link da campanha: primeiro a tela da oferta. As
    // boas-vindas vêm depois, se a pessoa escolher testar antes.
    if (annualOffer.open && readCampaignSignupMarker() !== null) {
      setWelcomeOnboardingOpen(false);
      setAnnualWelcomeOpen(true);
      return;
    }

    setAnnualWelcomeOpen(false);
    setWelcomeOnboardingOpen(true);
  }, [accessState?.isTrialAccess, annualOffer.open, authMode, profile, user?.id]);

  useEffect(() => {
    async function carregarStatsAnamneses() {
      if (!user?.id) {
        setAnamneseStats(null);
        setLoadingAnamneseStats(false);
        return;
      }

      setLoadingAnamneseStats(true);
      const response = await api.get('/anamneses?view=stats');

      if (response.success && response.data && typeof response.data === 'object') {
        const nextStats = {
          total_anamneses: typeof response.data.total_anamneses === 'number' ? response.data.total_anamneses : 0,
          score_medio: isValidScoreValue(response.data.score_medio) ? response.data.score_medio : null,
          melhor_score: isValidScoreValue(response.data.melhor_score) ? response.data.melhor_score : null,
          ultimo_score: isValidScoreValue(response.data.ultimo_score) ? response.data.ultimo_score : null,
          score_anterior: isValidScoreValue(response.data.score_anterior) ? response.data.score_anterior : null,
        };

        setAnamneseStats(nextStats);
      } else {
        setAnamneseStats(null);
      }

      setLoadingAnamneseStats(false);
    }

    carregarStatsAnamneses();
  }, [user?.id, evolutionRefreshToken]);

  useEffect(() => {
    async function carregarAtividadeAnamneses() {
      if (!user?.id) {
        setAnamneseActivity([]);
        setLoadingAnamneseActivity(false);
        return;
      }

      setLoadingAnamneseActivity(true);
      const response = await api.get('/anamneses?view=activity');

      if (response.success && Array.isArray(response.data)) {
        setAnamneseActivity(
          response.data.filter((item) => typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item))
        );
      } else {
        setAnamneseActivity([]);
      }

      setLoadingAnamneseActivity(false);
    }

    carregarAtividadeAnamneses();
  }, [user?.id, evolutionRefreshToken]);

  useEffect(() => {
    async function carregarAnamnesesRecentes() {
      if (!user?.id) {
        setRecentAnamneses([]);
        setLoadingRecentAnamneses(false);
        return;
      }

      setLoadingRecentAnamneses(true);
      const response = await api.get('/anamneses');

      if (response.success && Array.isArray(response.data)) {
        const sanitized = response.data.filter((item) => (
          item &&
          typeof item.id === 'string' &&
          typeof item.template === 'string' &&
          typeof item.score === 'number' &&
          typeof item.created_at === 'string'
        ));

        setRecentAnamneses(sanitized);
      } else {
        setRecentAnamneses([]);
      }

      setLoadingRecentAnamneses(false);
    }

    carregarAnamnesesRecentes();
  }, [user?.id, evolutionRefreshToken]);

  useEffect(() => {
    if (user && authMode !== 'resetPassword') {
      setAuthPanelAberto(false);
      return;
    }

    if (authError || authFeedback) {
      setAuthPanelAberto(true);
    }
  }, [authError, authFeedback, authMode, user]);

  useEffect(() => {
    setCheckoutErrors({
      home: '',
      profile: '',
      prescriptionGuide: '',
      clinicalDrugs: '',
      referralLetter: '',
      templates: '',
    });
  }, [currentPage]);

  const handleTemplateChange = (e) => {
    const novoTemplate = e.target.value;
    setTemplateSelecionado(novoTemplate);
    setActiveSidebarTab('guide');
    setCurrentInsightsUnlocked(false);
    setReferralLetter('');
    setReferralError('');
    setReferralCopied(false);
  };

  const handleTextoChange = (nextText) => {
    setTexto(nextText);
    setLastTypedAt(Date.now());

    const mencoes = countDrugMentions(nextText);

    if (mencoes > drugMentionCountRef.current && user?.id) {
      trackEvent('interacao_arroba_usada', { template: templateSelecionado }, {
        eventKey: `interacao_arroba_usada:${user.id}`,
      });
    }

    drugMentionCountRef.current = mencoes;
    setReferralLetter('');
    setReferralError('');
    setReferralCopied(false);
  };

  const handleNavigate = (page, options = {}) => {
    setCurrentPage(page);
    setAuthPanelAberto(false);

    if (page === 'prescriptionGuide') {
      setPrescriptionGuideTarget(options.prescriptionTarget || null);
    }

    if (page === 'clinicalTools') {
      setClinicalToolTarget(options.clinicalToolSlug || '');
      setManeuverTarget(options.maneuverSlug || '');
      setExamTarget(options.examSlug || '');
    }

    setCheckoutErrors({
      home: '',
      profile: '',
      prescriptionGuide: '',
      clinicalDrugs: '',
      clinicalTools: '',
      referralLetter: '',
      templates: '',
      affiliate: '',
    });
  };

  const handleCookieConsentDecision = (status) => {
    const nextConsent = buildCookieConsent(status);
    saveCookieConsent(nextConsent);
    setCookieConsent(nextConsent);
    consentStatsCounter.decision(status);

    if (status === 'rejected') {
      trackingSessionIdRef.current = null;
      sessionStorage.removeItem(TRACKING_SESSION_ID_KEY);
      trackedEventsRef.current.clear();
    }
  };

  const handleUseTemplateFromLibrary = (templateId) => {
    setTemplateSelecionado(templateId);
    setCurrentPage('home');
    setActiveSidebarTab('guide');
    setReferralLetter('');
    setReferralError('');
    setReferralCopied(false);

    window.setTimeout(() => {
      textoInputRef.current?.focus();
    }, 0);
  };

  const hasOrganizedOnce = Boolean(organizeBaseline.resultado);
  const isResultadoDirty = hasOrganizedOnce
    && buildContentSignature(resultado) !== buildContentSignature(organizeBaseline.resultado);
  const isTextoDirty = hasOrganizedOnce
    && buildContentSignature(texto) !== buildContentSignature(organizeBaseline.texto);
  // Reorganizar a partir do resultado só faz sentido se ele ainda tem conteúdo:
  // se o médico apagou tudo, a fonte volta a ser o texto base.
  const canReorganizeFromResult = isResultadoDirty && Boolean(resultado.trim());

  // Reorganiza a partir do texto informado. O resultado anterior só é
  // substituído quando a chamada dá certo: falha de rede não pode apagar o que
  // o médico já editou em tela.
  const runOrganizar = async (sourceTexto, sourceKind) => {
    setErro('');
    setInsightError('');
    setLatestScoreComparison(null);
    setQualityScore(createEmptyQualityScore());
    setCurrentInsightsUnlocked(false);
    setReferralLetter('');
    setReferralError('');
    setReferralCopied(false);
    setLoading(true);

    try {
      const response = await api.post('/organizar', {
        template: templateSelecionado,
        texto: sourceTexto,
      });

      if (response.success) {
        const organizedResult = response.data.resultado || '';
        // Texto base em CAIXA ALTA faz o modelo devolver a saída em caixa alta.
        // No estilo "Aa" isso precisa voltar para caixa de sentença já aqui,
        // senão o editor mostra maiúsculas e só a cópia sairia normalizada.
        const nextResultado = outputCaseStyle === 'upper'
          ? organizedResult
          : toClinicalSentenceCase(organizedResult);

        organizacaoIdRef.current += 1;
        setResultado(nextResultado);
        // O baseline do texto base guarda o CAMPO como está agora, não a fonte
        // usada: reorganizar a partir do resultado não pode deixar o texto base
        // marcado como editado para sempre (abriria o modal em todo clique).
        setOrganizeBaseline({ texto, resultado: nextResultado });
        setLatestScoreComparison(response.data.comparison || null);
        setEvolutionRefreshToken((current) => current + 1);
        clearPendingOrganize();
        trackEvent('anamnese_gerada', {
          template: templateSelecionado,
          text_length: sourceTexto.trim().length,
          is_pro: isPro,
          source: sourceKind,
          model: response.data.model || null,
        });
      } else if (response.code === 'LOGIN_REQUIRED' && !user?.id) {
        // O servidor já exige conta, mesmo com a chave do site desligada.
        startOrganizeSignup();
      } else {
        setErro(response.error || 'Não foi possível estruturar a anamnese.');
      }
    } catch (err) {
      setErro(err.message || 'Ocorreu um erro ao estruturar a anamnese.');
    } finally {
      setLoading(false);
    }
  };

  const clearPendingOrganize = () => {
    try {
      window.localStorage.removeItem(PENDING_ORGANIZE_KEY);
    } catch {
      // Sem armazenamento: o aviso some só nesta visita.
    }

    setPendingOrganize(false);
  };

  // Organizar sem conta com a trava ligada: o texto já está no rascunho do
  // navegador; abre o cadastro e marca para avisar na volta.
  const startOrganizeSignup = () => {
    try {
      window.localStorage.setItem(PENDING_ORGANIZE_KEY, String(Date.now()));
    } catch {
      // Sem armazenamento, segue sem o aviso da volta.
    }

    setPendingOrganize(true);
    trackEvent('organizar_login_exigido', {
      template: templateSelecionado || null,
      text_length: texto.trim().length,
    });
    handleChangeAuthMode('signup');
    setAuthFeedback('Crie sua conta grátis para organizar. Seu texto fica salvo neste navegador.');
    setAuthPanelAberto(true);
  };

  const readPhoneSkipCount = (userId) => {
    try {
      return Number(window.localStorage.getItem(phonePromptSkipKey(userId))) || 0;
    } catch {
      return 0;
    }
  };

  const handleOrganizar = async () => {
    setErro('');

    if (!templateSelecionado) {
      setErro('Selecione um modelo clínico para continuar.');
      return;
    }

    if (!user?.id && organizeLoginRequired) {
      if (!texto.trim()) {
        setErro('Preencha a anamnese antes de continuar.');
        return;
      }

      startOrganizeSignup();
      return;
    }

    // Conta de antes do celular no cadastro: pede o número antes de organizar.
    if (shouldAskForPhone({ userId: user?.id, profile, suppressed: phonePromptSuppressed })) {
      setPhoneCaptureState({
        open: true,
        canSkip: canSkipPhonePrompt({ skipCount: readPhoneSkipCount(user.id), accessState }),
      });
      return;
    }

    await proceedOrganizar();
  };

  // Salva o celular pelo perfil (modal do organizar ou página de Perfil).
  const handleSavePhone = async (digits, whatsappOptIn, origin) => {
    const response = await api.post('/profile', { phone: digits, whatsapp_opt_in: Boolean(whatsappOptIn) });

    if (!response.success) {
      return { ok: false, error: response.error || 'Não foi possível salvar o celular agora.' };
    }

    if (response.data) {
      setProfile(response.data);
    }

    if (!response.data?.phone) {
      setPhonePromptSuppressed(true);
    }

    trackEvent('celular_completado', { origin, whatsapp_opt_in: Boolean(whatsappOptIn) });
    return { ok: true };
  };

  const handleSavePhoneAndOrganize = async (digits, whatsappOptIn) => {
    const result = await handleSavePhone(digits, whatsappOptIn, 'organizar');

    if (result.ok) {
      setPhoneCaptureState({ open: false, canSkip: true });
      await proceedOrganizar();
    }

    return result;
  };

  const handleSkipPhoneCapture = async () => {
    if (user?.id) {
      try {
        window.localStorage.setItem(phonePromptSkipKey(user.id), String(readPhoneSkipCount(user.id) + 1));
      } catch {
        // Sem armazenamento, o adiamento vale só nesta visita.
      }
    }

    trackEvent('celular_adiado', { origin: 'organizar' });
    setPhoneCaptureState({ open: false, canSkip: true });
    // Adiou: não pergunta de novo nesta visita.
    setPhonePromptSuppressed(true);
    await proceedOrganizar();
  };

  const proceedOrganizar = async () => {
    // Reorganizar partindo do resultado editado evita perder o que foi escrito
    // direto nele — antes o app reprocessava o texto base parado no tempo.
    if (canReorganizeFromResult) {
      if (isTextoDirty) {
        setOrganizeSourceConflict(true);
        return;
      }

      await runOrganizar(resultado, 'resultado_editado');
      return;
    }

    if (!texto.trim()) {
      setErro('Preencha a anamnese antes de continuar.');
      return;
    }

    await runOrganizar(texto, 'texto_base');
  };

  const handleResolveOrganizeSource = async (sourceKind) => {
    setOrganizeSourceConflict(false);

    const sourceTexto = sourceKind === 'resultado_editado' ? resultado : texto;

    if (!sourceTexto.trim()) {
      setErro('Preencha a anamnese antes de continuar.');
      return;
    }

    await runOrganizar(sourceTexto, sourceKind);
  };

  const handleLimpar = () => {
    setTemplateSelecionado('');
    setTexto('');
    organizacaoIdRef.current += 1;
    setResultado('');
    setOrganizeBaseline(createOrganizeBaseline());
    setOrganizeSourceConflict(false);
    setLatestScoreComparison(null);
    setQualityScore(createEmptyQualityScore());
    setErro('');
    setInsightError('');
    setReferralSpecialty('');
    setReferralReason('');
    setReferralLetter('');
    setReferralError('');
    setLoadingReferralLetter(false);
    setReferralCopied(false);
    setActiveSidebarTab('guide');
    setCurrentInsightsUnlocked(false);
    clearAnamnesisDraft();
    trackedEventsRef.current.clear();
  };

  const handleInsertSnippet = (snippetBody) => {
    const body = String(snippetBody || '').trim();

    if (!body) {
      return;
    }

    // Anexa ao fim do texto atual; o usuário ajusta só o que estiver diferente.
    setTexto((current) => (current.trim() ? `${current.replace(/\s+$/, '')}\n\n${body}` : body));
    trackEvent('frase_pronta_usada', { origin: currentPage });
    window.setTimeout(() => {
      textoInputRef.current?.focus();
    }, 60);
  };

  const handleMelhorarAnamnese = async () => {
    if (!texto.trim() || loadingInsights || improveActionLockRef.current) {
      return;
    }

    improveActionLockRef.current = true;

    try {
      if (!qualityScore.criticalInsight && !qualityScore.justification) {
        await handleGerarInsights();

        window.setTimeout(() => {
          insightsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 50);
        return;
      }

      textoInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => {
        textoInputRef.current?.focus();
        textoInputRef.current?.select?.();
      }, 120);
    } finally {
      window.setTimeout(() => {
        improveActionLockRef.current = false;
      }, 500);
    }
  };

  const handleCopiar = async () => {
    if (!resultado) return;

    const textToCopy = displayedResultado || resultado;

    try {
      await copyTextToClipboard(textToCopy);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      setErro('Não foi possível copiar o resultado agora.');
    }
  };

  const handleGenerateLetter = async ({ letterType, fields, modelId }) => {
    const sourceText = texto.trim();
    const structuredText = (displayedResultado || resultado || '').trim();

    if (!user?.id) {
      setAuthPanelAberto(true);
      setAuthMode('login');
      setAuthError('');
      return;
    }

    if (!accessState?.hasActiveProAccess) {
      handleUpgradeInsights('referralLetter');
      return;
    }

    if (!sourceText) {
      setReferralError('Preencha a anamnese antes de gerar o documento.');
      return;
    }

    setReferralError('');
    setReferralCopied(false);
    setLoadingReferralLetter(true);

    try {
      const response = await api.post('/letters', {
        letterType,
        fields,
        modelId,
        texto: sourceText,
        structuredText,
      });

      if (response.success) {
        setReferralLetter(response.data?.letter || '');
        if (response.data?.profile) {
          setProfile(response.data.profile);
        }
        trackEvent('carta_gerada', {
          letter_type: letterType,
          used_custom_model: Boolean(modelId),
          has_structured_result: Boolean(structuredText),
          text_length: sourceText.length,
          is_pro: isPro,
        });
        return;
      }

      if (response.data?.profile) {
        setProfile(response.data.profile);
      }
      setReferralError(response.error || 'Não foi possível gerar o documento agora.');
    } catch (err) {
      setReferralError(err.message || 'Não foi possível gerar o documento agora.');
    } finally {
      setLoadingReferralLetter(false);
    }
  };

  const handleCopyReferralLetter = async (textToCopy) => {
    const finalText = typeof textToCopy === 'string' && textToCopy ? textToCopy : referralLetter;

    if (!finalText) {
      return;
    }

    try {
      await copyTextToClipboard(finalText);
      setReferralCopied(true);
      setTimeout(() => setReferralCopied(false), 2000);
      trackEvent('carta_copiada', {
        text_length: referralLetter.length,
        is_pro: isPro,
      });
    } catch {
      setReferralError('Não foi possível copiar o documento agora.');
    }
  };

  const handleGerarInsights = async (organizedText = resultado) => {
    const targetResultado = typeof organizedText === 'string' ? organizedText : resultado;

    if (!targetResultado.trim() || !templateSelecionado) {
      setInsightError('Gere a anamnese estruturada antes de pedir a análise.');
      return { success: false, status: 400 };
    }

    setInsightError('');
    setLoadingInsights(true);
    trackEvent('cta_avaliacao_click', {
      template: templateSelecionado,
      text_length: targetResultado.trim().length,
      score: qualityScore.score,
      is_pro: isPro,
    });

    try {
      const response = await api.post('/insights', {
        texto: targetResultado,
        templateId: templateSelecionado,
        originalText: texto,
      });

      if (response.success) {
        const normalizedQualityScore = normalizeQualityScorePayload(response.data);
        setQualityScore(normalizedQualityScore);
        setLatestScoreComparison(response.data?.comparison || null);
        setEvolutionRefreshToken((current) => current + 1);
        setCurrentInsightsUnlocked(true);
        if (response.data?.profile) {
          setProfile(response.data.profile);
        }
        trackEvent('insight_gerado', {
          template: templateSelecionado,
          text_length: targetResultado.trim().length,
          score: normalizedQualityScore.score,
          is_pro: isPro,
        });
        return { success: true, status: response.status };
      } else {
        if (response.data?.profile) {
          setProfile(response.data.profile);
        }
        setQualityScore(createEmptyQualityScore());
        setCurrentInsightsUnlocked(false);
        setInsightError(getFriendlyInsightsError(response));
        return { success: false, status: response.status, response };
      }
    } catch (_err) {
      setCurrentInsightsUnlocked(false);
      setInsightError('A análise não ficou disponível agora. Seu resultado estruturado continua pronto para uso.');
      return { success: false, status: 0 };
    } finally {
      setLoadingInsights(false);
    }
  };

  const startCheckoutFlow = async (origin = 'home', planKey = DEFAULT_PLAN_KEY) => {
    if (!user?.id || !user?.email) {
      setAuthPanelAberto(true);
      setAuthMode('login');
      setAuthError('');
      setCheckoutErrors((current) => ({
        ...current,
        [origin]: '',
      }));
      return;
    }

    setErro('');
    setCheckoutErrors((current) => ({
      ...current,
      [origin]: '',
    }));
    setCheckoutLoadingOrigin(origin);
    setCheckoutLoadingPlanKey(planKey);

    trackEvent('upgrade_click', {
      template: templateSelecionado || null,
      text_length: resultado.trim().length || texto.trim().length,
      score: qualityScore.score,
      is_pro: isPro,
      plan_key: planKey,
    });
    saveCheckoutReturnState({
      page: origin === 'profile' ? 'profile' : currentPage,
      templateSelecionado,
      texto,
      resultado,
      qualityScore,
      planKey,
    });

    // Espera até o link do Mercado Pago chegar. Com o servidor hibernando passa
    // de 30 s, e é o que faz a pessoa clicar de novo ou desistir.
    const inicioDoCheckout = performance.now();

    api
      .post('/create-checkout', {
        planKey,
        affiliateCode: readAffiliateReferralCode() || null,
        affiliateCodeSource: readAffiliateReferralSource(),
        sourceUrl: window.location.href,
        // Oferta do anual: por onde a pessoa chegou (lista fechada), só medição.
        origem: planKey === 'annual' ? annualOfferOriginRef.current : null,
      })
      .then(async (response) => {
        const esperaMs = Math.round(performance.now() - inicioDoCheckout);

        if (!response.success || !response.data?.init_point) {
          trackEvent('checkout_erro', {
            plan_key: planKey,
            origin,
            erro_tipo: classifyCheckoutFailure(response),
            espera_ms: esperaMs,
          });
          throw new Error(response.error || 'Não foi possível iniciar o pagamento');
        }

        // A troca de página cancelaria o registro no meio: espera ele sair, no
        // máximo 800 ms, antes de ir para o Mercado Pago.
        await waitAtMost(trackEvent('checkout_redirecionado', {
          plan_key: planKey,
          origin,
          espera_ms: esperaMs,
        }, { keepalive: true }));

        window.location.href = response.data.init_point;
      })
      .catch((error) => {
        setCheckoutErrors((current) => ({
          ...current,
          [origin]: error.message || 'Não foi possível iniciar o pagamento',
        }));
        setCheckoutLoadingOrigin(null);
        setCheckoutLoadingPlanKey(null);
      });
  };

  // Código de indicação digitado no modal de planos. Só valida e guarda no
  // navegador: a gravação na conta acontece no checkout (write-once), então
  // até lá dá para trocar.
  const handleApplyReferralCode = async (rawCode) => {
    const response = await api
      .get(`/affiliate/lookup?code=${encodeURIComponent(rawCode)}`)
      .catch(() => null);

    if (!response?.success) {
      return { ok: false, error: 'Não foi possível validar o código agora. Tente de novo.' };
    }

    if (!response.data?.valid) {
      return { ok: false, error: 'Código não encontrado. Confira a grafia com quem indicou.' };
    }

    saveAffiliateReferralCode(response.data.code);
    saveAffiliateReferralSource('codigo');
    setReferralDiscount({
      rate: Number(response.data.discountRate) || 0,
      label: response.data.discountLabel || null,
      code: response.data.code,
    });

    return { ok: true };
  };

  const handleUpgradeInsights = (origin = 'home') => {
    if (!user?.id || !user?.email) {
      setAuthPanelAberto(true);
      setAuthMode('login');
      setAuthError('');
      setCheckoutErrors((current) => ({
        ...current,
        [origin]: '',
      }));
      return;
    }

    const usoNoTeste = summarizeTrialUsage(profile?.trial_usage?.used)
      .reduce((total, item) => total + item.count, 0);
    trackEvent('planos_abertos', {
      origin,
      is_trial: Boolean(accessState?.isTrialAccess),
      teste_encerrado: Boolean(accessState?.isTrialExpired),
      uso_teste: usoNoTeste,
    });
    setPlanComparisonState({ open: true, origin });
  };

  // Oferta do anual: dentro do prazo e só para conta logada sem plano pago
  // vigente. Espera o perfil: sem ele não dá para saber se há plano pago.
  const showAnnualOffer = annualOffer.open
    && Boolean(user?.id)
    && Boolean(profile)
    && !accessState?.isPaidProAccess;

  // Abre o pagamento do anual direto. `local` é onde a pessoa clicou (barra,
  // cartao, bloqueio); a origem do link (email, whatsapp, post) vale mais.
  const openAnnualCheckout = (local = null) => {
    annualOfferOriginRef.current = annualLinkOriginRef.current || normalizeOfferOrigin(local);
    handleConfirmPlanComparison('annual');
  };

  const handleAnnualCountdownClick = (local) => {
    trackEvent('cronometro_click', { plan_key: 'annual', local });
    openAnnualCheckout(local);
  };

  // A barra apareceu: uma vez por acesso.
  useEffect(() => {
    if (!showAnnualOffer) {
      return;
    }

    trackEvent(
      'oferta_anual_exibida',
      { plan_key: 'annual', local: 'barra', origem: annualLinkOriginRef.current },
      { eventKey: 'oferta_anual_exibida:barra' },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAnnualOffer]);

  // Links /assinar/anual e /planos.
  // - Sem sessão: pede o login; este efeito roda de novo quando a conta entrar.
  //   No link direto fica a marca de campanha, para o caso de ser cadastro novo.
  // - Com sessão: /assinar/anual abre o pagamento, sem tela no meio. Depois do
  //   prazo (ou com plano pago), os dois levam à tela de planos normal.
  useEffect(() => {
    if (loadingUser || (!pendingAnnualDirectRef.current && !pendingPlansLinkRef.current)) {
      return;
    }

    if (!user?.id) {
      // Só a intenção guardada (fora do link): espera a sessão, sem abrir
      // formulário nenhum por cima da página.
      if (!isAnnualDirectLink() && !isPlansLink()) {
        return;
      }

      // Visita sem sessão ao link: medida sempre, com ou sem oferta no ar.
      if (isAnnualDirectLink() && !annualLandingVisitTrackedRef.current) {
        annualLandingVisitTrackedRef.current = true;
        trackOfferLandingEvent('oferta_landing_visita');
      }

      if (pendingAnnualDirectRef.current && annualOffer.open) {
        saveCampaignSignupMarker(annualLinkOriginRef.current);

        // Primeiro a oferta, antes de qualquer formulário. Depois que a pessoa
        // escolhe, quem abre o cadastro ou o login é o botão.
        if (!annualLandingChoiceRef.current) {
          setAuthPanelAberto(false);
          setAnnualLandingOpen(true);
        }

        return;
      }

      setAnnualLandingOpen(false);
      setAuthPanelAberto(true);
      setAuthMode('login');
      return;
    }

    setAnnualLandingOpen(false);

    if (!profile) {
      return;
    }

    const direto = pendingAnnualDirectRef.current;
    pendingAnnualDirectRef.current = false;
    pendingPlansLinkRef.current = false;

    if (direto && showAnnualOffer) {
      // Escolheu "Criar conta e garantir meu ano" ou "Entrar" na tela da
      // oferta: pagamento direto, mesmo com a conta recém-criada.
      if (wantsAnnualDirectBuy()) {
        annualDirectCheckoutOpenedRef.current = true;
        clearAnnualLandingIntent();
        clearCampaignSignupMarker();
        trackEvent('oferta_checkout_direto_aberto', {
          plan_key: 'annual',
          origem: annualLinkOriginRef.current,
        });
        openAnnualCheckout(null);
        return;
      }

      // Conta recém-criada pelo link: quem cuida é a tela da oferta, antes das
      // boas-vindas (efeito do onboarding).
      if (accessState?.isTrialAccess && !profile.welcome_onboarding_seen_at) {
        saveCampaignSignupMarker(annualLinkOriginRef.current);
        return;
      }

      clearCampaignSignupMarker();
      trackEvent('oferta_checkout_direto_aberto', {
        plan_key: 'annual',
        origem: annualLinkOriginRef.current,
      });
      openAnnualCheckout(null);
      return;
    }

    clearAnnualLandingIntent();
    handleUpgradeInsights('home');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingUser, user?.id, profile, annualOffer.open]);

  // Tela da oferta (sem sessão): cada botão guarda a intenção e abre o
  // formulário certo. O destino e as utm seguem no link de confirmação.
  const openAuthFromLanding = (intencao, mode) => {
    annualLandingChoiceRef.current = true;
    saveAnnualLandingIntent(intencao, readUtmParams());
    setAnnualLandingOpen(false);
    setAuthError('');
    setAuthFeedback('');
    setAuthMode(mode);
    setAuthPanelAberto(true);
  };

  const handleLandingCreateAccount = () => {
    trackOfferLandingEvent('oferta_landing_criar_conta_click');
    openAuthFromLanding('comprar', 'signup');
  };

  const handleLandingLogin = () => {
    trackOfferLandingEvent('oferta_landing_entrar_click');
    openAuthFromLanding('comprar', 'login');
  };

  // "Quero testar antes": cadastro normal, com as boas-vindas do teste.
  const handleLandingTryFirst = () => {
    pendingAnnualDirectRef.current = false;
    clearCampaignSignupMarker();
    openAuthFromLanding('testar', 'signup');
  };

  // Cadastro novo vindo do link: escolheu pagar agora.
  const handleAnnualWelcomeBuy = () => {
    trackEvent('cadastro_campanha_pagou_direto', { plan_key: 'annual', origem: annualLinkOriginRef.current });
    clearCampaignSignupMarker();
    setAnnualWelcomeOpen(false);
    openAnnualCheckout(null);
  };

  // Cadastro novo vindo do link: preferiu o teste normal de 7 dias. O prazo da
  // oferta não muda por isso.
  const handleAnnualWelcomeTryFirst = () => {
    trackEvent('cadastro_campanha_testar_antes', { plan_key: 'annual', origem: annualLinkOriginRef.current });
    clearCampaignSignupMarker();
    setAnnualWelcomeOpen(false);
    setWelcomeOnboardingOpen(true);
  };

  const handleUpgradeTemplates = () => {
    handleUpgradeInsights('templates');
  };

  const handleUpgradePrescriptionGuide = () => {
    handleUpgradeInsights('prescriptionGuide');
  };

  const handleUpgradeClinicalDrugs = () => {
    handleUpgradeInsights('clinicalDrugs');
  };

  const handleUpgradeClinicalTools = () => {
    handleUpgradeInsights('clinicalTools');
  };

  const handleAnalysisAccessAction = async (origin = 'home') => {
    if (
      accessState?.hasActiveProAccess &&
      resultado &&
      templateSelecionado
    ) {
      await handleGerarInsights();
      return;
    }

    handleUpgradeInsights(origin);
  };

  const handleConfirmPlanComparison = async (planKey = DEFAULT_PLAN_KEY) => {
    const origin = planComparisonState.origin || 'home';
    setPlanComparisonState((current) => ({
      ...current,
      open: false,
    }));

    // O mensal (recorrente) é o que travava na página do Mercado Pago, que
    // exige conta MP.
    if (planKey === 'monthly' && checkoutNaPagina.mensal && user?.id && user?.email) {
      trackEvent('upgrade_click', {
        template: templateSelecionado || null,
        text_length: resultado.trim().length || texto.trim().length,
        score: qualityScore.score,
        is_pro: isPro,
        plan_key: planKey,
        via: 'cartao',
      });
      setCardCheckoutState({ open: true, origin, stage: 'formulario', message: '' });
      return;
    }

    // Semestral e anual aqui mesmo (cartão à vista ou Pix), sem ir ao Mercado Pago.
    if (planKey === 'annual') {
      // Fora do prazo (ou já com plano pago) o anual não existe: mostra os planos.
      if (!showAnnualOffer) {
        handleUpgradeInsights(origin);
        return;
      }

      // Clique vindo do cartão do quadro de planos, se nenhum outro lugar marcou.
      if (!annualOfferOriginRef.current) {
        annualOfferOriginRef.current = 'cartao';
      }

      trackEvent('oferta_anual_click', {
        origin,
        plan_key: planKey,
        origem: annualOfferOriginRef.current,
      });
    }

    if (ONE_TIME_PLAN_KEYS.includes(planKey) && checkoutNaPagina.semestral && user?.id && user?.email) {
      trackEvent('upgrade_click', {
        template: templateSelecionado || null,
        text_length: resultado.trim().length || texto.trim().length,
        score: qualityScore.score,
        is_pro: isPro,
        plan_key: planKey,
        via: 'pagina',
      });
      semiannualPlanRef.current = planKey;
      semiannualRoundRef.current += 1;
      setSemiannualState({ open: true, planKey, origin, stage: 'formulario', message: '', pix: null, metodo: null });
      return;
    }

    await startCheckoutFlow(origin, planKey);
  };

  // Pergunta ao servidor pelo pedido do semestral até ele ser pago, encerrar
  // ou o prazo acabar. Para sozinho se o modal fechar ou abrir de novo.
  // Subscribe do Pixel do Meta: só quando a aprovação é confirmada aqui na
  // página. O valor é o que o servidor disse que cobrou; a estimativa local
  // (mesmo arredondamento) cobre a resposta que não o traz.
  const guardarValorCobrado = (planKey, response) => {
    metaChargedAmountRef.current[planKey] =
      Number(response?.data?.charged_amount) ||
      estimateMonthlyCharge(BILLING_PLANS[planKey].price, referralDiscount?.rate);
  };

  const reportarAssinaturaAoMeta = (planKey, reference) => {
    // A oferta do anual não vai ao Pixel: a compra acontece na área logada.
    if (planKey === 'annual') {
      return;
    }

    trackMetaSubscribe({
      value: metaChargedAmountRef.current[planKey],
      reference: `${planKey}:${reference || ''}`,
      consent: canTrackNonEssentialCookies(readCookieConsent()),
    });
  };

  const acompanharPedidoSemestral = async (orderId, { intervaloMs, ateMs }) => {
    const rodada = semiannualRoundRef.current;

    while (Date.now() < ateMs && semiannualRoundRef.current === rodada) {
      await new Promise((resolve) => setTimeout(resolve, intervaloMs));

      if (semiannualRoundRef.current !== rodada) {
        return;
      }

      const resposta = await api.post('/payment-status', { orderId }).catch(() => null);
      const situacao = describeOrderStatus(resposta);

      if (situacao === 'pago') {
        const profileResponse = await api.get('/profile').catch(() => null);

        if (profileResponse?.success && profileResponse.data) {
          setProfile(profileResponse.data);
        }

        setSemiannualState((current) => ({ ...current, stage: 'confirmado' }));
        trackEvent('checkout_cartao_confirmado', { plan_key: semiannualPlanRef.current });
        reportarAssinaturaAoMeta(semiannualPlanRef.current, orderId);
        return;
      }

      if (situacao === 'encerrado') {
        setSemiannualState((current) => ({ ...current, stage: 'encerrado' }));
        return;
      }
    }
  };

  const handleSubmitSemiannual = async (dados) => {
    const origin = semiannualState.origin || 'home';
    setSemiannualState((current) => ({ ...current, stage: 'enviando', message: '', offerHostedCheckout: false }));
    const inicio = performance.now();

    const response = await api.post('/create-checkout', {
      planKey: semiannualPlanRef.current,
      // Oferta do anual: por onde a pessoa chegou (lista fechada), só medição.
      origem: semiannualPlanRef.current === 'annual' ? annualOfferOriginRef.current : null,
      payment: toOrderPaymentInput(dados),
      deviceId: readMercadoPagoDeviceId(),
      affiliateCode: readAffiliateReferralCode() || null,
      affiliateCodeSource: readAffiliateReferralSource(),
      sourceUrl: window.location.href,
    });
    const desfecho = describeSemiannualResult(response);
    guardarValorCobrado(semiannualPlanRef.current, response);

    // Só o tipo do resultado e o código do motivo: nada do cartão.
    trackEvent('checkout_cartao_resultado', {
      plan_key: semiannualPlanRef.current,
      origin,
      resultado: desfecho.kind,
      motivo: desfecho.code || null,
      detalhe: desfecho.detail || null,
      espera_ms: Math.round(performance.now() - inicio),
    });

    if (desfecho.kind === 'aprovado' && desfecho.confirmado) {
      const profileResponse = await api.get('/profile').catch(() => null);

      if (profileResponse?.success && profileResponse.data) {
        setProfile(profileResponse.data);
      }

      setSemiannualState((current) => ({ ...current, stage: 'confirmado', metodo: 'cartao' }));
      trackEvent('checkout_cartao_confirmado', { plan_key: semiannualPlanRef.current });
      reportarAssinaturaAoMeta(semiannualPlanRef.current, desfecho.orderId);
      return desfecho;
    }

    // Aprovado mas ainda não confirmado aqui, ou cartão em análise do banco:
    // confirma nos próximos minutos; o webhook e o e-mail cobrem o resto.
    if (desfecho.kind === 'aprovado' || desfecho.kind === 'em_analise') {
      setSemiannualState((current) => ({ ...current, stage: 'em_analise', metodo: 'cartao' }));
      acompanharPedidoSemestral(desfecho.orderId, { intervaloMs: 5000, ateMs: Date.now() + 3 * 60 * 1000 });
      return desfecho;
    }

    if (desfecho.kind === 'pix') {
      setSemiannualState((current) => ({ ...current, stage: 'pix', pix: desfecho.pix, metodo: 'pix' }));
      const vence = Date.parse(desfecho.pix.expires_at || '');
      acompanharPedidoSemestral(desfecho.orderId, {
        intervaloMs: PIX_POLL_INTERVAL_MS,
        ateMs: Number.isFinite(vence) ? vence + 60 * 1000 : Date.now() + 31 * 60 * 1000,
      });
      return desfecho;
    }

    // Servidor com o caminho novo desligado: segue pelo Mercado Pago como antes.
    if (desfecho.kind === 'checkout_antigo') {
      setSemiannualState((current) => ({ ...current, open: false }));
      startCheckoutFlow(origin, semiannualPlanRef.current);
      return desfecho;
    }

    setSemiannualState((current) => ({
      ...current,
      stage: 'formulario',
      message: desfecho.message,
      offerHostedCheckout: Boolean(desfecho.offerHostedCheckout),
    }));
    return desfecho;
  };

  const handleCloseSemiannual = () => {
    if (semiannualState.stage === 'enviando') {
      return;
    }

    semiannualRoundRef.current += 1;

    if (semiannualState.stage === 'confirmado') {
      setCheckoutSuccessBannerVisible(true);
    }

    setSemiannualState((current) => ({ ...current, open: false }));
  };

  // Formulário que não carregou, ou cartão recusado aqui: segue pela página do
  // Mercado Pago.
  const handleSemiannualFallback = (resultado = 'formulario_nao_carregou') => {
    const origin = semiannualState.origin || 'home';
    semiannualRoundRef.current += 1;
    setSemiannualState((current) => ({ ...current, open: false, offerHostedCheckout: false }));
    trackEvent('checkout_cartao_resultado', { plan_key: semiannualPlanRef.current, origin, resultado });
    startCheckoutFlow(origin, semiannualPlanRef.current);
  };

  const handleRestartSemiannual = () => {
    semiannualRoundRef.current += 1;
    setSemiannualState((current) => ({ ...current, stage: 'formulario', message: '', pix: null, offerHostedCheckout: false }));
  };

  // A primeira mensalidade sai pouco depois de a assinatura nascer autorizada.
  // Consulta algumas vezes para liberar o Pro sem recarregar a página; se não
  // sair nesse tempo, o webhook libera e o e-mail de boas-vindas avisa.
  const confirmCardSubscription = async (preapprovalId) => {
    for (const espera of CARD_CONFIRMATION_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, espera));
      await api.post('/reconcile-subscription', { preapprovalId }).catch(() => null);
      const profileResponse = await api.get('/profile').catch(() => null);

      if (profileResponse?.success && profileResponse.data) {
        setProfile(profileResponse.data);

        if (isPaidAccessConfirmed(profileResponse.data)) {
          setCardCheckoutState((current) => ({ ...current, stage: 'confirmado' }));
          trackEvent('checkout_cartao_confirmado', { plan_key: 'monthly' });
          reportarAssinaturaAoMeta('monthly', preapprovalId);
          return;
        }
      }
    }
  };

  const handleSubmitCard = async (cardFormData) => {
    const origin = cardCheckoutState.origin || 'home';
    setCardCheckoutState((current) => ({ ...current, stage: 'enviando', message: '', offerHostedCheckout: false }));
    const inicio = performance.now();

    const response = await api.post('/create-checkout', {
      planKey: 'monthly',
      cardToken: cardFormData?.token || '',
      deviceId: readMercadoPagoDeviceId(),
      affiliateCode: readAffiliateReferralCode() || null,
      affiliateCodeSource: readAffiliateReferralSource(),
      sourceUrl: window.location.href,
    });
    const desfecho = describeCardCheckoutResult(response);
    guardarValorCobrado('monthly', response);

    // Só o tipo do resultado e o código do motivo: nada do cartão.
    trackEvent('checkout_cartao_resultado', {
      plan_key: 'monthly',
      origin,
      resultado: desfecho.kind,
      motivo: desfecho.code || null,
      detalhe: desfecho.detail || null,
      espera_ms: Math.round(performance.now() - inicio),
    });

    if (desfecho.kind === 'autorizada') {
      setCardCheckoutState((current) => ({ ...current, stage: 'aguardando_cobranca', message: '' }));
      confirmCardSubscription(desfecho.preapprovalId);
      return desfecho;
    }

    // Servidor com o caminho novo desligado: segue pelo Mercado Pago como antes.
    if (desfecho.kind === 'checkout_antigo') {
      setCardCheckoutState((current) => ({ ...current, open: false }));
      startCheckoutFlow(origin, 'monthly');
      return desfecho;
    }

    if (desfecho.kind === 'ja_assina') {
      api.get('/profile').then((profileResponse) => {
        if (profileResponse?.success && profileResponse.data) {
          setProfile(profileResponse.data);
        }
      }).catch(() => null);
    }

    setCardCheckoutState((current) => ({
      ...current,
      stage: 'formulario',
      message: desfecho.message,
      offerHostedCheckout: Boolean(desfecho.offerHostedCheckout),
    }));
    return desfecho;
  };

  const handleCloseCardCheckout = () => {
    if (cardCheckoutState.stage === 'enviando') {
      return;
    }

    if (cardCheckoutState.stage === 'confirmado') {
      setCheckoutSuccessBannerVisible(true);
    }

    setCardCheckoutState((current) => ({ ...current, open: false }));
  };

  // O formulário do Mercado Pago não carregou (bloqueador, rede): oferece o
  // caminho antigo em vez de deixar a pessoa sem ter como pagar.
  const handleCardCheckoutFallback = (resultado = 'formulario_nao_carregou') => {
    const origin = cardCheckoutState.origin || 'home';
    setCardCheckoutState((current) => ({ ...current, open: false, offerHostedCheckout: false }));
    trackEvent('checkout_cartao_resultado', { plan_key: 'monthly', origin, resultado });
    startCheckoutFlow(origin, 'monthly');
  };

  const handleCancelSubscription = async () => {
    setCancelSubscriptionError('');
    setLoadingCancelSubscription(true);

    try {
      const response = await api.post('/cancel-subscription', {});

      if (!response.success) {
        setCancelSubscriptionError(response.error || 'Não foi possível cancelar a assinatura agora.');
        return;
      }

      setCancelSubscriptionAccessUntil(response.data?.accessUntil || null);
      setCancelSubscriptionRefund(
        response.data?.refunded
          ? {
              amount: response.data?.refundAmount ?? null,
              currencyId: response.data?.currencyId || 'BRL',
            }
          : null,
      );
      setCancelSubscriptionModalOpen(false);

      const profileResponse = await api.get('/profile');
      if (profileResponse.success && profileResponse.data) {
        setProfile(profileResponse.data);
      }
    } catch (err) {
      setCancelSubscriptionError(err.message || 'Não foi possível cancelar a assinatura agora.');
    } finally {
      setLoadingCancelSubscription(false);
    }
  };

  useEffect(() => {
    if (profile?.output_case_style === 'upper' || profile?.output_case_style === 'mixed') {
      setOutputCaseStyle(profile.output_case_style);
    }
  }, [profile?.output_case_style]);

  // Fora da biblioteca, a aba inicial volta a "Templates"; o link "Gerenciar
  // modelos" da carta é quem seta 'letters' antes de navegar (sem ser resetado,
  // pois o efeito só dispara quando saímos da página).
  useEffect(() => {
    if (currentPage !== 'templates') {
      setTemplatesInitialTab('templates');
    }
  }, [currentPage]);

  const handleChangeOutputCaseStyle = async (nextStyle) => {
    const normalized = nextStyle === 'upper' ? 'upper' : 'mixed';

    if (normalized === outputCaseStyle) {
      return;
    }

    setOutputCaseStyle(normalized);

    // "AA" é só apresentação (CSS), então o valor guardado continua reversível.
    // "Aa" precisa desfazer a caixa alta de verdade: quando o texto já veio todo
    // em maiúsculas, tirar o uppercase de exibição não mudaria nada em tela.
    if (normalized === 'mixed') {
      setResultado((current) => toClinicalSentenceCase(current));
      // O baseline recebe a mesma transformação: trocar o estilo de caixa não é
      // edição manual e não pode marcar o resultado como editado.
      setOrganizeBaseline((baseline) => (
        baseline.resultado
          ? { ...baseline, resultado: toClinicalSentenceCase(baseline.resultado) }
          : baseline
      ));
    }

    if (!user?.id) {
      return;
    }

    try {
      const response = await api.post('/profile', { output_case_style: normalized });

      if (response.success && response.data) {
        setProfile(response.data);
      }
    } catch (_err) {
      // Preferência é best-effort: mantém a mudança local mesmo se a persistência falhar.
    }
  };

  const handleSaveDisplayName = async (nextName) => {
    const response = await api.post('/profile', { display_name: nextName });

    if (response.success && response.data) {
      setProfile(response.data);
    }

    return response;
  };

  const handleUpdateContextualTab = async (nextTab) => {
    if (!nextTab || nextTab === (profile?.default_contextual_tab || activeSidebarTab)) {
      return;
    }

    setSavingPreference(true);
    setActiveSidebarTab(nextTab);

    try {
      const response = await api.post('/profile', { default_contextual_tab: nextTab });

      if (response.success && response.data) {
        setProfile(response.data);
      }
    } catch (_err) {
      // Preferência é best-effort: mantém a mudança local mesmo se a persistência falhar.
    } finally {
      setSavingPreference(false);
    }
  };

  const handleExportData = async () => {
    setExportError('');
    setExportingData(true);

    try {
      const response = await api.get('/account/export');

      if (!response.success || !response.data) {
        throw new Error(response.error || 'Não foi possível exportar seus dados agora.');
      }

      const blob = new Blob([JSON.stringify(response.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `minha-anamnese-dados-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err.message || 'Não foi possível exportar seus dados agora.');
    } finally {
      setExportingData(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleteAccountError('');
    setDeletingAccount(true);

    try {
      const response = await api.post('/account/delete', {
        confirmEmail: user?.email || '',
      });

      if (!response.success) {
        throw new Error(response.error || 'Não foi possível excluir sua conta agora.');
      }

      setDeleteAccountModalOpen(false);
      await supabase.auth.signOut();
      window.location.href = '/';
    } catch (err) {
      setDeleteAccountError(err.message || 'Não foi possível excluir sua conta agora.');
    } finally {
      setDeletingAccount(false);
    }
  };

  const resetAuthFormState = () => {
    setEmail('');
    setPassword('');
    setConfirmPassword('');
    setSignupPhone('');
    setSignupWhatsappOptIn(false);
    setTermsAccepted(false);
    setSignupLegalConsent(null);
    setLegalConsentModalOpen(false);
    setAuthError('');
    setAuthFeedback('');
    setSignupConfirmationPending(false);
    setLoadingAuth(false);
  };

  const handleChangeAuthMode = (nextMode) => {
    if (nextMode !== 'resetPassword') {
      clearPasswordRecoveryIntent();
      clearRecoveryRoute();
    }

    setAuthMode(nextMode);
    if (nextMode !== 'forgotPassword') {
      setPassword('');
      setConfirmPassword('');
    }
    if (nextMode !== 'signup') {
      setTermsAccepted(false);
      setSignupLegalConsent(null);
      setLegalConsentModalOpen(false);
    }
    setAuthError('');
    setAuthFeedback('');
    setSignupConfirmationPending(false);
  };

  const handleLogin = async () => {
    const normalizedEmail = email.trim().toLowerCase();

    if (!isValidEmail(normalizedEmail)) {
      setAuthError('Informe um e-mail válido.');
      return;
    }

    if (!password.trim()) {
      setAuthError('Informe sua senha.');
      return;
    }

    if (loadingAuth) {
      return;
    }

    setErro('');
    setAuthError('');
    setAuthFeedback('');
    setLoadingAuth(true);

    const { error } = await supabase.auth.signInWithPassword({
      email: normalizedEmail,
      password,
    });

    if (error) {
      setAuthError(getAuthErrorMessage(error, 'Não foi possível entrar com este e-mail e senha.'));
      setLoadingAuth(false);
      return;
    }

    resetAuthFormState();
    setLoadingAuth(false);
  };

  const handleSignup = async (legalConsent = signupLegalConsent) => {
    const normalizedEmail = email.trim().toLowerCase();

    if (!isValidEmail(normalizedEmail)) {
      setAuthError('Informe um e-mail válido.');
      return;
    }

    if (password.trim().length < 6) {
      setAuthError('A senha deve ter pelo menos 6 caracteres.');
      return;
    }

    if (password !== confirmPassword) {
      setAuthError('As senhas não coincidem.');
      return;
    }

    const phoneDigits = normalizeBrazilianMobile(signupPhone);

    if (!phoneDigits) {
      setAuthError(PHONE_INVALID_MESSAGE);
      return;
    }

    if (!legalConsent) {
      setAuthError('');
      setAuthFeedback('');
      setLegalConsentModalOpen(true);
      return;
    }

    if (loadingAuth) {
      return;
    }

    setErro('');
    setAuthError('');
    setAuthFeedback('');
    setLoadingAuth(true);

    const acceptedAt = legalConsent.acceptedAt || new Date().toISOString();
    const legalVersion = legalConsent.version || LEGAL_DOCUMENT_VERSION;
    const { data, error } = await supabase.auth.signUp({
      email: normalizedEmail,
      password,
      options: {
        emailRedirectTo: buildSignupRedirectUrl(),
        data: {
          terms_accepted: true,
          terms_accepted_at: acceptedAt,
          terms_scrolled_at: legalConsent.termsScrolledAt || acceptedAt,
          terms_version: legalVersion,
          privacy_accepted: true,
          privacy_accepted_at: acceptedAt,
          privacy_scrolled_at: legalConsent.privacyScrolledAt || acceptedAt,
          privacy_version: legalVersion,
          legal_acceptance_flow: 'signup_scroll_modal',
          // Vira profiles.phone no primeiro acesso (backend/services/profiles.js).
          phone: phoneDigits,
          // Canal de origem (vira profiles.signup_origin no primeiro acesso).
          signup_origin: trafficOrigin.canal,
          signup_campaign: trafficOrigin.utm_campaign || trafficOrigin.utm_source || null,
          whatsapp_opt_in: signupWhatsappOptIn,
          whatsapp_opt_in_at: signupWhatsappOptIn ? acceptedAt : null,
        },
      },
    });

    if (error) {
      setAuthError(getAuthErrorMessage(error, 'Não foi possível criar sua conta agora.'));
      setLegalConsentModalOpen(false);
      setLoadingAuth(false);
      return;
    }

    if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      setAuthError('Este e-mail já está cadastrado. Tente entrar na sua conta.');
      setLegalConsentModalOpen(false);
      setLoadingAuth(false);
      return;
    }

    trackEvent('cadastro_enviado', {
      origin: pendingOrganize ? 'organizar' : 'outro',
      whatsapp_opt_in: signupWhatsappOptIn,
      canal: trafficOrigin.canal,
      utm_campaign: trafficOrigin.utm_campaign,
    });

    // Pixel do Meta: conta o cadastro aqui, no envio, enquanto a pessoa ainda
    // é visitante na vitrine. Só dispara com o Pixel carregado (aceite de
    // cookies na versão atual); o id fica só na trava local.
    trackMetaCompleteRegistration(data?.user?.id);

    if (data?.session?.user) {
      resetAuthFormState();
      setLoadingAuth(false);
      return;
    }

    // Não trocar para o modo login aqui: o passo real do usuário agora é abrir
    // o e-mail, e um formulário de "Entrar" em destaque contradiz isso — foi o
    // que fazia muita gente achar que tinha digitado o e-mail errado.
    setPassword('');
    setConfirmPassword('');
    setSignupPhone('');
    setSignupWhatsappOptIn(false);
    setTermsAccepted(false);
    setSignupLegalConsent(null);
    setLegalConsentModalOpen(false);
    setSignupConfirmationPending(true);
    setResendConfirmationCooldown(RESEND_CONFIRMATION_COOLDOWN_SECONDS);
    setLoadingAuth(false);
  };

  const handleResendConfirmation = async () => {
    const normalizedEmail = email.trim().toLowerCase();

    if (!isValidEmail(normalizedEmail) || resendConfirmationCooldown > 0 || resendingConfirmation) {
      return;
    }

    setAuthError('');
    setAuthFeedback('');
    setResendingConfirmation(true);

    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: normalizedEmail,
      options: { emailRedirectTo: buildSignupRedirectUrl() },
    });

    if (error) {
      setAuthError(getAuthErrorMessage(error, 'Não foi possível reenviar o e-mail de confirmação agora.'));
      setResendingConfirmation(false);
      return;
    }

    setAuthFeedback('Reenviamos o link de confirmação. Verifique sua caixa de entrada e o spam.');
    setResendConfirmationCooldown(RESEND_CONFIRMATION_COOLDOWN_SECONDS);
    setResendingConfirmation(false);
  };

  const handleLegalConsentComplete = async (legalConsent) => {
    setTermsAccepted(true);
    setSignupLegalConsent(legalConsent);
    await handleSignup(legalConsent);
  };

  const handleForgotPassword = async () => {
    const normalizedEmail = email.trim().toLowerCase();

    if (!isValidEmail(normalizedEmail)) {
      setAuthError('Informe um e-mail válido.');
      return;
    }

    if (loadingAuth) {
      return;
    }

    setErro('');
    setAuthError('');
    setAuthFeedback('');
    setLoadingAuth(true);

    const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
      redirectTo: getRecoveryRedirectUrl(),
    });

    if (error) {
      setAuthError(getAuthErrorMessage(error, 'Não foi possível enviar a recuperação de senha.'));
      setLoadingAuth(false);
      return;
    }

    setAuthFeedback('Enviamos as instruções de recuperação para o seu e-mail.');
    setLoadingAuth(false);
  };

  const handleResetPassword = async () => {
    if (password.trim().length < 6) {
      setAuthError('A nova senha deve ter pelo menos 6 caracteres.');
      return;
    }

    if (password !== confirmPassword) {
      setAuthError('As senhas não coincidem.');
      return;
    }

    if (loadingAuth) {
      return;
    }

    setErro('');
    setAuthError('');
    setAuthFeedback('');
    setLoadingAuth(true);

    const { error } = await supabase.auth.updateUser({
      password,
    });

    if (error) {
      setAuthError(getAuthErrorMessage(error, 'Não foi possível salvar sua nova senha agora.'));
      setLoadingAuth(false);
      return;
    }

    setPassword('');
    setConfirmPassword('');
    setAuthFeedback('Senha atualizada com sucesso. Você já pode continuar usando sua conta normalmente.');
    clearPasswordRecoveryIntent();
    clearRecoveryRoute();
    setLoadingAuth(false);

    window.setTimeout(() => {
      setAuthPanelAberto(false);
      setAuthMode('login');
      setAuthFeedback('');
    }, 1200);
  };

  const handleSair = async () => {
    setLoadingUser(true);
    await supabase.auth.signOut();
    clearPasswordRecoveryIntent();
    clearRecoveryRoute();
    trackingSessionIdRef.current = null;
    trackedEventsRef.current.clear();
    resetAuthFormState();
    setAuthMode('login');
    setLoadingUser(false);
  };

  const markWelcomeOnboardingSeen = async (eventName) => {
    if (!user?.id) {
      setWelcomeOnboardingOpen(false);
      return;
    }

    const seenAt = new Date().toISOString();

    setWelcomeOnboardingOpen(false);
    setProfile((current) => (
      current
        ? {
            ...current,
            welcome_onboarding_seen_at: seenAt,
          }
        : current
    ));

    trackEvent(eventName, { is_trial: Boolean(accessState?.isTrialAccess) }, {
      eventKey: `${eventName}:${user.id}`,
    });

    const response = await api.post('/profile', {
      welcome_onboarding_seen: true,
    });

    if (response.success && response.data) {
      setProfile(response.data);
    }
  };

  const handleCloseWelcomeOnboarding = async () => {
    await markWelcomeOnboardingSeen('onboarding_fechado');
  };

  const handleStartWelcomeOnboarding = async () => {
    await markWelcomeOnboardingSeen('onboarding_cta_click');
    handleNavigate('home');
    window.requestAnimationFrame(() => {
      textoInputRef.current?.focus();
    });
  };

  const hasFinalInterpretation = Boolean(
    qualityScore.message || qualityScore.justification || qualityScore.criticalInsight
  );
  const homeCheckoutError = checkoutErrors.home;
  const profileCheckoutError = checkoutErrors.profile;
  const prescriptionGuideCheckoutError = checkoutErrors.prescriptionGuide;
  const clinicalDrugsCheckoutError = checkoutErrors.clinicalDrugs;
  const clinicalToolsCheckoutError = checkoutErrors.clinicalTools;
  const referralLetterCheckoutError = checkoutErrors.referralLetter;
  const templatesCheckoutError = checkoutErrors.templates;
  const isHomeCheckoutLoading = checkoutLoadingOrigin === 'home';
  const isProfileCheckoutLoading = checkoutLoadingOrigin === 'profile';
  const isPrescriptionGuideCheckoutLoading = checkoutLoadingOrigin === 'prescriptionGuide';
  const isClinicalDrugsCheckoutLoading = checkoutLoadingOrigin === 'clinicalDrugs';
  const isClinicalToolsCheckoutLoading = checkoutLoadingOrigin === 'clinicalTools';
  const isReferralLetterCheckoutLoading = checkoutLoadingOrigin === 'referralLetter';
  const paywallUi = getPaywallUiConfig(user, accessState, profile?.trial_usage);
  const isProExpiringSoon = accessState?.hasActiveProAccess && isPlanExpiringSoon(accessState?.planExpiresAt);
  const canRequestInsights = Boolean(
    user &&
    accessState?.hasActiveProAccess &&
    resultado &&
    templateSelecionado
  );
  const shouldShowPaywall =
    hasFinalInterpretation && !accessState?.hasActiveProAccess && !currentInsightsUnlocked;
  const insightPrincipalSection = qualityScore.criticalInsight;
  const primaryGapsCopy = qualityScore.justification;
  const secondaryGaps = qualityScore.otherGaps.filter((gap) => {
    if (!gap) {
      return false;
    }

    if (!primaryGapsCopy) {
      return true;
    }

    return !areMessagesRedundant(primaryGapsCopy, gap);
  });
  const displayedResultado = useMemo(
    () => applyOutputCaseStyle(sanitizeAnamnesisForDisplay(resultado), outputCaseStyle),
    [resultado, outputCaseStyle],
  );
  const userDisplayName = user ? getUserDisplayName(user, profile) : '';
  const templateAtual = templates.find((template) => template.id === templateSelecionado) || null;
  const profileTemplateAtual =
    templates.find((template) => template.id === profile?.last_template_used) || null;
  const selectedGuideItems = Array.isArray(templateAtual?.guide) && templateAtual.guide.length
    ? templateAtual.guide
    : guides[templateSelecionado] || [];
  const linkedTools = useLinkedClinicalTools(templateAtual?.linkedTools, isPro);
  const textPlaceholder =
    formatBaseExamplePlaceholder(templateAtual?.baseExample) ||
    TEMPLATE_TEXT_PLACEHOLDERS[templateSelecionado] ||
    DEFAULT_TEXT_PLACEHOLDER;
  const possuiGuiaSelecionado = selectedGuideItems.length > 0;
  const improvementBoxCopy = 'Revise o texto atual, faça ajustes e gere uma nova versão quando quiser.';
  const improvementButtonLabel = isPro ? 'Refinar minha anamnese' : 'Melhorar minha anamnese';
  const performanceMessage = getPerformanceMessage(qualityScore.score);
  const relevantGapsCount = secondaryGaps.length > 0
    ? secondaryGaps.length + (qualityScore.criticalInsight ? 1 : 0)
    : getRelevantGapsCount(qualityScore.score);
  const consistencySummary = useMemo(() => {
    if (!user) {
      return null;
    }

    const today = getTodayUtcDate();
    const currentWeekStart = getWeekStartUtc(today);
    const last30DaysStart = new Date(today.getTime());
    last30DaysStart.setUTCDate(last30DaysStart.getUTCDate() - 29);

    const validDates = anamneseActivity
      .map((value) => parseUtcDateString(value))
      .filter(Boolean)
      .sort((left, right) => left.getTime() - right.getTime());

    const activeDaysLast30 = validDates.filter((date) => date >= last30DaysStart && date <= today).length;
    const activeWeeksLast4 = new Set(
      validDates
        .filter((date) => date >= new Date(currentWeekStart.getTime() - 21 * 86400000) && date <= today)
        .map((date) => getWeekStartUtc(date).toISOString().slice(0, 10))
    ).size;
    const hasActivityThisWeek = validDates.some((date) => date >= currentWeekStart && date <= today);

    if (activeDaysLast30 > 0) {
      return {
        title: `Voc\u00ea registrou atividade em ${activeDaysLast30} ${activeDaysLast30 === 1 ? 'dia' : 'dias'} nos \u00faltimos 30 dias`,
        details: [
          activeWeeksLast4 > 0
            ? `Sua rotina apareceu em ${activeWeeksLast4} ${activeWeeksLast4 === 1 ? 'das \u00faltimas 4 semanas' : 'das \u00faltimas 4 semanas'}`
            : null,
          hasActivityThisWeek ? 'Voc\u00ea j\u00e1 registrou atividade nesta semana' : null,
        ].filter(Boolean),
      };
    }

    return {
      title: 'Sua consist\u00eancia vai aparecer aqui conforme voc\u00ea voltar ao app',
      details: ['Cada dia com atividade entra nessa leitura, sem exigir uso di\u00e1rio.'],
    };
  }, [anamneseActivity, user]);
  const hasEvolutionData = Boolean(
    latestScoreComparison ||
    (anamneseStats?.total_anamneses || 0) > 0 ||
    anamneseActivity.length > 0
  );
  const shouldShowUserEvolution = Boolean(
    user && (loadingAnamneseStats || loadingAnamneseActivity || hasEvolutionData)
  );
  const shouldShowFeedback = Boolean(resultado);

  const trackEvent = async (eventName, metadata = {}, options = {}) => {
    const eventKey = options.eventKey || null;

    if (window.location.hostname === 'localhost') {
      return;
    }

    if (!canTrackNonEssentialCookies(cookieConsent)) {
      return;
    }

    if (eventKey && trackedEventsRef.current.has(eventKey)) {
      return;
    }

    // Marca ANTES do await, nao depois da resposta. Registrar so no fim abria
    // uma janela de alguns milissegundos em que varias chamadas passavam todas
    // pela checagem acima antes de qualquer uma marcar a chave — e o evento
    // era gravado 3x. Em caso de falha a marca e desfeita no catch, para que a
    // proxima tentativa ainda possa registrar.
    if (eventKey) {
      trackedEventsRef.current.add(eventKey);
    }

    const sessionId = trackingSessionIdRef.current || getOrCreateTrackingSessionId();
    trackingSessionIdRef.current = sessionId;

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token || null;
      const response = await fetch(`${API_BASE_URL}/analytics`, {
        method: 'POST',
        // Evento disparado logo antes de trocar de página (a ida ao Mercado
        // Pago) precisa sobreviver à navegação.
        keepalive: Boolean(options.keepalive),
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({
          eventName,
          metadata: {
            ...metadata,
            session_id: sessionId,
          },
        }),
      });

      if (!response.ok) {
        throw new Error('tracking request failed');
      }

    } catch (error) {
      if (eventKey) {
        trackedEventsRef.current.delete(eventKey);
      }

      if (DEBUG_MODE) {
        console.error('tracking: failed to register event', error);
      }
    }
  };

  const handleRequestDiagnosticHypotheses = async () => {
    setActiveSidebarTab('diagnostic');

    if (!user?.id || !accessState?.hasActiveProAccess) {
      handleUpgradeInsights('home');
      return;
    }

    const data = await diagnosticHypotheses.generate();

    if (data) {
      trackEvent('hipoteses_diagnosticas_geradas', {
        template: templateSelecionado,
        hypothesis_count: Array.isArray(data.hypotheses) ? data.hypotheses.length : 0,
        result_status: data.status,
        prompt_source: data.generation?.promptSource || null,
      });
    }
  };

  // Camada 2 na tela principal: gera a revisão sem forçar a aba lateral
  // (o resultado aparece inline no FocusedClinicalReview).
  const handleGenerateFocusedReview = async () => {
    if (!user?.id || !accessState?.hasActiveProAccess) {
      handleUpgradeInsights('home');
      return;
    }

    const data = await diagnosticHypotheses.generate();

    if (data) {
      trackEvent('hipoteses_diagnosticas_geradas', {
        template: templateSelecionado,
        hypothesis_count: Array.isArray(data.hypotheses) ? data.hypotheses.length : 0,
        result_status: data.status,
        source: 'focused_review',
      });
    }
  };

  const productTipsContext = {
    page: currentPage,
    textoVazio: !texto.trim(),
    textoLength: texto.trim().length,
    textoTemArroba: countDrugMentions(texto) > 0,
    resultado: Boolean(resultado),
    hypothesesCount: Array.isArray(diagnosticHypotheses.data?.hypotheses) ? diagnosticHypotheses.data.hypotheses.length : 0,
    canRunAnalysis: Boolean(shouldShowFeedback && canRequestInsights && !hasFinalInterpretation),
    linkedToolsCount: linkedTools.length,
    anamnesesCount: anamneseStats?.total_anamneses || 0,
    templateTemCalculadora,
    drugMentionsEnabled: Boolean(user?.id && isPro),
    usedFeatures: profile?.trial_usage?.used || null,
    lastTypedAt,
    // Nada de balão por cima de modal, nem durante uma geração.
    blocked: Boolean(
      !user?.id ||
      welcomeOnboardingOpen ||
      snippetsModalOpen ||
      legalConsentModalOpen ||
      phoneCaptureState.open ||
      planComparisonState.open ||
      organizeSourceConflict ||
      supportOpen ||
      cancelSubscriptionModalOpen ||
      deleteAccountModalOpen ||
      loading ||
      loadingInsights ||
      diagnosticHypotheses.loading,
    ),
  };

  const { activeTip, dismissActiveTip } = useProductTips({
    enabled: Boolean(productTipsMode.enabled && user?.id),
    preview: productTipsMode.preview,
    seen: [...(Array.isArray(profile?.tips_seen) ? profile.tips_seen : []), ...tipsSeenLocal],
    context: productTipsContext,
    onShow: (dica) => {
      trackEvent('dica_exibida', { dica, template: templateSelecionado }, {
        eventKey: `dica_exibida:${dica}:${user?.id}`,
      });
    },
    onDismiss: (dica) => {
      setTipsSeenLocal((atual) => (atual.includes(dica) ? atual : [...atual, dica]));
      trackEvent('dica_concluida', { dica, template: templateSelecionado }, {
        eventKey: `dica_concluida:${dica}:${user?.id}`,
      });

      if (!user?.id || productTipsMode.preview) {
        return;
      }

      api.post('/profile', { tips_seen_add: [dica] }).then((response) => {
        if (response.success && response.data) {
          setProfile(response.data);
        }
      });
    },
  });

  const handleSeeFullReasoning = () => {
    setActiveSidebarTab('diagnostic');
    trackEvent('hipoteses_raciocinio_completo_click', { template: templateSelecionado });
  };

  const handleOpenLinkedTool = (slug, origin) => {
    trackEvent('ferramenta_vinculada_click', { slug, origin });
    handleNavigate('clinicalTools', { clinicalToolSlug: slug });
  };

  // Manobra citada numa hipótese abre a página dela na aba Avaliação — o
  // conteúdo revisado mora lá, não duplicado dentro do card.
  const handleOpenHypothesisManeuver = (maneuver) => {
    if (!maneuver?.slug) {
      return;
    }

    trackEvent('hipotese_manobra_click', { maneuver: maneuver.name || null });
    handleNavigate('clinicalTools', { maneuverSlug: maneuver.slug });
  };

  // Exame citado numa hipótese abre a página dele na aba Avaliação — como
  // interpretar mora lá, não duplicado dentro do card.
  const handleOpenHypothesisExam = (exam) => {
    if (!exam?.slug) {
      return;
    }

    trackEvent('hipotese_exame_click', { exam: exam.name || null });
    handleNavigate('clinicalTools', { examSlug: exam.slug });
  };

  const handleOpenHypothesisPrescription = (hypothesis) => {
    const guide = hypothesis?.prescriptionGuide || null;
    const prescriptionTarget = guide?.slug
      ? { slug: guide.slug, query: '' }
      : { slug: '', query: hypothesis?.name || '' };

    trackEvent('hipotese_prescricao_click', {
      hypothesis: hypothesis?.name || null,
      has_exact_guide: Boolean(guide?.slug),
    });
    handleNavigate('prescriptionGuide', { prescriptionTarget });
  };

  useEffect(() => {
    if (!resultado || !qualityScore.shouldShowScore || qualityScore.score == null) {
      return;
    }

    // Uma vez por anamnese organizada: editar o texto depois não conta de novo.
    const eventKey = `score_exibido:${organizacaoIdRef.current}`;
    trackEvent(
      'score_exibido',
      {
        template: templateSelecionado || null,
        text_length: resultado.length,
        score: qualityScore.score,
        is_pro: isPro,
              },
      { eventKey }
    );
  }, [resultado, templateSelecionado, qualityScore.shouldShowScore, qualityScore.score, isPro]);

  useEffect(() => {
    if (!welcomeOnboardingOpen || !user?.id) {
      return;
    }

    trackEvent('onboarding_exibido', { is_trial: Boolean(accessState?.isTrialAccess) }, {
      eventKey: `onboarding_exibido:${user.id}`,
    });
  }, [accessState?.isTrialAccess, user?.id, welcomeOnboardingOpen]);

  useEffect(() => {
    if (!qualityScore.shouldShowScore || qualityScore.score == null) {
      setAnimatedScore(0);
      return undefined;
    }

    setAnimatedScore(0);
    const frameId = window.requestAnimationFrame(() => {
      setAnimatedScore(qualityScore.score);
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [qualityScore.shouldShowScore, qualityScore.score, resultado, templateSelecionado]);

  // Autosave do rascunho em digitação. Debounce curto para não escrever a cada
  // tecla; ao esvaziar (ex.: Limpar) o helper remove a chave.
  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      saveAnamnesisDraft({ texto, templateSelecionado });
    }, 400);

    return () => window.clearTimeout(timeoutId);
  }, [texto, templateSelecionado]);

  if (legalPage) {
    return (
      <>
        <LegalDocumentPage type={legalPage} />
        <CookieConsentBanner
          visible={!cookieConsent}
          onAccept={() => handleCookieConsentDecision('accepted')}
          onReject={() => handleCookieConsentDecision('rejected')}
        />
      </>
    );
  }

  return (
    <div className="container">
      {showAnnualOffer ? (
        <AnnualOfferBar
          offer={annualOffer}
          isTrialAccess={Boolean(accessState?.isTrialAccess)}
          trialEndsAt={accessState?.trialEndsAt || null}
          onCta={() => openAnnualCheckout('barra')}
          onCountdownClick={() => handleAnnualCountdownClick('barra')}
        />
      ) : null}

      <div className="product-topbar">
        <div className="product-topbar-brand">
          <div className="product-topbar-logo">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="16" y1="13" x2="8" y2="13" />
              <line x1="16" y1="17" x2="8" y2="17" />
              <line x1="10" y1="9" x2="8" y2="9" />
            </svg>
          </div>
          <div>
            <strong className="product-brand-name">
              <span className="product-brand-name-accent">Minha</span> Anamnese
            </strong>
            <span>Workspace clínico</span>
          </div>
        </div>

        <nav className="product-topbar-nav" aria-label="Navegação principal">
          <button
            type="button"
            className={`product-nav-item ${currentPage === 'home' ? 'active' : ''}`}
            onClick={() => handleNavigate('home')}
          >
            Home
          </button>
          <button
            type="button"
            className={`product-nav-item ${currentPage === 'templates' ? 'active' : ''}`}
            onClick={() => handleNavigate('templates')}
            data-tip="meus_modelos"
          >
            Templates
          </button>
          <button
            type="button"
            className={`product-nav-item ${currentPage === 'evolution' ? 'active' : ''}`}
            onClick={() => handleNavigate('evolution')}
          >
            Evolução
          </button>
          <button
            type="button"
            className={`product-nav-item ${currentPage === 'prescriptionGuide' ? 'active' : ''}`}
            onClick={() => handleNavigate('prescriptionGuide')}
            data-tip="prescricoes"
          >
            Prescrições
          </button>
          <button
            type="button"
            className={`product-nav-item ${currentPage === 'clinicalDrugs' ? 'active' : ''}`}
            onClick={() => handleNavigate('clinicalDrugs')}
          >
            Bulário
          </button>
          <button
            type="button"
            className={`product-nav-item ${currentPage === 'clinicalTools' ? 'active' : ''}`}
            onClick={() => handleNavigate('clinicalTools')}
            data-tip="ferramentas"
          >
            Avaliação
          </button>
          <button
            type="button"
            className={`product-nav-item ${currentPage === 'materials' ? 'active' : ''}`}
            onClick={() => handleNavigate('materials')}
          >
            Materiais
          </button>
          {user && isAffiliate ? (
            <button
              type="button"
              className={`product-nav-item ${currentPage === 'affiliate' ? 'active' : ''}`}
              onClick={() => handleNavigate('affiliate')}
            >
              Afiliados
            </button>
          ) : null}
        </nav>

        <div className="product-topbar-actions">
          {!user && (
            <button
              type="button"
              className="btn btn-secundario"
              onClick={() => setAuthPanelAberto((current) => !current)}
            >
              Entrar
            </button>
          )}

          {user && (!isPro || accessState?.isTrialAccess) && (
            <button
              type="button"
              className="btn btn-primario"
              onClick={() => handleUpgradeInsights('home')}
              disabled={isHomeCheckoutLoading}
            >
              {isHomeCheckoutLoading
                ? 'Abrindo checkout...'
                : accessState?.isTrialAccess
                  ? 'Assinar Pro'
                  : accessState?.billingStatus === 'expired'
                    ? 'Reativar plano'
                    : 'Upgrade'}
            </button>
          )}

          {user && (
            <div className="product-profile-chip">
              <button
                type="button"
                className="product-avatar"
                onClick={() => handleNavigate('profile')}
                title="Abrir perfil"
              >
                {(userDisplayName || 'P').charAt(0)}
              </button>
              <div className="product-profile-copy">
                <strong>{userDisplayName}</strong>
                <span>{accessState?.isTrialAccess ? 'Teste profissional' : accessState?.hasActiveProAccess ? 'Plano profissional' : accessState?.isTrialExpired ? 'Teste encerrado' : accessState?.billingStatus === 'expired' ? 'Profissional expirado' : 'Plano básico'}</span>
              </div>
              <button
                type="button"
                className="btn btn-secundario"
                onClick={() => handleNavigate('profile')}
              >
                Perfil
              </button>
              <button
                type="button"
                className="btn btn-secundario"
                onClick={handleSair}
              >
                Sair
              </button>
            </div>
          )}
        </div>
      </div>

      {authPanelAberto && (!user || authMode === 'resetPassword') && (
        <div className="topbar-auth-popover">
          <form
            onSubmit={(e) => {
              e.preventDefault();

              // Na tela de "verifique seu e-mail" o authMode continua 'signup',
              // então um Enter aqui recriaria a conta sem querer.
              if (signupConfirmationPending) {
                return;
              }

              if (authMode === 'login') {
                handleLogin();
                return;
              }

              if (authMode === 'signup') {
                handleSignup();
                return;
              }

              if (authMode === 'resetPassword') {
                handleResetPassword();
                return;
              }

              handleForgotPassword();
            }}
            className="topbar-auth-form"
          >
            <div className="topbar-auth-header">
              <div>
                <strong>
                  {signupConfirmationPending
                    ? 'Verifique seu e-mail'
                    : authMode === 'login'
                      ? 'Entre na sua conta'
                      : authMode === 'signup'
                        ? 'Crie sua conta'
                        : authMode === 'resetPassword'
                          ? 'Defina sua nova senha'
                          : 'Recuperar acesso'}
                </strong>
                <span>
                  {signupConfirmationPending
                    ? 'Falta um passo simples para ativar sua conta.'
                    : authMode === 'login'
                      ? 'Use seu e-mail e senha para acessar seu histórico e recursos profissionais.'
                      : authMode === 'signup'
                        ? 'Crie um acesso simples para continuar usando o produto com mais facilidade.'
                        : authMode === 'resetPassword'
                          ? 'Crie uma nova senha para concluir a recuperação e seguir usando sua conta normalmente.'
                          : 'Informe seu e-mail para receber as instruções de recuperação de senha.'}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-secundario"
                onClick={() => setAuthPanelAberto(false)}
              >
                Fechar
              </button>
            </div>

            {signupConfirmationPending && (
              <div className="topbar-auth-confirm-panel">
                <span className="topbar-auth-confirm-icon" aria-hidden="true">✓</span>
                <div>
                  <strong>Conta criada. Agora confirme o e-mail.</strong>
                  <p>
                    Enviamos um link de confirmação para <strong>{email}</strong>. Abra sua caixa de
                    entrada, clique no link e sua conta será ativada.
                  </p>
                  <p className="topbar-auth-confirm-hint">
                    Não achou? Verifique a caixa de spam ou promoções.
                  </p>
                </div>
              </div>
            )}

            {!signupConfirmationPending && authMode !== 'resetPassword' && (
              <input
                ref={emailInputRef}
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (authError) {
                    setAuthError('');
                  }
                }}
                placeholder="Seu e-mail"
                disabled={loadingAuth}
                className="topbar-auth-input"
              />
            )}

            {!signupConfirmationPending && authMode === 'signup' && (
              <input
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                value={signupPhone}
                onChange={(e) => {
                  setSignupPhone(formatBrazilianMobileInput(e.target.value));
                  if (authError) {
                    setAuthError('');
                  }
                }}
                placeholder="Celular com DDD (WhatsApp)"
                aria-label="Celular com DDD"
                disabled={loadingAuth}
                className="topbar-auth-input"
              />
            )}

            {!signupConfirmationPending && authMode !== 'forgotPassword' && (
              <input
                ref={passwordInputRef}
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (authError) {
                    setAuthError('');
                  }
                }}
                placeholder={authMode === 'resetPassword' ? 'Nova senha' : 'Sua senha'}
                disabled={loadingAuth}
                className="topbar-auth-input"
              />
            )}

            {!signupConfirmationPending && (authMode === 'signup' || authMode === 'resetPassword') && (
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (authError) {
                    setAuthError('');
                  }
                }}
                placeholder="Confirmar nova senha"
                disabled={loadingAuth}
                className="topbar-auth-input"
              />
            )}

            {!signupConfirmationPending && authMode === 'signup' && (
              <label className="signup-whatsapp-optin">
                <input
                  type="checkbox"
                  checked={signupWhatsappOptIn}
                  onChange={(e) => setSignupWhatsappOptIn(e.target.checked)}
                  disabled={loadingAuth}
                />
                <span>Aceito receber dicas e novidades pelo WhatsApp. Posso cancelar quando quiser.</span>
              </label>
            )}

            {!signupConfirmationPending && authMode === 'signup' && (
              <div className={`terms-consent-control legal-consent-summary ${termsAccepted ? 'completed' : ''}`}>
                <span className="legal-consent-summary-icon" aria-hidden="true">
                  {termsAccepted ? '✓' : 'i'}
                </span>
                <span>
                  <strong>{termsAccepted ? 'Leitura legal concluída' : 'Leitura obrigatória antes do cadastro'}</strong>
                  <small>
                    {termsAccepted
                      ? 'Termos de Uso e Política de Privacidade foram rolados até o final nesta tentativa de cadastro.'
                      : 'Ao clicar em Criar conta, você lerá os Termos de Uso e a Política de Privacidade em um popup antes do envio.'}
                  </small>
                  <span className="legal-consent-summary-links">
                    <a href="/termos" target="_blank" rel="noreferrer">Termos de Uso</a>
                    <a href="/privacidade" target="_blank" rel="noreferrer">Política de Privacidade</a>
                  </span>
                </span>
              </div>
            )}

            {authFeedback && <span className="topbar-auth-feedback">{authFeedback}</span>}
            {authError && <div className="topbar-auth-error">{authError}</div>}

            {signupConfirmationPending ? (
              <button
                type="button"
                className="btn btn-secundario"
                onClick={handleResendConfirmation}
                disabled={resendingConfirmation || resendConfirmationCooldown > 0}
              >
                {resendingConfirmation
                  ? 'Reenviando...'
                  : resendConfirmationCooldown > 0
                    ? `Reenviar e-mail (${resendConfirmationCooldown}s)`
                    : 'Reenviar e-mail de confirmação'}
              </button>
            ) : authMode === 'login' ? (
              <button
                type="submit"
                className="btn btn-secundario"
                disabled={loadingAuth}
              >
                {loadingAuth ? 'Entrando...' : 'Entrar'}
              </button>
            ) : authMode === 'signup' ? (
              <button
                type="submit"
                className="btn btn-secundario"
                disabled={loadingAuth}
              >
                {loadingAuth ? 'Criando conta...' : 'Criar conta'}
              </button>
            ) : authMode === 'resetPassword' ? (
              <button
                type="submit"
                className="btn btn-secundario"
                disabled={loadingAuth}
              >
                {loadingAuth ? 'Salvando nova senha...' : 'Salvar nova senha'}
              </button>
            ) : (
              <button
                type="submit"
                className="btn btn-secundario"
                disabled={loadingAuth}
              >
                {loadingAuth ? 'Enviando recuperação...' : 'Enviar recuperação'}
              </button>
            )}

            <div className="topbar-auth-links">
              {signupConfirmationPending && (
                <>
                  <button
                    type="button"
                    className="topbar-auth-link"
                    onClick={() => handleChangeAuthMode('login')}
                  >
                    Já confirmei, quero entrar
                  </button>
                  <button
                    type="button"
                    className="topbar-auth-link"
                    onClick={() => {
                      setEmail('');
                      handleChangeAuthMode('signup');
                    }}
                  >
                    Usar outro e-mail
                  </button>
                </>
              )}

              {!signupConfirmationPending && authMode === 'login' && (
                <>
                  <button
                    type="button"
                    className="topbar-auth-link"
                    onClick={() => handleChangeAuthMode('forgotPassword')}
                    disabled={loadingAuth}
                  >
                    Esqueci minha senha
                  </button>
                  <button
                    type="button"
                    className="topbar-auth-link"
                    onClick={() => handleChangeAuthMode('signup')}
                    disabled={loadingAuth}
                  >
                    Criar conta
                  </button>
                </>
              )}

              {!signupConfirmationPending && authMode === 'signup' && (
                <button
                  type="button"
                  className="topbar-auth-link"
                  onClick={() => handleChangeAuthMode('login')}
                  disabled={loadingAuth}
                >
                  Já tenho conta
                </button>
              )}

              {authMode === 'forgotPassword' && (
                <button
                  type="button"
                  className="topbar-auth-link"
                  onClick={() => handleChangeAuthMode('login')}
                  disabled={loadingAuth}
                >
                  Voltar para entrar
                </button>
              )}

              {authMode === 'resetPassword' && (
                <button
                  type="button"
                  className="topbar-auth-link"
                  onClick={() => {
                    setAuthPanelAberto(false);
                    handleChangeAuthMode('login');
                  }}
                  disabled={loadingAuth}
                >
                  Fechar
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {currentPage === 'home' && (
        <div className="workspace-shell">
          <div className="workspace-intro workspace-surface">
            <div className="workspace-intro-copy">
              <span className="workspace-kicker">Fluxo principal</span>
              <h1>Monte sua anamnese</h1>
              <p>Selecione o modelo, escreva a coleta em texto livre e transforme tudo em um resultado clínico mais claro e pronto para revisar.</p>
            </div>

            <div className="workspace-meta-list" aria-label="Resumo do workspace">
              <div className="workspace-meta-item">
                <span>Modelo</span>
                <strong>{templateAtual?.nome || 'Selecione para começar'}</strong>
              </div>
              <div className="workspace-meta-item">
                <span>Status</span>
                <strong>{resultado ? 'Resultado pronto para revisão' : 'Pronto para começar'}</strong>
              </div>
            </div>
          </div>

          {emailConfirmedBanner && (
            <EmailConfirmedBanner
              email={emailConfirmedBanner.email}
              onDismiss={() => setEmailConfirmedBanner(null)}
            />
          )}

          {checkoutSuccessBannerVisible && accessState?.hasActiveProAccess && (
            <CheckoutSuccessBanner
              isExpiringSoon={isProExpiringSoon}
              planExpiresAt={accessState?.planExpiresAt}
              onDismiss={() => setCheckoutSuccessBannerVisible(false)}
              onViewAnalysis={() => {
                setCheckoutSuccessBannerVisible(false);
                if (resultado && templateSelecionado) {
                  handleGerarInsights();
                }
              }}
              onGoProfile={() => {
                setCheckoutSuccessBannerVisible(false);
                handleNavigate('profile');
              }}
            />
          )}

          <div className="workspace-grid">
            <div className="conteudo-principal">
              <InputSection
                templates={templates}
                templateSelecionado={templateSelecionado}
                onTemplateChange={handleTemplateChange}
                loadingTemplates={loadingTemplates}
                texto={texto}
                onTextoChange={handleTextoChange}
                inputRef={textoInputRef}
                placeholder={textPlaceholder}
                maxLength={MAX_ANAMNESIS_TEXT_LENGTH}
                possuiGuiaSelecionado={possuiGuiaSelecionado}
                templateTemCalculadora={templateTemCalculadora}
                onOpenCalculadora={() => setActiveSidebarTab('calculator')}
                onOpenSnippets={() => setSnippetsModalOpen(true)}
                loading={loading}
                loadingInsights={loadingInsights}
                onOrganizar={handleOrganizar}
                reorganizeFromResult={canReorganizeFromResult}
                loginRequiredHint={organizeLoginRequired && !user?.id}
                pendingOrganizeNotice={Boolean(pendingOrganize && user?.id && texto.trim() && !resultado)}
                onDismissPendingOrganize={clearPendingOrganize}
                onLimpar={handleLimpar}
                erro={erro}
                onDismissErro={() => setErro('')}
                drugMentionsEnabled={Boolean(user?.id && isPro)}
                onOpenDrugCatalog={(slug) => {
                  // Com o medicamento, abre direto a bula dele (/bulario/<slug>);
                  // a página do Bulário lê o endereço ao abrir.
                  if (slug) {
                    window.history.pushState(null, '', `/bulario/${encodeURIComponent(slug)}`);
                  }
                  handleNavigate('clinicalDrugs');
                }}
              />

              {resultado && (
                <StructuredOutput
                  displayedResultado={resultado}
                  onResultadoChange={setResultado}
                  copiado={copiado}
                  onCopiar={handleCopiar}
                  outputCaseStyle={outputCaseStyle}
                  onChangeOutputCaseStyle={handleChangeOutputCaseStyle}
                  onSuggestHypotheses={handleRequestDiagnosticHypotheses}
                  diagnosticLoading={diagnosticHypotheses.loading}
                  diagnosticEnabled={DIAGNOSTIC_HYPOTHESES_ENABLED}
                  diagnosticProAccess={Boolean(user?.id && isPro)}
                />
              )}

              <LetterGeneratorCard
                letter={referralLetter}
                onLetterChange={setReferralLetter}
                loading={loadingReferralLetter}
                error={referralError}
                checkoutError={referralLetterCheckoutError}
                copied={referralCopied}
                user={user}
                accessState={accessState}
                loadingCheckout={isReferralLetterCheckoutLoading}
                defaultCaseStyle={outputCaseStyle}
                cidOptions={cidOptionsFromHypotheses}
                onGenerate={handleGenerateLetter}
                onCopy={handleCopyReferralLetter}
                onRequestUpgrade={() => handleUpgradeInsights('referralLetter')}
                onDismissError={() => setReferralError('')}
                onManageModels={() => {
                  setTemplatesInitialTab('letters');
                  handleNavigate('templates');
                }}
              />

              {shouldShowFeedback && (
                <StructuralFeedback
                  qualityScore={qualityScore}
                  animatedScore={animatedScore}
                  primaryGapsCopy={primaryGapsCopy}
                  secondaryGaps={secondaryGaps}
                  insightError={insightError}
                  hasFinalInterpretation={hasFinalInterpretation}
                  improvementBoxCopy={improvementBoxCopy}
                  improvementButtonLabel={improvementButtonLabel}
                  onMelhorarAnamnese={handleMelhorarAnamnese}
                  onPaywallAction={() => handleAnalysisAccessAction('home')}
                  paywallTitle={paywallUi.title}
                  paywallDescription={paywallUi.description}
                  paywallExtra={showAnnualOffer && !accessState?.isTrialAccess ? (
                    <AnnualOfferInline
                      offer={annualOffer}
                      onCta={() => openAnnualCheckout('bloqueio')}
                      onCountdownClick={() => handleAnnualCountdownClick('bloqueio')}
                    />
                  ) : null}
                  paywallButtonLabel={paywallUi.buttonLabel}
                  checkoutError={homeCheckoutError}
                  canImprove={Boolean(texto.trim())}
                  loadingCheckout={isHomeCheckoutLoading}
                  loadingInsights={loadingInsights}
                  canRunAnalysis={canRequestInsights && !hasFinalInterpretation}
                  onGerarInsights={() => handleGerarInsights()}
                />
              )}

              {hasFinalInterpretation && (
                <InsightBlock
                  insightsSectionRef={insightsSectionRef}
                  insightPrincipalSection={insightPrincipalSection}
                  sections={qualityScore.sections}
                  shouldShowPaywall={shouldShowPaywall}
                  performanceMessage={performanceMessage}
                  relevantGapsCount={relevantGapsCount}
                  onPaywallAction={() => handleAnalysisAccessAction('home')}
                  loadingCheckout={isHomeCheckoutLoading}
                  checkoutError={homeCheckoutError}
                  paywallTitle={paywallUi.title}
                  paywallDescription={paywallUi.description}
                  paywallExtra={showAnnualOffer && !accessState?.isTrialAccess ? (
                    <AnnualOfferInline
                      offer={annualOffer}
                      onCta={() => openAnnualCheckout('bloqueio')}
                      onCountdownClick={() => handleAnnualCountdownClick('bloqueio')}
                    />
                  ) : null}
                  paywallButtonLabel={paywallUi.buttonLabel}
                  paywallHighlights={paywallUi.highlights}
                />
              )}

              {hasFinalInterpretation && !shouldShowPaywall && DIAGNOSTIC_HYPOTHESES_ENABLED && (
                <FocusedClinicalReview
                  hasStructuredResult={Boolean(resultado)}
                  user={user}
                  isPro={isPro}
                  data={diagnosticHypotheses.data}
                  loading={diagnosticHypotheses.loading}
                  error={diagnosticHypotheses.error}
                  isStale={diagnosticHypotheses.isStale}
                  onGenerate={handleGenerateFocusedReview}
                  onRequestUpgrade={() => handleUpgradeInsights('home')}
                  onSeeFullReasoning={handleSeeFullReasoning}
                />
              )}

              {shouldShowUserEvolution && (
                <UserEvolution
                  loadingAnamneseStats={loadingAnamneseStats}
                  anamneseStats={anamneseStats}
                  isValidScoreValue={isValidScoreValue}
                  loadingAnamneseActivity={loadingAnamneseActivity}
                  consistencySummary={consistencySummary}
                  currentScore={qualityScore.score}
                  immediateComparison={latestScoreComparison}
                />
              )}
            </div>

            <WorkspaceSidebar
              activeTab={activeSidebarTab}
              onChangeTab={setActiveSidebarTab}
              templateSelecionado={templateSelecionado}
              templateNome={templateAtual?.nome}
              guideItems={selectedGuideItems}
              linkedTools={linkedTools}
              onOpenLinkedTool={(slug) => handleOpenLinkedTool(slug, 'home')}
              templateTemCalculadora={templateTemCalculadora}
              diagnosticEnabled={DIAGNOSTIC_HYPOTHESES_ENABLED}
              diagnosticContent={(
                <DiagnosticHypothesesPanel
                  hasStructuredResult={Boolean(resultado)}
                  user={user}
                  isPro={isPro}
                  data={diagnosticHypotheses.data}
                  error={diagnosticHypotheses.error}
                  loading={diagnosticHypotheses.loading}
                  isStale={diagnosticHypotheses.isStale}
                  onGenerate={handleRequestDiagnosticHypotheses}
                  onRequestUpgrade={() => handleUpgradeInsights('home')}
                  onOpenPrescriptionGuide={handleOpenHypothesisPrescription}
                  onOpenManeuver={handleOpenHypothesisManeuver}
                  onOpenExam={handleOpenHypothesisExam}
                />
              )}
            />
          </div>
        </div>
      )}

      <Suspense
        fallback={(
          <div className="page-suspense-fallback" role="status" aria-live="polite">
            <span className="page-suspense-spinner" aria-hidden="true" />
            Carregando página...
          </div>
        )}
      >
      {currentPage === 'templates' && (
        <TemplatesPage
          templates={templates}
          templateCategories={templateCategories}
          loadingTemplates={loadingTemplates}
          selectedTemplateId={templateSelecionado}
          onUseTemplate={handleUseTemplateFromLibrary}
          onTemplatesRefresh={carregarTemplates}
          isPro={isPro}
          loadingCheckout={checkoutLoadingOrigin === 'templates'}
          checkoutError={templatesCheckoutError}
          onProfileUpdate={setProfile}
          onRequestUpgrade={handleUpgradeTemplates}
          user={user}
          onOpenLinkedTool={(slug) => handleOpenLinkedTool(slug, 'templates')}
          initialPageTab={templatesInitialTab}
          onLogin={() => {
            setAuthPanelAberto(true);
            setAuthMode('login');
            setAuthError('');
          }}
        />
      )}

      {currentPage === 'evolution' && (
        <EvolutionPage
          user={user}
          templates={templates}
          loadingAnamneseStats={loadingAnamneseStats}
          anamneseStats={anamneseStats}
          loadingAnamneseActivity={loadingAnamneseActivity}
          anamneseActivity={anamneseActivity}
          loadingRecentAnamneses={loadingRecentAnamneses}
          recentAnamneses={recentAnamneses}
          consistencySummary={consistencySummary}
          onGoHome={() => handleNavigate('home')}
          onGoTemplates={() => handleNavigate('templates')}
        />
      )}

      {currentPage === 'prescriptionGuide' && (
        <PrescriptionGuidePage
          user={user}
          isPro={isPro}
          accessState={accessState}
          onLogin={() => {
            setAuthMode('login');
            setAuthError('');
            setAuthPanelAberto(true);
          }}
          onProfileUpdate={setProfile}
          onRequestUpgrade={handleUpgradePrescriptionGuide}
          loadingCheckout={isPrescriptionGuideCheckoutLoading}
          checkoutError={prescriptionGuideCheckoutError}
          initialSlug={prescriptionGuideTarget?.slug || ''}
          initialQuery={prescriptionGuideTarget?.query || ''}
        />
      )}

      {currentPage === 'clinicalDrugs' && (
        <ClinicalDrugPage
          user={user}
          isPro={isPro}
          accessState={accessState}
          onLogin={() => {
            setAuthMode('login');
            setAuthError('');
            setAuthPanelAberto(true);
          }}
          onRequestUpgrade={handleUpgradeClinicalDrugs}
          loadingCheckout={isClinicalDrugsCheckoutLoading}
          checkoutError={clinicalDrugsCheckoutError}
        />
      )}

      {currentPage === 'clinicalTools' && (
        <ClinicalToolsPage
          user={user}
          isPro={isPro}
          onToolResult={(slug) => trackEvent('ferramenta_calculada', { slug }, {
            eventKey: `ferramenta_calculada:${slug}`,
          })}
          accessState={accessState}
          onLogin={() => {
            setAuthMode('login');
            setAuthError('');
            setAuthPanelAberto(true);
          }}
          onRequestUpgrade={handleUpgradeClinicalTools}
          loadingCheckout={isClinicalToolsCheckoutLoading}
          checkoutError={clinicalToolsCheckoutError}
          initialToolSlug={clinicalToolTarget}
          initialManeuverSlug={maneuverTarget}
          initialExamSlug={examTarget}
        />
      )}

      {currentPage === 'materials' && (
        <MaterialsPage
          user={user}
          isPro={isPro}
          onLogin={() => {
            setAuthMode('login');
            setAuthError('');
            setAuthPanelAberto(true);
          }}
          onRequestUpgrade={() => handleUpgradeInsights('materials')}
          onMaterialDownloaded={(slug) => trackEvent('material_baixado', { slug })}
          onMaterialLinkOpened={(slug) => trackEvent('material_link_aberto', { slug })}
        />
      )}

      {currentPage === 'profile' && (
        <ProfilePage
          user={user}
          profile={profile}
          accessState={accessState}
          selectedTemplateName={templateAtual?.nome || profileTemplateAtual?.nome || ''}
          activeSidebarTab={profile?.default_contextual_tab || activeSidebarTab}
          onUpgrade={() => handleUpgradeInsights('profile')}
          onSignOut={handleSair}
          onGoHome={() => handleNavigate('home')}
          onGoTemplates={() => handleNavigate('templates')}
          loadingCheckout={isProfileCheckoutLoading}
          checkoutError={profileCheckoutError}
          onRequestCancelSubscription={() => setCancelSubscriptionModalOpen(true)}
          justCancelledAccessUntil={cancelSubscriptionAccessUntil}
          justCancelledRefund={cancelSubscriptionRefund}
          onSaveDisplayName={handleSaveDisplayName}
          onSavePhone={(digits, whatsappOptIn) => handleSavePhone(digits, whatsappOptIn, 'perfil')}
          onUpdateContextualTab={handleUpdateContextualTab}
          savingPreference={savingPreference}
          onExportData={handleExportData}
          exportingData={exportingData}
          exportError={exportError}
          onRequestDeleteAccount={() => {
            setDeleteAccountError('');
            setDeleteAccountModalOpen(true);
          }}
        />
      )}

      {currentPage === 'affiliate' && user && isAffiliate && (
        <AffiliatePage
          user={user}
          referralCode={readAffiliateReferralCode()}
          onLogin={() => {
            setAuthMode('login');
            setAuthError('');
            setAuthPanelAberto(true);
          }}
        />
      )}
      </Suspense>

      <footer className="footer">
        <p>
          Minha Anamnese &middot; Ferramenta de apoio à escrita e revisão clínica. O conteúdo não substitui julgamento médico,
          bula oficial, protocolos locais, prontuário institucional ou revisão por profissional habilitado.
        </p>
        <div className="footer-links">
          <button
            type="button"
            className="footer-support-button"
            onClick={() => {
              setSupportOpen(true);
              trackEvent('suporte_aberto', {});
            }}
          >
            Fale com a gente
          </button>
          {user && isAffiliate ? <a href="/afiliado">Afiliados</a> : null}
          <a href="/termos">Termos de Uso</a>
          <a href="/privacidade">Política de Privacidade</a>
        </div>
        <div className="footer-social">
          <a
            href="https://www.instagram.com/minhaanamnese/"
            target="_blank"
            rel="noreferrer"
            aria-label="Minha Anamnese no Instagram"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
              <rect x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
              <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2" />
              <circle cx="17.5" cy="6.5" r="1.2" fill="currentColor" />
            </svg>
            <span>@minhaanamnese</span>
          </a>
        </div>
      </footer>

      {supportOpen ? (
        <Suspense fallback={null}>
          <SupportModal
            open
            userEmail={user?.email || ''}
            onClose={handleCloseSupport}
            onSent={(topic) => trackEvent('suporte_enviado', { assunto: topic })}
          />
        </Suspense>
      ) : null}

      <PhoneCaptureModal
        open={phoneCaptureState.open}
        canSkip={phoneCaptureState.canSkip}
        onSave={handleSavePhoneAndOrganize}
        onSkip={handleSkipPhoneCapture}
      />

      <PlanComparisonModal
        open={planComparisonState.open}
        loading={checkoutLoadingOrigin === planComparisonState.origin}
        loadingPlanKey={checkoutLoadingPlanKey}
        plans={BILLING_PLANS}
        isTrialAccess={Boolean(accessState?.isTrialAccess)}
        isTrialExpired={Boolean(accessState?.isTrialExpired)}
        trialUsage={profile?.trial_usage || null}
        catalog={catalogSummary}
        referralDiscount={referralDiscount}
        referralLocked={Boolean(profile?.referral?.code)}
        onApplyReferralCode={handleApplyReferralCode}
        checkoutError={checkoutErrors[planComparisonState.origin] || ''}
        showAnnualOffer={showAnnualOffer}
        annualOffer={annualOffer}
        onAnnualOfferShown={() => trackEvent('oferta_anual_exibida', {
          origin: planComparisonState.origin,
          plan_key: 'annual',
          local: 'cartao',
          origem: annualLinkOriginRef.current,
        })}
        onAnnualCountdownClick={() => handleAnnualCountdownClick('cartao')}
        onClose={() => setPlanComparisonState((current) => ({ ...current, open: false }))}
        onConfirm={(planKey) => {
          // Clique no cartão do anual: a origem do link vale mais que o lugar.
          if (planKey === 'annual') {
            annualOfferOriginRef.current = annualLinkOriginRef.current || 'cartao';
          }

          handleConfirmPlanComparison(planKey);
        }}
      />

      {cardCheckoutState.open ? (
        <Suspense fallback={null}>
          <CardCheckoutModal
            open
            publicKey={MERCADO_PAGO_PUBLIC_KEY}
            email={user?.email || ''}
            amount={estimateMonthlyCharge(BILLING_PLANS.monthly.price, referralDiscount?.rate)}
            listPrice={BILLING_PLANS.monthly.price}
            stage={cardCheckoutState.stage}
            message={cardCheckoutState.message}
            offerHostedCheckout={Boolean(cardCheckoutState.offerHostedCheckout)}
            onSubmitCard={handleSubmitCard}
            accessUntil={accessState?.planExpiresAt || null}
            onClose={handleCloseCardCheckout}
            onFallback={handleCardCheckoutFallback}
          />
        </Suspense>
      ) : null}

      {semiannualState.open ? (
        <Suspense fallback={null}>
          <SemiannualCheckoutModal
            open
            plan={BILLING_PLANS[semiannualState.planKey] || BILLING_PLANS.semiannual}
            offer={annualOffer}
            onGoToApp={() => {
              handleCloseSemiannual();
              handleNavigate('home');
              window.requestAnimationFrame(() => textoInputRef.current?.focus());
            }}
            publicKey={MERCADO_PAGO_ORDERS_PUBLIC_KEY}
            email={user?.email || ''}
            amount={estimateMonthlyCharge(
              (BILLING_PLANS[semiannualState.planKey] || BILLING_PLANS.semiannual).price,
              // O anual não tem desconto de indicação.
              semiannualState.planKey === 'annual' ? 0 : referralDiscount?.rate,
            )}
            listPrice={(BILLING_PLANS[semiannualState.planKey] || BILLING_PLANS.semiannual).price}
            stage={semiannualState.stage}
            message={semiannualState.message}
            offerHostedCheckout={Boolean(semiannualState.offerHostedCheckout)}
            pix={semiannualState.pix}
            metodo={semiannualState.metodo}
            accessUntil={accessState?.planExpiresAt || null}
            onSubmitPayment={handleSubmitSemiannual}
            onClose={handleCloseSemiannual}
            onFallback={handleSemiannualFallback}
            onRestart={handleRestartSemiannual}
          />
        </Suspense>
      ) : null}

      <OrganizeSourceModal
        open={organizeSourceConflict}
        onClose={() => setOrganizeSourceConflict(false)}
        onSelect={handleResolveOrganizeSource}
      />

      <CancelSubscriptionModal
        open={cancelSubscriptionModalOpen}
        loading={loadingCancelSubscription}
        error={cancelSubscriptionError}
        accessUntil={accessState?.planExpiresAt}
        refundWindow={accessState?.refundWindow || null}
        onClose={() => {
          setCancelSubscriptionModalOpen(false);
          setCancelSubscriptionError('');
        }}
        onConfirm={handleCancelSubscription}
      />

      <DeleteAccountModal
        open={deleteAccountModalOpen}
        loading={deletingAccount}
        error={deleteAccountError}
        accountEmail={user?.email || ''}
        onClose={() => {
          if (!deletingAccount) {
            setDeleteAccountModalOpen(false);
            setDeleteAccountError('');
          }
        }}
        onConfirm={handleDeleteAccount}
      />

      <SnippetsQuickModal
        open={snippetsModalOpen}
        user={user}
        onClose={() => setSnippetsModalOpen(false)}
        onInsert={handleInsertSnippet}
        onManage={() => {
          setSnippetsModalOpen(false);
          handleNavigate('templates');
        }}
      />

      <ProductTip tip={activeTip} onDismiss={dismissActiveTip} />

      <AnnualOfferLanding
        open={annualLandingOpen && !user}
        offer={annualOffer}
        onCreateAccount={handleLandingCreateAccount}
        onLogin={handleLandingLogin}
        onTryFirst={handleLandingTryFirst}
      />

      <AnnualOfferWelcome
        open={annualWelcomeOpen}
        offer={annualOffer}
        onBuy={handleAnnualWelcomeBuy}
        onTryFirst={handleAnnualWelcomeTryFirst}
      />

      <WelcomeOnboardingModal
        open={welcomeOnboardingOpen}
        trialDaysCopy={TRIAL_DAYS_COPY}
        priceCopy={PRO_PLAN_PRICE_COPY}
        onClose={handleCloseWelcomeOnboarding}
        onStart={handleStartWelcomeOnboarding}
      />

      <LegalConsentModal
        open={legalConsentModalOpen}
        loading={loadingAuth}
        onCancel={() => {
          if (!loadingAuth) {
            setLegalConsentModalOpen(false);
          }
        }}
        onComplete={handleLegalConsentComplete}
      />

      <CookieConsentBanner
        visible={!cookieConsent}
        onAccept={() => handleCookieConsentDecision('accepted')}
        onReject={() => handleCookieConsentDecision('rejected')}
      />
    </div>
  );
}

export default App;


