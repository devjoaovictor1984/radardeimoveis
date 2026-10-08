import { describe, it, expect } from 'vitest';
import {
  buildSelectionModel,
  buildClientTitle,
  formatPlace,
  classifySqm,
  listingAgeDays,
  formatListingAge,
  SELECTION_FREE_LIMIT,
  DEFAULT_SELECTION_OPTIONS,
  dedupeSelectionIds,
} from '../report/selection-lib.js';
import { buildSelectionDocument } from '../report/selection-pdf.js';

const ITEMS = [
  {
    id: 'a', portal: 'olx', url: 'https://mt.olx.com.br/regiao-de-cuiaba/imoveis/apartamento-unico-123',
    title: 'OTIMO APTO CHAPADA PANTANAL codigo 365923', priceCurrent: 400000, area: 80,
    typology: '80 metros quadrados · 3 quartos · 2 banheiros · 2 vagas de garagem',
    location: 'Cuiabá, Despraiado', groupKey: 'Chapada Pantanal',
    notes: 'Capturado da OLX.\nInfos de preço: Condomínio R$ 542\nImagem: https://img.olx.com.br/thumbs700x500/72/1.webp',
    advertiserName: 'Imobiliária Concorrente XYZ',
  },
  {
    id: 'b', portal: 'vivareal', url: 'https://www.vivareal.com.br/imovel/casa-3-quartos-santa-cruz-id-999/',
    title: 'Casa para comprar em Santa Cruz, Cuiabá', priceCurrent: 750000, area: 150,
    typology: 'Casa · 150 m² · 3 quartos', location: 'Santa Cruz, Cuiabá · Avenida Santa Cruz, 1200',
    notes: 'Viva Real — capturado automaticamente\nAnunciante: Corretor Fulano',
  },
  {
    id: 'c', portal: 'zapimoveis', url: 'https://www.zapimoveis.com.br/imovel/venda-sobrado-id-777/',
    title: 'Sobrado para comprar', priceCurrent: 520000, area: 130,
    typology: 'Sobrado · 130 m² · 4 quartos', location: 'Jardim Itália, Cuiabá',
  },
  {
    id: 'd', portal: 'chavesnamao', url: 'https://www.chavesnamao.com.br/imovel/terreno-888/',
    title: 'Terreno', priceCurrent: 200000, area: 400, typology: 'Terreno', location: 'Coxipó, Cuiabá/MT',
  },
];

const SELECTION = {
  id: 's1', title: 'Opções para a família Souza', clientName: 'Família Souza', brokerName: 'Ana Corretora',
  message: 'Separei as melhores opções.', itemIds: ['b', 'a', 'c', 'd', 'removido'],
  notes: { a: 'Sol da manhã, andar alto.' },
};

describe('buildSelectionModel', () => {
  it('respeita a ordem da seleção e gera códigos sequenciais', () => {
    const model = buildSelectionModel({ selection: SELECTION, items: ITEMS, plan: 'premium' });
    expect(model.cards.map((c) => c.code)).toEqual(['01', '02', '03', '04']);
    expect(model.cards[0].title).toBe('Casa · 3 quartos · 150 m²');
    expect(model.missingCount).toBe(1);
  });

  it('plano free limita a quantidade e bloqueia impressão', () => {
    const model = buildSelectionModel({ selection: SELECTION, items: ITEMS, plan: 'free' });
    expect(model.cards).toHaveLength(SELECTION_FREE_LIMIT);
    expect(model.lockedCount).toBe(4 - SELECTION_FREE_LIMIT);
    expect(model.canPrint).toBe(false);
  });

  it('sem plano informado trata como gratuito (falha fechada)', () => {
    const model = buildSelectionModel({ selection: SELECTION, items: ITEMS });
    expect(model.canPrint).toBe(false);
    expect(model.cards).toHaveLength(SELECTION_FREE_LIMIT);
  });

  it('premium libera tudo', () => {
    const model = buildSelectionModel({ selection: SELECTION, items: ITEMS, plan: 'premium' });
    expect(model.canPrint).toBe(true);
    expect(model.lockedCount).toBe(0);
  });

  it('card do cliente só tem campos da lista branca', () => {
    const model = buildSelectionModel({ selection: SELECTION, items: ITEMS, plan: 'premium' });
    const keys = Object.keys(model.cards[1]).sort();
    expect(keys).toEqual([
      'area', 'bathrooms', 'bedrooms', 'code', 'condoFee', 'deprRate', 'imageUrl', 'listingAge', 'note', 'parking',
      'place', 'price', 'pricePerSqm', 'sqmPosition', 'suggestedPrice', 'title',
    ]);
    expect(model.cards[1]).toMatchObject({ condoFee: 542, note: 'Sol da manhã, andar alto.', place: 'Despraiado · Cuiabá' });
  });

  it('versão interna inclui link e portal', () => {
    const model = buildSelectionModel({ selection: SELECTION, items: ITEMS, mode: 'internal', plan: 'premium' });
    expect(model.cards[1]).toMatchObject({ url: ITEMS[0].url, portalLabel: 'OLX', advertiserName: 'Imobiliária Concorrente XYZ' });
  });

  it('opções desligam foto, bairro e condomínio', () => {
    const model = buildSelectionModel({
      selection: { ...SELECTION, options: { includePhotos: false, showNeighborhood: false, showCondoFee: false } },
      items: ITEMS,
      plan: 'premium',
    });
    expect(model.cards[1]).toMatchObject({ imageUrl: '', place: 'Cuiabá', condoFee: 0 });
  });
});

