/* ═══════════════════════════════════════════════════════════
   report/valuation-engine.js — Motor de avaliação (v2)
   Funções puras (sem DOM / chrome.*). Fonte única dos números
   exibidos no painel, na memória de cálculo e no PDF do laudo.

   Hierarquia das evidências (seção 8 da especificação):
     1. vendas efetivadas, comparáveis e documentadas
     2. vendas efetivadas, comparáveis, de fonte identificada
     3. ofertas atuais de imóveis semelhantes
     4. ofertas antigas / baixa confiabilidade (mediante análise)
   A hierarquia NÃO substitui a similaridade: quem escolhe os
   comparáveis é o avaliador; o motor só trata, separa e alerta.

   Regras invioláveis:
   - vendas e ofertas têm estatísticas SEPARADAS;
   - o fator oferta só incide sobre ofertas, nunca sobre vendas;
   - a margem de negociação só gera o preço de anúncio, nunca
     reduz o valor de mercado nem o preço de uma transação;
   - não há média automática entre "valor das vendas" e
     "valor das ofertas";
   - áreas de tipos diferentes não se misturam.

   Percentis: interpolação linear entre postos (Hyndman & Fan
   tipo 7 — o mesmo de PERCENTIL.INC do Excel), via lib.percentile.
   ═══════════════════════════════════════════════════════════ */

import {
  AREA_TYPE_LABELS, SALE_SOURCE_LABELS, VERIFICATION_LABELS,
  commercialStatus, normalizeText, pairedOfferFactor,
} from '../shared/property.js';
import { percentile } from './lib.js';

export const ENGINE_VERSION = 2;

export const VALUATION_MODES = Object.freeze({
  auto: 'Automática (recomendada)',
  sold: 'Exclusivamente imóveis vendidos',
  offer: 'Exclusivamente imóveis anunciados',
  combined: 'Avaliação combinada',
});

/**
 * Critérios operacionais. São REGRAS INTERNAS DA FERRAMENTA, configuráveis
 * pelo avaliador — não são exigências automáticas da ABNT NBR 14653.
 */
export const DEFAULT_CRITERIA = Object.freeze({
  minSold: 3,            // vendas válidas mínimas para a base principal
  maxDispersion: 0.3,    // (P75 − P25) / mediana acima disso = amostra dispersa
  saleWindowDays: 365,   // vendas mais antigas ficam fora da base principal (0 = sem limite)
  staleSaleDays: 180,    // a partir daqui a venda é destacada como antiga
  includePending: false, // vendas pendentes de verificação não entram por padrão
  minPairs: 3,           // pares anúncio→venda para o fator oferta por segmento
});

export const OFFER_FACTOR_SOURCES = Object.freeze({
  auto: 'Automático (pareado, quando houver pares suficientes)',
  none: 'Não aplicar',
  paired: 'Pareado (anúncio → venda do mesmo imóvel)',
  manual: 'Informado pelo avaliador',
});

export const ISSUE_LABELS = Object.freeze({
  manual_exclusion: 'Desconsiderado pelo avaliador',
  invalid_price: 'Sem valor válido',
  unconfirmed_sale: 'Venda sem valor confirmado',
  no_area: 'Sem área informada',
  area_mismatch: 'Tipo de área diferente do avaliando',
  pending: 'Pendente de verificação',
  no_sale_date: 'Venda sem data da negociação',
  future_sale: 'Data da venda no futuro',
  old_sale: 'Venda fora do período considerado',
  not_comparable: 'Indisponível / retirado: não é oferta atual nem venda',
  invalid_adjustment: 'Ajuste sem justificativa ou fora do limite (0,50–1,50)',
});

export const WARNING_LABELS = Object.freeze({
  area_type_unknown: 'Tipo de área não informado',
  stale_sale: 'Venda antiga: verifique a contemporaneidade',
  above_asking: 'Vendido acima do último preço anunciado',
  atypical: 'Condição atípica (permuta, mobília ou bens negociados à parte)',
  old_offer: 'Oferta capturada há mais de 180 dias',
  adjusted: 'Valor homogeneizado por fator do avaliador',
});

const DAY = 86400000;

// ── Estatística ───────────────────────────────────────────────

