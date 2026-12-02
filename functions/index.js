/**
 * ════════════════════════════════════════════════════════
 *  Radar de Imóveis — backend de assinaturas
 * ════════════════════════════════════════════════════════
 *
 *  mpWebhook      POST /mp/webhook       ← Mercado Pago notifica aqui
 *  claimPlan      POST /api/claim-plan   ← extensão pergunta "meu plano mudou?"
 *  createCheckout POST /api/checkout     ← gera link de assinatura com uid embutido
 *  adminPlan      POST /api/admin-plan   ← painel admin: manual / automático / vincular
 *  reconcilePlans (agendada, todo dia)   ← confere todas as assinaturas no MP
 *
 *  Sistema autogerenciável:
 *   - pagou            → webhook grava premium na hora
 *   - parou de pagar   → webhook (cancelou/pausou) ou a conferência diária
 *                        (cobrança vencida há mais de GRACE_DAYS) grava free
 *   - decisão manual   → planOverride vence o pagamento até o admin
 *                        voltar para "Automático"
 *
 *  Configuração (uma vez):
 *    firebase functions:secrets:set MP_ACCESS_TOKEN
 *    firebase functions:secrets:set MP_WEBHOOK_SECRET
 *  Ver functions/README.md para o passo a passo completo.
 */
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret, defineString } from 'firebase-functions/params';
import { setGlobalOptions } from 'firebase-functions/v2';
import { logger } from 'firebase-functions';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

import {
  getPreapproval,
  getAuthorizedPayment,
  getPayment,
  getPreapprovalPlan,
  buildPreapprovalBody,
  createPreapproval,
  verifyWebhookSignature,
} from './mp.js';
import { PLAN_FREE, OVERRIDE_MODES } from './plan-rules.js';
import {
  db,
  findUser,
  applyEventToUser,
  applyAdminModeToUser,
  savePending,
  pendingToEvent,
  consumePending,
  consumePendingKey,
  normalizeEmail,
} from './users.js';

initializeApp();
setGlobalOptions({ region: 'southamerica-east1', maxInstances: 10 });

const MP_ACCESS_TOKEN = defineSecret('MP_ACCESS_TOKEN');
const MP_WEBHOOK_SECRET = defineSecret('MP_WEBHOOK_SECRET');

const MP_PLAN_ID = defineString('MP_PREAPPROVAL_PLAN_ID', {
  default: '43f4ef735ea34f9bb52ca6ecbe5424ab',
  description: 'preapproval_plan_id do plano Premium no Mercado Pago (preço e frequência vêm dele)',
});
const CHECKOUT_BACK_URL = defineString('CHECKOUT_BACK_URL', {
  default: 'https://radar-de-imoveis.web.app/assinatura-confirmada.html',
  description: 'Página de retorno após o checkout do Mercado Pago',
});

// ── CORS ────────────────────────────────────────────────────────
// As chamadas vêm do side panel (origem chrome-extension://<id>) ou do
// painel admin no próprio Hosting, e carregam um Bearer token — sem
// cookies, então refletir essas origens é seguro.
function applyCors(req, res) {
  const origin = req.get('origin') || '';
  if (origin.startsWith('chrome-extension://') || origin === 'https://radar-de-imoveis.web.app') {
    res.set('Access-Control-Allow-Origin', origin);
  }
  res.set('Vary', 'Origin');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Max-Age', '3600');
}

/** Valida o Bearer <idToken> do Firebase. Retorna o token decodificado ou null. */
async function authenticate(req) {
  const header = req.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    return await getAuth().verifyIdToken(match[1]);
  } catch (err) {
    logger.warn('[auth] idToken inválido', { message: err?.message });
    return null;
  }
}

/** Preflight + método + login. Retorna o token decodificado ou null (resposta já enviada). */
async function guard(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return null;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return null;
  }
  const decoded = await authenticate(req);
  if (!decoded) {
    res.status(401).json({ error: 'Não autenticado' });
    return null;
  }
  return decoded;
}

// ════════════════════════════════════════════════════════════════
//  Leitura do estado real no Mercado Pago
// ════════════════════════════════════════════════════════════════

function eventFromPreapproval(pre, fallback = {}) {
  return {
    status: pre.status,
    email: pre.payer_email || fallback.email || null,
    uid: pre.external_reference || fallback.uid || null,
    preapprovalId: pre.id,
    nextPaymentAt: pre.next_payment_date || null,
  };
}

/**
 * Descobre, a partir da notificação, qual assinatura/pagamento mudou e
 * devolve { status, email, uid, preapprovalId, nextPaymentAt } — ou null
 * se o evento não diz respeito a uma assinatura/pagamento.
 * Sempre consulta a API: a notificação em si não é confiável.
 */
