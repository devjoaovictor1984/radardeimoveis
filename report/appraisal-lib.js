/* ═══════════════════════════════════════════════════════════
   report/appraisal-lib.js — Laudo de Avaliação (imóvel avaliando)
   Funções puras: o corretor cadastra o imóvel a ser avaliado e escolhe
   os comparáveis da base (vendidos e/ou anunciados). Os números saem
   do motor de avaliação (valuation-engine.js) — a mesma conta alimenta
   o painel, a memória de cálculo e o PDF.

   Os comparáveis passam pela mesma lista branca da Seleção para
   Cliente (toClientCard): o proprietário não vê link, portal,
   anunciante, endereço nem quem informou a venda.
   ═══════════════════════════════════════════════════════════ */

import { AREA_TYPE_LABELS, PROPERTY_TYPE_LABELS, commercialStatus, normalizeProperty } from '../shared/property.js';
import { PLAN_LIMITS } from '../firebase/config.js';
import { buildDuplicateIndex } from './lib.js';
import { toClientCard } from './selection-lib.js';
import {
  ENGINE_VERSION, VALUATION_MODES, issueLabel, normalizeCriteria, normalizeOfferFactor,
  runValuation, sourceLabel, verificationLabel, warningLabel,
} from './valuation-engine.js';

export const APPRAISAL_STORAGE_KEY = 'appraisals';

// Plano gratuito: prévia calculada com poucos comparáveis e sem salvar o PDF
export const APPRAISAL_FREE_LIMIT = PLAN_LIMITS.free.appraisalComparables;

export function emptySubject() {
  return {
    label: '',          // identificação livre: "Casa da Rua X", "Apto 302"
    propertyType: '',
    neighborhood: '',
    city: '',
    condoName: '',
    area: 0,
    areaType: '',       // private | built | total | land — o motor não mistura tipos
    bedrooms: 0,
    bathrooms: 0,
    parking: 0,
    askingPrice: 0,     // valor que o proprietário pretende (opcional)
    photo: '',          // data URL já reduzida no side panel
    description: '',
    observations: '',   // alertas livres: "pode não passar na engenharia do banco"
    findings: [],       // apontamentos da vistoria: { text, cost } — cost > 0 desconta do valor
  };
}

