import { describe, it, expect } from 'vitest';
import { remapSavedDoc, mergeSavedDocs, mergeBranding } from '../shared/backup.js';

describe('remapSavedDoc', () => {
  const idMap = new Map([['old1', 'new1'], ['old2', 'new2']]);

  it('traduz ids de imóveis da seleção (itemIds e notas)', () => {
    const sel = { id: 's1', itemIds: ['old1', 'x'], notes: { old1: 'gostou', x: 'ok' } };
    expect(remapSavedDoc(sel, idMap)).toEqual({ id: 's1', itemIds: ['new1', 'x'], notes: { new1: 'gostou', x: 'ok' } });
  });

  it('traduz ids da avaliação (itemIds, excludedIds, adjustments)', () => {
    const apr = { id: 'a1', itemIds: ['old1', 'old2'], excludedIds: ['old2'], adjustments: { old1: { pct: 5 } }, subject: { area: 60 } };
    const out = remapSavedDoc(apr, idMap);
    expect(out.itemIds).toEqual(['new1', 'new2']);
    expect(out.excludedIds).toEqual(['new2']);
    expect(out.adjustments).toEqual({ new1: { pct: 5 } });
    expect(out.subject).toEqual({ area: 60 });
  });

  it('remove duplicata quando dois ids do backup caem no mesmo imóvel', () => {
    const map = new Map([['a', 'z'], ['b', 'z']]);
    expect(remapSavedDoc({ id: 's', itemIds: ['a', 'b'] }, map).itemIds).toEqual(['z']);
  });

  it('não cria campos que o documento não tinha', () => {
    expect(remapSavedDoc({ id: 's' }, idMap)).toEqual({ id: 's' });
  });
});

describe('mergeSavedDocs', () => {
  it('adiciona novos e nunca apaga os da base', () => {
    const r = mergeSavedDocs([{ id: 'a', updatedAt: '2026-01-01' }], [{ id: 'b', updatedAt: '2026-01-02' }]);
    expect(r.docs.map((d) => d.id)).toEqual(['a', 'b']);
    expect(r).toMatchObject({ added: 1, updated: 0 });
  });

  it('mesmo id: fica a versão mais recente', () => {
    const base = [{ id: 'a', title: 'velho', updatedAt: '2026-01-01' }];
    expect(mergeSavedDocs(base, [{ id: 'a', title: 'novo', updatedAt: '2026-02-01' }]).docs[0].title).toBe('novo');
    expect(mergeSavedDocs(base, [{ id: 'a', title: 'antigo', updatedAt: '2025-12-01' }]).docs[0].title).toBe('velho');
  });

  it('ignora entradas sem id e aceita base vazia/ausente', () => {
    const r = mergeSavedDocs(undefined, [null, { title: 'sem id' }, { id: 'ok' }]);
    expect(r.docs).toEqual([{ id: 'ok' }]);
  });

  it('aplica o mapa de ids nos documentos importados', () => {
    const r = mergeSavedDocs([], [{ id: 's', itemIds: ['old'] }], new Map([['old', 'new']]));
    expect(r.docs[0].itemIds).toEqual(['new']);
  });
});

describe('mergeBranding', () => {
  it('usa a marca do backup quando a base não tem', () => {
    expect(mergeBranding(null, { companyName: 'Imob X', logoBase64: 'data:x' })).toEqual({ companyName: 'Imob X', logoBase64: 'data:x' });
  });

  it('não sobrescreve a marca já configurada', () => {
    expect(mergeBranding({ companyName: 'Atual' }, { companyName: 'Backup' })).toBeNull();
  });

  it('backup sem marca não muda nada', () => {
    expect(mergeBranding(null, null)).toBeNull();
    expect(mergeBranding({}, { companyName: '' })).toBeNull();
  });
});
