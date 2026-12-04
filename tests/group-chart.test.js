import { describe, it, expect } from 'vitest';
import { buildGroupChartData, buildMonthlyTrend, chartKind, priceTimeline } from '../shared/group-chart.js';
import { renderGroupChart } from '../sidepanel/group-chart-view.js';

const NOW = new Date('2026-12-03T12:00:00Z');
const item = (id, extra) => ({ id, title: `Apto ${id}`, area: 100, priceCurrent: 600000, status: 'active', recordDate: '2026-10-01', ...extra });

describe('chartKind', () => {
  it('separa anúncio, vendido e fora do ar; desconsiderado não entra', () => {
    expect(chartKind({ status: 'price_changed' })).toBe('offer');
    expect(chartKind({})).toBe('offer');
    expect(chartKind({ status: 'sold' })).toBe('sold');
    expect(chartKind({ status: 'removed' })).toBe('off');
    expect(chartKind({ status: 'excluded' })).toBeNull();
  });
});

describe('priceTimeline', () => {
  it('primeiro preço, mudanças e preço atual em ordem', () => {
    const line = priceTimeline(item('a', {
      priceInitial: 650000,
      priceCurrent: 610000,
      updatedAt: '2026-11-20',
      history: [
        { type: 'price_update', at: '2026-11-20', newPrice: 610000 },
        { type: 'price_update', at: '2026-10-20', newPrice: 630000 },
        { type: 'status_update', at: '2026-10-25' },
      ],
    }));
    expect(line.map((p) => p.price)).toEqual([650000, 630000, 610000]);
  });
});

describe('buildGroupChartData', () => {
  it('R$/m², faixa central e mediana só dos anúncios', () => {
    const data = buildGroupChartData([
      item('a', { priceCurrent: 500000 }),
      item('b', { priceCurrent: 600000 }),
      item('c', { priceCurrent: 700000 }),
      item('v', { status: 'sold', sale: { price: 400000 }, priceCurrent: 450000 }),
      item('x', { status: 'removed', priceCurrent: 900000 }),
    ], { now: NOW });
    expect(data.band.median).toBe(6000);
    expect(data.band.count).toBe(3);
    expect(data.counts).toEqual({ offer: 3, sold: 1, off: 1 });
    expect(data.points.find((p) => p.id === 'v').sqm).toBe(4000); // vendido usa o valor da venda
  });

  it('anúncios repetidos do mesmo imóvel viram um ponto', () => {
    const data = buildGroupChartData([item('a'), item('a2'), item('b', { priceCurrent: 800000 })], {
      clusterOf: (id) => (id === 'a2' ? 'a' : id),
    });
    expect(data.points).toHaveLength(2);
    expect(data.points.find((p) => p.listings === 2)).toBeTruthy();
  });

  it('sem área fica fora do gráfico e é contado', () => {
    const data = buildGroupChartData([item('a'), item('b', { area: 0 })]);
    expect(data.points).toHaveLength(1);
    expect(data.noArea).toBe(1);
  });

  it('quem mexeu no preço: maior desconto primeiro, com dias no ar', () => {
    const data = buildGroupChartData([
      item('a', { priceInitial: 650000, priceCurrent: 610000, updatedAt: '2026-11-01' }),
      item('b', { priceInitial: 600000, priceCurrent: 500000, updatedAt: '2026-11-01' }),
      item('c', { priceInitial: 600000, priceCurrent: 620000, updatedAt: '2026-11-01' }),
      item('d', { priceInitial: 600000, priceCurrent: 600000 }),
    ], { now: NOW });
    expect(data.movers.map((m) => m.id)).toEqual(['b', 'a', 'c']);
    expect(data.movers[0].pct).toBeCloseTo(-16.67, 1);
    expect(data.movers[0].days).toBe(63);
  });
});

describe('buildMonthlyTrend', () => {
  it('precisa de 3 meses com 3 imóveis', () => {
    const items = ['a', 'b', 'c'].map((id) => item(id, { recordDate: '2026-11-01' }));
    expect(buildMonthlyTrend(items, NOW)).toEqual([]);
  });

  it('usa o preço que cada anúncio tinha no fim de cada mês', () => {
    const items = [
      item('a', { recordDate: '2026-09-05', priceInitial: 600000, priceCurrent: 540000, updatedAt: '2026-11-10',
        history: [{ type: 'price_update', at: '2026-11-10', newPrice: 540000 }] }),
      item('b', { recordDate: '2026-09-05', priceInitial: 600000, priceCurrent: 600000 }),
      item('c', { recordDate: '2026-09-05', priceInitial: 600000, priceCurrent: 600000 }),
    ];
    const trend = buildMonthlyTrend(items, NOW);
    expect(trend.map((t) => t.month)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
    expect(trend[0].median).toBe(6000);
    expect(trend[2].median).toBe(6000); // mediana de 5400, 6000, 6000
    expect(trend[2].count).toBe(3);
  });
});

describe('renderGroupChart', () => {
  it('monta os blocos, escapa o título e mostra legenda com contagem', () => {
    const html = renderGroupChart(buildGroupChartData([
      item('a', { title: '<b>Apto</b>', priceInitial: 650000, priceCurrent: 610000, updatedAt: '2026-11-01' }),
      item('b'),
      item('v', { status: 'sold', sale: { price: 500000 } }),
    ], { now: NOW }));
    expect(html).toContain('Onde está cada imóvel');
    expect(html).toContain('Quem mexeu no preço');
    expect(html).toContain('Anúncios (2)');
    expect(html).toContain('Vendidos (1)');
    expect(html).not.toContain('<b>Apto</b>');
    expect(html).toContain('&lt;b&gt;Apto&lt;/b&gt;');
  });

  it('conjunto sem área avisa em vez de desenhar', () => {
    expect(renderGroupChart(buildGroupChartData([item('a', { area: 0 })]))).toContain('sem área');
  });
});
