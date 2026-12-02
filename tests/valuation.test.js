import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CRITERIA,
  buildMarketComparison,
  computeStrategy,
  describeSample,
  methodNarrative,
  runValuation,
  segmentOfferFactor,
} from '../report/valuation-engine.js';
import { normalizeProperty, pairedOfferFactor } from '../shared/property.js';

const NOW = new Date('2026-11-27T12:00:00');
const SUBJECT = { area: 60, areaType: 'private', propertyType: 'apartamento', city: 'Cuiabá' };

let seq = 0;
function offer(unit, extra = {}) {
  seq += 1;
  return normalizeProperty({
    id: `o${seq}`, title: `Oferta ${seq}`, status: 'active', priceCurrent: unit * 100, area: 100,
    areaType: 'private', propertyType: 'apartamento', city: 'Cuiabá', recordDate: '2026-11-01', ...extra,
  }, { generateId: false });
}
function sold(unit, extra = {}, sale = {}) {
  seq += 1;
  return normalizeProperty({
    id: `s${seq}`, title: `Venda ${seq}`, status: 'sold', priceCurrent: unit * 110, area: 100,
    areaType: 'private', propertyType: 'apartamento', city: 'Cuiabá', recordDate: '2026-06-01',
    sale: { price: unit * 100, date: '2026-09-15', source: 'own_broker', verification: 'documented', ...sale },
    ...extra,
  }, { generateId: false });
}

// Exemplo obrigatório (seção 12): ofertas 5.500/5.700/5.900; vendas 5.000…5.400
const OFFERS = () => [5500, 5700, 5900].map((u) => offer(u));
const SALES = () => [5000, 5100, 5200, 5300, 5400].map((u) => sold(u));
const run = (items, args = {}) => runValuation({ subject: SUBJECT, items, now: NOW, ...args });

describe('describeSample — mediana e percentis (PERCENTIL.INC / tipo 7)', () => {
  it('quantidade ímpar', () => {
    const s = describeSample([50, 10, 30, 20, 40]);
    expect(s.median).toBe(30);
    expect(s.p25).toBe(20);
    expect(s.p75).toBe(40);
    expect(s.min).toBe(10);
    expect(s.max).toBe(50);
    expect(s.amplitude).toBe(40);
  });

  it('quantidade par interpola', () => {
    const s = describeSample([1, 2, 3, 4]);
    expect(s.median).toBe(2.5);
    expect(s.p25).toBeCloseTo(1.75);
    expect(s.p75).toBeCloseTo(3.25);
  });

  it('ignora inválidos, negativos e NaN; vazio é zero', () => {
    expect(describeSample([-5, 0, NaN, 10]).count).toBe(1);
    expect(describeSample([]).median).toBe(0);
  });

  it('dispersão e coeficiente de variação', () => {
    const s = describeSample([5000, 5100, 5200, 5300, 5400]);
    expect(s.iqrRatio).toBeCloseTo(200 / 5200);
    expect(s.mean).toBe(5200);
    expect(s.cv).toBeCloseTo(Math.sqrt(25000) / 5200);
  });
});

describe('exemplo obrigatório da regra de negócio', () => {
  it('automática: R$ 312.000 pelas vendas; R$ 342.000 só como referência dos anúncios', () => {
    const v = run([...OFFERS(), ...SALES()]);
    expect(v.mode).toBe('sold');
    expect(v.soldStats.median).toBe(5200);
    expect(v.offerStats.median).toBe(5700);
    expect(v.marketValue).toBe(312000);
    expect(v.offerReference).toBe(342000);
    // nunca a média entre os dois
    expect(v.marketValue).not.toBe((312000 + 342000) / 2);
    expect(v.rangeLow).toBe(5100 * 60);
    expect(v.rangeHigh).toBe(5300 * 60);
    expect(v.narrative).toBe(methodNarrative('sold'));
  });

  it('dezenas de anúncios não deslocam o resultado das vendas', () => {
    const many = Array.from({ length: 40 }, () => offer(7000));
    const v = run([...many, ...SALES()]);
    expect(v.mode).toBe('sold');
    expect(v.marketValue).toBe(312000);
    expect(v.offerStats.count).toBe(40);
  });

  it('diferença entre grupos é informada mas não vira desconto', () => {
    const v = run([...OFFERS(), ...SALES()]);
    expect(v.groupDifferencePct).toBeCloseTo((5700 - 5200) / 5200 * 100);
    expect(v.offerFactor.factor).toBe(1); // sem pares: nada é aplicado
  });
});