/** Estatística descritiva de uma amostra (valores > 0). */
export function describeSample(values) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0);
  if (!v.length) {
    return { count: 0, median: 0, p25: 0, p75: 0, min: 0, max: 0, amplitude: 0, mean: 0, stdDev: 0, cv: 0, iqrRatio: 0 };
  }
  const median = percentile(v, 0.5);
  const p25 = percentile(v, 0.25);
  const p75 = percentile(v, 0.75);
  const min = Math.min(...v);
  const max = Math.max(...v);
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  // Desvio padrão amostral (n − 1); com 1 elemento é 0
  const stdDev = v.length > 1 ? Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (v.length - 1)) : 0;
  return {
    count: v.length, median, p25, p75, min, max,
    amplitude: max - min,
    mean, stdDev,
    cv: mean ? stdDev / mean : 0,
    iqrRatio: median ? (p75 - p25) / median : 0,
  };
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function normalizeCriteria(criteria = {}) {
  const c = { ...DEFAULT_CRITERIA, ...(criteria || {}) };
  return {
    minSold: Math.round(clamp(c.minSold, 1, 50)),
    maxDispersion: clamp(c.maxDispersion, 0.05, 2),
    saleWindowDays: Math.round(clamp(c.saleWindowDays, 0, 3650)),
    staleSaleDays: Math.round(clamp(c.staleSaleDays, 0, 3650)),
    includePending: Boolean(c.includePending),
    minPairs: Math.round(clamp(c.minPairs, 1, 50)),
  };
}

export function normalizeOfferFactor(offerFactor = {}) {
  const source = OFFER_FACTOR_SOURCES[offerFactor?.source] ? offerFactor.source : 'auto';
  return { source, manualDiscountPct: clamp(offerFactor?.manualDiscountPct, 0, 30) };
}

/**
 * Ajuste de homogeneização por comparável: fator multiplicativo sobre o valor
 * unitário, SEMPRE com justificativa. Sem justificativa ou fora de 0,5–1,5 → inválido.
 */
export function normalizeAdjustment(adj) {
  if (!adj) return null;
  const factor = Number(adj.factor);
  const reason = String(adj.reason || '').trim().slice(0, 200);
  if (!(factor > 0) || factor === 1) return null;
  return { factor, reason, valid: factor >= 0.5 && factor <= 1.5 && reason.length >= 3 };
}

// ── Evidências ────────────────────────────────────────────────

function daysBetween(dateStr, now) {
  if (!dateStr) return null;
  const t = new Date(`${String(dateStr).slice(0, 10)}T00:00:00`).getTime();
  return Number.isNaN(t) ? null : Math.floor((now.getTime() - t) / DAY);
}

/**
 * Transforma um imóvel em evidência de mercado, com motivos de exclusão
 * (issues) e alertas que não excluem (warnings).
 */
export function buildEvidence(item, ctx) {
  const { subject, criteria, now, excluded, adjustments, method } = ctx;
  const nature = commercialStatus(item);
  const kind = nature === 'sold' ? 'sold' : nature === 'offer' ? 'offer' : 'other';
  const area = Number(item.area) || 0;
  const areaType = item.areaType || '';
  const issues = [];
  const warnings = [];
  const sale = item.sale || null;

  let price = 0;
  let date = '';
  if (kind === 'sold') {
    price = Number(sale?.price) || 0;
    date = sale?.date || '';
    if (!(price > 0)) issues.push('unconfirmed_sale');
    if (sale?.verification === 'pending' && !criteria.includePending) issues.push('pending');
    const age = daysBetween(date, now);
    if (!date) issues.push('no_sale_date');
    else if (age < 0) issues.push('future_sale');
    else if (criteria.saleWindowDays && age > criteria.saleWindowDays) issues.push('old_sale');
    else if (criteria.staleSaleDays && age > criteria.staleSaleDays) warnings.push('stale_sale');
    const pair = pairedOfferFactor(item);
    if (pair && pair.factor > 1) warnings.push('above_asking');
    if (sale?.swap || sale?.furnished || sale?.separateGoods) warnings.push('atypical');
  } else if (kind === 'offer') {
    price = Number(item.priceCurrent ?? item.price) || 0;
    date = item.recordDate || '';
    if (!(price > 0)) issues.push('invalid_price');
    const age = daysBetween(date, now);
    if (age !== null && age > 180) warnings.push('old_offer');
  } else {
    price = Number(item.priceCurrent ?? item.price) || 0;
    issues.push('not_comparable');
  }

  if (method === 'sqm') {
    if (!(area > 0)) issues.push('no_area');
    else if (subject.areaType && areaType && areaType !== subject.areaType) issues.push('area_mismatch');
    else if (subject.areaType && !areaType) warnings.push('area_type_unknown');
  }

  const adj = normalizeAdjustment(adjustments?.[item.id]);
  if (adj && !adj.valid) issues.push('invalid_adjustment');
  if (adj?.valid) warnings.push('adjusted');
  if (excluded.has(item.id)) issues.unshift('manual_exclusion');

  const unit = price > 0 && area > 0 ? price / area : 0;
  const factor = adj?.valid ? adj.factor : 1;
  return {
    id: item.id,
    kind,
    price,
    area,
    areaType,
    unit,
    adjFactor: factor,
    adjReason: adj?.valid ? adj.reason : '',
    unitAdjusted: unit * factor,
    priceAdjusted: price * factor,
    date,
    ageDays: daysBetween(date, now),
    verification: kind === 'sold' ? (sale?.verification || 'pending') : '',
    source: kind === 'sold' ? (sale?.source || '') : '',
    pair: kind === 'sold' ? pairedOfferFactor(item) : null,
    issues,
    warnings,
    eligible: issues.length === 0,
  };
}

