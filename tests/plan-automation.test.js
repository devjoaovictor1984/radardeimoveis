import { describe, it, expect } from 'vitest';
import {
  GRACE_DAYS,
  subscriptionPlan,
  resolvePlan,
  shouldApplyMpEvent,
  applyMpEvent,
  applyAdminMode,
} from '../functions/plan-rules.js';
import { buildPreapprovalBody } from '../functions/mp.js';
import { describePlan } from '../shared/plan-status.js';
import fs from 'node:fs';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const day = (n) => new Date(NOW + n * 86400000).toISOString();

describe('subscriptionPlan — pagou entra, parou sai', () => {
  it('assinatura ativa e em dia → premium', () => {
    expect(subscriptionPlan({ mpStatus: 'authorized', mpNextPaymentAt: day(20) }, NOW))
      .toEqual({ plan: 'premium', reason: 'active' });
  });

  it('cobrança vencida dentro da tolerância → continua premium', () => {
    expect(subscriptionPlan({ mpStatus: 'authorized', mpNextPaymentAt: day(-(GRACE_DAYS - 1)) }, NOW).plan)
      .toBe('premium');
  });

  it('cobrança vencida além da tolerância (cartão recusado) → free', () => {
    expect(subscriptionPlan({ mpStatus: 'authorized', mpNextPaymentAt: day(-(GRACE_DAYS + 1)) }, NOW))
      .toEqual({ plan: 'free', reason: 'overdue' });
  });

  it('cancelou mas ainda tem período pago → premium até o fim', () => {
    expect(subscriptionPlan({ mpStatus: 'cancelled', mpNextPaymentAt: day(10) }, NOW))
      .toEqual({ plan: 'premium', reason: 'ending' });
  });

  it('cancelou e o período acabou → free', () => {
    expect(subscriptionPlan({ mpStatus: 'cancelled', mpNextPaymentAt: day(-1) }, NOW).plan).toBe('free');
    expect(subscriptionPlan({ mpStatus: 'paused' }, NOW).plan).toBe('free');
  });

  it('estorno corta na hora, mesmo com data futura', () => {
    expect(subscriptionPlan({ mpStatus: 'refunded', mpNextPaymentAt: day(10) }, NOW).plan).toBe('free');
    expect(subscriptionPlan({ mpStatus: 'charged_back' }, NOW).plan).toBe('free');
  });

  it('checkout pendente não decide nada', () => {
    expect(subscriptionPlan({ mpStatus: 'pending' }, NOW)).toBeNull();
    expect(subscriptionPlan({}, NOW)).toBeNull();
  });
});

describe('resolvePlan — decisão manual vence o pagamento', () => {
  it('override premium vence assinatura cancelada', () => {
    expect(resolvePlan({ planOverride: 'premium', mpStatus: 'cancelled' }, NOW))
      .toEqual({ plan: 'premium', source: 'manual', reason: 'override' });
  });

  it('override free vence assinatura ativa', () => {
    expect(resolvePlan({ planOverride: 'free', mpStatus: 'authorized', mpNextPaymentAt: day(5) }, NOW).plan)
      .toBe('free');
  });

  it('premium antigo (liberado à mão, sem MP) é mantido', () => {
    expect(resolvePlan({ plan: 'premium' }, NOW)).toEqual({ plan: 'premium', source: 'legacy', reason: 'legacy' });
  });

  it('premium antigo passa a seguir o MP quando chega notificação', () => {
    expect(resolvePlan({ plan: 'premium', mpStatus: 'cancelled' }, NOW).plan).toBe('free');
  });

  it('sem nada → free', () => {
    expect(resolvePlan({}, NOW).plan).toBe('free');
  });
});

describe('shouldApplyMpEvent — assinatura duplicada não derruba a ativa', () => {
  const paying = { mpPreapprovalId: 'A', mpStatus: 'authorized' };

  it('mesma assinatura sempre aplica', () => {
    expect(shouldApplyMpEvent(paying, { preapprovalId: 'A', status: 'cancelled' })).toBe(true);
  });

  it('checkout novo abandonado (pending) é ignorado', () => {
    expect(shouldApplyMpEvent(paying, { preapprovalId: 'B', status: 'pending' })).toBe(false);
  });

  it('cancelar uma assinatura velha é ignorado', () => {
    expect(shouldApplyMpEvent(paying, { preapprovalId: 'B', status: 'cancelled' })).toBe(false);
  });

  it('outra assinatura ativa substitui', () => {
    expect(shouldApplyMpEvent(paying, { preapprovalId: 'B', status: 'authorized' })).toBe(true);
  });

  it('sem assinatura ativa, qualquer evento aplica', () => {
    expect(shouldApplyMpEvent({ mpPreapprovalId: 'A', mpStatus: 'cancelled' }, { preapprovalId: 'B', status: 'pending' })).toBe(true);
    expect(shouldApplyMpEvent({}, { status: 'approved' })).toBe(true);
  });

  it('evento sem status é ignorado', () => {
    expect(shouldApplyMpEvent({}, {})).toBe(false);
  });
});