async function resolveEvent({ type, id }, accessToken) {
  if (type === 'preapproval' || type === 'subscription_preapproval') {
    const pre = await getPreapproval(id, accessToken);
    return pre ? eventFromPreapproval(pre) : null;
  }

  // Cobrança recorrente: a verdade sobre o plano está na assinatura.
  if (type === 'subscription_authorized_payment' || type === 'authorized_payment') {
    const ap = await getAuthorizedPayment(id, accessToken);
    if (!ap?.preapproval_id) return null;
    const pre = await getPreapproval(ap.preapproval_id, accessToken);
    return pre ? eventFromPreapproval(pre) : null;
  }

  if (type === 'payment') {
    const pay = await getPayment(id, accessToken);
    if (!pay) return null;
    const linked = pay.metadata?.preapproval_id;
    if (linked) {
      const pre = await getPreapproval(linked, accessToken);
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

/** Entrega o evento ao usuário certo, ou guarda em mp_pending. */
async function deliverEvent(event, raw) {
  // external_reference só é preenchido pelo nosso checkout → uid confiável,
  // mesmo que o documento ainda não exista.
  if (event.uid) {
    const r = await applyEventToUser(event.uid, event);
    return { result: 'ok', uid: event.uid, ...r };
  }
  const user = await findUser({ email: event.email });
  if (user) {
    const r = await applyEventToUser(user.uid, event);
    return { result: 'ok', uid: user.uid, ...r };
  }
  if (!event.email) return { result: 'no-owner' };
  await savePending(event.email, event, raw);
  return { result: 'pending' };
}

// ════════════════════════════════════════════════════════════════
//  Webhook do Mercado Pago
// ════════════════════════════════════════════════════════════════
//  Sem deduplicação de propósito: cada notificação reconsulta o estado
//  atual no MP e recalcula o plano, então processar duas vezes dá o
//  mesmo resultado. (Deduplicar por tipo+id+ação perdia mudanças reais:
//  "updated → authorized" e depois "updated → cancelled" têm a mesma chave.)

export const mpWebhook = onRequest(
  { secrets: [MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET], cors: false },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).send('Method Not Allowed');
      return;
    }

    const body = req.body || {};
    // O MP manda os dados ora no corpo, ora na query string.
    const type = body.type || body.topic || req.query.type || req.query.topic || '';
    const id = body.data?.id || req.query['data.id'] || body.id || req.query.id || '';

    if (!id) {
      logger.info('[webhook] notificação sem id, ignorada', { type });
      res.status(200).send('ignored');
      return;
    }

    const check = verifyWebhookSignature({
      signatureHeader: req.get('x-signature'),
      requestId: req.get('x-request-id'),
      dataId: id,
      secret: MP_WEBHOOK_SECRET.value(),
    });
    if (!check.valid) {
      logger.error('[webhook] assinatura rejeitada', { reason: check.reason, type, id });
      res.status(401).send('invalid signature');
      return;
    }

    try {
      const event = await resolveEvent({ type, id }, MP_ACCESS_TOKEN.value());
      if (!event?.status) {
        logger.info('[webhook] evento sem efeito', { type, id });
        res.status(200).send('no-op');
        return;
      }
      const out = await deliverEvent(event, { type, id, action: body.action || null });
      logger.info('[webhook] processado', { type, id, status: event.status, ...out });
      res.status(200).send(out.result);
    } catch (err) {
      logger.error('[webhook] falha ao processar', { type, id, message: err?.message, stack: err?.stack });
      // 500 faz o MP reenviar — é o que queremos numa falha transitória.
      res.status(500).send('error');
    }
  }
);

// ════════════════════════════════════════════════════════════════
//  claimPlan — a extensão chama após o login e ao abrir o painel
// ════════════════════════════════════════════════════════════════

export const claimPlan = onRequest({ cors: false }, async (req, res) => {
  const decoded = await guard(req, res);
  if (!decoded) return;

  try {
    const uid = decoded.uid;
    const email = normalizeEmail(decoded.email);

    // Pendência gravada pelo webhook antes deste usuário existir.
    const pending = email ? await consumePending(email) : null;
    if (pending?.status) {
      const r = await applyEventToUser(uid, pendingToEvent(pending));
      res.json({ plan: r.plan, claimed: true });
      return;
    }

    const snap = await db().collection('users').doc(uid).get();
    res.json({ plan: snap.data()?.plan || PLAN_FREE, claimed: false });
  } catch (err) {
    logger.error('[claimPlan] falha', { message: err?.message });
    res.status(500).json({ error: 'Falha ao consultar plano' });
  }
});

// ════════════════════════════════════════════════════════════════
//  createCheckout — link de assinatura já vinculado ao uid
// ════════════════════════════════════════════════════════════════

let cachedPlan = null;
let cachedPlanAt = 0;

async function premiumPlan(accessToken) {
  if (cachedPlan && Date.now() - cachedPlanAt < 10 * 60 * 1000) return cachedPlan;
  const plan = await getPreapprovalPlan(MP_PLAN_ID.value(), accessToken);
  if (!plan) throw new Error('plano do MP não encontrado');
  cachedPlan = plan;
  cachedPlanAt = Date.now();
  return plan;
}

