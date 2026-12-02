import { describe, it, expect } from 'vitest';
import {
  APPRAISAL_FREE_LIMIT,
  buildAppraisalModel,
  classifyAskingPrice,
  dedupeComparableIds,
  normalizeAppraisalSettings,
  normalizeSubject,
  sampleConfidence,
} from '../report/appraisal-lib.js';
import { buildAppraisalDocument } from '../report/appraisal-pdf.js';
import { ENGINE_VERSION } from '../report/valuation-engine.js';

const NOW = new Date('2026-11-27T12:00:00');

// R$/m²: 4000, 5000, 6000, 4500, 5500 → mediana 5000 (anúncios)
const ITEMS = [
  { id: 'a', portal: 'olx', url: 'https://olx.com.br/a', title: 'APTO UNICO codigo 1', priceCurrent: 400000, area: 100, location: 'Cuiabá, Despraiado', advertiserName: 'Imobiliária XYZ' },
  { id: 'b', portal: 'vivareal', url: 'https://vivareal.com.br/b', title: 'Apto B', priceCurrent: 500000, area: 100, location: 'Despraiado, Cuiabá' },
  { id: 'c', portal: 'zapimoveis', url: 'https://zap.com.br/c', title: 'Apto C', priceCurrent: 600000, area: 100, location: 'Despraiado, Cuiabá' },
  { id: 'd', portal: 'olx', url: 'https://olx.com.br/d', title: 'Apto D', priceCurrent: 540000, area: 120, location: 'Cuiabá, Despraiado' },
  { id: 'e', portal: 'olx', url: 'https://olx.com.br/e', title: 'Apto E', priceCurrent: 660000, area: 120, location: 'Cuiabá, Despraiado' },
];

// Avaliação salva na versão 1.5 (sem engineVersion, com depreciação de 10%)
const LEGACY = {
  title: 'Estudo de valor',
  ownerName: 'Sr. Carlos',
  brokerName: 'Ana',
  subject: { label: 'Apto 302', propertyType: 'apartamento', area: 110, bedrooms: 3, askingPrice: 600000, photo: 'data:image/jpeg;base64,AAAA' },
  itemIds: ['a', 'b', 'c', 'd', 'e'],
  depreciationRate: 10,
};

// Vendas efetivadas: 4.600 / 4.700 / 4.800 /m² (mediana 4.700)
const SOLD = [
  { id: 's1', title: 'Venda 1', status: 'sold', priceCurrent: 520000, area: 100, location: 'Despraiado, Cuiabá', propertyType: 'apartamento',
    sale: { price: 460000, date: '2026-10-01', source: 'own_broker', verification: 'documented', lastAskingPrice: 500000, notes: 'Comprador João da Silva CPF 000' } },
  { id: 's2', title: 'Venda 2', status: 'sold', priceCurrent: 510000, area: 100, location: 'Despraiado, Cuiabá', propertyType: 'apartamento',
    sale: { price: 470000, date: '2026-09-01', source: 'deed', verification: 'documented', lastAskingPrice: 510000 } },
  { id: 's3', title: 'Venda 3', status: 'sold', priceCurrent: 500000, area: 100, location: 'Despraiado, Cuiabá', propertyType: 'apartamento',
    sale: { price: 480000, date: '2026-08-01', source: 'partner', verification: 'identified', lastAskingPrice: 520000 } },
];

const V2 = {
  engineVersion: ENGINE_VERSION,
  mode: 'auto',
  title: 'Avaliação',
  ownerName: 'Sr. Carlos',
  brokerName: 'Ana Souza',
  brokerCreci: '12345-F',
  subject: { label: 'Apto 302', propertyType: 'apartamento', area: 110, askingPrice: 600000 },
  itemIds: ['a', 'b', 'c', 'd', 'e', 's1', 's2', 's3'],
};

const ALL = [...ITEMS, ...SOLD];
const model = (appraisal, items = ALL, plan = 'premium') => buildAppraisalModel({ appraisal, items, plan, now: NOW });