describe('modalidades', () => {
  it('exclusivamente anunciados: mediana das ofertas × área', () => {
    const v = run([...OFFERS(), ...SALES()], { mode: 'offer' });
    expect(v.mode).toBe('offer');
    expect(v.marketValue).toBe(342000);
    expect(v.soldReference).toBe(312000);
    expect(v.limitations.join(' ')).toMatch(/ofertas/);
  });

  it('exclusivamente vendidos', () => {
    const v = run([...OFFERS(), ...SALES()], { mode: 'sold' });
    expect(v.marketValue).toBe(312000);
    expect(v.primaryStats.count).toBe(5);
  });

  it('exclusivamente vendidos sem vendas válidas não calcula', () => {
    const v = run(OFFERS(), { mode: 'sold' });
    expect(v.ok).toBe(false);
  });

  it('combinada: vendas sem fator + ofertas × fator oferta', () => {
    // fator manual 10% → ofertas 4950, 5130, 5310; vendas 5000…5400
    const v = run([...OFFERS(), ...SALES()], { mode: 'combined', offerFactor: { source: 'manual', manualDiscountPct: 10 } });
    expect(v.mode).toBe('combined');
    const values = [4950, 5130, 5310, 5000, 5100, 5200, 5300, 5400].sort((a, b) => a - b);
    expect(v.primaryStats.median).toBeCloseTo((values[3] + values[4]) / 2); // 5165
    expect(v.marketValue).toBeCloseTo(5165 * 60);
  });

  it('combinada sem fator alerta a mistura', () => {
    const v = run([...OFFERS(), ...SALES()], { mode: 'combined', offerFactor: { source: 'none' } });
    expect(v.warnings.join(' ')).toMatch(/SEM fator oferta/);
  });

  it('automática com vendas insuficientes e sem fator: ofertas como base, com limitação', () => {
    const v = run([...OFFERS(), sold(5000), sold(5100)]);
    expect(v.sufficiency.level).toBe('insufficient');
    expect(v.mode).toBe('offer');
    expect(v.marketValue).toBe(342000);
    expect(v.soldReference).toBe(5050 * 60);
    expect(v.limitations.join(' ')).toMatch(/abaixo da regra interna/);
  });

  it('automática com vendas insuficientes e fator pareado: combinada', () => {
    // 3 pares anúncio→venda na base, desconto de 10% (fator 0,9)
    const pairs = [5000, 5100, 5200].map((u) => sold(u, {}, { lastAskingPrice: u * 100 / 0.9 }));
    const v = run([...OFFERS(), pairs[0], pairs[1]], { allItems: [...OFFERS(), ...pairs] });
    expect(v.paired.count).toBe(3);
    expect(v.paired.factor).toBeCloseTo(0.9);
    expect(v.mode).toBe('combined');
    expect(v.steps.join(' ')).toMatch(/Somente as ofertas/);
  });

  it('automática sem vendas: ofertas, com texto de limitação', () => {
    const v = run(OFFERS());
    expect(v.mode).toBe('offer');
    expect(v.narrative).toMatch(/ofertados/);
  });

  it('mínimo de vendas é configurável (regra interna)', () => {
    const v = run([...OFFERS(), sold(5000), sold(5100)], { criteria: { minSold: 2 } });
    expect(v.mode).toBe('sold');
  });
});

