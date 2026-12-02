/**
 * Texto do status de plano para o painel admin.
 * Só lê os campos que o backend grava (functions/plan-rules.js decide);
 * não recalcula nada. O painel web (public/admin/index.html) tem uma
 * cópia desta função — mantenha as duas iguais.
 */

function fmtDate(iso) {
  const d = new Date(iso || '');
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
}

const ACTIVE = new Set(['authorized', 'approved']);

/**
 * @returns {{ mode: 'auto'|'premium'|'free', text: string, tone: 'ok'|'warn'|'muted' }}
 */
export function describePlan(user = {}) {
  const mpActive = ACTIVE.has(user.mpStatus);
  const next = fmtDate(user.mpNextPaymentAt);

  if (user.planOverride === 'premium') {
    return {
      mode: 'premium',
      tone: 'ok',
      text: mpActive ? 'Premium manual · também paga no Mercado Pago' : 'Premium manual (liberado por você)',
    };
  }
  if (user.planOverride === 'free') {
    return {
      mode: 'free',
      tone: 'warn',
      text: mpActive ? 'Free manual · ATENÇÃO: assinatura ativa no Mercado Pago' : 'Free manual (bloqueado por você)',
    };
  }

  const reason = user.planReason || '';
  if (user.planSource === 'mercadopago' || (user.mpStatus && reason)) {
    switch (reason) {
      case 'active':       return { mode: 'auto', tone: 'ok',    text: `Pago no Mercado Pago · próxima cobrança ${next}` };
      case 'ending':       return { mode: 'auto', tone: 'warn',  text: `Assinatura encerrada · Premium até ${next}` };
      case 'overdue':      return { mode: 'auto', tone: 'warn',  text: `Cobrança de ${next} não entrou · voltou para free` };
      case 'cancelled':    return { mode: 'auto', tone: 'muted', text: 'Assinatura cancelada' };
      case 'paused':       return { mode: 'auto', tone: 'muted', text: 'Assinatura pausada' };
      case 'refunded':
      case 'charged_back': return { mode: 'auto', tone: 'warn',  text: 'Pagamento estornado' };
      default: break;
    }
  }
  if (user.plan === 'premium') {
    return { mode: 'auto', tone: 'ok', text: 'Premium antigo (liberado à mão) · passa a seguir o MP na próxima cobrança' };
  }
  if (user.mpStatus === 'pending') {
    return { mode: 'auto', tone: 'muted', text: 'Abriu o checkout, pagamento ainda não feito' };
  }
  return { mode: 'auto', tone: 'muted', text: 'Sem assinatura' };
}