describe('applyMpEvent', () => {
  it('pagou → premium com dados da assinatura', () => {
    const patch = applyMpEvent({ plan: 'free' }, {
      status: 'authorized', preapprovalId: 123, nextPaymentAt: day(30), email: ' Cliente@X.com ',
    }, NOW);
    expect(patch).toMatchObject({
      plan: 'premium', planSource: 'mercadopago', planReason: 'active',
      mpStatus: 'authorized', mpPreapprovalId: '123', mpPayerEmail: 'cliente@x.com',
    });
  });

  it('pagamento chega para quem está fixado em free → continua free', () => {
    const patch = applyMpEvent({ plan: 'free', planOverride: 'free' }, { status: 'authorized', preapprovalId: 'A' }, NOW);
    expect(patch.plan).toBe('free');
    expect(patch.mpStatus).toBe('authorized');   // mas registra que ele paga
  });

  it('pending não rebaixa quem já é premium antigo', () => {
    const patch = applyMpEvent({ plan: 'premium' }, { status: 'pending', preapprovalId: 'B' }, NOW);
    expect(patch.plan).toBe('premium');
  });
});

describe('applyAdminMode', () => {
  it('fixa premium e free', () => {
    expect(applyAdminMode({}, 'premium', NOW)).toMatchObject({ plan: 'premium', planOverride: 'premium' });
    expect(applyAdminMode({ mpStatus: 'authorized' }, 'free', NOW)).toMatchObject({ plan: 'free', planOverride: 'free' });
  });

  it('auto volta a seguir o MP', () => {
    const user = { planOverride: 'free', mpStatus: 'authorized', mpNextPaymentAt: day(10) };
    expect(applyAdminMode(user, 'auto', NOW)).toMatchObject({ plan: 'premium', planOverride: null, planReason: 'active' });
  });

  it('auto sem assinatura nenhuma → free (inclusive premium antigo)', () => {
    expect(applyAdminMode({ plan: 'premium', planOverride: 'premium' }, 'auto', NOW).plan).toBe('free');
  });

  it('modo inválido lança erro', () => {
    expect(() => applyAdminMode({}, 'vip', NOW)).toThrow();
  });
});

describe('buildPreapprovalBody — checkout sem card_token_id', () => {
  const plan = {
    reason: 'Radar Premium',
    auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: 49.9, currency_id: 'BRL' },
  };

  it('copia valor e frequência do plano e não manda preapproval_plan_id', () => {
    const body = buildPreapprovalBody(plan, { payerEmail: 'a@b.com', externalReference: 'uid1', backUrl: 'https://x' });
    expect(body).toEqual({
      reason: 'Radar Premium',
      external_reference: 'uid1',
      payer_email: 'a@b.com',
      back_url: 'https://x',
      auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: 49.9, currency_id: 'BRL' },
      status: 'pending',
    });
    expect(body).not.toHaveProperty('preapproval_plan_id');
  });

  it('recusa plano incompleto', () => {
    expect(() => buildPreapprovalBody({}, {})).toThrow();
  });
});

describe('describePlan (painel admin)', () => {
  it('mostra o modo certo', () => {
    expect(describePlan({ planOverride: 'premium' }).mode).toBe('premium');
    expect(describePlan({ planOverride: 'free' }).mode).toBe('free');
    expect(describePlan({ plan: 'premium' }).mode).toBe('auto');
  });

  it('avisa quando está fixado free mas paga', () => {
    expect(describePlan({ planOverride: 'free', mpStatus: 'authorized' }).text).toMatch(/ATENÇÃO/);
  });

  it('mostra a próxima cobrança de quem paga', () => {
    const d = describePlan({ planSource: 'mercadopago', planReason: 'active', mpStatus: 'authorized', mpNextPaymentAt: '2027-01-10T12:00:00Z' });
    expect(d.text).toMatch(/próxima cobrança 10\/01\/2027/);
  });

  it('a cópia do painel web é idêntica à da extensão', () => {
    const shared = fs.readFileSync(new URL('../shared/plan-status.js', import.meta.url), 'utf8');
    const web = fs.readFileSync(new URL('../public/admin/index.html', import.meta.url), 'utf8');
    const body = (src) => {
      const start = src.indexOf('function describePlan');
      const end = src.indexOf("return { mode: 'auto', tone: 'muted', text: 'Sem assinatura' };", start);
      return src.slice(start, end).replace(/^export /m, '').replace(/,(\s*[}\]])/g, '$1').replace(/\s+/g, ' ');
    };
    expect(body(web)).toBe(body(shared));
  });
});
