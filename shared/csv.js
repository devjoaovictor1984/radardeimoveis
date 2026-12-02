/* ═══════════════════════════════════════════════════════════
   shared/csv.js — Exportação CSV (pura, testável)
   As 15 colunas originais ficam na MESMA ordem; as colunas de
   natureza comercial e venda são acrescentadas no fim, para não
   quebrar planilhas e importações montadas sobre o formato antigo.
   ═══════════════════════════════════════════════════════════ */

import {
  AREA_TYPE_LABELS, SALE_SOURCE_LABELS, VERIFICATION_LABELS,
  commercialStatus, effectivePrice, pairedOfferFactor,
} from './property.js';

export const CSV_LEGACY_HEADER = Object.freeze([
  'id', 'titulo', 'portal', 'url', 'preco', 'preco_inicial', 'area_m2', 'preco_por_m2', 'status',
  'conjunto', 'tipologia', 'localizacao', 'data_registro', 'dias_monitorando', 'observacoes',
]);

export const CSV_HEADER = Object.freeze([
  ...CSV_LEGACY_HEADER,
  'natureza_comercial', 'valor_anunciado', 'valor_vendido', 'data_venda', 'fonte_venda',
  'situacao_verificacao', 'valor_unitario', 'fator_oferta', 'tipo_area',
]);

const COMMERCIAL_CSV = {
  offer: 'Em oferta', sold: 'Venda efetivada', unavailable: 'Indisponível', excluded: 'Desconsiderado', unknown: 'Desconhecida',
};

function daysSinceDate(dateStr, now) {
  if (!dateStr) return '';
  const diff = Math.floor((now.getTime() - new Date(`${dateStr}T00:00:00`).getTime()) / 86400000);
  return Number.isFinite(diff) && diff >= 0 ? diff : '';
}

function cell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

/**
 * @param {object} item imóvel normalizado
 * @param {{ portalLabel: (p: string) => string, statusLabel: (s: string) => string, now?: Date }} labels
 */
export function itemToCsvValues(item, { portalLabel = (p) => p, statusLabel = (s) => s, now = new Date() } = {}) {
  const sold = commercialStatus(item) === 'sold';
  const asking = Number(item.priceCurrent || item.price || 0);
  const area = Number(item.area) || 0;
  const unitBase = effectivePrice(item);
  const pair = sold ? pairedOfferFactor(item) : null;
  return [
    item.id,
    item.title,
    portalLabel(item.portal),
    item.url,
    asking,
    item.priceInitial || '',
    area || '',
    area > 0 && asking > 0 ? Math.round(asking / area) : '',
    statusLabel(item.status),
    item.groupKey || '',
    item.typology || '',
    item.location || '',
    item.recordDate || '',
    daysSinceDate(item.recordDate, now),
    String(item.notes || '').replace(/\n/g, ' '),
    COMMERCIAL_CSV[commercialStatus(item)],
    sold ? (item.sale?.lastAskingPrice || asking || '') : (asking || ''),
    sold ? (item.sale?.price || '') : '',
    sold ? (item.sale?.date || '') : '',
    sold ? (SALE_SOURCE_LABELS[item.sale?.source] || '') : '',
    sold ? (VERIFICATION_LABELS[item.sale?.verification] || '') : '',
    area > 0 && unitBase > 0 ? Math.round(unitBase / area) : '',
    pair ? pair.factor.toFixed(4) : '',
    item.areaType ? AREA_TYPE_LABELS[item.areaType] : '',
  ];
}

/** CSV completo (sem BOM). */
export function buildCsv(items, labels) {
  const rows = items.map((item) => itemToCsvValues(item, labels).map(cell).join(','));
  return [CSV_HEADER.join(','), ...rows].join('\r\n');
}