function positive(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function normalizeSubject(subject = {}) {
  const base = { ...emptySubject(), ...subject };
  return {
    label: String(base.label || '').trim(),
    propertyType: PROPERTY_TYPE_LABELS[base.propertyType] ? base.propertyType : '',
    neighborhood: String(base.neighborhood || '').trim(),
    city: String(base.city || '').trim(),
    condoName: String(base.condoName || '').trim(),
    area: positive(base.area),
    areaType: AREA_TYPE_LABELS[base.areaType] !== undefined ? String(base.areaType || '') : '',
    bedrooms: Math.floor(positive(base.bedrooms)),
    bathrooms: Math.floor(positive(base.bathrooms)),
    parking: Math.floor(positive(base.parking)),
    askingPrice: positive(base.askingPrice),
    // Só imagem embutida: evita carregar URL externa no laudo do proprietário
    photo: /^data:image\/(png|jpe?g|webp);base64,/i.test(String(base.photo || '')) ? base.photo : '',
    description: String(base.description || '').trim(),
    observations: String(base.observations || '').trim(),
    findings: normalizeFindings(base.findings),
  };
}

export function normalizeFindings(findings) {
  if (!Array.isArray(findings)) return [];
  return findings
    .map((f) => ({ text: String(f?.text || '').trim().slice(0, 200), cost: positive(f?.cost) }))
    .filter((f) => f.text);
}

export function subjectTitle(subject) {
  const type = PROPERTY_TYPE_LABELS[subject.propertyType] || 'Imóvel';
  const parts = [type];
  if (subject.bedrooms > 0) parts.push(`${subject.bedrooms} ${subject.bedrooms === 1 ? 'quarto' : 'quartos'}`);
  if (subject.area > 0) parts.push(`${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(subject.area)} m²`);
  return parts.join(' · ');
}

/**
 * Confiança da amostra: quantidade de comparáveis com m² e dispersão
 * (amplitude interquartil relativa à mediana). Mantida por compatibilidade;
 * o laudo v2 usa sampleQuality do motor.
 */
export function sampleConfidence(count, spread) {
  if (count < 3) return { level: 'low', label: 'Amostra pequena', hint: 'Use ao menos 3 comparáveis com área informada.' };
  if (count < 6 || spread > 0.35) {
    return {
      level: 'medium',
      label: 'Confiança moderada',
      hint: count < 6 ? 'Mais comparáveis (6 ou mais) deixam o valor mais firme.' : 'Os comparáveis variam bastante de preço por m².',
    };
  }
  return { level: 'high', label: 'Boa confiança', hint: 'Amostra consistente de imóveis semelhantes.' };
}

/**
 * Posição do valor pretendido pelo proprietário em relação à faixa de mercado
 * (P25–P75 da amostra principal, já com reformas). A faixa tem no mínimo ±5% do
 * valor estimado, para amostras muito concentradas. O desvio é sempre vs. o valor estimado.
 */
export function classifyAskingPrice(askingPrice, suggestedValue, low = suggestedValue, high = suggestedValue) {
  if (!(askingPrice > 0 && suggestedValue > 0)) return null;
  const deviation = ((askingPrice - suggestedValue) / suggestedValue) * 100;
  if (askingPrice > Math.max(high, suggestedValue * 1.05)) return { tone: 'above', label: 'Acima da faixa de mercado', deviation };
  if (askingPrice < Math.min(low, suggestedValue * 0.95)) return { tone: 'below', label: 'Abaixo da faixa de mercado', deviation };
  return { tone: 'range', label: 'Dentro da faixa de mercado', deviation };
}


// ══════════════════════════════════════════════════════════════
//  Configuração da avaliação (modalidade, critérios, estratégia)
// ══════════════════════════════════════════════════════════════

export function emptyStrategy() {
  return {
    targetClose: 0,            // 0 = usa o valor de mercado estimado
    expectedDiscountPct: null, // null = usa o desconto pareado (quando houver), senão 0
    listingPrice: 0,           // 0 = calculado; > 0 = definido pelo corretor
  };
}

function optionalPct(value) {
  if (value === null || value === undefined || value === '') return null;
  return Math.min(50, Math.max(0, Number(value) || 0));
}

/**
 * Lê as opções de cálculo de uma avaliação salva.
 * Avaliações criadas antes do motor v2 (sem engineVersion) são lidas como
 * "exclusivamente anunciados" com a depreciação antiga como fator oferta
 * manual — o que reproduz exatamente o valor calculado na época.
 */
export function normalizeAppraisalSettings(appraisal = {}) {
  const legacy = appraisal.engineVersion !== ENGINE_VERSION;
  const strategy = { ...emptyStrategy(), ...(appraisal.strategy || {}) };
  return {
    legacy,
    mode: legacy ? 'offer' : (VALUATION_MODES[appraisal.mode] ? appraisal.mode : 'auto'),
    criteria: normalizeCriteria(appraisal.criteria),
    offerFactor: legacy
      ? { source: 'manual', manualDiscountPct: Number(appraisal.depreciationRate) || 0 }
      : normalizeOfferFactor(appraisal.offerFactor),
    excludedIds: Array.isArray(appraisal.excludedIds) ? appraisal.excludedIds.filter(Boolean) : [],
    adjustments: appraisal.adjustments && typeof appraisal.adjustments === 'object' ? appraisal.adjustments : {},
    strategy: {
      targetClose: positive(strategy.targetClose),
      expectedDiscountPct: optionalPct(strategy.expectedDiscountPct),
      listingPrice: positive(strategy.listingPrice),
    },
  };
}

/**
 * Remove anúncios duplicados (mesmo imóvel em imobiliárias diferentes).
 * Se um dos duplicados tem a venda registrada, é ele que fica: o mesmo imóvel
 * nunca conta como venda E como oferta ativa na mesma avaliação.
 */
export function dedupeComparableIds(ids, items) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const distinct = [...new Set(ids)];
  const unique = distinct.filter((id) => byId.has(id));
  const dupIndex = buildDuplicateIndex(unique.map((id) => byId.get(id)));
  const keeper = new Map();
  for (const id of unique) {
    const clusterId = dupIndex.get(id)?.clusterId;
    if (!clusterId) continue;
    const current = keeper.get(clusterId);
    const prefer = !current || (commercialStatus(byId.get(id)) === 'sold' && commercialStatus(byId.get(current)) !== 'sold');
    if (prefer) keeper.set(clusterId, id);
  }
  // Ids que não existem mais na base ficam (o painel mostra "excluído da base")
  const kept = distinct.filter((id) => {
    const clusterId = dupIndex.get(id)?.clusterId;
    return !clusterId || keeper.get(clusterId) === id;
  });
  return { ids: kept, removed: distinct.length - kept.length + (ids.length - distinct.length) };
}

