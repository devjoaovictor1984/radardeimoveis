/* ═══════════════════════════════════════════════════════════
   report/selection-lib.js — Seleção para Cliente (captação)
   Funções puras: montam o modelo do relatório a partir dos imóveis.

   Regra central: a versão do CLIENTE só recebe campos de uma lista
   branca (toClientCard). Link, portal, título original do anúncio,
   anunciante, rua e observações nunca entram — nem por engano num
   template novo, porque o template só enxerga o card sanitizado.
   ═══════════════════════════════════════════════════════════ */

import { PROPERTY_TYPE_LABELS, commercialStatus, normalizeProperty, normalizeText } from '../shared/property.js';
import { PLAN_LIMITS } from '../firebase/config.js';
import { buildDuplicateIndex } from './lib.js';

export const SELECTION_STORAGE_KEY = 'clientSelections';

// Plano gratuito: prévia limitada e sem impressão (mesma regra do relatório analista)
export const SELECTION_FREE_LIMIT = PLAN_LIMITS.free.selectionItems;

export const DEFAULT_SELECTION_OPTIONS = Object.freeze({
  includePhotos: true,
  showNeighborhood: true,
  showCondoName: false,
  showCondoFee: true,
  showListingAge: false,
  depreciationRate: 0,  // % aplicado sobre o preço para o "valor sugerido" (0 = não mostra)
  includeUnavailable: false, // vendidos/retirados não aparecem como oportunidade disponível
});

/** Só imóveis em oferta são oportunidades para o cliente. */
export function isAvailableForClient(item) {
  return commercialStatus(item) === 'offer';
}

/**
 * Remove anúncios duplicados (mesmo imóvel em imobiliárias diferentes), com o mesmo
 * critério do relatório analista. Mantém o primeiro de cada grupo para preservar a
 * ordem e os códigos que o corretor já montou. Retorna { ids, removed }.
 */
export function dedupeSelectionIds(ids, items) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const unique = [...new Set(ids)];
  const dupIndex = buildDuplicateIndex(unique.map((id) => byId.get(id)).filter(Boolean));
  const seen = new Set();
  const kept = unique.filter((id) => {
    const clusterId = dupIndex.get(id)?.clusterId;
    if (!clusterId) return true;
    if (seen.has(clusterId)) return false;
    seen.add(clusterId);
    return true;
  });
  return { ids: kept, removed: ids.length - kept.length };
}

export function clampDepreciation(value) {
  const rate = Number(value) || 0;
  return Math.min(30, Math.max(0, rate));
}

const PORTAL_LABELS = {
  manual: 'Manual', olx: 'OLX', vivareal: 'Viva Real', chavesnamao: 'Chaves na Mão',
  zapimoveis: 'ZAP Imóveis', imovelweb: 'ImovelWeb', outro: 'Outro',
};

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function median(values) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = (sorted.length - 1) / 2;
  return (sorted[Math.floor(mid)] + sorted[Math.ceil(mid)]) / 2;
}

/** Código curto e estável dentro da seleção: "01", "02"… */
export function selectionCode(index) {
  return String(index + 1).padStart(2, '0');
}

/**
 * Título gerado a partir dos dados estruturados. Nunca usa o título do anúncio,
 * que costuma ser único e achável no Google.
 */
export function buildClientTitle(item) {
  const type = PROPERTY_TYPE_LABELS[item.propertyType] || 'Imóvel';
  const parts = [type];
  if (item.bedrooms > 0) parts.push(plural(item.bedrooms, 'quarto', 'quartos'));
  if (item.area > 0) parts.push(`${Math.round(item.area)} m²`);
  return parts.join(' · ');
}

export function formatPlace(item, options = DEFAULT_SELECTION_OPTIONS) {
  const parts = [];
  // Portais às vezes põem o condomínio no lugar do bairro ("Cuiabá, Condomínio Florais Itália").
  // Nesse caso o "bairro" é o condomínio: só aparece se "Nome do condomínio" estiver marcado.
  const condoKey = normalizeText(item.condoName);
  const neighborhoodIsCondo = Boolean(condoKey) && normalizeText(item.neighborhood).includes(condoKey);
  // condoName (nome real do condomínio), nunca groupKey (conjunto comparável do corretor)
  if (options.showCondoName && item.condoName) parts.push(item.condoName);
  if (options.showNeighborhood && item.neighborhood && !neighborhoodIsCondo) parts.push(item.neighborhood);
  if (item.city) parts.push(item.city);
  return [...new Set(parts)].join(' · ');
}

/**
 * Dias desde a primeira captura (recordDate). O anúncio pode ser mais antigo que isso,
 * por isso o texto diz "pelo menos". Sem data ou capturado hoje → null (não mostra).
 */
