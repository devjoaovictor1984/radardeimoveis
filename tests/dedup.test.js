import { describe, it, expect } from 'vitest';
import { buildDuplicateIndex, collapseDuplicates } from '../report/lib.js';

const DETAILS = '3 quartos · 151 metros quadrados · 2 vagas de garagem · 4 banheiros';

function house(id, price, title, overrides = {}) {
  return {
    id,
    groupKey: 'Primor das Torres',
    location: 'Cuiabá - MT',
    area: 151,
    typology: DETAILS,
    title,
    priceCurrent: price,
    price,
    status: 'active',
    ...overrides,
  };
}

describe('deduplicação — mesmo imóvel, imobiliárias diferentes', () => {
  it('agrupa um repost real (mesmos atributos + preço ~igual + título parecido)', () => {
    const items = [
      house('a', 850000, 'Casa térrea 3 suítes Primor das Torres'),
      house('b', 855000, 'Casa térrea 3 suítes Primor das Torres - venda'),
    ];
    const { items: collapsed, removed } = collapseDuplicates(items);
    expect(collapsed.length).toBe(1);
    expect(removed).toBe(1);
    expect(collapsed[0].duplicateCount).toBe(2);
  });

  it('NÃO agrupa casas distintas com a mesma planta mas preços diferentes', () => {
    const items = [
      house('a', 800000, 'Casa térrea 3 suítes Primor das Torres'),
      house('b', 870000, 'Casa térrea 3 suítes Primor das Torres'),
      house('c', 940000, 'Casa térrea 3 suítes Primor das Torres'),
      house('d', 1010000, 'Casa térrea 3 suítes Primor das Torres'),
    ];
    const { items: collapsed, removed } = collapseDuplicates(items);
    expect(collapsed.length).toBe(4);
    expect(removed).toBe(0);
  });

  it('trata como duplicado quando m² e valor são exatamente iguais, mesmo com títulos diferentes', () => {
    const items = [
      house('a', 900000, 'Casa térrea 3 suítes Primor das Torres'),
      house('b', 900000, 'Excelente oportunidade no melhor condomínio da região'),
    ];
    const { items: collapsed, removed } = collapseDuplicates(items);
    expect(collapsed.length).toBe(1);
    expect(removed).toBe(1);
  });

  it('dissolve cluster grande demais (plantas idênticas) em vez de consolidar tudo', () => {
    const items = [];
    for (let i = 0; i < 6; i++) {
      items.push(house(`h${i}`, 850000 + i * 1000, 'Casa térrea 3 suítes Primor das Torres'));
    }
    const dupIndex = buildDuplicateIndex(items);
    // nenhum item entra no índice → cluster acima do limite foi dissolvido
    expect([...dupIndex.keys()].length).toBe(0);
    const { items: collapsed, removed } = collapseDuplicates(items, dupIndex);
    expect(collapsed.length).toBe(6);
    expect(removed).toBe(0);
  });
});