// ── Fator oferta por segmento ─────────────────────────────────

/**
 * Fator oferta observado em pares anúncio→venda do MESMO imóvel, por segmento:
 * tenta tipo + cidade, depois só tipo, depois a base toda — usa o primeiro nível
 * com pares suficientes. Nunca usa diferença entre medianas de grupos distintos.
 */
export function segmentOfferFactor(allItems, subject, criteria) {
  const pairs = allItems
    .filter((item) => commercialStatus(item) === 'sold')
    .filter((item) => criteria.includePending || item.sale?.verification !== 'pending')
    .map((item) => ({ item, pair: pairedOfferFactor(item) }))
    .filter(({ pair }) => pair && pair.factor > 0);

  const type = subject.propertyType || '';
  const city = normalizeText(subject.city);
  const levels = [];
  if (type && city) levels.push({ label: `${type} em ${subject.city}`, filter: ({ item }) => item.propertyType === type && normalizeText(item.city) === city });
  if (type) levels.push({ label: `${type} (todas as cidades)`, filter: ({ item }) => item.propertyType === type });
  levels.push({ label: 'toda a base de vendas', filter: () => true });

  let chosen = null;
  for (const level of levels) {
    const subset = pairs.filter(level.filter);
    if (!subset.length) continue;
    const candidate = { segment: level.label, subset };
    if (!chosen) chosen = candidate; // nível mais específico com algum par
    if (subset.length >= criteria.minPairs) { chosen = candidate; break; }
  }
  if (!chosen) return { count: 0, factor: 1, discountPct: 0, segment: '', sufficient: false, factors: [] };
  const factors = chosen.subset.map(({ pair }) => pair.factor);
  const factor = percentile(factors, 0.5);
  return {
    count: factors.length,
    factor,
    discountPct: 100 * (1 - factor),
    segment: chosen.segment,
    sufficient: factors.length >= criteria.minPairs,
    factors,
  };
}

function resolveOfferFactor(config, paired) {
  if (config.source === 'none') return { source: 'none', factor: 1, discountPct: 0, label: 'Sem fator oferta' };
  if (config.source === 'manual') {
    const d = config.manualDiscountPct;
    return { source: 'manual', factor: 1 - d / 100, discountPct: d, label: d > 0 ? `Depreciação dos anúncios informada pelo avaliador: ${fmtPct(d)}` : 'Sem fator oferta' };
  }
  const usePaired = config.source === 'paired' ? paired.count > 0 : paired.sufficient;
  if (usePaired) {
    return {
      source: 'paired',
      factor: paired.factor,
      discountPct: paired.discountPct,
      label: `Pareado: ${paired.count} par${paired.count === 1 ? '' : 'es'} (${paired.segment})`,
      weak: !paired.sufficient,
    };
  }
  return { source: 'none', factor: 1, discountPct: 0, label: 'Sem fator oferta (pares insuficientes)' };
}

// ── Suficiência da amostra de vendas ──────────────────────────

