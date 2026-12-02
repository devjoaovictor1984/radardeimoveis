/* ═══════════════════════════════════════════════════════════
   report/lib.js — funções puras de dados
   Exportadas para serem usadas em report.js e testadas pelo Vitest.
   SEM dependências de DOM, chrome.* ou window.
   ═══════════════════════════════════════════════════════════ */

import { normalizeProperty } from '../shared/property.js';

// Estatística de OFERTAS (preço pedido). Vendas efetivadas têm estatística própria,
// com o valor negociado (valuation-engine.buildMarketComparison) — nunca misturadas.
export const ACTIVE_FOR_ANALYSIS = new Set(['active', 'price_changed']);

export const STATUS_LABELS = {
  active: 'Ativo', price_changed: 'Preço alterado', removed: 'Removido',
  sold: 'Vendido', excluded: 'Excluído', paused: 'Pausado', unknown: 'Desconhecida',
};

export const STATUS_BADGE_CLASS = {
  active: 'badge--active', price_changed: 'badge--price', removed: 'badge--removed',
  sold: 'badge--sold', excluded: 'badge--excluded', paused: 'badge--paused',
};

export const PORTAL_LABELS = {
  manual: 'Manual', olx: 'OLX', vivareal: 'Viva Real',
  chavesnamao: 'Chaves na Mão', zapimoveis: 'ZAP Imóveis', imovelweb: 'ImovelWeb', outro: 'Outro',
};

// ── Formatação ────────────────────────────────────────────────
export function formatCurrency(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', maximumFractionDigits: 0,
  }).format(n);
}

export function formatPercent(value, showSign = true) {
  const n = Number(value);
  if (isNaN(n)) return '—';
  const sign = showSign && n > 0 ? '+' : '';
  return `${sign}${n.toFixed(1).replace('.', ',')}%`;
}

export function formatDate(dateStr) {
  if (!dateStr) return '—';
  try {
    const [y, m, d] = dateStr.split('-');
    return `${d}/${m}/${y}`;
  } catch { return dateStr; }
}

// ── Tempo ─────────────────────────────────────────────────────
export function daysSince(dateStr, _now = Date.now()) {
  if (!dateStr) return null;
  try {
    const d    = new Date(dateStr + 'T00:00:00');
    const diff = Math.floor((_now - d.getTime()) / 86400000);
    return diff >= 0 ? diff : null;
  } catch { return null; }
}

// ── Estatística ───────────────────────────────────────────────
export function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx    = p * (sorted.length - 1);
  const lo     = Math.floor(idx), hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// ── Normalização ──────────────────────────────────────────────
export function normalizeGroupKey(key) {
  return String(key || '').trim().toLowerCase();
}

export function normalizeItem(item) {
  // Relatório só lê: não inventa id nem data de registro.
  return normalizeProperty(item, { generateId: false, defaultRecordDate: '' });
}

// ── Métricas de grupo ─────────────────────────────────────────
export function buildGroupMetrics(items) {
  const keyMap = new Map();
  for (const item of items) {
    const key = normalizeGroupKey(item.groupKey);
    if (!key) continue;
    if (!keyMap.has(key)) {
      keyMap.set(key, { key, title: item.groupKey.trim() || key, items: [] });
    }
    keyMap.get(key).items.push(item);
  }

  return [...keyMap.values()].map(({ key, title, items: gi }) => {
    const active = gi.filter((i) => ACTIVE_FOR_ANALYSIS.has(i.status));
    const prices = active.map((i) => Number(i.priceCurrent)).filter(Boolean);
    return {
      key,
      title,
      count:  active.length,
      total:  gi.length,
      prices,                                           // array completo para o box plot
      median: prices.length ? percentile(prices, 0.5)  : 0,
      p25:    prices.length ? percentile(prices, 0.25) : 0,
      p75:    prices.length ? percentile(prices, 0.75) : 0,
      min:    prices.length ? Math.min(...prices) : 0,
      max:    prices.length ? Math.max(...prices) : 0,
    };
  });
}

// ── Deduplicação (mesmo imóvel, imobiliárias diferentes) ──────
export function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Máximo de anúncios num cluster de duplicados. Acima disso é quase certo que
// são imóveis DIFERENTES com a mesma planta (condomínio padronizado) → não consolida.
const MAX_DUP_CLUSTER = 4;

const TITLE_STOPWORDS = new Set([
  'casa', 'casas', 'apartamento', 'apartamentos', 'apto', 'aptos', 'sobrado', 'sobrados',
  'cobertura', 'terreno', 'lote', 'imovel', 'imoveis', 'venda', 'vende', 'vendo', 'compra',
  'aluguel', 'alugue', 'locacao', 'oportunidade', 'lindo', 'linda', 'lindissima', 'otimo',
  'otima', 'excelente', 'novo', 'nova', 'condominio', 'condominios', 'cond', 'residencial',
  'no', 'na', 'em', 'de', 'da', 'do', 'com', 'para', 'mt', 'cuiaba', 'varzea', 'grande',
]);

function parseAttr(normalized, pattern) {
  const match = normalized.match(pattern);
  return match ? Number(match[1]) : 0;
}

function propertyCondoKey(item) {
  return normalizeGroupKey(item.groupKey) || normalizeText(item.location);
}

