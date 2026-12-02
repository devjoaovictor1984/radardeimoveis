import { describe, it, expect } from 'vitest';
import {
  commercialStatus,
  effectivePrice,
  hasActiveSaleFilters,
  matchesFilters,
  matchesSaleFilters,
  mergeRecapture,
  normalizeProperty,
  normalizeSale,
  registerSale,
  undoSale,
  compareSalesByDate,
} from '../shared/property.js';
import { CSV_HEADER, CSV_LEGACY_HEADER, buildCsv, itemToCsvValues } from '../shared/csv.js';
import { buildSelectionModel } from '../report/selection-lib.js';

const NOW = new Date('2026-11-27T12:00:00');

const LISTED = normalizeProperty({
  id: 'x1', title: 'Apto 2 quartos', url: 'https://olx.com.br/x1', portal: 'olx', priceCurrent: 350000, priceInitial: 380000,
  area: 70, imageUrl: 'https://img/1.jpg', recordDate: '2026-05-01', status: 'price_changed',
  history: [{ type: 'price_update', label: 'Preço alterado de 380000 para 350000', at: '2026-07-01T00:00:00Z' }],
});

describe('natureza comercial', () => {
  it('é derivada do status e independe da origem', () => {
    expect(commercialStatus({ status: 'active' })).toBe('offer');
    expect(commercialStatus({ status: 'price_changed' })).toBe('offer');
    expect(commercialStatus({ status: 'sold' })).toBe('sold');
    expect(commercialStatus({ status: 'removed' })).toBe('unavailable'); // removido ≠ vendido
    expect(commercialStatus({ status: 'paused' })).toBe('unavailable');
    expect(commercialStatus({ status: 'excluded' })).toBe('excluded');
    expect(commercialStatus({ status: 'unknown' })).toBe('unknown');
    expect(commercialStatus({})).toBe('offer'); // registro antigo sem status = ativo
    expect(commercialStatus({ status: 'sold', isManual: true })).toBe('sold');
  });
});

describe('migração retrocompatível', () => {
  it('imóvel "Vendido" de versão antiga ganha venda SEM valor (não presume o anunciado)', () => {
    const legacy = normalizeProperty({ id: 'old', title: 'Casa', status: 'sold', priceCurrent: 400000 });
    expect(legacy.sale.price).toBe(0);
    expect(legacy.sale.verification).toBe('pending');
    expect(legacy.priceCurrent).toBe(400000);
    expect(effectivePrice(legacy)).toBe(400000); // lista mostra o anunciado, mas o motor exige valor
  });

  it('normalização é idempotente e preserva campos', () => {
    const once = normalizeProperty({ ...LISTED, extra: 1 });
    const twice = normalizeProperty(once);
    expect(twice).toEqual(once);
    expect(twice.extra).toBe(1);
  });

  it('anúncios existentes continuam ofertas e sem venda', () => {
    expect(commercialStatus(LISTED)).toBe('offer');
    expect(LISTED.sale).toBeUndefined();
  });
});

describe('normalizeSale', () => {
  it('valores negativos/inválidos viram 0; fonte e verificação desconhecidas são saneadas', () => {
    const s = normalizeSale({ price: -10, date: '2026-13-45', source: 'hacker', verification: 'certified', lastAskingPrice: 'abc' });
    expect(s.price).toBe(0);
    expect(s.date).toBe('');
    expect(s.source).toBe('');
    expect(s.verification).toBe('pending');
    expect(s.lastAskingPrice).toBe(0);
  });
});

describe('registrar venda de um imóvel existente', () => {
  const soldItem = normalizeProperty(registerSale(LISTED, {
    price: 320000, date: '2026-11-10', source: 'own_broker', verification: 'documented',
  }, NOW));

  it('converte para vendido preservando histórico, preços, fotos e link', () => {
    expect(soldItem.id).toBe(LISTED.id); // não cria um registro novo (não duplica no limite do plano)
    expect(soldItem.status).toBe('sold');
    expect(soldItem.priceInitial).toBe(380000);
    expect(soldItem.priceCurrent).toBe(350000);
    expect(soldItem.url).toBe(LISTED.url);
    expect(soldItem.imageUrl).toBe(LISTED.imageUrl);
    expect(soldItem.recordDate).toBe('2026-05-01');
    expect(soldItem.history).toHaveLength(2);
    expect(soldItem.history[0].type).toBe('sale_registered');
    expect(soldItem.sale.lastAskingPrice).toBe(350000);
    expect(soldItem.sale.originalAskingPrice).toBe(380000);
  });

  it('preço efetivo passa a ser o valor vendido', () => {
    expect(effectivePrice(soldItem)).toBe(320000);
    expect(matchesFilters(soldItem, { priceMax: 330000 })).toBe(true);
    expect(matchesFilters(soldItem, { sqmMin: 4500 })).toBe(true); // 320000/70 = 4571
  });

  it('recaptura posterior não sobrescreve a venda', () => {
    const incoming = normalizeProperty({ url: LISTED.url, title: 'Apto 2 quartos', priceCurrent: 340000, status: 'active' }, { generateId: false });
    const merged = mergeRecapture(soldItem, incoming);
    expect(merged.status).toBe('sold');
    expect(merged.sale).toEqual(soldItem.sale);
    expect(merged.priceCurrent).toBe(340000); // anúncio continua no ar: só histórico
    expect(merged.imageUrl).toBe(LISTED.imageUrl);
  });

  it('recaptura mantém o id original do imóvel (avaliações, seleções e fotos continuam ligadas)', () => {
    const incoming = normalizeProperty({ url: LISTED.url, title: 'Apto', priceCurrent: 340000 }); // ganha id novo
    expect(incoming.id).not.toBe(LISTED.id);
    expect(mergeRecapture(LISTED, incoming).id).toBe(LISTED.id);
  });

  it('desfazer venda devolve à oferta e guarda a venda no histórico', () => {
    const undone = normalizeProperty(undoSale(soldItem, NOW));
    expect(undone.status).toBe('active');
    expect(undone.sale).toBeUndefined();
    expect(undone.history[0].previousSale.price).toBe(320000);
  });

  it('editar a venda mantém a data original de registro', () => {
    const edited = registerSale(soldItem, { price: 325000, date: '2026-11-10', source: 'deed', verification: 'documented' }, new Date('2026-12-01'));
    expect(edited.sale.registeredAt).toBe(soldItem.sale.registeredAt);
    expect(edited.sale.price).toBe(325000);
  });
});