// Opções dos cards de comparáveis no laudo (sem condomínio: o foco é o m²)
const COMPARABLE_CARD_OPTIONS = Object.freeze({
  includePhotos: true,
  showNeighborhood: true,
  showCondoName: false,
  showCondoFee: false,
  showListingAge: false,
  depreciationRate: 0,
});

function monthYear(date) {
  if (!date) return '';
  const [y, m] = String(date).split('-');
  return m && y ? `${m}/${y}` : '';
}

/** Card do laudo: lista branca do cliente + natureza, data, fonte e situação da evidência. */
function toAppraisalCard(item, index, evidence, now) {
  const card = toClientCard(item, index, COMPARABLE_CARD_OPTIONS, '', now);
  const kind = evidence?.kind || 'other';
  const price = kind === 'sold' ? (evidence.price || 0) : card.price;
  return {
    ...card,
    id: item.id,
    kind,
    kindLabel: kind === 'sold' ? 'Vendido' : kind === 'offer' ? 'Anunciado' : 'Indisponível',
    price,
    askingPrice: kind === 'sold' ? Number(item.sale?.lastAskingPrice) || 0 : 0,
    pricePerSqm: price > 0 && card.area > 0 ? price / card.area : 0,
    unitUsed: evidence?.unitAdjusted || 0,
    // Anúncio depreciado (preço pedido × fator oferta). Venda: igual ao valor efetivo.
    depreciationPct: kind === 'offer' && evidence?.offerFactorApplied < 1 ? 100 * (1 - evidence.offerFactorApplied) : 0,
    treatedPrice: kind === 'offer' && price > 0 ? price * (evidence?.offerFactorApplied || 1) : price,
    treatedSqm: price > 0 && card.area > 0 ? (price / card.area) * (kind === 'offer' ? (evidence?.offerFactorApplied || 1) : 1) : 0,
    adjFactor: evidence?.adjFactor || 1,
    adjReason: evidence?.adjReason || '',
    saleDate: kind === 'sold' ? monthYear(item.sale?.date) : '',
    sourceLabel: kind === 'sold' ? sourceLabel(item.sale?.source) : '',
    verification: kind === 'sold' ? (item.sale?.verification || 'pending') : '',
    verificationLabel: kind === 'sold' ? verificationLabel(item.sale?.verification) : '',
    discountPct: evidence?.pair ? evidence.pair.discountPct : null,
    areaTypeLabel: item.areaType ? AREA_TYPE_LABELS[item.areaType] : '',
    eligible: Boolean(evidence?.eligible),
    issues: (evidence?.issues || []).map(issueLabel),
    warnings: (evidence?.warnings || []).map(warningLabel),
  };
}

/**
 * Monta o modelo do laudo.
 * Sem plano informado, trata como gratuito (falha fechada): a prévia calcula
 * só com os primeiros comparáveis, para não entregar o valor completo.
 * @param {{ appraisal: object, items: object[], plan?: string, now?: Date }} args
 */
