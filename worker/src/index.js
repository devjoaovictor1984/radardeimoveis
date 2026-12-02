/**
 * ════════════════════════════════════════════════════════
 *  Radar de Imóveis — backend de assinaturas (Cloudflare Worker)
 * ════════════════════════════════════════════════════════
 *  Mesmo comportamento de functions/index.js, sem precisar do plano
 *  Blaze do Firebase: o Worker fala com o Firestore pela API REST
 *  usando a conta de serviço do projeto.
 *
 *  POST /mp/webhook       ← Mercado Pago notifica aqui
 *  POST /api/claim-plan   ← extensão: "meu plano mudou?"
 *  POST /api/checkout     ← link de assinatura com o uid embutido
 *  POST /api/admin-plan   ← painel admin: auto / premium / free / vincular
 *  cron diário            ← reconfere todas as assinaturas no MP
 *
 *  Segredos (npx wrangler secret put NOME):
 *    MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET, FIREBASE_SERVICE_ACCOUNT
 */
import {
  getPreapproval,
  getAuthorizedPayment,
  getPayment,
  getPreapprovalPlan,
  buildPreapprovalBody,
  createPreapproval,
  verifyWebhookSignature,
} from '../../functions/mp.js';
import { PLAN_FREE, OVERRIDE_MODES, normalizeEmail } from '../../functions/plan-rules.js';
import { serviceAccountToken, verifyIdToken } from './google.js';
import { createFirestore } from './firestore.js';
import {
  findUser,
  applyEventToUser,
  applyAdminModeToUser,
  savePending,
  pendingToEvent,
  consumePending,
  consumePendingKey,
} from './store.js';

const log = (msg, data = {}) => console.log(JSON.stringify({ msg, ...data }));

function firestoreFor(env) {
  return createFirestore({
    projectId: env.FIREBASE_PROJECT_ID,
    getToken: () => serviceAccountToken(env.FIREBASE_SERVICE_ACCOUNT),
  });
}

// ── HTTP ────────────────────────────────────────────────────────

function corsHeaders(request) {
  const origin = request.headers.get('origin') || '';
  const headers = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '3600',
  };
  if (origin.startsWith('chrome-extension://') || origin === 'https://radar-de-imoveis.web.app') {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

const json = (request, status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', ...corsHeaders(request) },
});
const text = (status, body) => new Response(body, { status });

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

async function authenticate(request, env) {
  const m = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  try {
    return await verifyIdToken(m[1], env.FIREBASE_PROJECT_ID);
  } catch (err) {
    log('idToken inválido', { message: err?.message });
    return null;
  }
}

// ── Estado real no Mercado Pago ─────────────────────────────────

function eventFromPreapproval(pre, fallback = {}) {
  return {
    status: pre.status,
    email: pre.payer_email || fallback.email || null,
    uid: pre.external_reference || fallback.uid || null,
    preapprovalId: pre.id,
    nextPaymentAt: pre.next_payment_date || null,
  };
}

async function resolveEvent({ type, id }, token) {
  if (type === 'preapproval' || type === 'subscription_preapproval') {
    const pre = await getPreapproval(id, token);
    return pre ? eventFromPreapproval(pre) : null;
  }
  if (type === 'subscription_authorized_payment' || type === 'authorized_payment') {
    const ap = await getAuthorizedPayment(id, token);
    if (!ap?.preapproval_id) return null;
    const pre = await getPreapproval(ap.preapproval_id, token);
    return pre ? eventFromPreapproval(pre) : null;
  }
  if (type === 'payment') {
    const pay = await getPayment(id, token);
    if (!pay) return null;
    const linked = pay.metadata?.preapproval_id;
    if (linked) {
      const pre = await getPreapproval(linked, token);
      if (pre) return eventFromPreapproval(pre, { email: pay.payer?.email, uid: pay.external_reference });
    }
    return {
      status: pay.status,
      email: pay.payer?.email || null,
      uid: pay.external_reference || null,
      preapprovalId: null,
      nextPaymentAt: null,
    };
  }
  return null;
}

async function deliverEvent(fs, event, raw) {
  // external_reference só é preenchido pelo nosso checkout → uid confiável.
  if (event.uid) return { result: 'ok', uid: event.uid, ...(await applyEventToUser(fs, event.uid, event)) };
  const user = await findUser(fs, { email: event.email });
  if (user) return { result: 'ok', uid: user.uid, ...(await applyEventToUser(fs, user.uid, event)) };
  if (!event.email) return { result: 'no-owner' };
  await savePending(fs, event.email, event, raw);
  return { result: 'pending' };
}

// ── Rotas ───────────────────────────────────────────────────────

async function handleWebhook(request, env) {
  const url = new URL(request.url);
  const body = await readJson(request);
  const q = url.searchParams;
  const type = body.type || body.topic || q.get('type') || q.get('topic') || '';
  const id = body.data?.id || q.get('data.id') || body.id || q.get('id') || '';
  if (!id) return text(200, 'ignored');

  const check = verifyWebhookSignature({
    signatureHeader: request.headers.get('x-signature'),
    requestId: request.headers.get('x-request-id'),
    dataId: id,
    secret: env.MP_WEBHOOK_SECRET,
  });
  if (!check.valid) {
    log('webhook: assinatura rejeitada', { reason: check.reason, type, id });
    return text(401, 'invalid signature');
  }

  try {
    const event = await resolveEvent({ type, id }, env.MP_ACCESS_TOKEN);
    if (!event?.status) return text(200, 'no-op');
    const out = await deliverEvent(firestoreFor(env), event, { type, id });
    log('webhook processado', { type, id, status: event.status, result: out.result, uid: out.uid, plan: out.plan });
    return text(200, out.result);
  } catch (err) {
    log('webhook: falha', { type, id, message: err?.message });
    return text(500, 'error'); // o MP reenvia
  }
}

