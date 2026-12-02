/**
 * ════════════════════════════════════════════════════════
 *  Regras puras de plano — sem I/O, sem firebase-admin.
 *  Separado para poder ser testado com o vitest da extensão.
 * ════════════════════════════════════════════════════════
 *
 *  Modelo do documento users/{uid}:
 *
 *    plan             'free' | 'premium'   ← o ÚNICO campo que a extensão
 *                                            e as regras do Firestore leem
 *    planOverride     'free' | 'premium' | ausente   ← decisão manual do admin;
 *                                            quando existe, vence o pagamento
 *    mpStatus         status da assinatura no Mercado Pago
 *    mpPreapprovalId  id da assinatura no MP
 *    mpNextPaymentAt  próxima cobrança (ISO) — também é o "pago até"
 *    planSource       'manual' | 'mercadopago' | 'legacy' | 'none'
 *    planReason       por que o plano está assim (texto curto para o admin)
 *
 *  `plan` é sempre DERIVADO: resolvePlan(user) decide, e só o backend grava.
 */

export const PLAN_FREE = 'free';
export const PLAN_PREMIUM = 'premium';

/** Dias de tolerância depois da data de cobrança antes de cortar o acesso. */
export const GRACE_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

const ACTIVE = new Set(['authorized', 'approved']);
// Encerrada pelo cliente/MP: vale até o fim do período já pago.
const ENDED = new Set(['paused', 'cancelled']);
// Dinheiro devolvido: corta na hora.
const REVOKED = new Set(['refunded', 'charged_back']);

export const OVERRIDE_MODES = new Set([PLAN_FREE, PLAN_PREMIUM]);

export function isActiveStatus(status) {
  return ACTIVE.has(status);
}

/**
 * Status de assinatura (preapproval) do Mercado Pago → plano.
 * `null` significa "não mexe no plano" — é o caso de 'pending',
 * quando o cliente iniciou o checkout mas ainda não pagou.
 */
export function planFromPreapprovalStatus(status) {
  switch (status) {
    case 'authorized':
      return PLAN_PREMIUM;
    case 'paused':
    case 'cancelled':
      return PLAN_FREE;
    default:
      return null;
  }
}

/** Status de pagamento avulso do Mercado Pago → plano. */
export function planFromPaymentStatus(status) {
  switch (status) {
    case 'approved':
      return PLAN_PREMIUM;
    case 'refunded':
    case 'charged_back':
    case 'cancelled':
      return PLAN_FREE;
    default:
      return null;
  }
}

/**
 * O que a assinatura do Mercado Pago, sozinha, diz sobre o plano.
 * Retorna { plan, reason } ou null quando não há informação decisiva.
 *
 *   active    pagando em dia
 *   overdue   a cobrança venceu há mais de GRACE_DAYS e não entrou
 *   ending    cancelou/pausou, mas ainda está dentro do período pago
 *   cancelled / paused / refunded / charged_back
 */
export function subscriptionPlan({ mpStatus, mpNextPaymentAt } = {}, now = Date.now()) {
  if (!mpStatus) return null;
  const next = Date.parse(mpNextPaymentAt || '');
  const hasNext = Number.isFinite(next);

  if (ACTIVE.has(mpStatus)) {
    if (hasNext && next + GRACE_DAYS * DAY_MS < now) return { plan: PLAN_FREE, reason: 'overdue' };
    return { plan: PLAN_PREMIUM, reason: 'active' };
  }
  if (ENDED.has(mpStatus)) {
    if (hasNext && next > now) return { plan: PLAN_PREMIUM, reason: 'ending' };
    return { plan: PLAN_FREE, reason: mpStatus };
  }
  if (REVOKED.has(mpStatus)) return { plan: PLAN_FREE, reason: mpStatus };
  return null;
}

/**
 * Plano efetivo do usuário.
 *  1. planOverride (decisão manual do admin) vence tudo;
 *  2. senão, a assinatura do Mercado Pago;
 *  3. sem nenhuma das duas, mantém o que já está gravado — é o caso de
 *     quem foi liberado à mão antes da automação ("legacy"). Na primeira
 *     notificação do MP sobre essa pessoa, ela passa a ser automática.
 * Retorna { plan, source, reason }.
 */
export function resolvePlan(user = {}, now = Date.now()) {
  if (OVERRIDE_MODES.has(user.planOverride)) {
    return { plan: user.planOverride, source: 'manual', reason: 'override' };
  }
  const sub = subscriptionPlan(user, now);
  if (sub) return { plan: sub.plan, source: 'mercadopago', reason: sub.reason };
  if (user.plan === PLAN_PREMIUM) return { plan: PLAN_PREMIUM, source: 'legacy', reason: 'legacy' };
  return { plan: PLAN_FREE, source: 'none', reason: user.mpStatus ? user.mpStatus : 'none' };
}

/**
 * Uma notificação do MP deve mexer neste usuário?
 * Protege contra a assinatura duplicada: o cliente que já paga clica em
 * "Assinar" de novo e abandona o checkout (pending), ou cancela uma
 * assinatura antiga — isso não pode derrubar a assinatura ativa.
 */
export function shouldApplyMpEvent(current = {}, event = {}) {
  if (!event.status) return false;
  const curId = current.mpPreapprovalId || null;
  const curActive = ACTIVE.has(current.mpStatus);
  const evId = event.preapprovalId ? String(event.preapprovalId) : null;

  if (!curId || !curActive) return true;           // nada ativo a proteger
  if (evId && evId === String(curId)) return true;  // mesma assinatura
  return ACTIVE.has(event.status) && Boolean(evId); // outra: só se ela também estiver ativa
}

/**
 * Calcula o patch do documento do usuário para uma notificação do MP.
 * Retorna null quando o evento deve ser ignorado.
 * O chamador acrescenta planUpdatedAt/mpUpdatedAt.
 */
export function applyMpEvent(current = {}, event = {}, now = Date.now()) {
  if (!shouldApplyMpEvent(current, event)) return null;
  const mp = {
    mpStatus: String(event.status),
    mpNextPaymentAt: event.nextPaymentAt || null,
    mpPreapprovalId: event.preapprovalId ? String(event.preapprovalId) : null,
  };
  if (event.email) mp.mpPayerEmail = normalizeEmail(event.email);
  const resolved = resolvePlan({ ...current, ...mp }, now);
  return { ...mp, plan: resolved.plan, planSource: resolved.source, planReason: resolved.reason };
}

/**
 * Patch para a decisão manual do admin.
 *   'premium' | 'free'  → fixa o plano, ignorando o pagamento
 *   'auto'              → remove a decisão manual e volta a seguir o MP
 *                         (sem assinatura nenhuma, cai para free)
 * `planOverride: null` significa "apagar o campo" (o chamador converte).
 */
export function applyAdminMode(current = {}, mode, now = Date.now()) {
  if (OVERRIDE_MODES.has(mode)) {
    return { planOverride: mode, plan: mode, planSource: 'manual', planReason: 'override' };
  }
  if (mode === 'auto') {
    const base = { ...current, planOverride: null, plan: PLAN_FREE };
    const resolved = resolvePlan(base, now);
    return { planOverride: null, plan: resolved.plan, planSource: resolved.source, planReason: resolved.reason };
  }
  throw new Error(`modo inválido: ${mode}`);
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** Chave de documento segura a partir de um e-mail (Firestore não aceita '/'). */
export function emailKey(email) {
  return normalizeEmail(email).replace(/[^a-z0-9@._+-]/g, '_') || '_invalido';
}