describe('compatibilidade com avaliações da versão anterior', () => {
  it('avaliação antiga é lida como "só anunciados" com a depreciação como fator manual', () => {
    const s = normalizeAppraisalSettings(LEGACY);
    expect(s.legacy).toBe(true);
    expect(s.mode).toBe('offer');
    expect(s.offerFactor).toEqual({ source: 'manual', manualDiscountPct: 10 });
  });

  it('reproduz exatamente o valor calculado na versão 1.5', () => {
    const m = model(LEGACY, ITEMS);
    // 1.5: mediana 5000/m² × 110 m² = 550.000, menos 10% = 495.000; faixa 4500–5500 × 110 × 0,9
    expect(m.valuation.marketValue).toBeCloseTo(495000);
    expect(m.valuation.rangeLow).toBeCloseTo(4500 * 110 * 0.9);
    expect(m.valuation.rangeHigh).toBeCloseTo(5500 * 110 * 0.9);
    expect(m.askingPosition.tone).toBe('above');
  });

  it('reformas antigas continuam descontando', () => {
    const subject = { ...LEGACY.subject, findings: [{ text: 'Pintar', cost: 8000 }, { text: 'Piso', cost: 12000 }, { text: 'Elétrica não vistoriada', cost: 0 }, { text: '  ', cost: 5000 }] };
    const m = model({ ...LEGACY, subject }, ITEMS);
    expect(m.subject.findings).toHaveLength(3);
    expect(m.valuation.repairCost).toBe(20000);
    expect(m.valuation.marketValue).toBeCloseTo(475000);
    const html = buildAppraisalDocument({ model: m });
    expect(html).toContain('Apontamentos da vistoria');
    expect(html).toContain('Total estimado de reformas');
    expect(html).toContain('Outros pontos de atenção');
    expect(html).toMatch(/R\$\s475\.000/);
  });
});

describe('modelo v2 — vendas como base principal', () => {
  it('automática usa as vendas e mostra anúncios à parte', () => {
    const m = model(V2);
    const v = m.valuation;
    expect(v.mode).toBe('sold');
    expect(v.soldStats.median).toBe(4700);
    expect(v.marketValue).toBe(4700 * 110);
    expect(v.offerReference).toBe(5000 * 110);
    expect(m.soldCards).toHaveLength(3);
    expect(m.offerCards).toHaveLength(5);
  });

  it('fator oferta pareado observado nas vendas (sem aplicar às vendas)', () => {
    const v = model(V2).valuation;
    expect(v.paired.count).toBe(3);
    // fatores 0,92 / 0,9216 / 0,9231 → mediana 0,92157
    expect(v.paired.factor).toBeCloseTo(470000 / 510000, 6);
    expect(v.soldStats.median).toBe(4700);
  });

  it('preço estratégico usa o desconto pareado e não muda o valor de mercado', () => {
    const v = model(V2).valuation;
    expect(v.strategy.discountSource).toBe('paired');
    expect(v.strategy.listingPrice).toBeCloseTo(v.marketValue / (1 - v.paired.discountPct / 100));
    expect(v.marketValue).toBe(517000);
  });

  it('mesmo imóvel vendido e anunciado conta uma vez só (a venda prevalece)', () => {
    const b = { ...ITEMS[1], typology: '100 m² · 2 quartos' };
    const relisted = { ...b, id: 'b-dup', status: 'sold', sale: { price: 480000, date: '2026-10-10', source: 'own_agency', verification: 'documented' } };
    const items = [...ITEMS.filter((i) => i.id !== 'b'), b, relisted];
    const { ids, removed } = dedupeComparableIds(['b', 'b-dup'], items);
    expect(removed).toBe(1);
    expect(ids).toEqual(['b-dup']);
  });

  it('exclusão e reinclusão atualizam o laudo', () => {
    const excluded = model({ ...V2, excludedIds: ['s3'] });
    expect(excluded.valuation.soldStats.count).toBe(2);
    // 2 vendas < mínimo 3, mas há 3 pares anúncio→venda na base: combina com ofertas tratadas
    expect(excluded.valuation.mode).toBe('combined');
    expect(excluded.valuation.offerFactor.source).toBe('paired');
    const back = model({ ...V2, excludedIds: [] });
    expect(back.valuation.mode).toBe('sold');
  });

  it('atualização automática: mudar o valor da venda muda o laudo', () => {
    const before = model(V2).valuation.marketValue;
    const items = ALL.map((i) => (i.id === 's2' ? { ...i, sale: { ...i.sale, price: 500000 } } : i));
    const after = model(V2, items).valuation.marketValue;
    expect(after).not.toBe(before);
    expect(after).toBe(4800 * 110);
  });
});