describe('filtros da base de vendas', () => {
  const mk = (date, verification = 'documented', source = 'deed') =>
    normalizeProperty({ title: 'v', status: 'sold', sale: { price: 1, date, verification, source } });

  it('períodos de 30/90/180/365 dias', () => {
    const recent = mk('2026-11-10');
    const old = mk('2026-03-01');
    expect(matchesSaleFilters(recent, { periodDays: 30 }, NOW)).toBe(true);
    expect(matchesSaleFilters(old, { periodDays: 180 }, NOW)).toBe(false);
    expect(matchesSaleFilters(old, { periodDays: 365 }, NOW)).toBe(true);
  });

  it('período personalizado, verificação e fonte', () => {
    const s = mk('2026-06-15', 'pending', 'partner');
    expect(matchesSaleFilters(s, { from: '2026-06-01', to: '2026-06-30' }, NOW)).toBe(true);
    expect(matchesSaleFilters(s, { from: '2026-07-01' }, NOW)).toBe(false);
    expect(matchesSaleFilters(s, { verification: 'documented' }, NOW)).toBe(false);
    expect(matchesSaleFilters(s, { source: 'partner' }, NOW)).toBe(true);
  });

  it('filtro de venda ativo exclui anúncios', () => {
    expect(matchesSaleFilters(LISTED, { periodDays: 90 }, NOW)).toBe(false);
    expect(matchesSaleFilters(LISTED, {}, NOW)).toBe(true);
    expect(hasActiveSaleFilters({ periodDays: 0, from: '' })).toBe(false);
  });

  it('ordena vendas mais recentes primeiro', () => {
    const list = [mk('2026-01-01'), mk('2026-10-01'), mk('2026-05-01')].sort(compareSalesByDate);
    expect(list.map((i) => i.sale.date)).toEqual(['2026-10-01', '2026-05-01', '2026-01-01']);
  });
});

describe('seleção para clientes', () => {
  it('vendidos e indisponíveis não aparecem como oportunidade', () => {
    const items = [
      { id: 'a', title: 'A', priceCurrent: 300000, status: 'active' },
      { id: 'b', title: 'B', priceCurrent: 310000, status: 'sold', sale: { price: 290000 } },
      { id: 'c', title: 'C', priceCurrent: 320000, status: 'removed' },
    ];
    const m = buildSelectionModel({ selection: { itemIds: ['a', 'b', 'c'] }, items, plan: 'premium' });
    expect(m.cards).toHaveLength(1);
    expect(m.unavailableCount).toBe(2);
    expect(m.missingCount).toBe(0);
  });
});

describe('exportação CSV', () => {
  const soldItem = normalizeProperty(registerSale(LISTED, { price: 320000, date: '2026-11-10', source: 'own_broker', verification: 'documented' }, NOW));

  it('mantém as 15 colunas antigas na mesma ordem e acrescenta as novas no fim', () => {
    expect(CSV_HEADER.slice(0, CSV_LEGACY_HEADER.length)).toEqual([...CSV_LEGACY_HEADER]);
    expect(CSV_HEADER).toContain('natureza_comercial');
    expect(CSV_HEADER).toContain('fator_oferta');
  });

  it('linha de venda traz valores, fonte, verificação, unitário e fator oferta', () => {
    const row = Object.fromEntries(CSV_HEADER.map((h, i) => [h, itemToCsvValues(soldItem, { now: NOW })[i]]));
    expect(row.natureza_comercial).toBe('Venda efetivada');
    expect(row.valor_anunciado).toBe(350000);
    expect(row.valor_vendido).toBe(320000);
    expect(row.data_venda).toBe('2026-11-10');
    expect(row.fonte_venda).toBe('Venda intermediada pelo próprio corretor');
    expect(row.situacao_verificacao).toBe('Documentada');
    expect(row.valor_unitario).toBe(Math.round(320000 / 70));
    expect(row.fator_oferta).toBe((320000 / 350000).toFixed(4));
  });

  it('anúncio deixa colunas de venda vazias e escapa aspas', () => {
    const csv = buildCsv([{ ...LISTED, title: 'Apto "vista"' }], { now: NOW });
    expect(csv.split('\r\n')).toHaveLength(2);
    expect(csv).toContain('"Apto ""vista"""');
    const row = itemToCsvValues(LISTED, { now: NOW });
    expect(row[CSV_HEADER.indexOf('valor_vendido')]).toBe('');
    expect(row[CSV_HEADER.indexOf('natureza_comercial')]).toBe('Em oferta');
  });
});