describe('qualidade das transações', () => {
  it('transações antigas ficam fora do período e são contadas', () => {
    const old = sold(9000, {}, { date: '2024-01-10' });
    const v = run([...SALES(), old]);
    expect(v.soldStats.count).toBe(5);
    expect(v.evidences.find((e) => e.id === old.id).issues).toContain('old_sale');
    expect(v.sufficiency.reasons.join(' ')).toMatch(/fora do período/);
  });

  it('período "qualquer data" inclui a venda antiga', () => {
    const old = sold(9000, {}, { date: '2024-01-10' });
    const v = run([...SALES(), old], { criteria: { saleWindowDays: 0 } });
    expect(v.soldStats.count).toBe(6);
  });

  it('venda com mais de 180 dias (dentro da janela) recebe alerta, sem correção monetária', () => {
    const stale = sold(5200, {}, { date: '2026-03-01' });
    const v = run([...SALES(), stale]);
    expect(v.evidences.find((e) => e.id === stale.id).warnings).toContain('stale_sale');
    expect(v.limitations.join(' ')).toMatch(/Não foi aplicada correção monetária/);
  });

  it('vendas sem valor confirmado não entram', () => {
    const noValue = sold(0, {}, { price: 0 });
    const v = run([...SALES(), noValue]);
    expect(v.soldStats.count).toBe(5);
    expect(v.evidences.find((e) => e.id === noValue.id).issues).toContain('unconfirmed_sale');
  });

  it('pendentes de verificação não entram por padrão', () => {
    const pend = [5000, 5100, 5200].map((u) => sold(u, {}, { verification: 'pending' }));
    expect(run(pend).ok).toBe(false);
    expect(run(pend, { criteria: { includePending: true } }).marketValue).toBe(5100 * 60);
  });

  it('venda acima do preço anunciado é válida e sinalizada', () => {
    const above = sold(5300, {}, { lastAskingPrice: 500000 });
    const v = run([...SALES(), above]);
    const ev = v.evidences.find((e) => e.id === above.id);
    expect(ev.eligible).toBe(true);
    expect(ev.warnings).toContain('above_asking');
    expect(ev.pair.factor).toBeCloseTo(1.06);
  });

  it('venda com data no futuro é inválida', () => {
    const future = sold(5000, {}, { date: '2027-05-01' });
    expect(run([future]).evidences[0].issues).toContain('future_sale');
  });
});

describe('fator oferta', () => {
  it('fórmulas do exemplo: 350.000 → 320.000', () => {
    const item = sold(3200, {}, { price: 320000, lastAskingPrice: 350000 });
    const pair = pairedOfferFactor(item);
    expect(pair.factor).toBeCloseTo(0.9142857, 6);
    expect(pair.discountPct).toBeCloseTo(8.5714, 3);
  });

  it('nunca é aplicado sobre preços vendidos', () => {
    const v = run(SALES(), { mode: 'sold', offerFactor: { source: 'manual', manualDiscountPct: 10 } });
    expect(v.marketValue).toBe(312000);
  });

  it('pareado por segmento: usa tipo+cidade e respeita mínimo de pares', () => {
    const base = [
      sold(5000, {}, { lastAskingPrice: 550000 }),
      sold(5000, {}, { lastAskingPrice: 520000 }),
      sold(5000, { city: 'Várzea Grande' }, { lastAskingPrice: 1000000 }),
    ];
    const seg = segmentOfferFactor(base, SUBJECT, { ...DEFAULT_CRITERIA, minPairs: 2 });
    expect(seg.count).toBe(2);
    expect(seg.segment).toMatch(/Cuiabá/);
    expect(seg.factor).toBeCloseTo(percentileMid(500000 / 550000, 500000 / 520000));
    expect(seg.sufficient).toBe(true);
  });

  it('pares pendentes não entram no fator', () => {
    const base = [sold(5000, {}, { lastAskingPrice: 550000, verification: 'pending' })];
    expect(segmentOfferFactor(base, SUBJECT, DEFAULT_CRITERIA).count).toBe(0);
  });

  it('diferença entre medianas de grupos distintos não é usada como fator', () => {
    const v = run([...OFFERS(), ...SALES()], { mode: 'offer', offerFactor: { source: 'auto' } });
    expect(v.offerFactor.factor).toBe(1);
    expect(v.marketValue).toBe(342000);
  });
});

function percentileMid(a, b) {
  return (a + b) / 2;
}

describe('margem de negociação e preço estratégico', () => {
  it('preço de anúncio = fechamento / (1 − desconto) e não altera o valor de mercado', () => {
    const v = run(SALES(), { strategy: { expectedDiscountPct: 8 } });
    expect(v.marketValue).toBe(312000);
    expect(v.strategy.listingPrice).toBeCloseTo(312000 / 0.92);
    expect(v.strategy.targetClose).toBe(312000);
  });

  it('não aplica a margem duas vezes sobre transações', () => {
    const withMargin = run(SALES(), { strategy: { expectedDiscountPct: 10 } });
    const without = run(SALES());
    expect(withMargin.marketValue).toBe(without.marketValue);
    expect(withMargin.soldStats.median).toBe(5200);
  });

  it('desconto pareado vira margem padrão quando suficiente', () => {
    const s = computeStrategy(300000, {}, { sufficient: true, discountPct: 5 });
    expect(s.discountSource).toBe('paired');
    expect(s.listingPrice).toBeCloseTo(300000 / 0.95);
  });

  it('preço definido pelo corretor prevalece', () => {
    const s = computeStrategy(300000, { listingPrice: 349000, expectedDiscountPct: 5 });
    expect(s.listingPrice).toBe(349000);
    expect(s.listingSource).toBe('manual');
  });
});

