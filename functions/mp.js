/**
 * ════════════════════════════════════════════════════════
 *  Cliente da API do Mercado Pago + validação de webhook
 * ════════════════════════════════════════════════════════
 */
import crypto from 'node:crypto';

const MP_API = 'https://api.mercadopago.com';

/** GET autenticado na API do MP. Retorna null em 404. */
async function mpGet(path, accessToken) {
  const res = await fetch(`${MP_API}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`MP GET ${path} → HTTP ${res.status} ${body.slice(0, 300)}`);
  }
  return res.json();
}

export function getPreapproval(id, accessToken) {
  return mpGet(`/preapproval/${encodeURIComponent(id)}`, accessToken);
}

export function getAuthorizedPayment(id, accessToken) {
  return mpGet(`/authorized_payments/${encodeURIComponent(id)}`, accessToken);
}

export function getPayment(id, accessToken) {
  return mpGet(`/v1/payments/${encodeURIComponent(id)}`, accessToken);
}

export function getPreapprovalPlan(id, accessToken) {
  return mpGet(`/preapproval_plan/${encodeURIComponent(id)}`, accessToken);
}

/**
 * Monta o corpo da assinatura a partir do plano cadastrado no MP.
 *
 * Por que não mandar só `preapproval_plan_id`: com ele, a API exige o
 * cartão já tokenizado (card_token_id) — serve para checkout transparente,
 * não para gerar um link. Sem o plano, com auto_recurring próprio e
 * status 'pending', o MP devolve o init_point do checkout normal.
 * Valor, frequência e nome vêm do plano: mudou o preço no painel do MP,
 * muda aqui também, sem deploy.
 */
export function buildPreapprovalBody(plan, { payerEmail, externalReference, backUrl }) {
  const ar = plan?.auto_recurring || {};
  if (!ar.transaction_amount || !ar.frequency || !ar.frequency_type) {
    throw new Error('plano do MP sem auto_recurring completo');
  }
  const autoRecurring = {
    frequency: ar.frequency,
    frequency_type: ar.frequency_type,
    transaction_amount: ar.transaction_amount,
    currency_id: ar.currency_id || 'BRL',
  };
  if (ar.free_trial) autoRecurring.free_trial = ar.free_trial;
  return {
    reason: plan.reason || 'Radar de Imóveis Premium',
    external_reference: externalReference,
    payer_email: payerEmail,
    back_url: backUrl,
    auto_recurring: autoRecurring,
    status: 'pending',
  };
}

/**
 * Cria uma assinatura já carimbando o uid do usuário em external_reference —
 * é isso que permite o webhook saber exatamente de quem é o pagamento,
 * sem depender do e-mail. Retorna { id, init_point, ... }.
 */
export async function createPreapproval(body, accessToken) {
  const res = await fetch(`${MP_API}/preapproval`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`MP POST /preapproval → HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return res.json();
}

/**
 * Valida a assinatura HMAC do webhook (header x-signature).
 *
 * Formato do header: `ts=1704908010,v1=<hmac-sha256>`
 * Manifesto assinado: `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`
 *
 * Retorna { valid: boolean, reason?: string }.
 */
export function verifyWebhookSignature({ signatureHeader, requestId, dataId, secret }) {
  if (!secret) return { valid: false, reason: 'MP_WEBHOOK_SECRET não configurado' };
  if (!signatureHeader) return { valid: false, reason: 'header x-signature ausente' };

  const parts = Object.fromEntries(
    String(signatureHeader)
      .split(',')
      .map((p) => p.split('=').map((s) => s.trim()))
      .filter((p) => p.length === 2)
  );
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1) return { valid: false, reason: 'x-signature malformado' };

  // O MP normaliza o id para minúsculas quando ele contém letras.
  const id = /[a-zA-Z]/.test(String(dataId)) ? String(dataId).toLowerCase() : String(dataId);
  const manifest = `id:${id};request-id:${requestId || ''};ts:${ts};`;

  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');

  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(v1), 'utf8');
  if (a.length !== b.length) return { valid: false, reason: 'assinatura não confere' };
  if (!crypto.timingSafeEqual(a, b)) return { valid: false, reason: 'assinatura não confere' };

  return { valid: true };
}
