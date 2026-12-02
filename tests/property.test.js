import { describe, it, expect } from 'vitest';
import {
  normalizeProperty,
  mergeRecapture,
  inferCondoName,
  enrichProperty,
  parseLocation,
  inferPropertyType,
  matchesFilters,
  hasActiveFilters,
  EMPTY_FILTERS,
} from '../shared/property.js';

describe('normalizeProperty', () => {
  it('preserva campos desconhecidos (não descarta dados novos)', () => {
    const item = normalizeProperty({ title: 'X', customField: 42, duplicateCount: 2 });
    expect(item.customField).toBe(42);
    expect(item.duplicateCount).toBe(2);
  });

  it('valores explícitos da captura vencem a inferência', () => {
    const item = normalizeProperty({
      title: 'Apartamento 3 quartos',
      bedrooms: 2,
      imageUrl: 'https://img.exemplo/a.jpg',
      neighborhood: 'Centro',
    });
    expect(item.bedrooms).toBe(2);
    expect(item.imageUrl).toBe('https://img.exemplo/a.jpg');
    expect(item.neighborhood).toBe('Centro');
  });

  it('é idempotente', () => {
    const once = normalizeProperty({ title: 'Casa 3 quartos', portal: 'olx', location: 'Cuiabá, Despraiado', id: 'a' });
    expect(normalizeProperty(once)).toEqual({ ...once, updatedAt: once.updatedAt, createdAt: once.createdAt });
  });

  it('gera id só quando pedido', () => {
    expect(normalizeProperty({}, { generateId: false }).id).toBe('');
    expect(normalizeProperty({}).id).toMatch(/[0-9a-f-]{36}/);
  });

  it('normaliza URL quando pedido', () => {
    expect(normalizeProperty({ url: 'https://WWW.olx.com.br/a/#x' }, { normalizeUrl: true }).url)
      .toBe('https://www.olx.com.br/a');
  });
});

describe('mergeRecapture', () => {
  it('recaptura sem foto/quartos não apaga o que já estava salvo', () => {
    const current = normalizeProperty({ id: 'x', title: 'Casa 3 quartos', imageUrl: 'https://img/a.jpg', priceCurrent: 100 });
    const incoming = normalizeProperty({ title: 'Casa', priceCurrent: 90 }, { generateId: false });
    const merged = mergeRecapture(current, incoming);
    expect(merged.imageUrl).toBe('https://img/a.jpg');
    expect(merged.bedrooms).toBe(3);
    expect(merged.priceCurrent).toBe(90);
  });

  it('valor novo da recaptura substitui o antigo', () => {
    const current = normalizeProperty({ imageUrl: 'https://img/a.jpg' });
    const incoming = normalizeProperty({ imageUrl: 'https://img/b.jpg' });
    expect(mergeRecapture(current, incoming).imageUrl).toBe('https://img/b.jpg');
  });
});

describe('enrichProperty — backfill a partir dos textos antigos', () => {
  it('OLX: extrai quartos/banheiros/vagas, imagem e condomínio das notas', () => {
    const out = enrichProperty({
      portal: 'olx',
      title: 'Sobrado Chácara dos pinheiros',
      typology: '245 metros quadrados · 3 quartos · 4 banheiros · 2 vagas de garagem',
      location: 'Cuiabá, Chácara dos Pinheiros',
      notes: 'Capturado da OLX.\nInfos de preço: Condomínio R$ 1.542\nImagem: https://img.olx.com.br/thumbs700x500/72/1.webp',
    });
    expect(out).toMatchObject({
      bedrooms: 3, bathrooms: 4, parking: 2,
      propertyType: 'sobrado',
      neighborhood: 'Chácara dos Pinheiros', city: 'Cuiabá',
      imageUrl: 'https://img.olx.com.br/thumbs700x500/72/1.webp',
      condoFee: 1542,
    });
  });

  it('Viva Real: lê anunciante e localização bairro, cidade · rua', () => {
    const out = enrichProperty({
      portal: 'vivareal',
      title: 'Casa para comprar em Santa Cruz, Cuiabá',
      typology: 'Casa · 167 m² · 3 quartos · 2 banheiros · 2 vagas',
      location: 'Santa Cruz, Cuiabá · Avenida Santa Cruz',
      notes: 'Viva Real — capturado automaticamente\nAnunciante: Imobiliária Exemplo',
    });
    expect(out).toMatchObject({
      bedrooms: 3, bathrooms: 2, parking: 2, propertyType: 'casa',
      neighborhood: 'Santa Cruz', city: 'Cuiabá', advertiserName: 'Imobiliária Exemplo',
    });
  });

  it('ImovelWeb: "5 ban." conta como banheiros', () => {
    expect(enrichProperty({ typology: '250 m² tot. · 4 quartos · 5 ban. · 5 vagas' }).bathrooms).toBe(5);
  });

  it('sem dados retorna zeros e vazios', () => {
    expect(enrichProperty({})).toEqual({
      bedrooms: 0, bathrooms: 0, parking: 0, propertyType: '',
      neighborhood: '', city: '', condoName: '', imageUrl: '', advertiserName: '', condoFee: 0,
    });
  });
});

