import { describe, it, expect } from 'vitest';
import {
  percentile,
  classifyEstimation,
  buildGroupMetrics,
  normalizeItem,
  normalizeGroupKey,
  daysSince,
  formatCurrency,
  formatPercent,
  gatedRowCount,
  ACTIVE_FOR_ANALYSIS,
} from '../report/lib.js';

// ══════════════════════════════════════════════════════════════
//  percentile
// ══════════════════════════════════════════════════════════════
describe('percentile', () => {
  it('retorna 0 para array vazio', () => {
    expect(percentile([], 0.5)).toBe(0);
  });

  it('mediana de array ímpar', () => {
    expect(percentile([1, 3, 5], 0.5)).toBe(3);
  });

  it('mediana de array par (interpolação)', () => {
    expect(percentile([2, 4], 0.5)).toBe(3);
  });

  it('P25 e P75 corretos', () => {
    const arr = [100, 200, 300, 400, 500, 600, 700, 800];
    expect(percentile(arr, 0.25)).toBeCloseTo(275, 0);
    expect(percentile(arr, 0.75)).toBeCloseTo(625, 0);
  });

  it('não muta o array original', () => {
    const arr = [5, 3, 1, 4, 2];
    percentile(arr, 0.5);
    expect(arr).toEqual([5, 3, 1, 4, 2]);
  });
});

// ══════════════════════════════════════════════════════════════
//  classifyEstimation
// ══════════════════════════════════════════════════════════════
describe('classifyEstimation', () => {
  const groupOk = { count: 3, median: 500000 };
  const groupSmall = { count: 1, median: 500000 };

  it('base insuficiente quando count < 2', () => {
    const r = classifyEstimation(0, groupSmall);
    expect(r.tone).toBe('weak');
    expect(r.badgeClass).toBe('badge--weak');
  });

  it('abaixo da faixa quando delta <= -8', () => {
    expect(classifyEstimation(-8, groupOk).tone).toBe('below');
    expect(classifyEstimation(-15, groupOk).tone).toBe('below');
  });

  it('acima da faixa quando delta >= 8', () => {
    expect(classifyEstimation(8, groupOk).tone).toBe('above');
    expect(classifyEstimation(20, groupOk).tone).toBe('above');
  });

  it('dentro da faixa entre -8 e +8 (exclusivo)', () => {
    expect(classifyEstimation(0, groupOk).tone).toBe('range');
    expect(classifyEstimation(-7.9, groupOk).tone).toBe('range');
    expect(classifyEstimation(7.9, groupOk).tone).toBe('range');
  });

  it('retorna base insuficiente se group for null', () => {
    expect(classifyEstimation(0, null).tone).toBe('weak');
  });
});

// ══════════════════════════════════════════════════════════════
//  normalizeItem
// ══════════════════════════════════════════════════════════════
describe('normalizeItem', () => {
  it('preenche campos ausentes com defaults', () => {
    const item = normalizeItem({});
    expect(item.title).toBe('Sem título');
    expect(item.portal).toBe('manual');
    expect(item.status).toBe('active');
    expect(item.history).toEqual([]);
    expect(item.area).toBe(0);
  });

  it('usa priceCurrent preferindo-o sobre price', () => {
    const item = normalizeItem({ priceCurrent: 300000, price: 200000 });
    expect(item.price).toBe(300000);
    expect(item.priceCurrent).toBe(300000);
  });

  it('priceInitial cai para price quando ausente', () => {
    const item = normalizeItem({ priceCurrent: 400000 });
    expect(item.priceInitial).toBe(400000);
  });

  it('herda groupKey de group quando groupKey ausente', () => {
    const item = normalizeItem({ group: 'Apartamento 2Q' });
    expect(item.groupKey).toBe('Apartamento 2Q');
  });

  it('converte area para número', () => {
    const item = normalizeItem({ area: '85' });
    expect(item.area).toBe(85);
  });
});

// ══════════════════════════════════════════════════════════════
//  buildGroupMetrics
// ══════════════════════════════════════════════════════════════
describe('buildGroupMetrics', () => {
  const makeItem = (groupKey, price, status = 'active') => ({
    groupKey, priceCurrent: price, status,
  });

  it('ignora itens sem groupKey', () => {
    const groups = buildGroupMetrics([makeItem('', 100000)]);
    expect(groups).toHaveLength(0);
  });

  it('agrupa por chave normalizada (case-insensitive)', () => {
    const items = [makeItem('Apto', 100000), makeItem('apto', 200000)];
    const groups = buildGroupMetrics(items);
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(2);
  });

  it('count conta apenas ofertas (active, price_changed) — venda não entra no preço pedido', () => {
    const items = [
      makeItem('G1', 100000, 'active'),
      makeItem('G1', 200000, 'removed'),  // não conta
      makeItem('G1', 300000, 'sold'),     // v1.6: venda tem estatística própria
      makeItem('G1', 150000, 'price_changed'),
    ];
    const [g] = buildGroupMetrics(items);
    expect(g.count).toBe(2);   // active + price_changed
    expect(g.total).toBe(4);
    expect(g.prices).not.toContain(300000);
  });

  it('calcula mediana corretamente', () => {
    const items = [100000, 200000, 300000].map((p) => makeItem('G1', p));
    const [g] = buildGroupMetrics(items);
    expect(g.median).toBe(200000);
  });

  it('inclui array prices para o box plot', () => {
    const items = [100000, 300000].map((p) => makeItem('G1', p));
    const [g] = buildGroupMetrics(items);
    expect(Array.isArray(g.prices)).toBe(true);
    expect(g.prices).toHaveLength(2);
  });

  it('min e max corretos', () => {
    const items = [100000, 200000, 500000].map((p) => makeItem('G1', p));
    const [g] = buildGroupMetrics(items);
    expect(g.min).toBe(100000);
    expect(g.max).toBe(500000);
  });
});