describe('tempo anunciado', () => {
  const NOW = new Date('2026-09-19T12:00:00');
  const dated = ITEMS.map((item) => ({ ...item, recordDate: item.id === 'a' ? '2026-08-20' : item.id === 'b' ? '2026-05-01' : '' }));

  it('desligado por padrão', () => {
    const model = buildSelectionModel({ selection: SELECTION, items: dated, plan: 'premium', now: NOW });
    expect(model.cards.every((c) => c.listingAge === '')).toBe(true);
  });

  it('ligado mostra dias/meses e omite quando não há data', () => {
    const model = buildSelectionModel({
      selection: { ...SELECTION, options: { showListingAge: true } }, items: dated, plan: 'premium', now: NOW,
    });
    expect(model.cards[0].listingAge).toBe('Anunciado há pelo menos 4 meses');
    expect(model.cards[1].listingAge).toBe('Anunciado há pelo menos 30 dias');
    expect(model.cards[2].listingAge).toBe('');
    const html = buildSelectionDocument({ model });
    expect(html).toContain('Anunciado há pelo menos 30 dias');
  });

  it('helpers', () => {
    expect(listingAgeDays('2026-09-19', NOW)).toBeNull();
    expect(listingAgeDays('', NOW)).toBeNull();
    expect(listingAgeDays('2026-09-18', NOW)).toBe(1);
    expect(formatListingAge(1)).toBe('Anunciado há pelo menos 1 dia');
    expect(formatListingAge(59)).toBe('Anunciado há pelo menos 59 dias');
    expect(formatListingAge(60)).toBe('Anunciado há pelo menos 2 meses');
  });
});

describe('helpers', () => {
  it('buildClientTitle sem dados vira "Imóvel"', () => {
    expect(buildClientTitle({})).toBe('Imóvel');
  });
  it('formatPlace com nome do condomínio', () => {
    expect(formatPlace({ condoName: 'Chapada Pantanal', neighborhood: 'Despraiado', city: 'Cuiabá' },
      { ...DEFAULT_SELECTION_OPTIONS, showCondoName: true })).toBe('Chapada Pantanal · Despraiado · Cuiabá');
  });
  it('formatPlace nunca usa o conjunto comparável como nome do condomínio', () => {
    expect(formatPlace({ groupKey: 'Apartamentos 3Q Jardim Itália', neighborhood: 'Despraiado', city: 'Cuiabá' },
      { ...DEFAULT_SELECTION_OPTIONS, showCondoName: true })).toBe('Despraiado · Cuiabá');
  });
  it('seleção com "Nome do condomínio" mostra o condomínio lido do anúncio', () => {
    const model = buildSelectionModel({
      selection: { itemIds: ['x'], options: { showCondoName: true } },
      items: [{
        id: 'x', portal: 'olx', title: 'Apartamento 3 quartos', priceCurrent: 500000,
        groupKey: 'Apartamentos 3Q Jardim Itália', location: 'Cuiabá, Condomínio Florais Itália',
      }],
      plan: 'premium',
    });
    expect(model.cards[0].place).toBe('Florais Itália · Cuiabá');
  });
  it('com "Nome do condomínio" desmarcado, o condomínio não vaza pelo campo bairro', () => {
    const model = buildSelectionModel({
      selection: { itemIds: ['x'], options: { showCondoName: false } },
      items: [{ id: 'x', portal: 'olx', title: 'Apartamento', priceCurrent: 500000, location: 'Cuiabá, Condomínio Florais Itália' }],
      plan: 'premium',
    });
    expect(model.cards[0].place).toBe('Cuiabá');
  });
  it('classifySqm', () => {
    expect(classifySqm(4000, 5000).tone).toBe('below');
    expect(classifySqm(5100, 5000).tone).toBe('range');
    expect(classifySqm(6000, 5000).tone).toBe('above');
    expect(classifySqm(0, 5000)).toBeNull();
  });
});