describe('inferCondoName', () => {
  it('lê o nome do condomínio sem a palavra "Condomínio"', () => {
    expect(inferCondoName('OTÍMO APARTAMENTO A VENDA NO CONDOMÍNIO RESIDENCIAL CHAPADA PANTANAL. codigo: 365923'))
      .toBe('Residencial Chapada Pantanal');
    expect(inferCondoName('Cuiabá, Condomínio Florais Itália')).toBe('Florais Itália');
  });

  it('mantém Residencial/Edifício/Villaggio como parte do nome e expande abreviações', () => {
    expect(inferCondoName('Apartamento no Residencial Jardins, 3 quartos')).toBe('Residencial Jardins');
    expect(inferCondoName('Imóvel para venda Ed. Saint Riom,117 m2- 3 quartos')).toBe('Edifício Saint Riom');
    expect(inferCondoName('Apartamento para comprar com 90 m² em VILLAGGIO BRUNELLO')).toBe('Villaggio Brunello');
  });

  it('ignora "fechado" e para em palavras genéricas', () => {
    expect(inferCondoName('Casa em condomínio fechado Alphaville Cuiabá')).toBe('Alphaville');
  });

  it('não confunde taxa de condomínio nem "residencial" genérico com nome', () => {
    expect(inferCondoName('Infos de preço: Condomínio R$ 542')).toBe('');
    expect(inferCondoName('Imóvel residencial em Cuiabá')).toBe('');
  });

  it('enrichProperty preenche condoName sem usar o conjunto comparável', () => {
    const out = enrichProperty({
      title: 'Apartamento 3 quartos', groupKey: 'Apartamentos 3Q Jardim Itália',
      location: 'Cuiabá, Condomínio Florais Itália', notes: 'Infos de preço: Condomínio R$ 900', portal: 'olx',
    });
    expect(out.condoName).toBe('Florais Itália');
  });
});

describe('parseLocation', () => {
  it('OLX usa cidade, bairro', () => {
    expect(parseLocation('Cuiabá, Despraiado', 'olx')).toEqual({ neighborhood: 'Despraiado', city: 'Cuiabá' });
  });
  it('Chaves na Mão remove /UF', () => {
    expect(parseLocation('Areão, Cuiabá/MT', 'chavesnamao')).toEqual({ neighborhood: 'Areão', city: 'Cuiabá' });
  });
  it('ImovelWeb ignora a rua e o nome do estado', () => {
    expect(parseLocation('Rua X · Quilombo, Cuiabá', 'imovelweb')).toEqual({ neighborhood: 'Quilombo', city: 'Cuiabá' });
    expect(parseLocation('Endereço não informado · Cuiabá, Mato Grosso', 'imovelweb')).toEqual({ neighborhood: '', city: 'Cuiabá' });
  });
  it('ImovelWeb com número na rua não confunde rua com bairro', () => {
    expect(parseLocation('Avenida Manoel José de Arruda, 3300 BL 4 APT 201 · Porto, Cuiabá', 'imovelweb'))
      .toEqual({ neighborhood: 'Porto', city: 'Cuiabá' });
    expect(parseLocation('Amarílio De Almeida, 215 · Poção, Cuiabá', 'imovelweb'))
      .toEqual({ neighborhood: 'Poção', city: 'Cuiabá' });
    expect(parseLocation('Rodovia Arquiteto Hélder Cândia, · Ribeirão do Lipa, Cuiabá', 'imovelweb'))
      .toEqual({ neighborhood: 'Ribeirão do Lipa', city: 'Cuiabá' });
    // mesmo sem o portal informado
    expect(parseLocation('Avenida Marechal Deodoro, 1150 · Centro Norte, Cuiabá'))
      .toEqual({ neighborhood: 'Centro Norte', city: 'Cuiabá' });
  });
  it('segmento sem vírgula vira bairro/condomínio', () => {
    expect(parseLocation('VILLAGGIO BRUNELLO · Rua Y', 'vivareal')).toEqual({ neighborhood: 'VILLAGGIO BRUNELLO', city: '' });
  });
});

describe('inferPropertyType', () => {
  it('prioriza o tipo mais específico', () => {
    expect(inferPropertyType('Sobrado Chácara dos pinheiros')).toBe('sobrado');
    expect(inferPropertyType('Cobertura duplex no apartamento')).toBe('cobertura');
    expect(inferPropertyType('Fazenda/Sítio/Chácara para comprar')).toBe('rural');
    expect(inferPropertyType('Lote em condomínio')).toBe('terreno');
  });
  it('usa a primeira fonte que identifica', () => {
    expect(inferPropertyType('', 'Apartamento 2 quartos')).toBe('apartamento');
  });
});

describe('matchesFilters', () => {
  const apto = normalizeProperty({
    title: 'Apartamento', priceCurrent: 450000, area: 80, portal: 'olx',
    typology: '80 m² · 3 quartos · 2 vagas', location: 'Cuiabá, Jardim Itália',
  });

  it('sem filtros aceita tudo', () => {
    expect(matchesFilters(apto, EMPTY_FILTERS)).toBe(true);
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
  });

  it('faixas de preço e área', () => {
    expect(matchesFilters(apto, { priceMin: 400000, priceMax: 500000 })).toBe(true);
    expect(matchesFilters(apto, { priceMax: 449999 })).toBe(false);
    expect(matchesFilters(apto, { areaMin: 81 })).toBe(false);
  });

  it('quartos e vagas mínimos', () => {
    expect(matchesFilters(apto, { bedroomsMin: 3, parkingMin: 2 })).toBe(true);
    expect(matchesFilters(apto, { bedroomsMin: 4 })).toBe(false);
  });

  it('imóvel sem área não passa em filtro de área máxima', () => {
    expect(matchesFilters({ ...apto, area: 0 }, { areaMax: 100 })).toBe(false);
  });

  it('local busca bairro sem acento', () => {
    expect(matchesFilters(apto, { place: 'jardim italia' })).toBe(true);
    expect(matchesFilters(apto, { place: 'centro' })).toBe(false);
  });

  it('tipo e portal', () => {
    expect(matchesFilters(apto, { propertyType: 'apartamento', portal: 'olx' })).toBe(true);
    expect(matchesFilters(apto, { propertyType: 'casa' })).toBe(false);
  });
});
