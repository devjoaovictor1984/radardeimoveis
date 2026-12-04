/* ================================================================
   shared/group-chart.js — dados do gráfico do conjunto comparável

   Duas perguntas, dois blocos:
   1. "Onde está cada imóvel": R$/m² de cada imóvel numa régua, com a
      faixa central (P25–P75) e a mediana dos anúncios ativos.
   2. "Quem mexeu no preço": primeiro preço → preço atual, por imóvel.
   E, quando há histórico, a mediana do m² mês a mês.

   Funções puras (sem DOM), testadas em tests/group-chart.test.js.
================================================================ */

const OFFER = new Set(['active', 'price_changed']);
const OFF_MARKET = new Set(['removed', 'paused']);

/** 'offer' | 'sold' | 'off' | null (desconsiderado/sem situação útil) */
export function chartKind(item = {}) {
  const status = item.status || 'active';
  if (OFFER.has(status)) return 'offer';
  if (status === 'sold') return 'sold';
  if (OFF_MARKET.has(status)) return 'off';
  return null;
}

export function quantile(values, ratio) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * ratio;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] * (1 - (index - lower)) + sorted[upper] * (index - lower);
}

/** Preço que o imóvel representa no gráfico: venda confirmada ou último pedido. */
function chartPrice(item) {
  if (item.status === 'sold' && Number(item.sale?.price) > 0) return Number(item.sale.price);
  return Number(item.priceCurrent ?? item.price ?? 0) || 0;
}

/** Preços do anúncio ao longo do tempo: [{ at, price }] do mais antigo ao mais novo. */
export function priceTimeline(item = {}) {
  const points = [];
  const start = item.recordDate || item.createdAt;
  const first = Number(item.priceInitial || 0);
  if (start && first > 0) points.push({ at: String(start), price: first });
  const updates = (Array.isArray(item.history) ? item.history : [])
    .filter((h) => h?.type === 'price_update' && h.at && Number(h.newPrice) > 0)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  for (const h of updates) points.push({ at: String(h.at), price: Number(h.newPrice) });
  const current = Number(item.priceCurrent ?? item.price ?? 0);
  if (current > 0 && points[points.length - 1]?.price !== current) {
    points.push({ at: String(item.updatedAt || start || ''), price: current });
  }
  return points.filter((p) => p.price > 0 && p.at).sort((a, b) => a.at.localeCompare(b.at));
}

function daysBetween(fromIso, to) {
  const from = Date.parse(fromIso);
  if (!Number.isFinite(from)) return 0;
  return Math.max(0, Math.floor((to.getTime() - from) / 86400000));
}

/**
 * @param {object[]} items  imóveis do conjunto (qualquer situação)
 * @param {{ clusterOf?: (id) => string, now?: Date }} opts
 *   clusterOf: anúncios repetidos do mesmo imóvel viram um ponto só
 */
export function buildGroupChartData(items = [], { clusterOf = (id) => id, now = new Date() } = {}) {
  const usable = items.filter((item) => item && chartKind(item) && chartPrice(item) > 0);

  // Um ponto por imóvel real (anúncios repetidos se juntam)
  const clusters = new Map();
  for (const item of usable) {
    const key = `${chartKind(item)}:${clusterOf(item.id) || item.id}`;
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(item);
  }

  const points = [];
  let noArea = 0;
  for (const group of clusters.values()) {
    const item = [...group].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
    const area = Number(item.area || 0);
    const price = chartPrice(item);
    if (!(area > 0)) { noArea += 1; continue; }
    points.push({
      id: item.id,
      title: String(item.title || 'Imóvel'),
      kind: chartKind(item),
      price,
      area,
      sqm: price / area,
      listings: group.length,
      url: item.url || '',
    });
  }
  points.sort((a, b) => a.sqm - b.sqm);

  const offerSqm = points.filter((p) => p.kind === 'offer').map((p) => p.sqm);
  const band = offerSqm.length
    ? { p25: quantile(offerSqm, 0.25), median: quantile(offerSqm, 0.5), p75: quantile(offerSqm, 0.75), count: offerSqm.length }
    : null;

  // Quem mexeu no preço (ofertas e fora do ar: o vendido entra pelo último pedido)
  const movers = [];
  for (const item of usable) {
    const line = priceTimeline(item);
    if (line.length < 2) continue;
    const from = line[0].price;
    const to = line[line.length - 1].price;
    if (from === to) continue;
    movers.push({
      id: item.id,
      title: String(item.title || 'Imóvel'),
      kind: chartKind(item),
      from,
      to,
      pct: ((to - from) / from) * 100,
      changes: line.length - 1,
      days: daysBetween(item.recordDate || item.createdAt, now),
    });
  }
  movers.sort((a, b) => a.pct - b.pct);

  return {
    points,
    band,
    noArea,
    movers,
    trend: buildMonthlyTrend(usable.filter((i) => chartKind(i) !== 'sold'), now),
    counts: {
      offer: points.filter((p) => p.kind === 'offer').length,
      sold: points.filter((p) => p.kind === 'sold').length,
      off: points.filter((p) => p.kind === 'off').length,
    },
  };
}

/**
 * Mediana do R$/m² pedido, mês a mês, com o preço que cada anúncio tinha
 * no fim de cada mês. Só aparece com 3+ meses e 3+ imóveis por mês.
 */
export function buildMonthlyTrend(items, now = new Date(), { minMonths = 3, minPerMonth = 3 } = {}) {
  const lines = items
    .filter((i) => Number(i.area) > 0)
    .map((i) => ({ area: Number(i.area), line: priceTimeline(i) }))
    .filter((x) => x.line.length);
  if (!lines.length) return [];

  const first = lines.reduce((m, x) => (x.line[0].at < m ? x.line[0].at : m), lines[0].line[0].at);
  const start = new Date(first);
  if (!Number.isFinite(start.getTime())) return [];
  const months = [];
  for (let y = start.getUTCFullYear(), m = start.getUTCMonth(); ; m += 1) {
    if (m > 11) { m = 0; y += 1; }
    const end = new Date(Date.UTC(y, m + 1, 1)) - 1;
    const endIso = new Date(Math.min(end, now.getTime())).toISOString();
    const values = [];
    for (const { area, line } of lines) {
      if (line[0].at > endIso) continue;
      let price = line[0].price;
      for (const p of line) if (p.at <= endIso) price = p.price;
      values.push(price / area);
    }
    if (values.length >= minPerMonth) {
      months.push({ month: `${y}-${String(m + 1).padStart(2, '0')}`, median: quantile(values, 0.5), count: values.length });
    }
    if (end >= now.getTime() || months.length > 36) break;
  }
  return months.length >= minMonths ? months : [];
}