describe('buildSelectionDocument — não vaza a origem para o cliente', () => {
  // Remove os src das fotos (a URL da imagem não aparece no PDF impresso)
  const visibleHtml = (html) => html.replace(/<img\b[^>]*>/g, '<img>');

  const clientHtml = buildSelectionDocument({
    model: buildSelectionModel({ selection: SELECTION, items: ITEMS, plan: 'premium' }),
    branding: { companyName: 'Imobiliária Parceira' },
  });

  const freeHtml = buildSelectionDocument({
    model: buildSelectionModel({ selection: SELECTION, items: ITEMS, plan: 'free' }),
  });

  it('plano gratuito: sem botão de imprimir, com bloqueio de impressão e chamada Premium', () => {
    expect(freeHtml).not.toContain('data-radar-action="print"');
    expect(freeHtml).toContain('data-radar-action="upgrade"');
    expect(freeHtml).toMatch(/<body[^>]*print-locked/);
    expect(freeHtml).toContain('bloqueado');
  });

  it('premium: botão de imprimir liberado', () => {
    expect(clientHtml).toContain('data-radar-action="print"');
    expect(clientHtml).not.toMatch(/<body[^>]*print-locked/);
  });

  it('prévia gratuita também não vaza a origem', () => {
    const html = visibleHtml(freeHtml);
    expect(html).not.toMatch(/<a\b/i);
    expect(html).not.toMatch(/https?:\/\/(?!fonts\.)/i);
    expect(html).not.toMatch(/olx|viva\s?real|OTIMO APTO|Concorrente XYZ/i);
  });

  it('não contém links, portais, títulos originais, anunciantes nem ruas', () => {
    const html = visibleHtml(clientHtml);
    expect(html).not.toMatch(/<a\b/i);
    expect(html).not.toMatch(/https?:\/\/(?!fonts\.)/i);
    for (const forbidden of [
      /olx/i, /viva\s?real/i, /zap/i, /chaves na m/i, /imovelweb/i,
      /OTIMO APTO/i, /365923/, /Concorrente XYZ/i, /Fulano/i, /Avenida Santa Cruz/i,
      /Chapada Pantanal/i, /Capturado/i,
    ]) {
      expect(html).not.toMatch(forbidden);
    }
  });

  it('mostra o essencial para o cliente', () => {
    expect(clientHtml).toContain('Família Souza');
    expect(clientHtml).toContain('Imóvel 01');
    expect(clientHtml).toContain('Sol da manhã, andar alto.');
    expect(clientHtml).toMatch(/R\$\s?750\.000/);
    expect(clientHtml).toContain('src="https://img.olx.com.br/thumbs700x500/72/1.webp"');
  });

  it('versão interna traz aviso e links', () => {
    const internalHtml = buildSelectionDocument({
      model: buildSelectionModel({ selection: SELECTION, items: ITEMS, mode: 'internal', plan: 'premium' }),
    });
    expect(internalHtml).toContain('USO INTERNO');
    expect(internalHtml).toContain(`href="${ITEMS[1].url}"`);
  });

  it('escapa HTML vindo dos dados', () => {
    const html = buildSelectionDocument({
      model: buildSelectionModel({
        selection: { ...SELECTION, clientName: '<script>alert(1)</script>' }, items: ITEMS, plan: 'premium',
      }),
    });
    expect(html).not.toContain('<script>alert(1)</script>');
  });
});

describe('seleção — duplicados e depreciação', () => {
  const dup = { ...ITEMS[0], id: 'a2', portal: 'vivareal', advertiserName: 'Outra Imobiliária', priceCurrent: 400500 };

  it('consolida anúncio duplicado (mesmo critério do relatório) e mantém o primeiro', () => {
    const model = buildSelectionModel({
      selection: { itemIds: ['a', 'b', 'a2'] }, items: [...ITEMS, dup], plan: 'premium',
    });
    expect(model.cards).toHaveLength(2);
    expect(model.duplicateCount).toBe(1);
    expect(model.cards[0].price).toBe(400000);
  });

  it('dedupeSelectionIds remove duplicados e ids repetidos', () => {
    const { ids, removed } = dedupeSelectionIds(['a', 'a2', 'b', 'b'], [...ITEMS, dup]);
    expect(ids).toEqual(['a', 'b']);
    expect(removed).toBe(2);
  });

  it('mostra valor sugerido só com depreciação > 0', () => {
    const sem = buildSelectionModel({ selection: { itemIds: ['a'] }, items: ITEMS, plan: 'premium' });
    expect(sem.cards[0].suggestedPrice).toBe(0);
    expect(buildSelectionDocument({ model: sem })).not.toContain('card__suggested"');

    const com = buildSelectionModel({ selection: { itemIds: ['a'], options: { depreciationRate: 10 } }, items: ITEMS, plan: 'premium' });
    expect(com.cards[0].suggestedPrice).toBe(360000);
    const html = buildSelectionDocument({ model: com });
    expect(html).toContain('Sugerido c/ depreciação de 10%');
    expect(html).toMatch(/360\.000/);
  });
});