describe('plano gratuito', () => {
  it('prévia calcula só com os primeiros comparáveis e não imprime', () => {
    const m = buildAppraisalModel({ appraisal: LEGACY, items: ITEMS, now: NOW }); // sem plano = gratuito
    expect(m.canPrint).toBe(false);
    expect(m.cards).toHaveLength(APPRAISAL_FREE_LIMIT);
    expect(m.lockedCount).toBe(ITEMS.length - APPRAISAL_FREE_LIMIT);
    expect(m.valuation.primaryStats.count).toBe(APPRAISAL_FREE_LIMIT);
    const html = buildAppraisalDocument({ model: m });
    expect(html).not.toContain('data-radar-action="print"');
    expect(html).toContain('data-radar-action="upgrade"');
    expect(html).toContain('print-locked');
  });
});

describe('privacidade do laudo do proprietário', () => {
  it('não leva link, portal, anunciante, título original nem observações da venda', () => {
    const m = model(V2);
    for (const card of m.cards) {
      expect(card).not.toHaveProperty('url');
      expect(card).not.toHaveProperty('portalLabel');
      expect(card).not.toHaveProperty('advertiserName');
    }
    const html = buildAppraisalDocument({ model: m });
    expect(html).not.toContain('olx.com.br');
    expect(html).not.toContain('Imobiliária XYZ');
    expect(html).not.toContain('codigo 1');
    expect(html).not.toContain('João da Silva');
  });

  it('escapa texto digitado', () => {
    const m = model({ ...V2, ownerName: '<script>x</script>' });
    expect(buildAppraisalDocument({ model: m })).not.toContain('<script>x');
  });
});

