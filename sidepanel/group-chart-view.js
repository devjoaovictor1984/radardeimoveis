/* ================================================================
   sidepanel/group-chart-view.js — desenho do gráfico do conjunto

   Recebe os dados de shared/group-chart.js e devolve HTML/SVG.
   Cores validadas (dataviz validate_palette, superfície #131d33):
   anúncios = azul, vendidos = verde-água, fora do ar = anel cinza.
   A cor nunca está sozinha: cada faixa tem rótulo e forma própria.
================================================================ */

const COLOR = { offer: '#338ced', sold: '#00a888', off: '#8a94a8' };
const LANES = [
  { kind: 'offer', label: 'Anúncios' },
  { kind: 'sold', label: 'Vendidos' },
  { kind: 'off', label: 'Fora do ar' },
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (n) => Math.round(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const sqmLabel = (n) => `${brl(n)}/m²`;
export function shortBrl(n) {
  if (n >= 1e6) return `R$ ${(n / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} mi`;
  if (n >= 1e3) return `R$ ${Math.round(n / 1e3).toLocaleString('pt-BR')} mil`;
  return brl(n);
}
const int = (n) => Math.round(n).toLocaleString('pt-BR');
/** Rótulo do eixo em R$/m²: 5.500 → "5,5 mil". */
const tickLabel = (n) => (n >= 1000 ? `${(n / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : int(n));
const pctLabel = (p) => `${p < 0 ? '▼' : '▲'} ${Math.abs(p).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

function niceTicks(min, max, count = 4) {
  const span = max - min || max || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) || 10 * mag;
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

/** Empilha bolinhas que se sobrepõem na mesma faixa (sem sortear posição). */
function dodge(xs, minGap) {
  const rows = [];
  return xs.map((x) => {
    let row = rows.findIndex((last) => x - last >= minGap);
    if (row < 0) { rows.push(x); row = rows.length - 1; } else rows[row] = x;
    return row;
  });
}

function stripSvg(data) {
  const W = 340;
  const L = 62; const R = 12;
  const r = 4.5; const gap = 2 * r + 2; const rowH = 11;
  const lanes = LANES.filter((lane) => data.points.some((p) => p.kind === lane.kind));
  const values = data.points.map((p) => p.sqm);
  if (data.band) values.push(data.band.p25, data.band.p75);
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const lo = ticks[0]; const hi = ticks[ticks.length - 1];
  const x = (v) => L + ((v - lo) / (hi - lo || 1)) * (W - L - R);

  // Altura de cada faixa conforme as bolinhas empilhadas
  let y = 26;
  const laneGeo = lanes.map((lane) => {
    const pts = data.points.filter((p) => p.kind === lane.kind);
    const rows = dodge(pts.map((p) => x(p.sqm)), gap);
    const depth = Math.max(...rows) + 1;
    const h = Math.max(22, depth * rowH + 10);
    const geo = { lane, pts, rows, top: y, h };
    y += h;
    return geo;
  });
  const plotBottom = y;
  const H = plotBottom + 22;

  const parts = [`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Preço por metro quadrado de cada imóvel do conjunto">`];

  // Faixa central e mediana dos anúncios
  if (data.band) {
    const bx = x(data.band.p25); const bw = Math.max(2, x(data.band.p75) - bx);
    parts.push(`<rect x="${bx.toFixed(1)}" y="18" width="${bw.toFixed(1)}" height="${plotBottom - 18}" rx="3" fill="rgba(51,140,237,0.10)"><title>Faixa central dos anúncios: ${sqmLabel(data.band.p25)} a ${sqmLabel(data.band.p75)}</title></rect>`);
    const mx = x(data.band.median);
    parts.push(`<line x1="${mx.toFixed(1)}" y1="18" x2="${mx.toFixed(1)}" y2="${plotBottom}" stroke="#e6ebf5" stroke-width="1.5" stroke-dasharray="3 3"/>`);
    const anchor = mx > W - 90 ? 'end' : mx < L + 40 ? 'start' : 'middle';
    parts.push(`<text x="${mx.toFixed(1)}" y="12" fill="#e6ebf5" font-size="10" font-weight="600" text-anchor="${anchor}">mediana ${sqmLabel(data.band.median)}</text>`);
  }

  // Grade e eixo
  for (const t of ticks) {
    const tx = x(t).toFixed(1);
    parts.push(`<line x1="${tx}" y1="18" x2="${tx}" y2="${plotBottom}" stroke="rgba(255,255,255,0.06)"/>`);
    parts.push(`<text x="${tx}" y="${plotBottom + 14}" fill="#8a94a8" font-size="9" text-anchor="middle">${esc(tickLabel(t))}</text>`);
  }

  for (const { lane, pts, rows, top, h } of laneGeo) {
    parts.push(`<line x1="${L}" y1="${top + h}" x2="${W - R}" y2="${top + h}" stroke="rgba(255,255,255,0.08)"/>`);
    parts.push(`<text x="4" y="${top + h / 2 + 3}" fill="#c3cad8" font-size="10">${lane.label}</text>`);
    pts.forEach((p, i) => {
      const cx = x(p.sqm).toFixed(1);
      const cy = (top + h - 7 - rows[i] * rowH).toFixed(1);
      const tip = `${p.title}\n${sqmLabel(p.sqm)} · ${brl(p.price)} · ${p.area.toLocaleString('pt-BR')} m²${p.listings > 1 ? `\n${p.listings} anúncios do mesmo imóvel` : ''}`;
      const mark = lane.kind === 'off'
        ? `<circle cx="${cx}" cy="${cy}" r="${r - 0.75}" fill="none" stroke="${COLOR.off}" stroke-width="1.5"/>`
        : lane.kind === 'sold'
          ? `<rect x="${(cx - r).toFixed(1)}" y="${(cy - r).toFixed(1)}" width="${2 * r}" height="${2 * r}" rx="1.5" transform="rotate(45 ${cx} ${cy})" fill="${COLOR.sold}" stroke="#131d33" stroke-width="1.5"/>`
          : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${COLOR.offer}" stroke="#131d33" stroke-width="1.5"/>`;
      // Alvo maior que a marca para o toque/hover
      parts.push(`<g class="gc-dot" data-id="${esc(p.id)}" tabindex="0"><title>${esc(tip)}</title><circle cx="${cx}" cy="${cy}" r="9" fill="transparent"/>${mark}</g>`);
    });
  }
  parts.push('</svg>');
  return parts.join('');
}

function trendSvg(trend) {
  const W = 340; const H = 110; const L = 8; const R = 8; const T = 18; const B = 20;
  const vals = trend.map((t) => t.median);
  const lo = Math.min(...vals); const hi = Math.max(...vals);
  // Escala mínima de ±6% em torno do meio: variação pequena não pode parecer um tombo
  const mid = (lo + hi) / 2;
  const half = Math.max((hi - lo) / 2 * 1.2, mid * 0.06, 1);
  const y = (v) => T + (1 - (v - (mid - half)) / (2 * half)) * (H - T - B);
  const x = (i) => L + (trend.length === 1 ? 0.5 : i / (trend.length - 1)) * (W - L - R);
  const pts = trend.map((t, i) => `${x(i).toFixed(1)},${y(t.median).toFixed(1)}`).join(' ');
  const monthLabel = (m) => { const [yy, mm] = m.split('-'); return `${mm}/${yy.slice(2)}`; };
  const parts = [`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Mediana do preço por metro quadrado mês a mês">`];
  parts.push(`<polyline points="${pts}" fill="none" stroke="${COLOR.offer}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
  trend.forEach((t, i) => {
    const cx = x(i).toFixed(1); const cy = y(t.median).toFixed(1);
    parts.push(`<g><title>${monthLabel(t.month)}: ${sqmLabel(t.median)} (${t.count} imóveis)</title><circle cx="${cx}" cy="${cy}" r="9" fill="transparent"/><circle cx="${cx}" cy="${cy}" r="3.5" fill="${COLOR.offer}" stroke="#131d33" stroke-width="1.5"/></g>`);
    const isEnd = i === 0 || i === trend.length - 1;
    if (isEnd || trend.length <= 6) parts.push(`<text x="${cx}" y="${H - 6}" fill="#8a94a8" font-size="9" text-anchor="${i === 0 ? 'start' : i === trend.length - 1 ? 'end' : 'middle'}">${monthLabel(t.month)}</text>`);
  });
  const last = trend[trend.length - 1];
  const firstPt = trend[0];
  const change = ((last.median - firstPt.median) / firstPt.median) * 100;
  if (trend.length > 1) parts.push(`<text x="${L}" y="${(y(firstPt.median) - 8).toFixed(1)}" fill="#8a94a8" font-size="9.5">${sqmLabel(firstPt.median)}</text>`);
  parts.push(`<text x="${(W - R).toFixed(1)}" y="${(y(last.median) - 8).toFixed(1)}" fill="#e6ebf5" font-size="10" font-weight="600" text-anchor="end">${sqmLabel(last.median)}${trend.length > 1 ? ` (${change >= 0 ? '+' : '−'}${Math.abs(change).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%)` : ''}</text>`);
  parts.push('</svg>');
  return parts.join('');
}

function moversHtml(movers, limit = 6) {
  if (!movers.length) return '<p class="gc-empty">Nenhum imóvel mudou de preço ainda. Use 🔄 Verificar para acompanhar.</p>';
  const row = (m) => `
    <li class="gc-mover" data-id="${esc(m.id)}" tabindex="0">
      <div class="gc-mover__title" title="${esc(m.title)}">${esc(m.title)}${m.kind === 'off' ? ' <span class="gc-tag">fora do ar</span>' : m.kind === 'sold' ? ' <span class="gc-tag">vendido</span>' : ''}</div>
      <div class="gc-mover__line">
        <span>${shortBrl(m.from)} → <strong>${shortBrl(m.to)}</strong></span>
        <span class="gc-pct gc-pct--${m.pct < 0 ? 'down' : 'up'}">${pctLabel(m.pct)}</span>
        ${m.days ? `<span class="gc-days">${m.days} dia${m.days === 1 ? '' : 's'} no ar</span>` : ''}
      </div>
    </li>`;
  const first = movers.slice(0, limit).map(row).join('');
  const rest = movers.slice(limit).map(row).join('');
  return `<ul class="gc-movers">${first}</ul>${rest ? `<details class="gc-more"><summary>Ver mais ${movers.length - limit}</summary><ul class="gc-movers">${rest}</ul></details>` : ''}`;
}

function tableHtml(points) {
  const kindLabel = { offer: 'Anúncio', sold: 'Vendido', off: 'Fora do ar' };
  return `<details class="gc-more"><summary>Ver em tabela (${points.length})</summary>
    <table class="gc-table"><thead><tr><th>Imóvel</th><th>Situação</th><th>R$/m²</th><th>Preço</th></tr></thead><tbody>
    ${points.map((p) => `<tr><td title="${esc(p.title)}">${esc(p.title)}</td><td>${kindLabel[p.kind]}</td><td>${esc(brl(p.sqm))}</td><td>${esc(shortBrl(p.price))}</td></tr>`).join('')}
    </tbody></table></details>`;
}

/** HTML completo do modal do gráfico. */
export function renderGroupChart(data) {
  if (!data.points.length) {
    return `<p class="gc-empty">Nenhum imóvel com preço e área neste conjunto.${data.noArea ? ` ${data.noArea} imóve${data.noArea === 1 ? 'l está' : 'is estão'} sem área: preencha a área para entrarem no gráfico.` : ''}</p>`;
  }
  const { band, counts } = data;
  const down = data.movers.filter((m) => m.pct < 0).length;
  const summary = [
    band ? `<div class="gc-stat"><span>Mediana dos anúncios</span><strong>${sqmLabel(band.median)}</strong></div>` : '',
    band ? `<div class="gc-stat"><span>Faixa central</span><strong>R$ ${int(band.p25)} – ${int(band.p75)}</strong></div>` : '',
    `<div class="gc-stat"><span>Baixaram o preço</span><strong>${down} de ${counts.offer + counts.off}</strong></div>`,
  ].join('');
  const legend = LANES.filter((l) => counts[l.kind]).map((l) => `<span class="gc-legend__item"><span class="gc-key gc-key--${l.kind}"></span>${l.label} (${counts[l.kind]})</span>`).join('');
  return `
    <div class="gc-stats">${summary}</div>
    <section class="gc-block">
      <h3>Onde está cada imóvel <small>preço por m²</small></h3>
      <div class="gc-legend">${legend}<span class="gc-legend__item"><span class="gc-key gc-key--band"></span>Faixa central</span></div>
      <div class="gc-svg">${stripSvg(data)}</div>
      <div class="gc-selected hidden" aria-live="polite"></div>
      <p class="gc-hint">A faixa azul é onde está a metade do meio dos anúncios. Toque numa bolinha para ver o imóvel.${data.noArea ? ` ${data.noArea} sem área ${data.noArea === 1 ? 'ficou' : 'ficaram'} de fora.` : ''}</p>
      ${tableHtml(data.points)}
    </section>
    <section class="gc-block">
      <h3>Quem mexeu no preço <small>do maior desconto ao maior aumento</small></h3>
      ${moversHtml(data.movers)}
    </section>
    ${data.trend.length ? `
    <section class="gc-block">
      <h3>Mediana do m² mês a mês <small>anúncios</small></h3>
      <div class="gc-svg">${trendSvg(data.trend)}</div>
    </section>` : ''}`;
}