export function listingAgeDays(recordDate, now = new Date()) {
  if (!recordDate) return null;
  const start = new Date(`${String(recordDate).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(start.getTime())) return null;
  const days = Math.floor((now.getTime() - start.getTime()) / 86400000);
  return days > 0 ? days : null;
}

export function formatListingAge(days) {
  if (!(days > 0)) return '';
  if (days < 60) return `Anunciado há pelo menos ${plural(days, 'dia', 'dias')}`;
  return `Anunciado há pelo menos ${plural(Math.floor(days / 30), 'mês', 'meses')}`;
}

/** Lista branca do que o cliente pode ver. */
export function toClientCard(item, index, options = DEFAULT_SELECTION_OPTIONS, note = '', now = new Date()) {
  const price = Number(item.priceCurrent ?? item.price ?? 0);
  const area = Number(item.area || 0);
  const deprRate = clampDepreciation(options.depreciationRate);
  return {
    code: selectionCode(index),
    title: buildClientTitle(item),
    place: formatPlace(item, options),
    price,
    suggestedPrice: deprRate > 0 && price > 0 ? price * (1 - deprRate / 100) : 0,
    deprRate,
    area,
    pricePerSqm: price > 0 && area > 0 ? price / area : 0,
    bedrooms: Number(item.bedrooms || 0),
    bathrooms: Number(item.bathrooms || 0),
    parking: Number(item.parking || 0),
    condoFee: options.showCondoFee ? Number(item.condoFee || 0) : 0,
    imageUrl: options.includePhotos ? String(item.imageUrl || '') : '',
    listingAge: options.showListingAge ? formatListingAge(listingAgeDays(item.recordDate, now)) : '',
    note: String(note || '').trim(),
  };
}

/** Versão do corretor: mesmo card + dados de origem para localizar o anúncio. */
export function toInternalCard(item, index, options, note, now) {
  return {
    ...toClientCard(item, index, options, note, now),
    originalTitle: item.title || '',
    url: item.url || '',
    portalLabel: PORTAL_LABELS[item.portal] || 'Outro',
    advertiserName: item.advertiserName || '',
    street: String(item.location || ''),
  };
}

/** Posição do R$/m² em relação à mediana da própria seleção. */
export function classifySqm(pricePerSqm, medianSqm) {
  if (!(pricePerSqm > 0 && medianSqm > 0)) return null;
  const deviation = ((pricePerSqm - medianSqm) / medianSqm) * 100;
  if (deviation <= -8) return { tone: 'below', label: 'm² abaixo da média da seleção', deviation };
  if (deviation >= 8) return { tone: 'above', label: 'm² acima da média da seleção', deviation };
  return { tone: 'range', label: 'm² na média da seleção', deviation };
}

/**
 * Monta o modelo do relatório.
 * Sem plano informado, trata como gratuito (falha fechada).
 * @param {{ selection: object, items: object[], mode: 'client'|'internal', plan?: string, now?: Date }} args
 */
export function buildSelectionModel({ selection, items, mode = 'client', plan = 'free', now = new Date() }) {
  const isPremium = plan === 'premium';
  const options = { ...DEFAULT_SELECTION_OPTIONS, ...(selection.options || {}) };
  const byId = new Map(items.map((item) => [item.id, item]));
  const rawIds = Array.isArray(selection.itemIds) ? selection.itemIds : [];
  // Mesma consolidação de duplicados do relatório analista (senão a seleção conta a mais)
  const { ids, removed: duplicateCount } = dedupeSelectionIds(rawIds, items);
  // normalizeProperty preenche recordDate vazio com hoje; mantém o original para não inventar a idade
  const existing = ids.map((id) => byId.get(id)).filter(Boolean);
  // Vendidos, retirados e desconsiderados não são oportunidades disponíveis
  const available = options.includeUnavailable ? existing : existing.filter(isAvailableForClient);
  const found = available.map((item) => ({ ...normalizeProperty(item), recordDate: item.recordDate || '' }));
  const limit = isPremium ? Infinity : SELECTION_FREE_LIMIT;
  const visible = found.slice(0, limit);
  const notes = selection.notes || {};

  const toCard = mode === 'internal' ? toInternalCard : toClientCard;
  const cards = visible.map((item, index) => toCard(item, index, options, notes[item.id], now));
  const medianSqm = median(cards.map((c) => c.pricePerSqm));
  cards.forEach((card) => { card.sqmPosition = classifySqm(card.pricePerSqm, medianSqm); });

  const prices = cards.map((c) => c.price).filter((p) => p > 0);
  return {
    mode,
    canPrint: isPremium,
    title: String(selection.title || '').trim() || 'Seleção de imóveis',
    clientName: String(selection.clientName || '').trim(),
    brokerName: String(selection.brokerName || '').trim(),
    message: String(selection.message || '').trim(),
    generatedAt: now.toISOString(),
    options,
    cards,
    stats: {
      count: cards.length,
      priceMin: prices.length ? Math.min(...prices) : 0,
      priceMax: prices.length ? Math.max(...prices) : 0,
      medianSqm,
    },
    missingCount: ids.length - existing.length,
    unavailableCount: existing.length - available.length,
    duplicateCount,
    lockedCount: found.length - visible.length,
  };
}