export function assessSoldSample(stats, criteria, counts = {}) {
  const reasons = [];
  if (counts.pending) reasons.push(`${counts.pending} venda${counts.pending === 1 ? '' : 's'} pendente${counts.pending === 1 ? '' : 's'} de verificação fora da base.`);
  if (counts.old) reasons.push(`${counts.old} venda${counts.old === 1 ? '' : 's'} fora do período considerado.`);
  if (counts.unconfirmed) reasons.push(`${counts.unconfirmed} venda${counts.unconfirmed === 1 ? '' : 's'} sem valor confirmado.`);
  if (!stats.count) return { level: 'none', label: 'Sem vendas válidas', reasons };
  if (stats.count < criteria.minSold) {
    reasons.unshift(`Apenas ${stats.count} venda${stats.count === 1 ? '' : 's'} válida${stats.count === 1 ? '' : 's'}; a regra interna pede ao menos ${criteria.minSold}.`);
    return { level: 'insufficient', label: 'Vendas insuficientes', reasons };
  }
  if (stats.iqrRatio > criteria.maxDispersion) {
    reasons.unshift(`Dispersão alta: a faixa central (P25–P75) equivale a ${fmtPct(stats.iqrRatio * 100)} da mediana (limite interno ${fmtPct(criteria.maxDispersion * 100)}).`);
    return { level: 'limited', label: 'Vendas com dispersão alta', reasons };
  }
  return { level: 'sufficient', label: 'Vendas representativas', reasons };
}

/** Qualidade da amostra principal (quantidade × dispersão), para o selo do laudo. */
export function sampleQuality(stats, kind) {
  const n = stats.count;
  if (n < 3) return { level: 'low', label: 'Amostra pequena', hint: 'Use ao menos 3 comparáveis válidos.' };
  if (n < 6 || stats.iqrRatio > 0.35) {
    return {
      level: 'medium',
      label: 'Amostra moderada',
      hint: n < 6 ? 'Mais comparáveis (6 ou mais) deixam a estimativa mais firme.' : 'Os comparáveis variam bastante de valor.',
    };
  }
  return { level: 'high', label: kind === 'sold' ? 'Base de vendas consistente' : 'Amostra consistente', hint: 'Amostra consistente de imóveis semelhantes.' };
}

// ── Estratégia comercial ──────────────────────────────────────

/**
 * Preço estratégico de anúncio = valor pretendido de fechamento / (1 − desconto esperado).
 * A margem nunca altera o valor de mercado. Override manual do corretor prevalece.
 */
export function computeStrategy(marketValue, strategy = {}, paired = null, offerFactor = null) {
  const targetClose = Number(strategy.targetClose) > 0 ? Number(strategy.targetClose) : marketValue;
  let discountPct;
  let discountSource;
  if (strategy.expectedDiscountPct !== null && strategy.expectedDiscountPct !== undefined && strategy.expectedDiscountPct !== '') {
    discountPct = clamp(strategy.expectedDiscountPct, 0, 50);
    discountSource = 'manual';
  } else if (paired?.sufficient && paired.discountPct > 0) {
    discountPct = clamp(paired.discountPct, 0, 50);
    discountSource = 'paired';
  } else if (offerFactor?.source === 'manual' && offerFactor.discountPct > 0) {
    // Mesma premissa: se os anúncios ficam X% acima do fechamento, anuncia-se X% acima
    discountPct = clamp(offerFactor.discountPct, 0, 50);
    discountSource = 'offer_depr';
  } else {
    discountPct = 0;
    discountSource = 'none';
  }
  const computed = targetClose > 0 ? targetClose / (1 - discountPct / 100) : 0;
  const manualListing = Number(strategy.listingPrice) > 0 ? Number(strategy.listingPrice) : 0;
  return {
    targetClose,
    discountPct,
    discountSource,
    computedListing: computed,
    listingPrice: manualListing || computed,
    listingSource: manualListing ? 'manual' : 'computed',
  };
}

// ── Motor principal ───────────────────────────────────────────

/**
 * @param {{
 *   subject: object,           // imóvel avaliando normalizado (area, areaType, propertyType, city, findings)
 *   items: object[],           // comparáveis selecionados (normalizados)
 *   allItems?: object[],       // base inteira (fator oferta pareado por segmento)
 *   mode?: 'auto'|'sold'|'offer'|'combined',
 *   criteria?: object,
 *   offerFactor?: { source, manualDiscountPct },
 *   excludedIds?: string[],
 *   adjustments?: Record<string, { factor, reason }>,
 *   strategy?: object,
 *   repairCost?: number,
 *   now?: Date,
 * }} args
 */
