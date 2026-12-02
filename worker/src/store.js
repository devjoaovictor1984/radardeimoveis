/**
 * Escrita de plano no Firestore — versão Worker de functions/users.js.
 * A decisão continua nas funções puras de functions/plan-rules.js;
 * aqui só há leitura, gravação e concorrência otimista (updateTime).
 */
import {
  PLAN_FREE,
  normalizeEmail,
  emailKey,
  applyMpEvent,
  applyAdminMode,
} from '../../functions/plan-rules.js';

const log = (msg, data = {}) => console.log(JSON.stringify({ msg, ...data }));

/** Lê, calcula e grava com precondição; repete se outro processo gravou no meio. */
async function updateWithRetry(fs, path, compute, attempts = 4) {
  for (let i = 0; i < attempts; i += 1) {
    const snap = await fs.get(path);
    const result = compute(snap.exists ? snap.data : {}, snap);
    if (!result.patch) return result;
    try {
      await fs.patch(path, result.patch, snap.exists ? { updateTime: snap.updateTime } : { exists: false });
      return result;
    } catch (err) {
      if (!err.conflict || i === attempts - 1) throw err;
    }
  }
  throw new Error('conflito persistente');
}

function stampPlanChange(current, patch) {
  return patch.plan !== current.plan ? { ...patch, planUpdatedAt: new Date().toISOString() } : patch;
}

/** Acha a conta pelo uid; senão pelo e-mail Google ou pelo e-mail do pagador já vinculado. */
export async function findUser(fs, { uid, email }) {
  if (uid) {
    const snap = await fs.get(`users/${uid}`);
    if (snap.exists) return { uid, data: snap.data };
  }
  const mail = normalizeEmail(email);
  if (!mail) return null;
  for (const field of ['email', 'mpPayerEmail']) {
    for (const value of new Set([mail, email].filter(Boolean))) {
      const rows = await fs.query('users', field, 'EQUAL', value, 1);
      if (rows.length) return { uid: rows[0].id, data: rows[0].data };
    }
  }
  return null;
}

export async function applyEventToUser(fs, uid, event, now = Date.now()) {
  return updateWithRetry(fs, `users/${uid}`, (current) => {
    const previousPlan = current.plan || PLAN_FREE;
    const patch = applyMpEvent(current, event, now);
    if (!patch) {
      log('evento ignorado (outra assinatura ativa)', { uid, status: event.status, preapprovalId: event.preapprovalId });
      return { applied: false, plan: previousPlan, previousPlan };
    }
    log('plano atualizado pelo MP', { uid, plan: patch.plan, from: previousPlan, reason: patch.planReason });
    return {
      applied: true,
      plan: patch.plan,
      previousPlan,
      patch: { ...stampPlanChange(current, patch), mpUpdatedAt: new Date().toISOString() },
    };
  });
}

export async function applyAdminModeToUser(fs, uid, mode, adminEmail, now = Date.now()) {
  const snap = await fs.get(`users/${uid}`);
  if (!snap.exists) throw new Error('usuário não encontrado');
  const result = await updateWithRetry(fs, `users/${uid}`, (current) => {
    const patch = applyAdminMode(current, mode, now);
    const extra = mode === 'auto'
      ? { planOverrideBy: null, planOverrideAt: null }
      : { planOverrideBy: adminEmail || 'admin', planOverrideAt: new Date().toISOString() };
    return { user: { ...patch, ...extra }, patch: { ...stampPlanChange(current, patch), ...extra } };
  });
  log('plano alterado pelo admin', { uid, mode, plan: result.user.plan, by: adminEmail });
  return result.user;
}

export async function savePending(fs, email, event, raw) {
  await fs.patch(`mp_pending/${emailKey(email)}`, {
    email: normalizeEmail(email),
    status: event.status || null,
    preapprovalId: event.preapprovalId ? String(event.preapprovalId) : null,
    nextPaymentAt: event.nextPaymentAt || null,
    externalReference: event.uid || null,
    updatedAt: new Date().toISOString(),
    rawType: raw?.type || null,
    rawId: raw?.id ? String(raw.id) : null,
  });
  log('pagamento sem usuário correspondente — mp_pending', { email: normalizeEmail(email), status: event.status });
}

export function pendingToEvent(p) {
  return {
    status: p.status,
    preapprovalId: p.preapprovalId || null,
    nextPaymentAt: p.nextPaymentAt || null,
    email: p.email,
  };
}

export async function consumePendingKey(fs, key) {
  const snap = await fs.get(`mp_pending/${key}`);
  if (!snap.exists) return null;
  await fs.delete(`mp_pending/${key}`);
  return snap.data;
}

export const consumePending = (fs, email) => consumePendingKey(fs, emailKey(email));