async function handleClaim(request, env, user) {
  const fs = firestoreFor(env);
  const email = normalizeEmail(user.email);
  const pending = email ? await consumePending(fs, email) : null;
  if (pending?.status) {
    const r = await applyEventToUser(fs, user.uid, pendingToEvent(pending));
    return json(request, 200, { plan: r.plan, claimed: true });
  }
  const snap = await fs.get(`users/${user.uid}`);
  return json(request, 200, { plan: snap.data.plan || PLAN_FREE, claimed: false });
}

let cachedPlan = null;
let cachedPlanAt = 0;

async function handleCheckout(request, env, user) {
  try {
    if (!cachedPlan || Date.now() - cachedPlanAt > 10 * 60 * 1000) {
      cachedPlan = await getPreapprovalPlan(env.MP_PREAPPROVAL_PLAN_ID, env.MP_ACCESS_TOKEN);
      if (!cachedPlan) throw new Error('plano do MP não encontrado');
      cachedPlanAt = Date.now();
    }
    const pre = await createPreapproval(buildPreapprovalBody(cachedPlan, {
      payerEmail: normalizeEmail(user.email),
      externalReference: user.uid,
      backUrl: env.CHECKOUT_BACK_URL,
    }), env.MP_ACCESS_TOKEN);
    const url = pre.init_point || pre.sandbox_init_point;
    if (!url) throw new Error('MP não devolveu init_point');
    log('checkout criado', { uid: user.uid, preapprovalId: pre.id });
    return json(request, 200, { url, preapprovalId: pre.id });
  } catch (err) {
    log('checkout: falha', { uid: user.uid, message: err?.message });
    return json(request, 502, { error: 'Falha ao gerar link de assinatura' });
  }
}

async function handleAdmin(request, env, user) {
  const fs = firestoreFor(env);
  const me = await fs.get(`users/${user.uid}`);
  if (me.data.role !== 'admin') return json(request, 403, { error: 'Somente admin' });

  const { action, uid, mode, pendingKey } = await readJson(request);
  if (!uid || typeof uid !== 'string' || uid.includes('/')) return json(request, 400, { error: 'uid obrigatório' });

  if (action === 'set-mode') {
    if (mode !== 'auto' && !OVERRIDE_MODES.has(mode)) return json(request, 400, { error: 'modo inválido' });
    const written = await applyAdminModeToUser(fs, uid, mode, user.email);
    return json(request, 200, { ok: true, user: written });
  }

  if (action === 'link-pending') {
    if (!pendingKey || String(pendingKey).includes('/')) return json(request, 400, { error: 'pendingKey inválida' });
    const target = await fs.get(`users/${uid}`);
    if (!target.exists) return json(request, 404, { error: 'usuário não encontrado' });
    const pending = await consumePendingKey(fs, String(pendingKey));
    if (!pending) return json(request, 404, { error: 'pendência não encontrada' });
    const r = await applyEventToUser(fs, uid, pendingToEvent(pending));
    log('pagamento vinculado pelo admin', { uid, email: pending.email, by: user.email });
    return json(request, 200, { ok: true, plan: r.plan });
  }

  if (action === 'refresh') {
    const snap = await fs.get(`users/${uid}`);
    const preId = snap.data.mpPreapprovalId;
    if (!preId) return json(request, 404, { error: 'usuário sem assinatura vinculada' });
    const pre = await getPreapproval(preId, env.MP_ACCESS_TOKEN);
    if (!pre) return json(request, 404, { error: 'assinatura não encontrada no MP' });
    const r = await applyEventToUser(fs, uid, eventFromPreapproval(pre));
    return json(request, 200, { ok: true, plan: r.plan, status: pre.status });
  }

  return json(request, 400, { error: 'ação inválida' });
}

const AUTH_ROUTES = {
  '/api/claim-plan': handleClaim,
  '/api/checkout': handleCheckout,
  '/api/admin-plan': handleAdmin,
};

export async function reconcile(env) {
  const fs = firestoreFor(env);
  const users = await fs.query('users', 'mpPreapprovalId', 'GREATER_THAN', '');
  let changed = 0;
  let failed = 0;
  for (const u of users) {
    try {
      const pre = await getPreapproval(u.data.mpPreapprovalId, env.MP_ACCESS_TOKEN);
      if (!pre) continue;
      const r = await applyEventToUser(fs, u.id, eventFromPreapproval(pre));
      if (r.applied && r.plan !== r.previousPlan) changed += 1;
    } catch (err) {
      failed += 1;
      log('reconcile: falha num usuário', { uid: u.id, message: err?.message });
    }
  }
  log('reconcile concluído', { total: users.length, changed, failed });
  return { total: users.length, changed, failed };
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === '/mp/webhook') {
      return request.method === 'POST' ? handleWebhook(request, env) : text(405, 'Method Not Allowed');
    }

    const handler = AUTH_ROUTES[pathname];
    if (!handler) return pathname === '/' ? text(200, 'radar-imoveis-api ok') : text(404, 'not found');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (request.method !== 'POST') return json(request, 405, { error: 'Method Not Allowed' });

    const user = await authenticate(request, env);
    if (!user) return json(request, 401, { error: 'Não autenticado' });
    try {
      return await handler(request, env, user);
    } catch (err) {
      log('erro na rota', { pathname, message: err?.message });
      return json(request, 500, { error: 'falha interna' });
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(reconcile(env));
  },
};