function titleTokens(item, condoKey) {
  const condoWords = new Set(condoKey.split(' ').filter(Boolean));
  return new Set(
    normalizeText(item.title).split(' ')
      .filter((t) => t.length >= 3 && !TITLE_STOPWORDS.has(t) && !condoWords.has(t))
  );
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

function buildPropertySignature(item) {
  const details = normalizeText(`${item.typology || ''} ${item.notes || ''}`);
  const condoKey = propertyCondoKey(item);
  return {
    condoKey,
    area: Number(item.area) || 0,
    rooms: parseAttr(details, /(\d+)\s*(?:quartos?|qtos?|dorm)/),
    baths: parseAttr(details, /(\d+)\s*banheiros?/),
    parking: parseAttr(details, /(\d+)\s*vagas?/),
    price: Number(item.priceCurrent) || 0,
    tokens: titleTokens(item, condoKey),
  };
}

/**
 * Mesmo imóvel (repost por imobiliárias diferentes). Critério estrito: atributos
 * físicos iguais + preço quase idêntico + título distintivo muito parecido.
 */
function signaturesMatch(a, b) {
  if (!(a.area > 0 && b.area > 0) || Math.abs(a.area - b.area) > 1) return false;
  if (!(a.rooms && b.rooms) || a.rooms !== b.rooms) return false;
  if (a.baths && b.baths && a.baths !== b.baths) return false;
  if (a.parking && b.parking && a.parking !== b.parking) return false;
  if (!(a.price && b.price)) return false;
  const priceDiff = Math.abs(a.price - b.price) / Math.max(a.price, b.price);
  if (priceDiff > 0.02) return false;
  // Exatamente iguais (mesmo m² + valor praticamente idêntico) → duplicado
  if (priceDiff <= 0.005) return true;
  return jaccard(a.tokens, b.tokens) >= 0.6;
}

/**
 * Agrupa os imóveis em clusters de "mesmo imóvel" (union-find por condomínio).
 * Clusters acima de MAX_DUP_CLUSTER são dissolvidos (provável planta idêntica).
 * Retorna Map: itemId -> { clusterId, size }.
 */
export function buildDuplicateIndex(items) {
  const byCondo = new Map();
  for (const item of items) {
    const sig = buildPropertySignature(item);
    const key = sig.condoKey || `__id_${item.id}`;
    if (!byCondo.has(key)) byCondo.set(key, []);
    byCondo.get(key).push({ item, sig });
  }

  const index = new Map();
  let clusterSeq = 0;
  for (const group of byCondo.values()) {
    const parent = group.map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (x, y) => { parent[find(x)] = find(y); };
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (signaturesMatch(group[i].sig, group[j].sig)) union(i, j);
      }
    }
    const clusters = new Map();
    group.forEach((entry, i) => {
      const root = find(i);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(entry.item);
    });
    for (const members of clusters.values()) {
      if (members.length > MAX_DUP_CLUSTER) continue; // falso positivo (plantas iguais)
      const clusterId = `dup-${clusterSeq++}`;
      members.forEach((item) => index.set(item.id, { clusterId, size: members.length }));
    }
  }
  return index;
}

/**
 * Consolida anúncios duplicados num único imóvel representativo (o de preço mais
 * próximo da mediana do cluster). O representante recebe `duplicateCount` com o
 * total de anúncios consolidados. Retorna { items, removed }.
 */
export function collapseDuplicates(items, dupIndex = buildDuplicateIndex(items)) {
  const clusters = new Map();
  for (const item of items) {
    const clusterId = dupIndex.get(item.id)?.clusterId || item.id;
    if (!clusters.has(clusterId)) clusters.set(clusterId, []);
    clusters.get(clusterId).push(item);
  }

  const result = [];
  let removed = 0;
  for (const members of clusters.values()) {
    if (members.length === 1) { result.push(members[0]); continue; }
    const prices = members.map((m) => Number(m.priceCurrent) || 0);
    const med = percentile(prices.filter(Boolean), 0.5);
    let rep = members[0];
    let bestDiff = Infinity;
    for (const m of members) {
      const diff = Math.abs((Number(m.priceCurrent) || 0) - med);
      if (diff < bestDiff) { bestDiff = diff; rep = m; }
    }
    result.push({ ...rep, duplicateCount: members.length });
    removed += members.length - 1;
  }
  return { items: result, removed };
}

// ── Classificação ─────────────────────────────────────────────
export function classifyEstimation(delta, group) {
  if (!group || group.count < 2) {
    return { label: 'Base insuficiente', tone: 'weak', badgeClass: 'badge--weak' };
  }
  if (delta <= -8) {
    return { label: '✅ Abaixo da faixa', tone: 'below', badgeClass: 'badge--below' };
  }
  if (delta >= 8) {
    return { label: '⚠️ Acima da faixa', tone: 'above', badgeClass: 'badge--above' };
  }
  return { label: '🎯 Dentro da faixa', tone: 'range', badgeClass: 'badge--range' };
}

// ── Gating de plano ───────────────────────────────────────────
/**
 * Quantas linhas mostrar para um usuário free em uma tabela de N itens.
 * Sempre pelo menos 2, no máximo 30%.
 */
export function gatedRowCount(total) {
  return Math.max(2, Math.ceil(total * 0.3));
}
