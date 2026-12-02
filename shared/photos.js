/* ═══════════════════════════════════════════════════════════
   shared/photos.js — Fotos enviadas pelo corretor (puro, testável)

   As fotos ficam numa chave SEPARADA do storage (`propertyPhotos`,
   mapa id → lista de data URLs JPEG já reduzidas), e não dentro de
   `properties`: assim salvar/recapturar um imóvel não regrava
   megabytes de imagem, e a recaptura nunca apaga uma foto enviada.

   A primeira foto é a capa: substitui a foto do anúncio nos cards,
   na Seleção para Cliente e no Laudo.
   ═══════════════════════════════════════════════════════════ */

import { PLAN_LIMITS } from '../firebase/config.js';

export const PHOTO_STORAGE_KEY = 'propertyPhotos';

/** Só imagem embutida (nunca URL externa) — mesmo critério da foto do avaliando. */
export function isEmbeddedPhoto(value) {
  return /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/i.test(String(value || ''));
}

/** Quantas fotos o plano permite por imóvel (plano não informado = gratuito). */
export function photoLimit(plan) {
  return plan === 'premium' ? PLAN_LIMITS.premium.photosPerProperty : PLAN_LIMITS.free.photosPerProperty;
}

export function normalizePhotoList(list, max = Infinity) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(isEmbeddedPhoto))].slice(0, max);
}

/** Mapa saneado; remove listas vazias e ids que não existem mais na base. */
export function normalizePhotoMap(map, validIds = null) {
  const out = {};
  if (!map || typeof map !== 'object') return out;
  for (const [id, list] of Object.entries(map)) {
    if (validIds && !validIds.has(id)) continue;
    const clean = normalizePhotoList(list);
    if (clean.length) out[id] = clean;
  }
  return out;
}

/**
 * Imóveis com a capa enviada aplicada em imageUrl (para cards e relatórios).
 * Não altera os objetos originais; a foto do anúncio continua guardada no item.
 */
export function withPhotos(items, photoMap = {}) {
  return items.map((item) => {
    const list = photoMap[item.id];
    if (!list?.length) return item;
    return { ...item, imageUrl: list[0], photoCount: list.length, hasUploadedPhoto: true };
  });
}

/**
 * Importação de backup: une as fotos do arquivo com as atuais, sem apagar nada.
 * `idMap` traduz o id do backup para o id do imóvel na base (mesclados por link).
 */
export function mergePhotoMaps(current = {}, incoming = {}, idMap = new Map()) {
  const out = { ...normalizePhotoMap(current) };
  for (const [id, list] of Object.entries(normalizePhotoMap(incoming))) {
    const target = idMap.get(id) || id;
    out[target] = normalizePhotoList([...(out[target] || []), ...list], PLAN_LIMITS.premium.photosPerProperty);
  }
  return out;
}

/** Tamanho aproximado em bytes (base64 → binário), para o aviso de espaço. */
export function photoBytes(map = {}) {
  let total = 0;
  for (const list of Object.values(map)) {
    for (const url of list) total += Math.round((String(url).length - String(url).indexOf(',') - 1) * 0.75);
  }
  return total;
}