export function runValuation(args) {
  const {
    subject, items, allItems = items, mode: requestedMode = 'auto',
    excludedIds = [], adjustments = {}, strategy = {}, repairCost = 0, now = new Date(),
  } = args;
  const criteria = normalizeCriteria(args.criteria);
  const offerConfig = normalizeOfferFactor(args.offerFactor);
  const requested = VALUATION_MODES[requestedMode] ? requestedMode : 'auto';
  const excluded = new Set(excludedIds);
  const subjectArea = Number(subject.area) || 0;

  // Método: m² quando o avaliando tem área e há comparável válido com área compatível
  const probe = (method) => items.map((item) => buildEvidence(item, { subject, criteria, now, excluded, adjustments, method }));
  let method = subjectArea > 0 ? 'sqm' : 'price';
  let evidences = probe(method);
  if (method === 'sqm' && !evidences.some((e) => e.eligible)) {
    // Nenhum comparável com área compatível: cai para o valor total (com limitação declarada)
    const byPrice = probe('price');
    if (byPrice.some((e) => e.eligible)) {
      method = 'price';
      evidences = byPrice;
    }
  }
  const valueOf = (e) => (method === 'sqm' ? e.unitAdjusted : e.priceAdjusted);

  const soldValid = evidences.filter((e) => e.kind === 'sold' && e.eligible);
  const offerValid = evidences.filter((e) => e.kind === 'offer' && e.eligible);
  const soldStats = describeSample(soldValid.map(valueOf));
  const offerStats = describeSample(offerValid.map(valueOf));
  // Valores totais (sem homogeneização por área), para a tabela de estatísticas
  const soldPriceStats = describeSample(soldValid.map((e) => e.price));
  const offerPriceStats = describeSample(offerValid.map((e) => e.price));

  const paired = segmentOfferFactor(allItems, subject, criteria);
  const factor = resolveOfferFactor(offerConfig, paired);
  const offerTreatedStats = describeSample(offerValid.map((e) => valueOf(e) * factor.factor));
  // Valor depreciado de cada comparável (para os cards): oferta × fator; venda fica intacta
  for (const e of evidences) {
    e.offerFactorApplied = e.kind === 'offer' ? factor.factor : 1;
    e.unitTreated = e.unitAdjusted * e.offerFactorApplied;
    e.priceTreated = e.priceAdjusted * e.offerFactorApplied;
  }

  const soldEvidences = evidences.filter((e) => e.kind === 'sold');
  const counts = {
    pending: soldEvidences.filter((e) => e.issues.includes('pending')).length,
    old: soldEvidences.filter((e) => e.issues.includes('old_sale')).length,
    unconfirmed: soldEvidences.filter((e) => e.issues.includes('unconfirmed_sale')).length,
  };
  const sufficiency = assessSoldSample(soldStats, criteria, counts);

  // ── Resolve a modalidade ────────────────────────────────────
  let mode = requested;
  let modeReason = '';
  if (requested === 'auto') {
    if (sufficiency.level === 'sufficient' || sufficiency.level === 'limited') {
      mode = 'sold';
      modeReason = 'Há vendas efetivadas válidas em quantidade suficiente: elas formam a base principal.';
    } else if (sufficiency.level === 'insufficient' && offerValid.length && factor.factor !== 1) {
      mode = 'combined';
      modeReason = 'As vendas válidas são insuficientes sozinhas; foram combinadas com ofertas tratadas pelo fator oferta.';
    } else if (offerValid.length) {
      mode = 'offer';
      modeReason = soldStats.count
        ? 'As vendas válidas são insuficientes e não há fator oferta fundamentado para combiná-las: as ofertas foram usadas como referência principal.'
        : 'Não há vendas efetivadas válidas: as ofertas foram usadas como referência principal.';
    } else if (soldStats.count) {
      mode = 'sold';
      modeReason = 'Só há vendas efetivadas (em quantidade abaixo da regra interna).';
    }
  }

  const soldValues = soldValid.map(valueOf);
  const offerValues = offerValid.map((e) => valueOf(e) * factor.factor);
  const primaryValues = mode === 'sold' ? soldValues : mode === 'offer' ? offerValues : [...soldValues, ...offerValues];
  const primaryStats = describeSample(primaryValues);

  const warnings = [];
  const limitations = [];

  if (!primaryStats.count) {
    return {
      ok: false,
      engineVersion: ENGINE_VERSION,
      method, requestedMode: requested, mode, modeLabel: VALUATION_MODES[mode], modeReason,
      evidences, soldStats, offerStats, soldPriceStats, offerPriceStats, offerTreatedStats, paired, offerFactor: factor, sufficiency, criteria,
      warnings: [mode === 'sold' ? 'Nenhuma venda efetivada válida entre os comparáveis.' : mode === 'offer' ? 'Nenhuma oferta válida entre os comparáveis.' : 'Sem comparáveis válidos.'],
      limitations, steps: [],
    };
  }

  const scale = method === 'sqm' ? subjectArea : 1;
  const baseValue = primaryStats.median * scale;
  const repairs = Math.max(0, Number(repairCost) || 0);
  const marketValue = Math.max(0, baseValue - repairs);
  const rangeLow = Math.max(0, primaryStats.p25 * scale - repairs);
  const rangeHigh = Math.max(0, primaryStats.p75 * scale - repairs);

  // Referências complementares (nunca entram no valor principal)
  const offerReference = mode !== 'offer' && offerStats.count ? offerStats.median * scale : 0;
  const offerTreatedReference = mode !== 'offer' && offerStats.count && factor.factor !== 1 ? offerTreatedStats.median * scale : 0;
  const soldReference = mode === 'offer' && soldStats.count ? soldStats.median * scale : 0;
  const groupDifferencePct = soldStats.count && offerStats.count
    ? ((offerStats.median - soldStats.median) / soldStats.median) * 100
    : null;

  // ── Alertas e limitações ────────────────────────────────────
  if (mode === 'sold' && sufficiency.level !== 'sufficient') warnings.push(...(sufficiency.reasons.length ? sufficiency.reasons : [sufficiency.label]));
  if (mode === 'offer') {
    limitations.push('A estimativa foi fundamentada em ofertas; preços anunciados podem diferir dos valores finais de negociação.');
    if (soldStats.count) limitations.push(`Há ${soldStats.count} venda${soldStats.count === 1 ? '' : 's'} válida${soldStats.count === 1 ? '' : 's'}, abaixo da regra interna de ${criteria.minSold}: mostrada${soldStats.count === 1 ? '' : 's'} apenas como referência complementar.`);
    if (factor.factor === 1) limitations.push('Nenhum fator oferta foi aplicado: o resultado reflete preços pedidos.');
  }
  if (mode === 'combined') {
    if (factor.factor === 1) warnings.push('Ofertas combinadas SEM fator oferta: valores pedidos e negociados foram misturados sem tratamento.');
    if (factor.weak) warnings.push(`Fator oferta baseado em apenas ${paired.count} par${paired.count === 1 ? '' : 'es'} (regra interna: ${criteria.minPairs}).`);
  }
  if (mode === 'offer' && factor.weak) warnings.push(`Fator oferta baseado em apenas ${paired.count} par${paired.count === 1 ? '' : 'es'} (regra interna: ${criteria.minPairs}).`);
  if (primaryStats.count < 3) warnings.push('Amostra principal com menos de 3 elementos: resultado indicativo.');
  if (method === 'price') limitations.push(subjectArea > 0
    ? 'Os comparáveis não têm área compatível: a estimativa usa a mediana dos valores totais, sem homogeneização por área.'
    : 'Sem a área do imóvel avaliando, a estimativa usa a mediana dos valores totais, sem homogeneização por área.');
  const unknownArea = evidences.filter((e) => e.eligible && e.warnings.includes('area_type_unknown')).length;
  if (unknownArea) warnings.push(`${unknownArea} comparáve${unknownArea === 1 ? 'l' : 'is'} sem tipo de área informado: confirme a equivalência com a ${AREA_TYPE_LABELS[subject.areaType].toLowerCase()}.`);
  const stale = soldValid.filter((e) => e.warnings.includes('stale_sale')).length;
  if (stale) warnings.push(`${stale} venda${stale === 1 ? '' : 's'} com mais de ${criteria.staleSaleDays} dias: valores não foram corrigidos por índices genéricos.`);
  limitations.push('Não foi aplicada correção monetária automática (IPCA, INCC ou similares) aos valores das vendas.');
  limitations.push('Os fatores de homogeneização só existem quando informados e justificados pelo avaliador; nenhum percentual é presumido.');

  const steps = buildSteps({
    mode, method, subject, subjectArea, primaryStats, soldStats, offerStats, factor, soldValid, offerValid,
    baseValue, repairs, marketValue, rangeLow, rangeHigh, offerReference, soldReference, offerTreatedReference,
  });

  const strat = computeStrategy(marketValue, strategy, paired, factor);

  return {
    ok: true,
    engineVersion: ENGINE_VERSION,
    method,
    requestedMode: requested,
    mode,
    modeLabel: VALUATION_MODES[mode],
    modeReason,
    subjectArea,
    evidences,
    soldStats,
    offerStats,
    soldPriceStats,
    offerPriceStats,
    offerTreatedStats,
    primaryStats,
    paired,
    offerFactor: factor,
    sufficiency,
    criteria,
    baseValue,
    repairCost: repairs,
    marketValue,
    rangeLow,
    rangeHigh,
    offerReference,
    offerTreatedReference,
    soldReference,
    groupDifferencePct,
    strategy: strat,
    quality: sampleQuality(primaryStats, mode),
    warnings,
    limitations,
    steps,
    narrative: methodNarrative(mode),
  };
}