describe('áreas, valores inválidos, exclusões e ajustes', () => {
  it('área de tipo diferente fica fora; sem tipo gera alerta', () => {
    const built = sold(9000, { areaType: 'built' });
    const unknown = sold(5200, { areaType: '' });
    const v = run([...SALES(), built, unknown]);
    expect(v.evidences.find((e) => e.id === built.id).issues).toContain('area_mismatch');
    expect(v.evidences.find((e) => e.id === unknown.id).warnings).toContain('area_type_unknown');
    expect(v.soldStats.count).toBe(6);
  });

  it('terreno assume área de terreno', () => {
    expect(normalizeProperty({ title: 'Terreno 300m²', propertyType: 'terreno' }).areaType).toBe('land');
  });

  it('valores negativos ou sem área são excluídos', () => {
    const neg = offer(-100);
    const noArea = offer(5000, { area: 0 });
    const v = run([...OFFERS(), neg, noArea], { mode: 'offer' });
    expect(v.evidences.find((e) => e.id === neg.id).issues).toContain('invalid_price');
    expect(v.evidences.find((e) => e.id === noArea.id).issues).toContain('no_area');
    expect(v.offerStats.count).toBe(3);
  });

  it('exclusão e reinclusão de comparáveis', () => {
    const sales = SALES();
    const excluded = run(sales, { excludedIds: [sales[4].id] });
    expect(excluded.soldStats.count).toBe(4);
    expect(excluded.soldStats.median).toBe(5150);
    const back = run(sales, { excludedIds: [] });
    expect(back.soldStats.median).toBe(5200);
  });

  it('ajuste de homogeneização exige justificativa e é aplicado', () => {
    const sales = SALES();
    const ok = run(sales, { adjustments: { [sales[0].id]: { factor: 1.1, reason: 'andar alto' } } });
    expect(ok.evidences[0].unitAdjusted).toBeCloseTo(5500);
    expect(ok.soldStats.median).toBe(5300);
    const bad = run(sales, { adjustments: { [sales[0].id]: { factor: 1.1, reason: '' } } });
    expect(bad.evidences[0].issues).toContain('invalid_adjustment');
  });

  it('sem área do avaliando usa a mediana dos valores totais', () => {
    const v = runValuation({ subject: { area: 0 }, items: SALES(), now: NOW });
    expect(v.method).toBe('price');
    expect(v.marketValue).toBe(520000);
  });

  it('reformas da vistoria descontam do valor e da faixa', () => {
    const v = run(SALES(), { repairCost: 12000 });
    expect(v.marketValue).toBe(300000);
    expect(v.rangeLow).toBe(5100 * 60 - 12000);
  });

  it('imóvel indisponível não é oferta nem venda', () => {
    const removed = offer(5000, { status: 'removed' });
    const v = run([...SALES(), removed]);
    expect(v.evidences.find((e) => e.id === removed.id).issues).toContain('not_comparable');
  });
});

describe('dispersão', () => {
  it('vendas muito dispersas: base de vendas com alerta', () => {
    const v = run([sold(3000), sold(5000), sold(8000)]);
    expect(v.sufficiency.level).toBe('limited');
    expect(v.mode).toBe('sold');
    expect(v.warnings.join(' ')).toMatch(/Dispersão alta/);
  });
});

describe('buildMarketComparison (estudo de mercado)', () => {
  it('separa ofertas e vendas e mede o desconto pareado', () => {
    const items = [...OFFERS(), sold(5000, {}, { lastAskingPrice: 550000 }), sold(5200, {}, { price: 0 })];
    const m = buildMarketComparison(items);
    expect(m.offerCount).toBe(3);
    expect(m.soldCount).toBe(1);
    expect(m.unconfirmed).toBe(1);
    expect(m.offerSqm.median).toBe(5700);
    expect(m.soldSqm.median).toBe(5000);
    expect(m.pairDiscountPct).toBeCloseTo(100 * (1 - 500000 / 550000));
  });
});