describe('PDF — consistência com o modelo', () => {
  it('valor, faixa, estatísticas e memória de cálculo vêm do mesmo modelo', () => {
    const m = model(V2);
    const v = m.valuation;
    const html = buildAppraisalDocument({ model: m, branding: { companyName: 'Imobiliatto' } });
    const money = (n) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(n);
    expect(html).toContain(money(v.marketValue));
    expect(html).toContain(money(v.rangeLow));
    expect(html).toContain(money(v.strategy.listingPrice));
    for (const step of v.steps) expect(html).toContain(step.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
    expect(html).toContain('Valor de mercado estimado');
    expect(html).toContain('Faixa de mercado observada');
    expect(html).toContain('Preço estratégico de anúncio');
    expect(html).toContain('Comparáveis efetivamente vendidos');
    expect(html).toContain('Comparáveis em oferta');
    expect(html).toContain('Estatísticas separadas');
    expect(html).toContain('Imobiliatto');
    expect(html).toContain('CRECI 12345-F');
  });

  it('texto metodológico segue a modalidade e não declara PTAM', () => {
    const sold = buildAppraisalDocument({ model: model(V2) });
    expect(sold).toContain('fundamentada prioritariamente em transações imobiliárias efetivamente realizadas');
    const offer = buildAppraisalDocument({ model: model({ ...V2, mode: 'offer' }) });
    expect(offer).toContain('fundamentada em imóveis atualmente ofertados');
    expect(offer).not.toContain('fundamentada prioritariamente em transações');
    const combined = buildAppraisalDocument({ model: model({ ...V2, mode: 'combined', offerFactor: { source: 'manual', manualDiscountPct: 8 } }) });
    expect(combined).toContain('considerou transações imobiliárias realizadas e ofertas disponíveis');
    expect(sold).toContain('não constitui, por si só, Parecer Técnico de Avaliação Mercadológica');
    expect(sold).not.toMatch(/grau (I|II|III)\b/);
  });

  it('comparável fora do cálculo aparece com o motivo', () => {
    const items = [...ALL, { id: 'f', title: 'Sem área', priceCurrent: 900000, location: 'Cuiabá, Despraiado' }];
    const m = model({ ...V2, itemIds: [...V2.itemIds, 'f'] }, items);
    const card = m.cards.find((c) => c.id === 'f');
    expect(card.eligible).toBe(false);
    expect(buildAppraisalDocument({ model: m })).toContain('Fora do cálculo: Sem área informada');
  });

  it('observações aparecem em destaque', () => {
    const m = model({ ...V2, subject: { ...V2.subject, observations: 'Pode não passar na engenharia do banco.' } });
    const html = buildAppraisalDocument({ model: m });
    expect(html).toContain('Observações importantes');
    expect(html).toContain('Pode não passar na engenharia do banco.');
  });
});

describe('capa do laudo', () => {
  it('destaca quem recebe, quem elaborou e o volume do trabalho', () => {
    const m = model({ ...V2, referenceDate: '2026-11-20' });
    expect(m.workSummary).toMatchObject({ analyzed: 8, sold: 3, offers: 5, valid: 3, neighborhoods: 1, periodFrom: '2026-08-01' });
    const html = buildAppraisalDocument({ model: m, branding: { companyName: 'Imobiliatto' } });
    expect(html).toMatch(/Preparado para<\/span>\s*<strong class="cover__name">Sr\. Carlos/);
    expect(html).toMatch(/Elaborado por<\/span>\s*<strong class="cover__name">Ana Souza/);
    expect(html).toContain('CRECI 12345-F · Imobiliatto');
    expect(html).toContain('<strong>8</strong><span>imóveis analisados');
    expect(html).toContain('<strong>3</strong><span>vendas efetivadas');
    expect(html).toContain('20/11/2026');
    expect(html).toContain('01/08/2026 a ');
  });

  it('sem nomes informados, usa a empresa como autora', () => {
    const html = buildAppraisalDocument({ model: model({ ...V2, ownerName: '', brokerName: '' }), branding: { companyName: 'Imobiliatto' } });
    expect(html).toMatch(/Elaborado por<\/span>\s*<strong class="cover__name">Imobiliatto/);
  });
});

describe('classificações', () => {
  it('valor pretendido acima, alinhado e abaixo da faixa de mercado', () => {
    expect(classifyAskingPrice(600000, 500000).tone).toBe('above');
    expect(classifyAskingPrice(510000, 500000).tone).toBe('range');
    expect(classifyAskingPrice(400000, 500000).tone).toBe('below');
    expect(classifyAskingPrice(0, 500000)).toBeNull();
    expect(classifyAskingPrice(520000, 495000, 445500, 544500).tone).toBe('range');
  });

  it('confiança da amostra (compatibilidade)', () => {
    expect(sampleConfidence(2, 0.1).level).toBe('low');
    expect(sampleConfidence(8, 0.1).level).toBe('high');
  });

  it('só aceita foto embutida e tipo de área conhecido', () => {
    expect(normalizeSubject({ photo: 'https://site.com/x.jpg' }).photo).toBe('');
    expect(normalizeSubject({ photo: 'data:image/png;base64,AAAA' }).photo).toBe('data:image/png;base64,AAAA');
    expect(normalizeSubject({ areaType: 'xyz' }).areaType).toBe('');
    expect(normalizeSubject({ areaType: 'private' }).areaType).toBe('private');
  });
});