export function buildAppraisalModel({ appraisal, items, plan = 'free', now = new Date() }) {
  const isPremium = plan === 'premium';
  const subject = normalizeSubject(appraisal.subject);
  const settings = normalizeAppraisalSettings(appraisal);
  const byId = new Map(items.map((item) => [item.id, item]));
  const rawIds = Array.isArray(appraisal.itemIds) ? appraisal.itemIds : [];
  const { ids, removed: duplicateCount } = dedupeComparableIds(rawIds, items);
  const found = ids.map((id) => byId.get(id)).filter(Boolean).map((item) => normalizeProperty(item));
  const limit = isPremium ? Infinity : APPRAISAL_FREE_LIMIT;
  const visible = found.slice(0, limit);
  const repairCost = subject.findings.reduce((sum, f) => sum + f.cost, 0);

  const valuation = runValuation({
    subject,
    items: visible,
    allItems: items.map((item) => normalizeProperty(item, { generateId: false })),
    mode: settings.mode,
    criteria: settings.criteria,
    offerFactor: settings.offerFactor,
    excludedIds: settings.excludedIds,
    adjustments: settings.adjustments,
    strategy: settings.strategy,
    repairCost,
    now,
  });

  const evidenceById = new Map(valuation.evidences.map((e) => [e.id, e]));
  const cards = visible.map((item, index) => toAppraisalCard(item, index, evidenceById.get(item.id), now));
  const center = valuation.ok ? valuation.primaryStats.median : 0;
  const offerFactor = valuation.offerFactor?.factor || 1;
  cards.forEach((card) => {
    // Desvio sempre sobre o valor tratado (anúncio depreciado), comparável à mediana principal
    const treated = card.unitUsed * (card.kind === 'offer' ? offerFactor : 1);
    card.sqmDeviation = valuation.ok && valuation.method === 'sqm' && card.eligible && treated > 0 && center
      ? ((treated - center) / center) * 100
      : null;
  });

  // Resumo do trabalho para a capa: o que foi pesquisado e em que período
  const dates = visible
    .map((item) => (commercialStatus(item) === 'sold' ? item.sale?.date : item.recordDate))
    .filter((d) => /^\d{4}-\d{2}-\d{2}/.test(String(d || '')))
    .map((d) => String(d).slice(0, 10))
    .sort();
  const places = new Set(visible.map((item) => String(item.neighborhood || '').trim().toLowerCase()).filter(Boolean));
  const workSummary = {
    analyzed: cards.length,
    sold: cards.filter((c) => c.kind === 'sold').length,
    offers: cards.filter((c) => c.kind === 'offer').length,
    valid: valuation.ok ? valuation.primaryStats.count : 0,
    neighborhoods: places.size,
    periodFrom: dates[0] || '',
    periodTo: dates.at(-1) || '',
  };

  return {
    canPrint: isPremium,
    workSummary,
    title: String(appraisal.title || '').trim() || 'Avaliação mercadológica',
    ownerName: String(appraisal.ownerName || '').trim(),
    brokerName: String(appraisal.brokerName || '').trim(),
    brokerCreci: String(appraisal.brokerCreci || '').trim(),
    message: String(appraisal.message || '').trim(),
    referenceDate: String(appraisal.referenceDate || '').slice(0, 10) || now.toISOString().slice(0, 10),
    generatedAt: now.toISOString(),
    settings,
    subject: { ...subject, title: subjectTitle(subject), areaTypeLabel: subject.areaType ? AREA_TYPE_LABELS[subject.areaType] : '' },
    valuation,
    askingPosition: valuation.ok
      ? classifyAskingPrice(subject.askingPrice, valuation.marketValue, valuation.rangeLow, valuation.rangeHigh)
      : null,
    cards,
    soldCards: cards.filter((c) => c.kind === 'sold'),
    offerCards: cards.filter((c) => c.kind === 'offer'),
    otherCards: cards.filter((c) => c.kind === 'other'),
    excludedCount: cards.filter((c) => !c.eligible).length,
    missingCount: ids.length - found.length,
    duplicateCount,
    lockedCount: found.length - visible.length,
  };
}