export const createCheckout = onRequest(
  { secrets: [MP_ACCESS_TOKEN], cors: false },
  async (req, res) => {
    const decoded = await guard(req, res);
    if (!decoded) return;

    try {
      const token = MP_ACCESS_TOKEN.value();
      const plan = await premiumPlan(token);
      const pre = await createPreapproval(
        buildPreapprovalBody(plan, {
          payerEmail: normalizeEmail(decoded.email),
          externalReference: decoded.uid,
          backUrl: CHECKOUT_BACK_URL.value(),
        }),
        token
      );

      const url = pre.init_point || pre.sandbox_init_point;
      if (!url) throw new Error('MP não devolveu init_point');

      logger.info('[checkout] assinatura criada', { uid: decoded.uid, preapprovalId: pre.id });
      res.json({ url, preapprovalId: pre.id });
    } catch (err) {
      // A extensão cai no link estático do plano quando isso falha.
      logger.error('[checkout] falha ao criar assinatura', { uid: decoded.uid, message: err?.message });
      res.status(502).json({ error: 'Falha ao gerar link de assinatura' });
    }
  }
);

// ════════════════════════════════════════════════════════════════
//  adminPlan — decisões manuais do admin
// ════════════════════════════════════════════════════════════════
//  { action: 'set-mode',     uid, mode: 'premium' | 'free' | 'auto' }
//  { action: 'link-pending', uid, pendingKey }   pagamento órfão → conta
//  { action: 'refresh',      uid }               reconsulta o MP agora

async function isAdminUid(uid) {
  const snap = await db().collection('users').doc(uid).get();
  return snap.data()?.role === 'admin';
}

export const adminPlan = onRequest(
  { secrets: [MP_ACCESS_TOKEN], cors: false },
  async (req, res) => {
    const decoded = await guard(req, res);
    if (!decoded) return;
    if (!(await isAdminUid(decoded.uid))) {
      res.status(403).json({ error: 'Somente admin' });
      return;
    }

    const { action, uid, mode, pendingKey } = req.body || {};
    if (!uid || typeof uid !== 'string') {
      res.status(400).json({ error: 'uid obrigatório' });
      return;
    }

    try {
      if (action === 'set-mode') {
        if (mode !== 'auto' && !OVERRIDE_MODES.has(mode)) {
          res.status(400).json({ error: 'modo inválido' });
          return;
        }
        const written = await applyAdminModeToUser(uid, mode, decoded.email);
        res.json({ ok: true, user: written });
        return;
      }

      if (action === 'link-pending') {
        const pending = pendingKey ? await consumePendingKey(String(pendingKey)) : null;
        if (!pending) {
          res.status(404).json({ error: 'pendência não encontrada' });
          return;
        }
        // Grava o e-mail do pagador no usuário: as próximas cobranças
        // dessa assinatura acham a conta sozinhas.
        const r = await applyEventToUser(uid, pendingToEvent(pending));
        logger.info('[admin] pagamento vinculado', { uid, email: pending.email, by: decoded.email });
        res.json({ ok: true, plan: r.plan });
        return;
      }

      if (action === 'refresh') {
        const snap = await db().collection('users').doc(uid).get();
        const preId = snap.data()?.mpPreapprovalId;
        if (!preId) {
          res.status(404).json({ error: 'usuário sem assinatura vinculada' });
          return;
        }
        const pre = await getPreapproval(preId, MP_ACCESS_TOKEN.value());
        if (!pre) {
          res.status(404).json({ error: 'assinatura não encontrada no MP' });
          return;
        }
        const r = await applyEventToUser(uid, eventFromPreapproval(pre));
        res.json({ ok: true, plan: r.plan, status: pre.status });
        return;
      }

      res.status(400).json({ error: 'ação inválida' });
    } catch (err) {
      logger.error('[admin] falha', { action, uid, message: err?.message });
      res.status(500).json({ error: err?.message || 'falha' });
    }
  }
);

// ════════════════════════════════════════════════════════════════
//  reconcilePlans — conferência diária
// ════════════════════════════════════════════════════════════════
//  Rede de segurança do webhook: se uma notificação se perder, ou se a
//  cobrança simplesmente não entrar (cartão recusado, sem cancelamento),
//  o plano é corrigido em até 24 h. Também é quem encerra o "Premium até
//  o fim do período pago" de quem cancelou.

export const reconcilePlans = onSchedule(
  {
    schedule: 'every day 04:00',
    timeZone: 'America/Sao_Paulo',
    secrets: [MP_ACCESS_TOKEN],
    timeoutSeconds: 540,
  },
  async () => {
    const token = MP_ACCESS_TOKEN.value();
    const snap = await db().collection('users').where('mpPreapprovalId', '>', '').get();
    let changed = 0;
    let failed = 0;

    for (const doc of snap.docs) {
      try {
        const pre = await getPreapproval(doc.data().mpPreapprovalId, token);
        if (!pre) continue;
        const r = await applyEventToUser(doc.id, eventFromPreapproval(pre));
        if (r.applied && r.plan !== r.previousPlan) changed += 1;
      } catch (err) {
        failed += 1;
        logger.error('[reconcile] falha num usuário', { uid: doc.id, message: err?.message });
      }
    }
    logger.info('[reconcile] concluído', { total: snap.size, changed, failed });
  }
);
