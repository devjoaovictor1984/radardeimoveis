import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import {
  planFromPreapprovalStatus,
  planFromPaymentStatus,
  normalizeEmail,
  emailKey,
} from '../functions/plan-rules.js';
import { verifyWebhookSignature } from '../functions/mp.js';

describe('planFromPreapprovalStatus', () => {
  it('libera premium quando a assinatura está autorizada', () => {
    expect(planFromPreapprovalStatus('authorized')).toBe('premium');
  });

  it('rebaixa para free quando o cliente cancela ou pausa', () => {
    expect(planFromPreapprovalStatus('cancelled')).toBe('free');
    expect(planFromPreapprovalStatus('paused')).toBe('free');
  });

  it('não mexe no plano enquanto o checkout está pendente', () => {
    expect(planFromPreapprovalStatus('pending')).toBeNull();
    expect(planFromPreapprovalStatus(undefined)).toBeNull();
  });
});

describe('planFromPaymentStatus', () => {
  it('libera premium em pagamento aprovado', () => {
    expect(planFromPaymentStatus('approved')).toBe('premium');
  });

  it('rebaixa em estorno e chargeback', () => {
    expect(planFromPaymentStatus('refunded')).toBe('free');
    expect(planFromPaymentStatus('charged_back')).toBe('free');
  });

  it('ignora pagamento apenas pendente ou em análise', () => {
    expect(planFromPaymentStatus('pending')).toBeNull();
    expect(planFromPaymentStatus('in_process')).toBeNull();
  });
});

describe('normalizeEmail / emailKey', () => {
  it('normaliza caixa e espaços', () => {
    expect(normalizeEmail('  Joao@Exemplo.COM ')).toBe('joao@exemplo.com');
  });

  it('gera chave de documento sem caracteres proibidos', () => {
    expect(emailKey('Joao/Victor@exemplo.com')).toBe('joao_victor@exemplo.com');
  });

  it('nunca devolve chave vazia', () => {
    expect(emailKey('')).toBe('_invalido');
    expect(emailKey(null)).toBe('_invalido');
  });
});

describe('verifyWebhookSignature', () => {
  const secret = 'segredo-de-teste';
  const requestId = 'req-abc-123';
  const ts = '1704908010';

  function sign(dataId) {
    const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
    const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
    return `ts=${ts},v1=${v1}`;
  }

  it('aceita uma assinatura correta', () => {
    const dataId = '123456789';
    const result = verifyWebhookSignature({
      signatureHeader: sign(dataId),
      requestId,
      dataId,
      secret,
    });
    expect(result.valid).toBe(true);
  });

  it('normaliza o id para minúsculas quando ele tem letras', () => {
    // O MP assina o id em minúsculas; a notificação pode chegar com maiúsculas.
    const result = verifyWebhookSignature({
      signatureHeader: sign('abc123def'),
      requestId,
      dataId: 'ABC123DEF',
      secret,
    });
    expect(result.valid).toBe(true);
  });

  it('rejeita assinatura de outro segredo', () => {
    const dataId = '123456789';
    const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
    const v1 = crypto.createHmac('sha256', 'outro-segredo').update(manifest).digest('hex');
    const result = verifyWebhookSignature({
      signatureHeader: `ts=${ts},v1=${v1}`,
      requestId,
      dataId,
      secret,
    });
    expect(result.valid).toBe(false);
  });

  it('rejeita quando o id do corpo não é o id assinado', () => {
    const result = verifyWebhookSignature({
      signatureHeader: sign('111'),
      requestId,
      dataId: '999',
      secret,
    });
    expect(result.valid).toBe(false);
  });

  it('rejeita header ausente ou malformado', () => {
    expect(verifyWebhookSignature({ requestId, dataId: '1', secret }).valid).toBe(false);
    expect(
      verifyWebhookSignature({ signatureHeader: 'lixo', requestId, dataId: '1', secret }).valid
    ).toBe(false);
  });

  it('rejeita se o segredo não estiver configurado', () => {
    const result = verifyWebhookSignature({
      signatureHeader: sign('1'),
      requestId,
      dataId: '1',
      secret: '',
    });
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/MP_WEBHOOK_SECRET/);
  });
});
