/**
 * ════════════════════════════════════════════════════════
 *  Resolução de usuário e escrita de plano no Firestore
 * ════════════════════════════════════════════════════════
 *  Roda com Admin SDK — ignora as regras do Firestore de propósito.
 *  É o único caminho que grava `plan`, `planOverride` e os campos mp*.
 *  A decisão em si fica nas funções puras de plan-rules.js.
 */
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  PLAN_FREE,
  PLAN_PREMIUM,
  normalizeEmail,
  emailKey,
  applyMpEvent,
  applyAdminMode,
} from './plan-rules.js';

export { PLAN_FREE, PLAN_PREMIUM, normalizeEmail, emailKey };

export function db() {
  return getFirestore();
}

/**
 * Acha o usuário pelo uid (external_reference) e, se não achar, pelo e-mail
 * (da conta Google ou do pagador já vinculado). Retorna { uid, data } ou null.
 */
export async function findUser({ uid, email }) {
  const store = db();

  if (uid) {
    const snap = await store.collection('users').doc(String(uid)).get();
    if (snap.exists) return { uid: snap.id, data: snap.data() };
  }

  const mail = normalizeEmail(email);
  if (!mail) return null;

  // Documentos antigos foram gravados com o e-mail como veio do Google,
  // então a busca precisa cobrir o valor cru e o normalizado.
  for (const field of ['email', 'mpPayerEmail']) {
    for (const value of new Set([mail, email].filter(Boolean))) {
      const q = await store.collection('users').where(field, '==', value).limit(1).get();
      if (!q.empty) {
        const doc = q.docs[0];
        return { uid: doc.id, data: doc.data() };
      }
    }
  }
  return null;
}

/** null no patch = apagar o campo. */
function toFirestorePatch(patch) {
  const out = {};
  for (const [k, v] of Object.entries(patch)) out[k] = v === null ? FieldValue.delete() : v;
  return out;
}

async function writeUserPatch(tx, ref, current, patch, extra = {}) {
  const now = new Date().toISOString();
  const payload = { ...patch, ...extra };
  if (patch.plan !== current.plan) payload.planUpdatedAt = now;
  tx.set(ref, toFirestorePatch(payload), { merge: true });
  return payload;
}

/**
 * Aplica uma notificação do Mercado Pago ao usuário, em transação.
 * Respeita a decisão manual (planOverride) e a proteção contra
 * assinatura duplicada. Retorna { applied, plan, previousPlan }.
 */
export async function applyEventToUser(uid, event) {
  const ref = db().collection('users').doc(String(uid));
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists ? snap.data() : {};
    const patch = applyMpEvent(current, event);
    if (!patch) {
      logger.info('[plano] evento ignorado (outra assinatura ativa)', {
        uid, status: event.status, preapprovalId: event.preapprovalId,
      });
      return { applied: false, plan: current.plan || PLAN_FREE, previousPlan: current.plan || PLAN_FREE };
    }
    await writeUserPatch(tx, ref, current, patch, { mpUpdatedAt: new Date().toISOString() });
    logger.info('[plano] atualizado pelo MP', {
      uid, plan: patch.plan, from: current.plan || PLAN_FREE, reason: patch.planReason, status: patch.mpStatus,
    });
    return { applied: true, plan: patch.plan, previousPlan: current.plan || PLAN_FREE };
  });
}

/** Decisão manual do admin: 'premium' | 'free' | 'auto'. */
export async function applyAdminModeToUser(uid, mode, adminEmail) {
  const ref = db().collection('users').doc(String(uid));
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error('usuário não encontrado');
    const current = snap.data();
    const patch = applyAdminMode(current, mode);
    const extra = mode === 'auto'
      ? { planOverrideBy: null, planOverrideAt: null }
      : { planOverrideBy: adminEmail || 'admin', planOverrideAt: new Date().toISOString() };
    const written = await writeUserPatch(tx, ref, current, patch, extra);
    logger.info('[plano] alterado pelo admin', { uid, mode, plan: patch.plan, by: adminEmail });
    return written;
  });
}

/**
 * Guarda uma assinatura que ainda não tem dono conhecido — o caso do
 * cliente que pagou antes de fazer login com o Google na extensão,
 * ou que pagou com um e-mail diferente do e-mail da conta Google.
 * O `claimPlan` consome isso no primeiro login; o admin também pode
 * vincular manualmente pelo painel.
 */
export async function savePending(email, event, raw) {
  const key = emailKey(email);
  await db().collection('mp_pending').doc(key).set(
    {
      email: normalizeEmail(email),
      status: event.status || null,
      preapprovalId: event.preapprovalId ? String(event.preapprovalId) : null,
      nextPaymentAt: event.nextPaymentAt || null,
      externalReference: event.uid || null,
      updatedAt: new Date().toISOString(),
      raw: raw || null,
    },
    { merge: true }
  );
  logger.warn('[plano] pagamento sem usuário correspondente — salvo em mp_pending', {
    email: normalizeEmail(email),
    status: event.status,
  });
}

/** Converte um registro de mp_pending de volta em evento. */
export function pendingToEvent(p) {
  return {
    status: p.status,
    preapprovalId: p.preapprovalId || p.mpPreapprovalId || null,
    nextPaymentAt: p.nextPaymentAt || null,
    email: p.email,
  };
}

/** Lê e remove a pendência de uma chave (e-mail normalizado). Retorna o registro ou null. */
export async function consumePendingKey(key) {
  const ref = db().collection('mp_pending').doc(key);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const data = snap.data();
  await ref.delete();
  return data;
}

export function consumePending(email) {
  return consumePendingKey(emailKey(email));
}