// ── Textos ────────────────────────────────────────────────────

export function methodNarrative(mode) {
  if (mode === 'sold') {
    return 'A estimativa de valor de mercado foi fundamentada prioritariamente em transações imobiliárias efetivamente realizadas, considerando imóveis com características semelhantes ao imóvel avaliando. Os preços dos imóveis anunciados foram utilizados como referência complementar para análise da oferta disponível e do posicionamento comercial.';
  }
  if (mode === 'combined') {
    return 'A estimativa considerou transações imobiliárias realizadas e ofertas disponíveis, submetidas aos tratamentos necessários à sua comparabilidade, conforme os critérios apresentados na memória de cálculo.';
  }
  return 'A estimativa de valor foi fundamentada em imóveis atualmente ofertados no mercado. A ausência de informações suficientes sobre transações efetivamente realizadas constitui uma limitação da análise, uma vez que os preços anunciados podem diferir dos valores finais de negociação.';
}

function buildSteps(c) {
  const unit = c.method === 'sqm' ? '/m²' : '';
  const steps = [];
  const soldCount = c.soldValid.length;
  const offerCount = c.offerValid.length;
  const byVer = (v) => c.soldValid.filter((e) => e.verification === v).length;

  if (c.mode === 'sold') {
    steps.push(`Amostra principal: ${soldCount} venda${soldCount === 1 ? '' : 's'} efetivada${soldCount === 1 ? '' : 's'} (${byVer('documented')} documentada${byVer('documented') === 1 ? '' : 's'}, ${byVer('identified')} de fonte identificada${byVer('pending') ? `, ${byVer('pending')} pendente${byVer('pending') === 1 ? '' : 's'}` : ''}). Nenhum fator oferta foi aplicado às vendas.`);
  } else if (c.mode === 'offer') {
    steps.push(`Amostra principal: ${offerCount} oferta${offerCount === 1 ? '' : 's'} de imóveis semelhantes.`);
    if (c.factor.factor !== 1) steps.push(`Fator oferta aplicado às ofertas: ${fmtFactor(c.factor.factor)} (desconto de ${fmtPct(c.factor.discountPct)} — ${c.factor.label}).`);
  } else {
    steps.push(`Amostra principal combinada: ${soldCount} venda${soldCount === 1 ? '' : 's'} (valor efetivo, sem fator) + ${offerCount} oferta${offerCount === 1 ? '' : 's'}.`);
    steps.push(c.factor.factor !== 1
      ? `Somente as ofertas foram multiplicadas pelo fator oferta ${fmtFactor(c.factor.factor)} (${c.factor.label}).`
      : 'Atenção: as ofertas não receberam fator oferta.');
  }
  const adjusted = [...c.soldValid, ...c.offerValid].filter((e) => e.adjFactor !== 1);
  if (adjusted.length) steps.push(`Homogeneização: ${adjusted.length} comparáve${adjusted.length === 1 ? 'l recebeu' : 'is receberam'} fator do avaliador (detalhado na tabela de comparáveis).`);

  const s = c.primaryStats;
  steps.push(`Mediana do valor${c.method === 'sqm' ? ' unitário' : ' total'} tratado: ${fmtMoney(s.median)}${unit} (P25 ${fmtMoney(s.p25)}${unit}; P75 ${fmtMoney(s.p75)}${unit}; mínimo ${fmtMoney(s.min)}${unit}; máximo ${fmtMoney(s.max)}${unit}).`);
  if (c.method === 'sqm') {
    steps.push(`Valor estimado = ${fmtMoney(s.median)}/m² × ${fmtArea(c.subjectArea)} m² (${(c.subject.areaType ? AREA_TYPE_LABELS[c.subject.areaType] : 'área de referência').toLowerCase()}) = ${fmtMoney(c.baseValue)}.`);
  } else {
    steps.push(`Valor estimado = mediana dos valores totais = ${fmtMoney(c.baseValue)}.`);
  }
  if (c.repairs > 0) steps.push(`Reformas apontadas na vistoria: − ${fmtMoney(c.repairs)} → ${fmtMoney(c.marketValue)}.`);
  steps.push(`Faixa de mercado observada (P25–P75 da amostra principal): ${fmtMoney(c.rangeLow)} a ${fmtMoney(c.rangeHigh)}. Não é um intervalo de confiança estatístico.`);
  if (c.offerReference) steps.push(`Referência complementar — preços pedidos (mediana das ofertas, sem tratamento): ${fmtMoney(c.offerReference)}. Não entra no valor estimado.`);
  if (c.offerTreatedReference) steps.push(`Referência complementar — ofertas depreciadas em ${fmtPct(c.factor.discountPct)} (fator ${fmtFactor(c.factor.factor)}): ${fmtMoney(c.offerTreatedReference)}. Não entra no valor estimado.`);
  if (c.soldReference) steps.push(`Referência complementar — vendas válidas (abaixo da regra interna): ${fmtMoney(c.soldReference)}. Não entra no valor estimado.`);
  return steps;
}

