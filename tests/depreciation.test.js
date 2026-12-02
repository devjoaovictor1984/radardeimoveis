import { describe, it, expect } from 'vitest';
import { buildAppraisalModel } from '../report/appraisal-lib.js';
import { buildAppraisalDocument } from '../report/appraisal-pdf.js';
import { ENGINE_VERSION } from '../report/valuation-engine.js';

const NOW = new Date('2026-11-27T12:00:00');
const base = { status: 'active', area: 100, areaType: 'private', propertyType: 'apartamento', recordDate: '2026-11-01' };
// Anúncios: 5.500 / 5.700 / 5.900 por m² (área 100)
const OFFERS = [5500, 5700, 5900].map((u, i) => ({ ...base, id: `o${i}`, title: `Anúncio ${i}`, priceCurrent: u * 100, location: `B${i}, Cuiabá` }));
// Vendas: 5.000…5.400 por m²
const SALES = [5000, 5100, 5200, 5300, 5400].map((u, i) => ({
  ...base, id: `s${i}`, title: `Venda ${i}`, status: 'sold', priceCurrent: 0, location: `V${i}, Cuiabá`,
  sale: { price: u * 100, date: '2026-09-10', source: 'own_broker', verification: 'documented' },
}));
const subject = { area: 60, areaType: 'private', propertyType: 'apartamento' };
const appraisal = (extra) => ({ engineVersion: ENGINE_VERSION, subject, ...extra });
const model = (extra, items = [...OFFERS, ...SALES]) =>
  buildAppraisalModel({ appraisal: appraisal({ itemIds: items.map((i) => i.id), ...extra }), items, plan: 'premium', now: NOW });
const DEPR = { offerFactor: { source: 'manual', manualDiscountPct: 10 } };

describe('depreciação dos anúncios', () => {
  it('só anunciados: mediana depreciada × área (5.700 × 0,9 = 5.130 → R$ 307.800)', () => {
    const v = model({ mode: 'offer', ...DEPR }, OFFERS).valuation;
    expect(v.offerStats.median).toBe(5700);           // mediana normal
    expect(v.offerTreatedStats.median).toBeCloseTo(5130); // mediana depreciada
    expect(v.marketValue).toBeCloseTo(307800);
  });

  it('card do anúncio traz preço e R$/m² depreciados, com o anunciado preservado', () => {
    const card = model({ mode: 'offer', ...DEPR }, OFFERS).cards.find((c) => c.id === 'o1');
    expect(card.price).toBe(570000);
    expect(card.pricePerSqm).toBe(5700);
    expect(card.depreciationPct).toBeCloseTo(10);
    expect(card.treatedPrice).toBeCloseTo(513000);
    expect(card.treatedSqm).toBeCloseTo(5130);
  });

  it('vendas nunca são depreciadas (modalidade vendidos e combinada)', () => {
    const sold = model({ mode: 'sold', ...DEPR });
    expect(sold.valuation.marketValue).toBe(312000);
    const saleCard = sold.cards.find((c) => c.id === 's2');
    expect(saleCard.depreciationPct).toBe(0);
    expect(saleCard.treatedPrice).toBe(520000);

    const combined = model({ mode: 'combined', ...DEPR }).valuation;
    // vendas 5000…5400 + ofertas 4950/5130/5310 → mediana 5165
    expect(combined.primaryStats.median).toBeCloseTo(5165);
  });

  it('com vendas suficientes, anúncios depreciados aparecem só como referência', () => {
    const v = model({ mode: 'auto', ...DEPR }).valuation;
    expect(v.mode).toBe('sold');
    expect(v.marketValue).toBe(312000);
    expect(v.offerReference).toBe(342000);
    expect(v.offerTreatedReference).toBeCloseTo(307800);
    expect(v.steps.join(' ')).toMatch(/ofertas depreciadas em 10%/);
  });

  it('sem depreciação, valores tratados = anunciados', () => {
    const card = model({ mode: 'offer', offerFactor: { source: 'none' } }, OFFERS).cards[0];
    expect(card.depreciationPct).toBe(0);
    expect(card.treatedPrice).toBe(card.price);
  });

  it('margem do preço de anúncio usa a mesma depreciação quando não há vendas pareadas', () => {
    const v = model({ mode: 'offer', ...DEPR }, OFFERS).valuation;
    expect(v.strategy.discountSource).toBe('offer_depr');
    expect(v.strategy.listingPrice).toBeCloseTo(307800 / 0.9); // volta ao patamar do anunciado
  });

  it('PDF destaca o depreciado e mostra o anunciado e a mediana normal em segundo plano', () => {
    const html = buildAppraisalDocument({ model: model({ mode: 'offer', ...DEPR }, OFFERS) });
    expect(html).toContain('Depreciado (−10%)');
    expect(html).toMatch(/card__price--dep">R\$\s513\.000/);
    expect(html).toMatch(/Anunciado R\$\s570\.000 · R\$\s5\.700\/m²/);
    expect(html).toContain('mediana depreciada (−10%)');
    expect(html).toMatch(/mediana anunciada R\$\s5\.700\/m²/);
  });
});