// ══════════════════════════════════════════════════════════════
//  normalizeGroupKey
// ══════════════════════════════════════════════════════════════
describe('normalizeGroupKey', () => {
  it('lowercase e trim', () => {
    expect(normalizeGroupKey('  APTO 2Q  ')).toBe('apto 2q');
  });

  it('retorna string vazia para null/undefined', () => {
    expect(normalizeGroupKey(null)).toBe('');
    expect(normalizeGroupKey(undefined)).toBe('');
  });
});

// ══════════════════════════════════════════════════════════════
//  daysSince
// ══════════════════════════════════════════════════════════════
describe('daysSince', () => {
  it('retorna null para string vazia', () => {
    expect(daysSince('')).toBeNull();
  });

  it('retorna 0 para hoje', () => {
    // Data LOCAL (daysSince usa meia-noite local); toISOString() daria o dia
    // seguinte à noite no Brasil, porque é UTC.
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect(daysSince(today)).toBe(0);
  });

  it('retorna o número correto de dias', () => {
    const now = new Date('2026-04-20T12:00:00').getTime();
    expect(daysSince('2026-04-10', now)).toBe(10);
  });

  it('retorna null para data futura', () => {
    const now = new Date('2026-04-20T12:00:00').getTime();
    expect(daysSince('2026-12-31', now)).toBeNull();
  });
});

// ══════════════════════════════════════════════════════════════
//  formatCurrency
// ══════════════════════════════════════════════════════════════
describe('formatCurrency', () => {
  it('formata zero', () => {
    expect(formatCurrency(0)).toContain('0');
  });

  it('retorna — para NaN/null', () => {
    expect(formatCurrency(null)).toBe('—');
    expect(formatCurrency('abc')).toBe('—');
  });

  it('contém R$', () => {
    expect(formatCurrency(500000)).toContain('R$');
  });
});

// ══════════════════════════════════════════════════════════════
//  formatPercent
// ══════════════════════════════════════════════════════════════
describe('formatPercent', () => {
  it('positivo com sinal', () => {
    expect(formatPercent(5.5)).toBe('+5,5%');
  });

  it('negativo sem sinal extra', () => {
    expect(formatPercent(-3.2)).toBe('-3,2%');
  });

  it('sem sinal quando showSign=false', () => {
    expect(formatPercent(5, false)).toBe('5,0%');
  });

  it('retorna — para NaN', () => {
    expect(formatPercent(NaN)).toBe('—');
  });
});

// ══════════════════════════════════════════════════════════════
//  gatedRowCount
// ══════════════════════════════════════════════════════════════
describe('gatedRowCount', () => {
  it('mínimo 2 mesmo para amostra pequena', () => {
    expect(gatedRowCount(1)).toBe(2);
    expect(gatedRowCount(3)).toBe(2);
  });

  it('30% de 10 = 3', () => {
    expect(gatedRowCount(10)).toBe(3);
  });

  it('30% de 20 = 6', () => {
    expect(gatedRowCount(20)).toBe(6);
  });
});

// ══════════════════════════════════════════════════════════════
//  ACTIVE_FOR_ANALYSIS
// ══════════════════════════════════════════════════════════════
describe('ACTIVE_FOR_ANALYSIS', () => {
  it('inclui só ofertas: active e price_changed (vendido fica fora)', () => {
    expect(ACTIVE_FOR_ANALYSIS.has('active')).toBe(true);
    expect(ACTIVE_FOR_ANALYSIS.has('price_changed')).toBe(true);
    expect(ACTIVE_FOR_ANALYSIS.has('sold')).toBe(false);
  });

  it('exclui removed, excluded, paused', () => {
    expect(ACTIVE_FOR_ANALYSIS.has('removed')).toBe(false);
    expect(ACTIVE_FOR_ANALYSIS.has('excluded')).toBe(false);
    expect(ACTIVE_FOR_ANALYSIS.has('paused')).toBe(false);
  });
});
