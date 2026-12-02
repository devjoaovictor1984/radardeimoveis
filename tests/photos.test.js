import { describe, it, expect } from 'vitest';
import {
  isEmbeddedPhoto, mergePhotoMaps, normalizePhotoList, normalizePhotoMap, photoBytes, photoLimit, withPhotos,
} from '../shared/photos.js';
import { buildAppraisalModel } from '../report/appraisal-lib.js';
import { buildAppraisalDocument } from '../report/appraisal-pdf.js';
import { buildSelectionModel } from '../report/selection-lib.js';
import { mergeRecapture, normalizeProperty } from '../shared/property.js';

const A = 'data:image/jpeg;base64,AAAA';
const B = 'data:image/jpeg;base64,BBBB';
const C = 'data:image/png;base64,CCCC';

describe('fotos enviadas', () => {
  it('aceita só imagem embutida', () => {
    expect(isEmbeddedPhoto(A)).toBe(true);
    expect(isEmbeddedPhoto('https://site.com/x.jpg')).toBe(false);
    expect(isEmbeddedPhoto('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isEmbeddedPhoto('data:image/svg+xml;base64,AAAA')).toBe(false);
  });

  it('limite por plano: gratuito 1 (capa), Premium 5; sem plano = gratuito', () => {
    expect(photoLimit('free')).toBe(1);
    expect(photoLimit(undefined)).toBe(1);
    expect(photoLimit('premium')).toBe(5);
  });

  it('normaliza lista: remove inválidas e repetidas, respeita máximo', () => {
    expect(normalizePhotoList([A, A, 'x', B, C], 2)).toEqual([A, B]);
  });

  it('mapa descarta ids que saíram da base', () => {
    expect(normalizePhotoMap({ x: [A], y: [B], z: [] }, new Set(['x']))).toEqual({ x: [A] });
  });

  it('a capa enviada substitui a foto do anúncio sem alterar o original', () => {
    const items = [{ id: 'x', imageUrl: 'https://portal/foto.jpg' }, { id: 'y', imageUrl: 'https://portal/y.jpg' }];
    const out = withPhotos(items, { x: [B, A] });
    expect(out[0].imageUrl).toBe(B);
    expect(out[0].photoCount).toBe(2);
    expect(out[1].imageUrl).toBe('https://portal/y.jpg');
    expect(items[0].imageUrl).toBe('https://portal/foto.jpg');
  });

  it('importação une fotos, traduz ids e não apaga as atuais', () => {
    const merged = mergePhotoMaps({ base1: [A] }, { backup1: [B], novo: [C] }, new Map([['backup1', 'base1']]));
    expect(merged.base1).toEqual([A, B]);
    expect(merged.novo).toEqual([C]);
  });

  it('estima o tamanho ocupado', () => {
    expect(photoBytes({ x: [A, B] })).toBe(6);
  });

  it('recaptura do anúncio não toca nas fotos enviadas (ficam em chave própria)', () => {
    const current = normalizeProperty({ id: 'x', title: 'Casa', imageUrl: 'https://portal/a.jpg', priceCurrent: 1 });
    const merged = mergeRecapture(current, normalizeProperty({ title: 'Casa', imageUrl: 'https://portal/b.jpg', priceCurrent: 1 }, { generateId: false }));
    expect(withPhotos([merged], { x: [A] })[0].imageUrl).toBe(A);
  });
});

describe('fotos nos relatórios', () => {
  const items = [
    { id: 's1', title: 'Venda carteira', status: 'sold', area: 100, priceCurrent: 0,
      sale: { price: 500000, date: '2026-10-01', source: 'own_broker', verification: 'documented' } },
    { id: 'o1', title: 'Anúncio', status: 'active', area: 100, priceCurrent: 550000, imageUrl: 'https://portal/o1.jpg' },
  ];
  const photos = { s1: [A, B] };

  it('venda cadastrada sem anúncio mostra a capa enviada no laudo', () => {
    const model = buildAppraisalModel({
      appraisal: { engineVersion: 2, subject: { area: 100 }, itemIds: ['s1', 'o1'] },
      items: withPhotos(items, photos), plan: 'premium', now: new Date('2026-11-27'),
    });
    expect(model.soldCards[0].imageUrl).toBe(A);
    expect(buildAppraisalDocument({ model })).toContain(A);
  });

  it('seleção para cliente usa a capa enviada do anúncio', () => {
    const model = buildSelectionModel({ selection: { itemIds: ['o1'] }, items: withPhotos(items, { o1: [C] }), plan: 'premium' });
    expect(model.cards[0].imageUrl).toBe(C);
  });
});