export function issueLabel(code) {
  return ISSUE_LABELS[code] || code;
}

export function warningLabel(code) {
  return WARNING_LABELS[code] || code;
}

export function sourceLabel(code) {
  return SALE_SOURCE_LABELS[code] || 'Fonte não informada';
}

export function verificationLabel(code) {
  return VERIFICATION_LABELS[code] || VERIFICATION_LABELS.pending;
}

function fmtMoney(value) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(Number(value) || 0);
}

function fmtArea(value) {
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(Number(value) || 0);
}

export function fmtPct(value) {
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(Number(value) || 0)}%`;
}

export function fmtFactor(value) {
  return new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(Number(value) || 0);
}

// ── Estudo de mercado: ofertas × transações de um conjunto ────

/**
 * Estatísticas separadas de um conjunto, para o Estudo de mercado.
 * Vendas usam o valor efetivo (sem fator); ofertas usam o preço pedido.
 */
export function buildMarketComparison(items) {
  const offers = items.filter((i) => commercialStatus(i) === 'offer' && Number(i.priceCurrent) > 0);
  const sold = items.filter((i) => commercialStatus(i) === 'sold' && Number(i.sale?.price) > 0);
  const unconfirmed = items.filter((i) => commercialStatus(i) === 'sold' && !(Number(i.sale?.price) > 0)).length;
  const sqm = (list, priceOf) => list.filter((i) => Number(i.area) > 0).map((i) => priceOf(i) / Number(i.area));
  const offerSqm = describeSample(sqm(offers, (i) => Number(i.priceCurrent)));
  const soldSqm = describeSample(sqm(sold, (i) => Number(i.sale.price)));
  const pairs = sold.map(pairedOfferFactor).filter(Boolean);
  const pairFactor = pairs.length ? percentile(pairs.map((p) => p.factor), 0.5) : 0;
  return {
    offerCount: offers.length,
    soldCount: sold.length,
    unconfirmed,
    offerPrice: describeSample(offers.map((i) => Number(i.priceCurrent))),
    soldPrice: describeSample(sold.map((i) => Number(i.sale.price))),
    offerSqm,
    soldSqm,
    groupDifferencePct: offerSqm.count && soldSqm.count ? ((offerSqm.median - soldSqm.median) / soldSqm.median) * 100 : null,
    pairCount: pairs.length,
    pairFactor,
    pairDiscountPct: pairs.length ? 100 * (1 - pairFactor) : 0,
  };
}
