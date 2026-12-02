/* ═══════════════════════════════════════════════════════════
   Radar de Imóveis — report.js
   Preview: folhas A4 retrato com tabela (analista).
   PDF Analista: window.print() da prévia atual.
   PDF Cliente: nova aba com cards A4, dados completos por imóvel,
                linguagem acessível — usuário salva como PDF.
   ═══════════════════════════════════════════════════════════ */

import { buildClientPdfDocument } from './client-pdf.js';
import { buildMarketComparison } from './valuation-engine.js';
import {
  ACTIVE_FOR_ANALYSIS, STATUS_LABELS, STATUS_BADGE_CLASS, PORTAL_LABELS,
  formatCurrency, formatPercent, formatDate, daysSince,
  percentile, normalizeGroupKey, normalizeItem,
  buildGroupMetrics, classifyEstimation, gatedRowCount,
  buildDuplicateIndex, collapseDuplicates,
} from './lib.js';

const STORAGE_KEY   = 'properties';
const REPORT_CONFIG = 'reportConfig';
const BRANDING_KEY  = 'brandingConfig';

let _state = null;

// ── Boot ──────────────────────────────────────────────────────
document.getElementById('btn-print').addEventListener('click', () => {
  const plan = _state?.config?.userPlan || 'free';
  if (plan !== 'premium') {
    alert('🔒 A impressão do relatório é exclusiva para assinantes Premium.\n\nAssine o Plano Premium para imprimir e exportar laudos completos.');
    return;
  }
  window.print();
});
document.getElementById('btn-close').addEventListener('click', () => window.close());

init().catch((err) => {
  console.error(err);
  document.getElementById('report').innerHTML =
    `<div class="print-page"><div class="empty-report"><h2>Erro ao carregar dados</h2><p>${err.message}</p></div></div>`;
});

async function init() {
  const result   = await chrome.storage.local.get([STORAGE_KEY, REPORT_CONFIG, BRANDING_KEY]);
  const allItems = (Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : []).map(normalizeItem);
  const config   = result[REPORT_CONFIG] || { groupKeys: 'all', includeUngrouped: true };
  const branding = result[BRANDING_KEY] || {};

  const groupKeys = config.groupKeys;
  const selected = groupKeys === 'all'
    ? allItems
    : allItems.filter((item) => {
        const key = normalizeGroupKey(item.groupKey);
        if (!key && config.includeUngrouped) return true;
        if (!key) return false;
        return groupKeys.includes(key);
      });

  // Consolida anúncios duplicados (mesmo imóvel, imobiliárias diferentes) em 1 por imóvel
  const { items, removed: dupRemoved } = collapseDuplicates(selected, buildDuplicateIndex(selected));

  _state = { items, config, branding, dupRemoved, groups: buildGroupMetrics(items) };

  buildPages(items, config);
  applyBranding(branding);
  renderMeta(config);
  renderSummary(items);
  applyPlanGating(config);
}

// ══════════════════════════════════════════════════════════════
//  PDF ANALISTA — imprime a prévia atual (tabela A4 por página)
// ══════════════════════════════════════════════════════════════
function handleSinglePagePDF() {
  const btn  = document.getElementById('btn-pdf');
  const orig = btn.textContent;
  btn.textContent = 'Preparando…';
  btn.disabled    = true;

  const pages    = document.querySelectorAll('.print-page');
  const heightMm = pages.length * 297 + 80;

  const style = document.createElement('style');
  style.id    = 'pdf-single-override';
  style.textContent = `
    @media print {
      @page { size: 210mm ${heightMm}mm; margin: 12mm 14mm; }
      .print-page { page-break-after: auto !important; break-after: auto !important; }
    }
  `;
  document.head.appendChild(style);

  const restore = () => {
    document.getElementById('pdf-single-override')?.remove();
    btn.textContent = orig;
    btn.disabled    = false;
  };
  window.addEventListener('afterprint', restore, { once: true });
  setTimeout(restore, 15000);
  window.print();
}

// ══════════════════════════════════════════════════════════════
//  PDF CLIENTE — salva HTML no storage e abre report/client.html.
//  Dessa forma window.print() funciona normalmente (não é blob URL).
// ══════════════════════════════════════════════════════════════
async function handleMobileExport() {
  if (!_state) return;
  const { items, config, branding, groups } = _state;
  const btn  = document.getElementById('btn-mobile');
  const orig = btn.textContent;
  btn.textContent = 'Gerando…';
  btn.disabled    = true;
  try {
    const html = generateClientPdfMobile(items, config, branding, groups);
    await chrome.storage.local.set({ _clientPdfHtml: html });
    await chrome.tabs.create({ url: chrome.runtime.getURL('report/client.html') });
  } catch (err) {
    console.error('[Radar] PDF Mobile error:', err);
    alert('Erro ao gerar PDF Mobile:\n' + err.message);
  } finally {
    btn.textContent = orig;
    btn.disabled    = false;
  }
}

async function handleA4Export() {
  if (!_state) return;
  const { items, config, branding, groups } = _state;
  const btn  = document.getElementById('btn-a4');
  const orig = btn.textContent;
  btn.textContent = 'Gerando…';
  btn.disabled    = true;
  try {
    const html = generateClientPdfA4(items, config, branding, groups);
    await chrome.storage.local.set({ _clientPdfHtml: html });
    await chrome.tabs.create({ url: chrome.runtime.getURL('report/client.html') });
  } catch (err) {
    console.error('[Radar] PDF A4 error:', err);
    alert('Erro ao gerar PDF A4:\n' + err.message);
  } finally {
    btn.textContent = orig;
    btn.disabled    = false;
  }
}

// ══════════════════════════════════════════════════════════════
//  UTILITIES (DOM-specific — as demais vêm de ./lib.js)
// ══════════════════════════════════════════════════════════════
function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ══════════════════════════════════════════════════════════════
//  ANALYST PREVIEW — A4 pages builder
// ══════════════════════════════════════════════════════════════
function buildPages(items, config) {
  const { branding, groups } = _state;
  const report = document.getElementById('report');
  report.innerHTML = '';

  if (!items.length) {
    report.innerHTML = `<div class="doc-section"><div class="empty-state"><h2>Nenhum imóvel encontrado</h2><p>Capture imóveis nos portais ou adicione manualmente na extensão.</p></div></div>`;
    return;
  }

  const active     = items.filter((i) => i.status === 'active' || i.status === 'price_changed');
  const sold       = items.filter((i) => i.status === 'sold');
  const prices     = active.map((i) => Number(i.priceCurrent)).filter(Boolean);
  const medianAll  = prices.length ? percentile(prices, 0.5) : 0;
  const deprRate   = Number(config.depreciationRate || 0);
  const userPlan   = config.userPlan || 'free';

  report.insertAdjacentHTML('beforeend', _coverPage(items, config, branding, groups, active, sold, prices, medianAll));

  const isPremium = userPlan === 'premium';
  const visibleGroups = isPremium ? groups : groups.slice(0, 1);
  for (let i = 0; i < visibleGroups.length; i++) {
    const group = visibleGroups[i];
    const groupItems = items.filter((it) => normalizeGroupKey(it.groupKey) === group.key);
    const limited = !isPremium; // free: mostra só ~30% das linhas
    report.insertAdjacentHTML('beforeend', _groupPage(groupItems, group, config, branding, deprRate, limited));
  }

  for (const group of groups.slice(visibleGroups.length)) {
    report.insertAdjacentHTML('beforeend', _lockedPage(group));
  }

  const ungrouped = isPremium && config.includeUngrouped !== false
    ? items.filter((i) => !normalizeGroupKey(i.groupKey))
    : [];
  if (ungrouped.length) {
    report.insertAdjacentHTML('beforeend', _ungroupedPage(ungrouped, config, branding, deprRate));
  }

  report.insertAdjacentHTML('beforeend', _finalPage(items, config, branding, groups, active, sold, prices, medianAll));
}

function applyBranding(branding) {
  if (branding?.companyName) document.title = `${branding.companyName} — Laudo de Mercado`;
}

function renderMeta(_config)   { /* rendered inside buildPages */ }
function renderSummary(_items) { /* rendered inside buildPages */ }

function applyPlanGating(config) {
  const { groups } = _state;
  const plan = config.userPlan || 'free';
  if (plan !== 'premium' && groups.length > 1) {
    const locked = groups.length - 1;
    const notice = document.createElement('div');
    notice.className = 'plan-notice no-print';
    notice.innerHTML = `🔒 <strong>${locked} conjunto${locked > 1 ? 's' : ''} bloqueado${locked > 1 ? 's' : ''}</strong> — assine o <a class="plan-notice__link" href="https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab" target="_blank">Plano Premium →</a> para acessar todos os conjuntos comparáveis.`;
    document.querySelector('.report')?.before(notice);
  }
}

// ── Page fragments ─────────────────────────────────────────────
function _secHead(config, branding, compact = false) {
  const company = branding?.companyName || 'Radar de Imóveis';
  const logo    = branding?.logoBase64  || null;
  const title   = config.reportTitle   || 'Laudo de Amostragem de Mercado';
  const date    = config.generatedAt   ? new Date(config.generatedAt) : new Date();
  const dateStr = date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `
<div class="sec-head${compact ? ' sec-head--compact' : ''}">
  <div class="sec-head__brand">
    ${logo ? `<img src="${logo}" class="sec-head__logo" alt="${esc(company)}">` : ''}
    <div>
      <div class="sec-head__company">${esc(company)}</div>
      <div class="sec-head__subtitle">${esc(title)}</div>
    </div>
  </div>
  <div class="sec-head__right">
    <div class="sec-head__date">${dateStr}</div>
  </div>
</div>`;
}

function _tableRow(item, group, deprRate) {
  const isActive = ACTIVE_FOR_ANALYSIS.has(item.status);
  const isSoldRow = item.status === 'sold';
  // Venda: mostra o valor negociado (quando confirmado), nunca o preço pedido como se fosse venda
  const price    = isSoldRow && Number(item.sale?.price) > 0 ? Number(item.sale.price) : Number(item.priceCurrent ?? item.price);
  const initial  = Number(item.priceInitial ?? price);
  const days     = daysSince(item.recordDate);
  const hasDepr  = deprRate > 0;

  let tone = 'inactive', est = { label: '—', tone: 'inactive', badgeClass: 'badge--weak' }, delta = 0;
  if (isActive && price && group) {
    delta = group.median ? ((price - group.median) / group.median) * 100 : 0;
    est   = classifyEstimation(delta, group, item);
    tone  = est.tone;
  }

  const sqmCell = Number(item.area) > 0 && price
    ? `<div class="cell-sqm">${formatCurrency(price / Number(item.area))}/m²</div>` : '';

  const deltaHtml = initial && initial !== price && isActive
    ? `<div class="cell-initial" style="color:${price < initial ? '#15803d' : '#991b1b'}">${price < initial ? '▼' : '▲'} ${Math.abs(((price - initial) / initial) * 100).toFixed(1).replace('.', ',')}% do inicial</div>` : '';

  // Price history (last 3 updates from history array)
  const priceUpdates = (item.history || []).filter((h) => h.type === 'price_update').slice(0, 3);
  const historyHtml = priceUpdates.length ? `<div class="cell-price-history">${
    priceUpdates.map((h) => {
      const d = h.at ? new Date(h.at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '';
      const old = h.oldPrice ? Number(h.oldPrice) : 0;
      if (!old) return '';
      const isDown = h.newPrice ? Number(h.newPrice) < old : price < old;
      return `<span class="price-hist-entry">${d ? d + ' ' : ''}${isDown ? '▼' : '▲'} ${formatCurrency(old)}</span>`;
    }).filter(Boolean).join('')
  }</div>` : '';

  const daysAlert = days !== null && days >= 90
    ? `<div class="days-alert days-alert--${days >= 180 ? 'danger' : 'warn'}">${days >= 180 ? '🚨 6m+' : '⚠️ 90d+'}</div>` : '';

  const metaParts = [item.typology, item.location].filter(Boolean);
  const metaHtml  = metaParts.length ? `<div class="cell-meta">${metaParts.map(esc).join(' · ')}</div>` : '';
  const dupTag = Number(item.duplicateCount) > 1
    ? `<span class="cell-dup" title="Mesmo imóvel anunciado por ${item.duplicateCount} imobiliárias — consolidado em 1 na análise">≈ ${item.duplicateCount} anúncios consolidados</span>` : '';

  const vsMediana = group && group.median
    ? `<div class="cell-delta delta--${tone}">${formatPercent(delta)}</div><div class="cell-initial">${formatCurrency(group.median)}</div>`
    : '—';

  const deprCell = hasDepr
    ? `<td class="col-depreciation">${isActive && price ? `<span class="cell-price--suggested">${formatCurrency(price * (1 - deprRate / 100))}</span>` : '—'}</td>`
    : '';

  return `<tr class="row--${tone}">
    <td><span class="cell-badge ${STATUS_BADGE_CLASS[item.status] || 'badge--paused'}">${STATUS_LABELS[item.status] || item.status}</span></td>
    <td class="cell-title">${item.url ? `<a href="${esc(item.url)}" target="_blank">${esc(item.title)}</a>` : esc(item.title)}${dupTag}${metaHtml}</td>
    <td><div class="cell-price">${isSoldRow && !(Number(item.sale?.price) > 0) ? 'Valor não confirmado' : formatCurrency(price)}</div>${sqmCell}${isSoldRow ? _soldCell(item) : deltaHtml + historyHtml}</td>
    <td>${vsMediana}</td>
    <td><span class="cell-badge cell-badge--class ${est.badgeClass}">${est.label}</span></td>
    <td><div class="days-badge">${days !== null ? `${days}d` : '—'}</div>${daysAlert}</td>
    ${deprCell}
  </tr>`;
}

function _soldCell(item) {
  const sale = item.sale || {};
  const parts = [];
  if (sale.date) parts.push(`vendido em ${formatDate(sale.date)}`);
  if (sale.lastAskingPrice > 0) parts.push(`anunciado ${formatCurrency(sale.lastAskingPrice)}`);
  if (sale.price > 0 && sale.lastAskingPrice > 0) {
    const d = 100 * (sale.lastAskingPrice - sale.price) / sale.lastAskingPrice;
    parts.push(`${d >= 0 ? 'desconto' : 'acima'} ${Math.abs(d).toFixed(1).replace('.', ',')}%`);
  }
  if (sale.verification === 'pending') parts.push('pendente de verificação');
  return parts.length ? `<div class="cell-initial cell-sold">${esc(parts.join(' · '))}</div>` : '';
}

// Ofertas × transações efetivadas do conjunto: estatísticas SEPARADAS
function _marketCompareBlock(groupItems) {
  const m = buildMarketComparison(groupItems);
  if (!m.soldCount && !m.unconfirmed) return '';
  const sqm = (s) => (s.count ? `${formatCurrency(s.median)}/m²` : '—');
  const range = (s) => (s.count ? `${formatCurrency(s.p25)} – ${formatCurrency(s.p75)}` : '—');
  const diff = m.groupDifferencePct;
  return `
<div class="market-compare">
  <div class="market-compare__title">⚖️ Quanto se pede × quanto se paga</div>
  <table class="market-compare__table">
    <thead><tr><th></th><th class="mc-offer">Anunciados</th><th class="mc-sold">Vendidos</th></tr></thead>
    <tbody>
      <tr><th>Quantidade</th><td>${m.offerCount}</td><td>${m.soldCount}${m.unconfirmed ? ` <small>(+${m.unconfirmed} sem valor)</small>` : ''}</td></tr>
      <tr><th>Mediana do valor total</th><td>${m.offerPrice.count ? formatCurrency(m.offerPrice.median) : '—'}</td><td>${m.soldPrice.count ? formatCurrency(m.soldPrice.median) : '—'}</td></tr>
      <tr><th>Mediana R$/m²</th><td>${sqm(m.offerSqm)}</td><td>${sqm(m.soldSqm)}</td></tr>
      <tr><th>P25 – P75 R$/m²</th><td>${range(m.offerSqm)}</td><td>${range(m.soldSqm)}</td></tr>
    </tbody>
  </table>
  <p class="market-compare__note">${diff === null ? '' : `Os anúncios estão <strong>${Math.abs(diff).toFixed(1).replace('.', ',')}% ${diff >= 0 ? 'acima' : 'abaixo'}</strong> das vendas no R$/m² mediano — diferença entre grupos distintos, não é desconto de negociação. `}${m.pairCount ? `Desconto efetivamente observado em ${m.pairCount} venda${m.pairCount === 1 ? '' : 's'} com anúncio de origem: <strong>${m.pairDiscountPct.toFixed(1).replace('.', ',')}%</strong> (fator oferta ${m.pairFactor.toFixed(4).replace('.', ',')}).` : 'Nenhuma venda com o anúncio de origem registrado para medir o desconto real.'}</p>
</div>`;
}

function _coverPage(items, config, branding, groups, active, sold, prices, medianAll) {
  const deprRate = Number(config.depreciationRate || 0);
  const date     = config.generatedAt ? new Date(config.generatedAt) : new Date();
  const longDate = date.toLocaleDateString('pt-BR', { year: 'numeric', month: 'long', day: 'numeric' });

  const daysArr  = items.filter((i) => i.recordDate).map((i) => daysSince(i.recordDate)).filter((d) => d !== null && d >= 0);
  const avgDays  = daysArr.length ? Math.round(daysArr.reduce((a, b) => a + b, 0) / daysArr.length) : 0;
  const stale    = active.filter((i) => { const d = daysSince(i.recordDate); return d !== null && d >= 90; });
  const withArea = items.filter((i) => Number(i.area) > 0 && Number(i.priceCurrent) > 0);
  const dates    = items.filter((i) => i.recordDate).map((i) => i.recordDate).sort();
  const firstDate = dates[0] || null;
  const lastDate  = dates[dates.length - 1] || null;

  const changed = items.filter((i) => Array.isArray(i.history) && i.history.some((h) => h.type === 'price_update'));
  let trendHtml = '';
  if (changed.length >= 2 && prices.length) {
    const avg   = changed.reduce((sum, i) => !Number(i.priceInitial) ? sum : sum + ((Number(i.priceCurrent) - Number(i.priceInitial)) / Number(i.priceInitial)) * 100, 0) / changed.length;
    const tone  = avg < -2 ? 'down' : avg > 2 ? 'up' : 'flat';
    const arrow = tone === 'down' ? '▼' : tone === 'up' ? '▲' : '→';
    trendHtml   = `<span class="trend-badge trend-badge--${tone}">${arrow} ${Math.abs(avg).toFixed(1).replace('.', ',')}%</span>`;
  }

  const company = branding?.companyName || 'Radar de Imóveis';
  const logo    = branding?.logoBase64  || null;
  const title   = config.reportTitle   || 'Laudo de Amostragem de Mercado';

  return `
<div class="doc-section doc-cover">
  <div class="sec-head">
    <div class="sec-head__brand">
      ${logo ? `<img src="${logo}" class="sec-head__logo" alt="${esc(company)}">` : ''}
      <div>
        <div class="sec-head__company">${esc(company)}</div>
        <div class="sec-head__subtitle">${esc(title)}</div>
      </div>
    </div>
    <div class="sec-head__right">
      <div class="sec-head__date">${longDate}</div>
      <div class="sec-head__label">Data de emissão</div>
      ${config.clientName || config.analystName ? `<div class="sec-head__client">
        ${config.clientName  ? `<div class="sec-head__client-row">Cliente: <strong>${esc(config.clientName)}</strong></div>`  : ''}
        ${config.analystName ? `<div class="sec-head__client-row">Responsável: <strong>${esc(config.analystName)}</strong></div>` : ''}
      </div>` : ''}
    </div>
  </div>

  <div class="sec-body">
    <div class="kpi-grid">
      <div class="kpi-box"><span class="kpi-box__value">${items.length}</span><span class="kpi-box__label">Imóveis na amostra</span></div>
      <div class="kpi-box"><span class="kpi-box__value">${groups.length}</span><span class="kpi-box__label">Conjuntos comparáveis</span></div>
      <div class="kpi-box"><span class="kpi-box__value">${active.length}</span><span class="kpi-box__label">Ativos / monitorados</span></div>
      <div class="kpi-box"><span class="kpi-box__value">${sold.length}</span><span class="kpi-box__label">Vendidos</span></div>
      <div class="kpi-box"><span class="kpi-box__value">${avgDays > 0 ? `${avgDays}d` : '—'}</span><span class="kpi-box__label">Tempo médio no radar</span></div>
      ${deprRate > 0 && prices.length
        ? `<div class="kpi-box kpi-box--dark"><span class="kpi-box__value">${formatCurrency(medianAll * (1 - deprRate / 100))}${trendHtml}</span><span class="kpi-box__label">Mediana c/ depreciação ${deprRate}%</span><span class="kpi-box__depr">Mediana geral: <strong>${formatCurrency(medianAll)}</strong></span></div>`
        : `<div class="kpi-box kpi-box--dark"><span class="kpi-box__value">${prices.length ? formatCurrency(medianAll) : '—'}${trendHtml}</span><span class="kpi-box__label">Mediana geral</span></div>`}
    </div>

    ${firstDate ? `<div class="meta-strip">
      <div class="meta-chip"><span class="meta-chip__label">Período da amostra</span><span class="meta-chip__value">${formatDate(firstDate)} – ${formatDate(lastDate || firstDate)}</span></div>
      ${deprRate > 0 ? `<div class="meta-chip"><span class="meta-chip__label">Taxa de depreciação</span><span class="meta-chip__value">${deprRate}%</span></div>` : ''}
      ${withArea.length > 0 ? `<div class="meta-chip"><span class="meta-chip__label">Com R$/m²</span><span class="meta-chip__value">${withArea.length} imóve${withArea.length === 1 ? 'l' : 'is'}</span></div>` : ''}
      ${_state?.dupRemoved > 0 ? `<div class="meta-chip"><span class="meta-chip__label">Anúncios duplicados consolidados</span><span class="meta-chip__value">${_state.dupRemoved}</span></div>` : ''}
      ${stale.length > 0 ? `<div class="meta-chip meta-chip--warn"><span class="meta-chip__label">⚠ +90 dias sem atualização</span><span class="meta-chip__value">${stale.length} imóve${stale.length === 1 ? 'l' : 'is'}</span></div>` : ''}
    </div>` : ''}

    <div class="method-header">O que é este relatório?</div>
    <div class="method-grid">
      <div class="method-block"><div class="method-block__title">Metodologia</div><p>Pesquisa de mercado com ${items.length} imóve${items.length === 1 ? 'l' : 'is'} agrupados em ${groups.length} conjunto${groups.length === 1 ? '' : 's'} comparáve${groups.length === 1 ? 'l' : 'is'}. Serve para entender o mercado e comparar preços de forma objetiva. Não substitui avaliação técnica formal (ABNT NBR 14653).</p></div>
      <div class="method-block"><div class="method-block__title">Mediana</div><p>Valor central da pesquisa — metade dos imóveis vale mais, metade vale menos. Melhor indicador do "preço justo" pois ignora valores extremos.</p></div>
      <div class="method-block"><div class="method-block__title">Faixa justa P25–P75</div><p>Imóveis entre P25 (piso) e P75 (teto) estão precificados dentro do esperado. Abaixo do P25 = oportunidade. Acima do P75 = preço elevado.</p></div>
      <div class="method-block"><div class="method-block__title">Classificação</div><p>✅ Abaixo da faixa · 🎯 Dentro da faixa · ⚠️ Acima da faixa. Inativos e conjuntos com amostra insuficiente são sinalizados separadamente.</p></div>
    </div>

    ${_costRefBlock(config)}

    <div class="factors-header">🌡️ Fatores que influenciam o valor — avalie além dos números</div>
    <div class="factors-grid">
      <div class="factor-item"><strong>Posição no condomínio</strong><span>Frente, fundo, esquina, vista e ruído mudam bastante o valor.</span></div>
      <div class="factor-item"><strong>Qualidade do material</strong><span>Acabamento e padrão construtivo pesam tanto quanto a metragem.</span></div>
      <div class="factor-item"><strong>Valor do terreno</strong><span>O m² de terreno na região entra direto no preço final.</span></div>
      <div class="factor-item"><strong>Custo de construir hoje</strong><span>Referência SINAPI do m² construído — separa terreno de construção.</span></div>
      <div class="factor-item"><strong>Tamanho e proporção</strong><span>Área construída e a relação entre os cômodos.</span></div>
      <div class="factor-item"><strong>Térrea x Sobrado</strong><span>Térrea está sempre em alta e vende bem; sobrado é mais imponente, mas vende menos para o público acima de 50 anos.</span></div>
      <div class="factor-item"><strong>Lazer</strong><span>Piscina e área de lazer são relevantes e agregam valor.</span></div>
      <div class="factor-item"><strong>Oferta e tempo de anúncio</strong><span>Sempre há oferta — imóvel muito tempo anunciado tende a negociar.</span></div>
    </div>
  </div>
</div>`;
}

// Bloco de referências de custo (SINAPI + terreno), só aparece se informado
function _costRefBlock(config) {
  const sinapi = Number(config.sinapiSqm || 0);
  const land   = Number(config.landSqm || 0);
  if (!sinapi && !land) return '';
  const pills = [
    sinapi ? `<div class="cost-pill"><span class="cost-pill__value">${formatCurrency(sinapi)}/m²</span><span class="cost-pill__label">Custo de construção (SINAPI)</span></div>` : '',
    land   ? `<div class="cost-pill"><span class="cost-pill__value">${formatCurrency(land)}/m²</span><span class="cost-pill__label">m² de terreno (região)</span></div>` : '',
  ].filter(Boolean).join('');
  return `
<div class="cost-ref">
  <div class="cost-ref__title">💰 Referências de custo informadas</div>
  <div class="cost-ref__pills">${pills}</div>
  <p class="cost-ref__note">Use estas referências para enxergar quanto do preço pedido é <strong>construção</strong> e quanto é <strong>terreno e localização</strong>.</p>
</div>`;
}

function _groupPage(groupItems, group, config, branding, deprRate, limited = false) {
  const hasDepr = deprRate > 0;
  const sorted  = [...groupItems].sort((a, b) => {
    const aA = ACTIVE_FOR_ANALYSIS.has(a.status) ? 0 : 1;
    const bA = ACTIVE_FOR_ANALYSIS.has(b.status) ? 0 : 1;
    return aA !== bA ? aA - bA : Number(b.priceCurrent) - Number(a.priceCurrent);
  });

  // Plano free: exibe apenas ~30% das linhas (mínimo 2)
  const visibleCount = limited ? Math.max(2, Math.ceil(sorted.length * 0.3)) : sorted.length;
  const displayRows  = limited ? sorted.slice(0, visibleCount) : sorted;

  const annRates = groupItems
    .filter((i) => (i.status === 'active' || i.status === 'price_changed') && Number(i.area) > 0 && Number(i.priceCurrent) > 0)
    .map((i) => Number(i.priceCurrent) / Number(i.area));

  const sqmHtml = annRates.length >= 2 ? `
<div class="sqm-strip">
  <div class="sqm-strip__label">R$/m² — ${annRates.length} imóve${annRates.length === 1 ? 'l' : 'is'} com área informada</div>
  <div class="sqm-strip__pills">
    <div class="sqm-pill sqm-pill--hi"><span class="sqm-pill__value">${formatCurrency(percentile(annRates, 0.5))}/m²</span><span class="sqm-pill__label">Mediana</span></div>
    <div class="sqm-pill"><span class="sqm-pill__value">${formatCurrency(percentile(annRates, 0.25))}/m²</span><span class="sqm-pill__label">P25</span></div>
    <div class="sqm-pill"><span class="sqm-pill__value">${formatCurrency(percentile(annRates, 0.75))}/m²</span><span class="sqm-pill__label">P75</span></div>
    <div class="sqm-pill"><span class="sqm-pill__value">${formatCurrency(Math.min(...annRates))}/m²</span><span class="sqm-pill__label">Mínimo</span></div>
    <div class="sqm-pill"><span class="sqm-pill__value">${formatCurrency(Math.max(...annRates))}/m²</span><span class="sqm-pill__label">Máximo</span></div>
  </div>
</div>` : '';

  // Comparação com o custo de construção SINAPI (m² pedido vs custo de construir)
  const sinapiSqm = Number(config.sinapiSqm || 0);
  const sinapiHtml = (sinapiSqm > 0 && annRates.length >= 2) ? (() => {
    const sqmMed = percentile(annRates, 0.5);
    const premium = ((sqmMed - sinapiSqm) / sinapiSqm) * 100;
    const sign = premium >= 0 ? '+' : '';
    return `
<div class="cost-compare">
  <div class="cost-compare__title">🏗️ m² pedido x custo de construir (SINAPI)</div>
  <div class="cost-compare__rows">
    <div class="cost-compare__row"><span>Custo de construir (SINAPI)</span><strong>${formatCurrency(sinapiSqm)}/m²</strong></div>
    <div class="cost-compare__row"><span>m² pedido — mediana do conjunto</span><strong>${formatCurrency(sqmMed)}/m²</strong></div>
    <div class="cost-compare__row cost-compare__row--hi"><span>Prêmio de terreno + localização + margem</span><strong>${sign}${premium.toFixed(0)}%</strong></div>
  </div>
  <p class="cost-compare__note">O m² pedido está <strong>${Math.abs(premium).toFixed(0)}% ${premium >= 0 ? 'acima' : 'abaixo'}</strong> do custo de construir. Essa diferença é o que se paga por <strong>terreno, localização e margem</strong> — não pela construção em si.</p>
</div>`;
  })() : '';

  const opps = sorted
    .filter((i) => ACTIVE_FOR_ANALYSIS.has(i.status) && Number(i.priceCurrent))
    .filter((i) => { const d = group.median ? ((Number(i.priceCurrent) - group.median) / group.median) * 100 : 0; return d <= -8; })
    .slice(0, 3);

  const oppHtml = group.count >= 2 && opps.length ? `
<div class="opp-block">
  <div class="opp-block__title">✅ Oportunidades — preços abaixo da faixa de mercado</div>
  ${opps.map((i) => { const d = group.median ? ((Number(i.priceCurrent) - group.median) / group.median) * 100 : 0;
    return `<div class="opp-item"><span class="opp-item__name">${esc(i.title)}</span><span class="opp-item__price">${formatCurrency(i.priceCurrent)}</span><span class="opp-item__delta">${formatPercent(d)} vs mediana</span></div>`;
  }).join('')}
</div>` : '';

  const stale = sorted
    .filter((i) => (i.status === 'active' || i.status === 'price_changed') && daysSince(i.recordDate) !== null && daysSince(i.recordDate) >= 90)
    .sort((a, b) => (daysSince(b.recordDate) || 0) - (daysSince(a.recordDate) || 0))
    .slice(0, 4);

  const alertHtml = stale.length ? `
<div class="alert-block">
  <div class="alert-block__title">⚠️ Atenção — mais de 90 dias sem alteração de preço</div>
  ${stale.map((i) => `<div class="alert-item"><span class="alert-item__name">${esc(i.title)}</span><span class="alert-item__days">${daysSince(i.recordDate)}d</span></div>`).join('')}
</div>` : '';

  const note = group.count < 3
    ? `<div class="group-band__note">⚠️ Amostra pequena — ${group.count} imóve${group.count === 1 ? 'l' : 'is'} ativo${group.count === 1 ? '' : 's'}. Interprete com cautela.</div>` : '';

  // Box plot — usa group.prices que vem de buildGroupMetrics (via lib.js)
  const chartHtml = (group.prices || []).length >= 2 ? `
<div class="chart-strip">
  <div class="chart-strip__label">Distribuição de preços — ${(group.prices || []).length} imóve${(group.prices || []).length === 1 ? 'l' : 'is'} ativo${(group.prices || []).length === 1 ? '' : 's'}</div>
  ${_svgBoxPlot({ prices: group.prices, min: group.min, p25: group.p25, median: group.median, p75: group.p75, max: group.max })}
</div>` : '';

  // Resumo em linguagem simples — para qualquer pessoa entender o conjunto
  const activeForNarrative = groupItems.filter((i) => ACTIVE_FOR_ANALYSIS.has(i.status) && Number(i.priceCurrent));
  const belowN = group.median ? activeForNarrative.filter((i) => ((Number(i.priceCurrent) - group.median) / group.median) * 100 <= -8).length : 0;
  const aboveN = group.median ? activeForNarrative.filter((i) => ((Number(i.priceCurrent) - group.median) / group.median) * 100 >= 8).length : 0;
  const narrativeHtml = group.count >= 2 && group.median ? `
<div class="plain-summary">
  <div class="plain-summary__title">📖 Em linguagem simples</div>
  <p>Foram comparados <strong>${group.count} imóve${group.count === 1 ? 'l' : 'is'} semelhante${group.count === 1 ? '' : 's'}</strong>. O preço mais típico (a mediana) é <strong>${formatCurrency(group.median)}</strong> — metade dos imóveis custa mais que isso e metade custa menos. A faixa considerada "dentro do mercado" vai de <strong>${formatCurrency(group.p25)}</strong> a <strong>${formatCurrency(group.p75)}</strong>.</p>
  <p>${belowN > 0 ? `<strong class="ps-good">${belowN} imóve${belowN === 1 ? 'l está' : 'is estão'} abaixo dessa faixa</strong> (possíveis oportunidades de negociação)` : 'Nenhum imóvel está claramente abaixo do mercado'}${aboveN > 0 ? ` e <strong class="ps-bad">${aboveN} ${aboveN === 1 ? 'está' : 'estão'} acima</strong> (preço elevado para o padrão do conjunto)` : ''}.</p>
</div>` : '';

  const rows = displayRows.map((item) => _tableRow(item, group, deprRate)).join('');

  const gateHtml = limited ? `
<div class="table-gate">
  <div class="table-gate__box">
    <h4>🔒 ${sorted.length - visibleCount} imóve${sorted.length - visibleCount === 1 ? 'l' : 'is'} oculto${sorted.length - visibleCount === 1 ? '' : 's'}</h4>
    <p>Assine o Premium para ver a análise completa e imprimir laudos.</p>
    <a class="btn-upgrade" href="https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab" target="_blank">Assinar Premium →</a>
  </div>
</div>` : '';

  return `
<div class="doc-section doc-group">
  ${_secHead(config, branding, true)}
  <div class="group-band">
    <div class="group-band__name">${esc(group.title)}</div>
    <div class="group-band__sub">${group.count} ativo${group.count === 1 ? '' : 's'} · ${group.total} imóve${group.total === 1 ? 'l' : 'is'} no conjunto</div>
    ${note}
  </div>
  <div class="stats-strip">
    <div class="stat-pill stat-pill--hi"><span class="stat-pill__value">${group.median ? formatCurrency(group.median) : '—'}</span><span class="stat-pill__label">Mediana</span></div>
    <div class="stat-pill"><span class="stat-pill__value">${group.p25 ? formatCurrency(group.p25) : '—'}</span><span class="stat-pill__label">P25 — Piso</span></div>
    <div class="stat-pill"><span class="stat-pill__value">${group.p75 ? formatCurrency(group.p75) : '—'}</span><span class="stat-pill__label">P75 — Teto</span></div>
    <div class="stat-pill"><span class="stat-pill__value">${group.min ? formatCurrency(group.min) : '—'}</span><span class="stat-pill__label">Menor preço</span></div>
    <div class="stat-pill"><span class="stat-pill__value">${group.max ? formatCurrency(group.max) : '—'}</span><span class="stat-pill__label">Maior preço</span></div>
    <div class="stat-pill"><span class="stat-pill__value">${(group.min && group.max) ? formatCurrency(group.max - group.min) : '—'}</span><span class="stat-pill__label">Amplitude</span></div>
  </div>
  ${narrativeHtml}
  ${_marketCompareBlock(groupItems)}
  ${sqmHtml}
  ${sinapiHtml}
  ${chartHtml}
  <div class="legend-strip">
    <span class="leg leg--below">Abaixo da faixa</span>
    <span class="leg leg--range">Dentro da faixa</span>
    <span class="leg leg--above">Acima da faixa</span>
    <span class="leg leg--weak">Base insuficiente</span>
    <span class="leg leg--inactive">Inativo</span>
  </div>
  ${oppHtml}${alertHtml}
  <div class="table-wrap${limited ? ' table-wrap--gated' : ''}">
    <table class="prop-table${hasDepr ? ' prop-table--depr' : ''}">
      <thead><tr>
        <th class="col-status">Status</th>
        <th class="col-imovel">Imóvel</th>
        <th class="col-preco">Preço</th>
        <th class="col-mediana">vs Mediana</th>
        <th class="col-class">Classificação</th>
        <th class="col-radar">No Radar</th>
        ${hasDepr ? `<th class="col-depreciation">Sugerido (−${deprRate}%)</th>` : ''}
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${gateHtml}
  </div>
</div>`;
}

function _lockedPage(group) {
  return `
<div class="doc-section doc-locked">
  <div class="doc-locked__blur">
    <div class="group-band">
      <div class="group-band__name">${esc(group.title)}</div>
      <div class="group-band__sub">${group.count} ativo${group.count === 1 ? '' : 's'}</div>
    </div>
  </div>
  <div class="doc-locked__overlay">
    <div class="doc-locked__box">
      <div class="doc-locked__icon">🔒</div>
      <h3>Conjunto bloqueado — Plano Premium</h3>
      <p>Assine o Premium para visualizar todos os conjuntos comparáveis.</p>
      <a class="btn-upgrade" href="https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab" target="_blank">Assinar Premium</a>
    </div>
  </div>
</div>`;
}

function _ungroupedPage(ungrouped, config, branding, deprRate) {
  const hasDepr = deprRate > 0;
  const sorted  = [...ungrouped].sort((a, b) => Number(b.priceCurrent) - Number(a.priceCurrent));
  const rows    = sorted.map((item) => _tableRow(item, null, deprRate)).join('');

  return `
<div class="doc-section doc-group">
  ${_secHead(config, branding, true)}
  <div class="group-band">
    <div class="group-band__name">Imóveis sem conjunto comparável</div>
    <div class="group-band__sub">${ungrouped.length} imóve${ungrouped.length === 1 ? 'l' : 'is'} — sem referência de mercado para classificação</div>
  </div>
  <div class="table-wrap">
    <table class="prop-table${hasDepr ? ' prop-table--depr' : ''}">
      <thead><tr>
        <th class="col-status">Status</th>
        <th class="col-imovel">Imóvel</th>
        <th class="col-preco">Preço</th>
        <th class="col-mediana">vs Mediana</th>
        <th class="col-class">Classificação</th>
        <th class="col-radar">No Radar</th>
        ${hasDepr ? `<th class="col-depreciation">Sugerido (−${deprRate}%)</th>` : ''}
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</div>`;
}


// ══════════════════════════════════════════════════════════════
//  FINAL PAGE
// ══════════════════════════════════════════════════════════════
function _finalPage(items, config, branding, groups, active, sold, prices, medianAll) {
  const analyst  = config.analystName || '';
  const client   = config.clientName  || '';
  const deprRate = Number(config.depreciationRate || 0);
  const date     = config.generatedAt ? new Date(config.generatedAt) : new Date();
  const longDate = date.toLocaleDateString('pt-BR', { year: 'numeric', month: 'long', day: 'numeric' });

  const below = active.filter((i) => {
    const grp = groups.find((g) => g.key === normalizeGroupKey(i.groupKey));
    if (!grp || grp.count < 2) return false;
    return grp.median ? ((Number(i.priceCurrent) - grp.median) / grp.median) * 100 <= -8 : false;
  }).length;

  const above = active.filter((i) => {
    const grp = groups.find((g) => g.key === normalizeGroupKey(i.groupKey));
    if (!grp || grp.count < 2) return false;
    return grp.median ? ((Number(i.priceCurrent) - grp.median) / grp.median) * 100 >= 8 : false;
  }).length;

  const sigBlock = analyst || client ? `
<div class="closing-sig">
  ${analyst ? `<div class="closing-sig__area"><div class="closing-sig__line"></div><div class="closing-sig__name">${esc(analyst)}</div><div class="closing-sig__role">Responsável pela pesquisa</div></div>` : ''}
  ${client  ? `<div class="closing-sig__area"><div class="closing-sig__line"></div><div class="closing-sig__name">${esc(client)}</div><div class="closing-sig__role">Cliente / Solicitante</div></div>` : ''}
  <div class="closing-sig__area"><div class="closing-sig__line"></div><div class="closing-sig__name">${longDate}</div><div class="closing-sig__role">Data de emissão</div></div>
</div>` : '';

  return `
<div class="doc-section doc-closing">
  ${_secHead(config, branding, true)}
  <div class="sec-body">
    <div class="closing-title">Encerramento do Laudo</div>
    <div class="closing-kpi-grid">
      <div class="closing-kpi"><span class="closing-kpi__value">${items.length}</span><span class="closing-kpi__label">Imóveis analisados</span></div>
      <div class="closing-kpi"><span class="closing-kpi__value">${groups.length}</span><span class="closing-kpi__label">Conjuntos comparáveis</span></div>
      ${deprRate > 0 && prices.length
        ? `<div class="closing-kpi closing-kpi--hi"><span class="closing-kpi__value">${formatCurrency(medianAll * (1 - deprRate / 100))}</span><span class="closing-kpi__label">Mediana c/ depreciação ${deprRate}%</span><span class="closing-kpi__depr">Mediana geral da amostra: <strong>${formatCurrency(medianAll)}</strong></span></div>`
        : `<div class="closing-kpi closing-kpi--hi"><span class="closing-kpi__value">${prices.length ? formatCurrency(medianAll) : '—'}</span><span class="closing-kpi__label">Mediana geral da amostra</span></div>`}
      <div class="closing-kpi"><span class="closing-kpi__value">${active.length}</span><span class="closing-kpi__label">Ativos monitorados</span></div>
      <div class="closing-kpi"><span class="closing-kpi__value">${sold.length}</span><span class="closing-kpi__label">Vendidos / encerrados</span></div>
      <div class="closing-kpi closing-kpi--below"><span class="closing-kpi__value">${below}</span><span class="closing-kpi__label">Abaixo da faixa</span></div>
      <div class="closing-kpi closing-kpi--above"><span class="closing-kpi__value">${above}</span><span class="closing-kpi__label">Acima da faixa</span></div>
    </div>
    <div class="closing-disclaimer">
      <div class="closing-disclaimer__title">Declaração de Metodologia e Limitações</div>
      <p>Este documento é um <strong>relatório de pesquisa de mercado</strong> produzido com base em dados coletados nos portais de anúncios imobiliários públicos, com finalidade de apoio à tomada de decisão. <strong>Não constitui e não substitui avaliação técnica formal</strong> nos termos da ABNT NBR 14653 — Avaliação de Bens.</p>
      <p>Os preços refletem os <strong>valores anunciados</strong>, que podem diferir dos valores efetivamente praticados nas transações. A mediana e a faixa P25–P75 são calculadas com base na amostra disponível no momento da geração deste relatório.</p>
      <p>A classificação de cada imóvel é de natureza <strong>estatística</strong> — não representa opinião de valor, garantia de liquidez, recomendação de compra ou venda, nem consultoria imobiliária formal.</p>
      <p>Imóveis classificados como "Base insuficiente" pertencem a conjuntos com menos de 2 ativos. Recomenda-se ampliar a amostra antes de tomar decisões baseadas nesses dados.</p>
    </div>
    ${sigBlock}
  </div>
</div>`;
}

// ══════════════════════════════════════════════════════════════
//  SVG CHART HELPERS (module-scope, available to both generators)
// ══════════════════════════════════════════════════════════════

function _svgBoxPlot(s, W) {
  W = W || 520;
  if (!s || !s.prices || s.prices.length < 2 || s.min >= s.max) return '';
  var H = 110, padL = 14, padR = 14, padT = 26, padB = 28;
  var aw = W - padL - padR;
  var cy = padT + (H - padT - padB) / 2;
  var bh = 28;
  var range = s.max - s.min;
  var sx = function(v) { return padL + ((v - s.min) / range) * aw; };
  var xMin = sx(s.min), xP25 = sx(s.p25), xMed = sx(s.median), xP75 = sx(s.p75), xMax = sx(s.max);
  var dots = s.prices.map(function(p) {
    var x = sx(p);
    return '<circle cx="' + x.toFixed(1) + '" cy="' + cy + '" r="3.5" fill="#C8872B" opacity="0.5" stroke="white" stroke-width="1.2"/>';
  }).join('');
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;display:block;overflow:visible">'
    + '<line x1="' + xMin.toFixed(1) + '" y1="' + cy + '" x2="' + xP25.toFixed(1) + '" y2="' + cy + '" stroke="#CBD5E1" stroke-width="2.5"/>'
    + '<line x1="' + xP75.toFixed(1) + '" y1="' + cy + '" x2="' + xMax.toFixed(1) + '" y2="' + cy + '" stroke="#CBD5E1" stroke-width="2.5"/>'
    + '<line x1="' + xMin.toFixed(1) + '" y1="' + (cy - 9) + '" x2="' + xMin.toFixed(1) + '" y2="' + (cy + 9) + '" stroke="#94A3B8" stroke-width="2" stroke-linecap="round"/>'
    + '<line x1="' + xMax.toFixed(1) + '" y1="' + (cy - 9) + '" x2="' + xMax.toFixed(1) + '" y2="' + (cy + 9) + '" stroke="#94A3B8" stroke-width="2" stroke-linecap="round"/>'
    + '<rect x="' + xP25.toFixed(1) + '" y="' + (cy - bh / 2).toFixed(1) + '" width="' + (xP75 - xP25).toFixed(1) + '" height="' + bh + '" fill="#DBEAFE" stroke="#3B82F6" stroke-width="1.5" rx="4"/>'
    + '<line x1="' + xMed.toFixed(1) + '" y1="' + (cy - bh / 2 - 5).toFixed(1) + '" x2="' + xMed.toFixed(1) + '" y2="' + (cy + bh / 2 + 5).toFixed(1) + '" stroke="#0B1F3A" stroke-width="3.5" stroke-linecap="round"/>'
    + dots
    + '<text x="' + xMin.toFixed(1) + '" y="' + (padT - 8) + '" text-anchor="middle" font-size="9" fill="#94A3B8" font-family="Inter,sans-serif">' + formatCurrency(s.min) + '</text>'
    + '<text x="' + xMed.toFixed(1) + '" y="' + (padT - 8) + '" text-anchor="middle" font-size="9" fill="#0B1F3A" font-weight="700" font-family="Inter,sans-serif">' + formatCurrency(s.median) + '</text>'
    + '<text x="' + xMax.toFixed(1) + '" y="' + (padT - 8) + '" text-anchor="middle" font-size="9" fill="#94A3B8" font-family="Inter,sans-serif">' + formatCurrency(s.max) + '</text>'
    + '<text x="' + xMin.toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle" font-size="8.5" fill="#94A3B8" font-family="Inter,sans-serif">Mínimo</text>'
    + '<text x="' + xP25.toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle" font-size="8.5" fill="#3B82F6" font-family="Inter,sans-serif">P25</text>'
    + '<text x="' + xMed.toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle" font-size="9" fill="#0B1F3A" font-weight="700" font-family="Inter,sans-serif">Mediana</text>'
    + '<text x="' + xP75.toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle" font-size="8.5" fill="#3B82F6" font-family="Inter,sans-serif">P75</text>'
    + '<text x="' + xMax.toFixed(1) + '" y="' + (H - 5) + '" text-anchor="middle" font-size="8.5" fill="#94A3B8" font-family="Inter,sans-serif">Máximo</text>'
    + '</svg>';
}

function _svgDevBar(groupItems, grp, W, maxShow) {
  W = W || 520; maxShow = maxShow || 15;
  if (!grp || grp.count < 2) return '';
  var data = groupItems
    .filter(function(i) { return ACTIVE_FOR_ANALYSIS.has(i.status) && Number(i.priceCurrent) > 0; })
    .map(function(i) {
      var price = Number(i.priceCurrent);
      var dev = grp.median ? ((price - grp.median) / grp.median) * 100 : 0;
      var tone = dev <= -8 ? 'below' : dev >= 8 ? 'above' : 'inrange';
      return { title: i.title || '—', price: price, dev: dev, tone: tone };
    })
    .sort(function(a, b) { return a.dev - b.dev; })
    .slice(0, maxShow);
  if (!data.length) return '';

  var barH = 21, gap = 4, lw = 165, rw = 68;
  var barAreaW = W - lw - rw - 10;
  var H = data.length * (barH + gap) + 36;
  var maxAbs = Math.max(Math.abs(data[0] ? data[0].dev : 0), Math.abs(data[data.length - 1] ? data[data.length - 1].dev : 0), 15);
  var xCenter = lw + barAreaW / 2;
  var COLOR = { below: '#15803D', inrange: '#C8872B', above: '#991B1B' };

  var bars = data.map(function(d, i) {
    var y = 28 + i * (barH + gap);
    var barW = Math.min((Math.abs(d.dev) / maxAbs) * (barAreaW / 2), barAreaW / 2);
    var color = COLOR[d.tone] || '#94A3B8';
    var barX = d.dev < 0 ? xCenter - barW : xCenter;
    var name = d.title.length > 27 ? d.title.substring(0, 26) + '…' : d.title;
    var pctStr = (d.dev >= 0 ? '+' : '') + d.dev.toFixed(1) + '%';
    var lblX = d.dev <= 0 ? xCenter - barW - 4 : xCenter + barW + 4;
    var anchor = d.dev <= 0 ? 'end' : 'start';
    return '<text x="' + (lw - 6) + '" y="' + (y + barH / 2 + 4) + '" text-anchor="end" font-size="9.5" fill="#374151" font-family="Inter,sans-serif">' + esc(name) + '</text>'
      + '<rect x="' + barX.toFixed(1) + '" y="' + (y + 2) + '" width="' + Math.max(barW, 2).toFixed(1) + '" height="' + (barH - 4) + '" fill="' + color + '" opacity="0.82" rx="2"/>'
      + '<text x="' + lblX.toFixed(1) + '" y="' + (y + barH / 2 + 4) + '" text-anchor="' + anchor + '" font-size="9.5" fill="' + color + '" font-weight="700" font-family="Inter,sans-serif">' + pctStr + '</text>';
  }).join('');

  return '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;display:block;overflow:visible">'
    + '<line x1="' + xCenter.toFixed(1) + '" y1="16" x2="' + xCenter.toFixed(1) + '" y2="' + H + '" stroke="#E2E8F0" stroke-width="1.5"/>'
    + '<text x="' + xCenter.toFixed(1) + '" y="12" text-anchor="middle" font-size="8.5" fill="#94A3B8" font-family="Inter,sans-serif">0% — Mediana</text>'
    + bars
    + '</svg>';
}

function _svgTimeline(items, W) {
  W = W || 520;
  var dated = items.filter(function(i) { return !!i.recordDate; }).sort(function(a, b) { return a.recordDate.localeCompare(b.recordDate); });
  if (dated.length < 2) return null;
  var dates = dated.map(function(i) { return new Date(i.recordDate + 'T12:00:00'); });
  var t0 = dates[0].getTime(), t1 = dates[dates.length - 1].getTime();
  if (t1 - t0 < 86400000) return null;
  var H = 80, pad = 38, lineY = 44;
  var aw = W - 2 * pad;
  var SC = { active: '#15803D', price_changed: '#D97706', sold: '#1D4ED8', removed: '#991B1B', excluded: '#991B1B', paused: '#94A3B8' };
  var dots = dated.map(function(item, i) {
    var x = pad + ((dates[i].getTime() - t0) / (t1 - t0)) * aw;
    var c = SC[item.status] || '#94A3B8';
    return '<circle cx="' + x.toFixed(1) + '" cy="' + lineY + '" r="4.5" fill="' + c + '" stroke="white" stroke-width="1.5" opacity="0.9"/>';
  }).join('');
  var s0 = dates[0].toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
  var s1 = dates[dates.length - 1].toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
  var days = Math.round((t1 - t0) / 86400000);
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:auto;display:block">'
    + '<line x1="' + pad + '" y1="' + lineY + '" x2="' + (W - pad) + '" y2="' + lineY + '" stroke="#E2E8F0" stroke-width="3" stroke-linecap="round"/>'
    + '<line x1="' + pad + '" y1="' + (lineY - 8) + '" x2="' + pad + '" y2="' + (lineY + 8) + '" stroke="#CBD5E1" stroke-width="2"/>'
    + '<line x1="' + (W - pad) + '" y1="' + (lineY - 8) + '" x2="' + (W - pad) + '" y2="' + (lineY + 8) + '" stroke="#CBD5E1" stroke-width="2"/>'
    + dots
    + '<text x="' + pad + '" y="' + (lineY - 16) + '" text-anchor="start" font-size="10" fill="#475569" font-family="Inter,sans-serif">' + s0 + '</text>'
    + '<text x="' + (W - pad) + '" y="' + (lineY - 16) + '" text-anchor="end" font-size="10" fill="#475569" font-family="Inter,sans-serif">' + s1 + '</text>'
    + '<text x="' + (W / 2) + '" y="' + (lineY + 24) + '" text-anchor="middle" font-size="9.5" fill="#94A3B8" font-family="Inter,sans-serif">' + dated.length + ' registros · janela de ' + days + ' dias</text>'
    + '</svg>';
}

function _calcDocStats(items) {
  var active = items.filter(function(i) { return i.status === 'active' || i.status === 'price_changed'; });
  var prices = active.map(function(i) { return Number(i.priceCurrent); }).filter(Boolean);
  var sqmArr = active.filter(function(i) { return Number(i.area) > 0; }).map(function(i) { return Number(i.priceCurrent) / Number(i.area); }).filter(function(v) { return v > 0; });
  return {
    active: active,
    sold: items.filter(function(i) { return i.status === 'sold'; }),
    removed: items.filter(function(i) { return i.status === 'removed' || i.status === 'excluded'; }),
    prices: prices,
    median: prices.length ? percentile(prices, 0.5) : 0,
    p25: prices.length ? percentile(prices, 0.25) : 0,
    p75: prices.length ? percentile(prices, 0.75) : 0,
    min: prices.length ? Math.min.apply(null, prices) : 0,
    max: prices.length ? Math.max.apply(null, prices) : 0,
    amplitude: prices.length ? Math.max.apply(null, prices) - Math.min.apply(null, prices) : 0,
    sqmArr: sqmArr,
    sqmMedian: sqmArr.length ? percentile(sqmArr, 0.5) : 0,
    sqmP25: sqmArr.length ? percentile(sqmArr, 0.25) : 0,
    sqmP75: sqmArr.length ? percentile(sqmArr, 0.75) : 0,
    sqmMin: sqmArr.length ? Math.min.apply(null, sqmArr) : 0,
    sqmMax: sqmArr.length ? Math.max.apply(null, sqmArr) : 0,
    withArea: items.filter(function(i) { return Number(i.area) > 0 && Number(i.priceCurrent) > 0; }).length,
    staleCount: active.filter(function(i) { var d = daysSince(i.recordDate); return d !== null && d >= 90; }).length,
    avgDays: (function() {
      var d = items.filter(function(i) { return i.recordDate; }).map(function(i) { return daysSince(i.recordDate); }).filter(function(d) { return d !== null && d >= 0; });
      return d.length ? Math.round(d.reduce(function(a, b) { return a + b; }, 0) / d.length) : 0;
    })()
  };
}

function _classifyDev(price, grp) {
  if (!grp || grp.count < 2) return { tone: 'insufficient', icon: 'ℹ️', main: 'BASE INSUFICIENTE', sub: 'Amostra insuficiente para classificação.', dev: null };
  var dev = grp.median ? ((price - grp.median) / grp.median) * 100 : 0;
  var absStr = Math.abs(dev).toFixed(1).replace('.', ',') + '%';
  if (dev <= -15) return { tone: 'below', icon: '✅', main: 'MUITO ABAIXO DA FAIXA', sub: absStr + ' abaixo da mediana — grande oportunidade de negociação', dev: dev };
  if (dev <= -8)  return { tone: 'below', icon: '✅', main: 'ABAIXO DA FAIXA',       sub: absStr + ' abaixo da mediana — preço competitivo para o conjunto', dev: dev };
  if (dev >= 15)  return { tone: 'above', icon: '⚠️', main: 'MUITO ACIMA DA FAIXA', sub: absStr + ' acima da mediana — preço significativamente elevado', dev: dev };
  if (dev >= 8)   return { tone: 'above', icon: '⚠️', main: 'ACIMA DA FAIXA',       sub: absStr + ' acima da mediana — preço elevado para o conjunto', dev: dev };
  var sign = dev >= 0 ? '+' : '';
  return { tone: 'inrange', icon: '🎯', main: 'DENTRO DA FAIXA', sub: sign + dev.toFixed(1).replace('.', ',') + '% em relação à mediana — preço compatível com o mercado', dev: dev };
}


// ══════════════════════════════════════════════════════════════
//  generateClientPdfMobile — PDF Cliente versão mobile
//  Cards empilhados, fontes confortáveis, leitura em celular.
// ══════════════════════════════════════════════════════════════
function generateClientPdfMobile(items, config, branding, groups) {
  return buildClientPdfDocument({ items, config, branding, groups, variant: 'mobile' });
}

function generateClientPdfA4(items, config, branding, groups) {
  return buildClientPdfDocument({ items, config, branding, groups, variant: 'a4' });
}

function _legacyGenerateClientPdfMobile(items, config, branding, groups) {
  var date     = config.generatedAt ? new Date(config.generatedAt) : new Date();
  var dateStr  = date.toLocaleDateString('pt-BR', { year: 'numeric', month: 'long', day: 'numeric' });
  var title    = config.reportTitle  || 'Laudo de Amostragem de Mercado';
  var company  = (branding && branding.companyName) || 'Radar de Imóveis';
  var logo     = (branding && branding.logoBase64)  || null;
  var userPlan = config.userPlan || 'free';
  var deprRate = Number(config.depreciationRate || 0);
  var clientName  = config.clientName  || '';
  var analystName = config.analystName || '';

  var ds = _calcDocStats(items);
  var dates     = items.filter(function(i) { return i.recordDate; }).map(function(i) { return i.recordDate; }).sort();
  var firstDate = dates[0] || null;
  var lastDate  = dates[dates.length - 1] || null;

  var visibleGroups = userPlan === 'premium' ? groups : groups.slice(0, 1);
  var lockedCount   = groups.length - visibleGroups.length;
  var ungrouped     = config.includeUngrouped !== false ? items.filter(function(i) { return !normalizeGroupKey(i.groupKey); }) : [];

  var BADGE_CLS = { active: 'badge--active', price_changed: 'badge--price', removed: 'badge--removed', sold: 'badge--sold', excluded: 'badge--removed', paused: 'badge--paused' };

  // ── IR row helper ─────────────────────────────────────────
  function ir(label, value, mod) {
    return '<div class="ir' + (mod ? ' ir--' + mod : '') + '"><span class="ir__k">' + label + '</span><span class="ir__v">' + value + '</span></div>';
  }

  // ── KPI cell helper ───────────────────────────────────────
  function kpi(value, label, mod) {
    return '<div class="kpi' + (mod ? ' kpi--' + mod : '') + '"><span class="kpi__v">' + value + '</span><span class="kpi__k">' + label + '</span></div>';
  }

  // ── Property card ─────────────────────────────────────────
  function propCard(item, grp) {
    var isActive = item.status === 'active' || item.status === 'price_changed';
    var price    = Number(item.priceCurrent);
    var initial  = Number(item.priceInitial || price);
    var days     = daysSince(item.recordDate);
    var area     = Number(item.area);
    var sqm      = area > 0 && price ? formatCurrency(price / area) + '/m²' : null;

    var cls, vIcon, vMain, vSub, vTone;
    if (!isActive) {
      vTone = 'inactive'; vIcon = '⏸'; vMain = 'IMÓVEL INATIVO';
      vSub  = STATUS_LABELS[item.status] + ' — não incluído na análise estatística do conjunto';
    } else {
      var cv = _classifyDev(price, grp);
      vTone = cv.tone; vIcon = cv.icon; vMain = cv.main; vSub = cv.sub;
    }

    var metaParts = [item.typology, item.location, PORTAL_LABELS[item.portal]].filter(Boolean);
    var deltaHtml = '';
    if (isActive && initial && initial !== price) {
      var d = ((price - initial) / initial) * 100;
      deltaHtml = '<div class="card__delta" style="color:' + (price < initial ? '#15803D' : '#991B1B') + '">'
        + (price < initial ? '▼' : '▲') + ' '
        + Math.abs(d).toFixed(1).replace('.', ',') + '% em relação ao preço inicial (era ' + formatCurrency(initial) + ')</div>';
    }
    var deprHtml = '';
    if (deprRate > 0 && isActive && price) {
      deprHtml = '<div class="card__depr">💡 Valor sugerido após ' + deprRate + '% de depreciação: <strong>' + formatCurrency(price * (1 - deprRate / 100)) + '</strong></div>';
    }

    var mktHtml = '';
    if (grp && isActive && grp.count >= 2) {
      var sqmRowItem = area > 0 && price ? ir('Preço/m² — este imóvel', formatCurrency(price / area) + '/m²') : '';
      mktHtml = '<div class="card__mkt">'
        + '<div class="card__mkt-ttl">📊 Referência de mercado — ' + esc(grp.title) + '</div>'
        + '<div class="ind-rows">'
        + ir('Mediana do conjunto', formatCurrency(grp.median), 'hl')
        + ir('P25 — piso da faixa justa', formatCurrency(grp.p25), 'blue')
        + ir('P75 — teto da faixa justa', formatCurrency(grp.p75), 'blue')
        + ir('Menor preço captado', formatCurrency(grp.min))
        + ir('Maior preço captado', formatCurrency(grp.max))
        + sqmRowItem
        + '</div></div>';
    }

    var daysTone = days === null ? 'ok' : days >= 180 ? 'danger' : days >= 90 ? 'warn' : 'ok';
    var dayAlertHtml = days !== null && days >= 90
      ? '<div class="day-alert day-alert--' + daysTone + '">' + (days >= 180 ? '🚨 Mais de 6 meses no radar — revisar precificação' : '⚠️ Mais de 90 dias sem alteração de preço') + '</div>'
      : '';

    return '<div class="card card--' + vTone + '">'
      + '<div class="card__hd">'
      + '<div class="card__title-row">'
      + '<div class="card__title">' + (item.url ? '<a href="' + esc(item.url) + '" target="_blank">' + esc(item.title) + '</a>' : esc(item.title)) + '</div>'
      + '<span class="badge ' + (BADGE_CLS[item.status] || 'badge--paused') + '">' + (STATUS_LABELS[item.status] || item.status) + '</span>'
      + '</div>'
      + (metaParts.length ? '<div class="card__meta">' + metaParts.map(esc).join(' · ') + '</div>' : '')
      + '</div>'
      + '<div class="card__price-sec">'
      + '<div class="card__price-row"><span class="card__price">' + formatCurrency(price) + '</span>' + (sqm ? '<span class="card__sqm">' + sqm + '</span>' : '') + '</div>'
      + deltaHtml + deprHtml
      + '</div>'
      + mktHtml
      + '<div class="card__verdict"><div class="vbox vbox--' + vTone + '"><div class="vbox__lbl">' + vIcon + ' ' + vMain + '</div><div class="vbox__sub">' + vSub + '</div></div></div>'
      + '<div class="card__ft">'
      + (days !== null ? '<span class="days-pill days-pill--' + daysTone + '">' + days + ' dias no radar</span>' : '')
      + dayAlertHtml
      + (item.recordDate ? '<span class="card__date">Captado em ' + formatDate(item.recordDate) + '</span>' : '')
      + '</div>'
      + '</div>';
  }

  // ── Group section ─────────────────────────────────────────
  function groupSection(grp) {
    var gi = items.filter(function(i) { return normalizeGroupKey(i.groupKey) === grp.key; });
    var sorted = gi.slice().sort(function(a, b) {
      var aA = (a.status === 'active' || a.status === 'price_changed') ? 0 : 1;
      var bA = (b.status === 'active' || b.status === 'price_changed') ? 0 : 1;
      return aA !== bA ? aA - bA : Number(b.priceCurrent) - Number(a.priceCurrent);
    });

    var grpSqm = gi.filter(function(i) { return (i.status === 'active' || i.status === 'price_changed') && Number(i.area) > 0 && Number(i.priceCurrent) > 0; })
      .map(function(i) { return Number(i.priceCurrent) / Number(i.area); });
    var grpStats = {
      prices: gi.filter(function(i) { return i.status === 'active' || i.status === 'price_changed'; }).map(function(i) { return Number(i.priceCurrent); }).filter(Boolean),
      median: grp.median, p25: grp.p25, p75: grp.p75, min: grp.min, max: grp.max,
      sqmArr: grpSqm,
      sqmMedian: grpSqm.length ? percentile(grpSqm, 0.5) : 0,
      sqmP25: grpSqm.length ? percentile(grpSqm, 0.25) : 0,
      sqmP75: grpSqm.length ? percentile(grpSqm, 0.75) : 0,
      sqmMin: grpSqm.length ? Math.min.apply(null, grpSqm) : 0,
      sqmMax: grpSqm.length ? Math.max.apply(null, grpSqm) : 0
    };

    var smallNote = grp.count < 3
      ? '<p class="grp-small-note">⚠️ Conjunto pequeno (' + grp.count + ' imóve' + (grp.count === 1 ? 'l' : 'is') + ' ativo' + (grp.count === 1 ? '' : 's') + ') — interprete as estatísticas com cautela.</p>' : '';

    var sqmBlk = grpSqm.length >= 2 ? '<div class="sqm-blk"><div class="sqm-blk__ttl">Preço por m² — ' + grpSqm.length + ' imóve' + (grpSqm.length === 1 ? 'l' : 'is') + ' com área informada</div><div class="ind-rows">'
      + ir('Mediana R$/m²', formatCurrency(grpStats.sqmMedian) + '/m²', 'blue')
      + ir('P25 — piso /m²', formatCurrency(grpStats.sqmP25) + '/m²')
      + ir('P75 — teto /m²', formatCurrency(grpStats.sqmP75) + '/m²')
      + ir('Mínimo /m²', formatCurrency(grpStats.sqmMin) + '/m²')
      + ir('Máximo /m²', formatCurrency(grpStats.sqmMax) + '/m²')
      + '</div></div>' : '';

    var opps = sorted.filter(function(i) {
      return (i.status === 'active' || i.status === 'price_changed') && Number(i.priceCurrent) && grp.median && ((Number(i.priceCurrent) - grp.median) / grp.median) * 100 <= -8;
    }).slice(0, 4);
    var oppHtml = grp.count >= 2 && opps.length ? '<div class="opp-sec"><div class="opp-sec__ttl">✅ Oportunidades — preços abaixo da faixa de mercado</div>'
      + opps.map(function(i) {
        var d = ((Number(i.priceCurrent) - grp.median) / grp.median) * 100;
        return '<div class="opp-item"><span class="opp-item__n">' + esc(i.title) + '</span><div class="opp-item__right"><span class="opp-item__p">' + formatCurrency(i.priceCurrent) + '</span><span class="opp-item__d">' + formatPercent(d) + ' vs mediana</span></div></div>';
      }).join('') + '</div>' : '';

    var stale = sorted.filter(function(i) {
      var d = daysSince(i.recordDate);
      return (i.status === 'active' || i.status === 'price_changed') && d !== null && d >= 90;
    }).sort(function(a, b) { return (daysSince(b.recordDate) || 0) - (daysSince(a.recordDate) || 0); }).slice(0, 4);
    var alertHtml = stale.length ? '<div class="alt-sec"><div class="alt-sec__ttl">⚠️ Atenção — mais de 90 dias sem alteração de preço</div>'
      + stale.map(function(i) { return '<div class="alt-item"><span class="alt-item__n">' + esc(i.title) + '</span><span class="alt-item__d">' + daysSince(i.recordDate) + 'd</span></div>'; }).join('')
      + '</div>' : '';

    var devBarSvg = _svgDevBar(gi, grp);
    var boxPlotSvg = grpStats.prices.length >= 3 ? _svgBoxPlot(grpStats) : '';

    var chartsHtml = (boxPlotSvg || devBarSvg) ? '<div class="grp-charts">'
      + (boxPlotSvg ? '<div class="chart-block"><div class="chart-lbl">Distribuição de preços do conjunto</div>' + boxPlotSvg + '</div>' : '')
      + (devBarSvg  ? '<div class="chart-block" style="margin-top:8px"><div class="chart-lbl">Cada imóvel vs mediana do conjunto</div>' + devBarSvg + '</div>' : '')
      + '</div>' : '';

    return '<div class="grp">'
      + '<div class="grp__hdr">'
      + '<div class="grp__hdr-top"><div class="grp__stripe"></div><div class="grp__name">' + esc(grp.title) + '</div>'
      + '<span class="grp__count">' + grp.count + ' ativo' + (grp.count === 1 ? '' : 's') + ' / ' + grp.total + ' total</span></div>'
      + '<div class="grp__sub">Conjunto comparável — referência estatística para análise de precificação</div>'
      + '</div>'
      + '<div class="grp__body">'
      + smallNote
      + '<div class="stat-box"><div class="stat-box__ttl">Estatísticas do conjunto</div><div class="ind-rows">'
      + ir('Mediana — valor central do mercado', formatCurrency(grp.median), 'hl')
      + ir('P25 — piso da faixa justa', formatCurrency(grp.p25), 'gold')
      + ir('P75 — teto da faixa justa', formatCurrency(grp.p75), 'gold')
      + ir('Menor preço captado', formatCurrency(grp.min))
      + ir('Maior preço captado', formatCurrency(grp.max))
      + ir('Amplitude (máx − mín)', formatCurrency(grp.max - grp.min))
      + '</div>'
      + '<p class="stat-box__tip">💡 Imóveis entre <strong>' + formatCurrency(grp.p25) + '</strong> e <strong>' + formatCurrency(grp.p75) + '</strong> estão na faixa justa. Abaixo = oportunidade. Acima = preço elevado.</p>'
      + '</div>'
      + sqmBlk
      + chartsHtml
      + oppHtml
      + alertHtml
      + '<div class="cards">' + sorted.map(function(item) { return propCard(item, grp); }).join('') + '</div>'
      + '</div>'
      + '</div>';
  }

  // ── Summary executive text ────────────────────────────────
  var summaryText = 'Esta pesquisa de mercado abrange ' + items.length + ' imóve' + (items.length === 1 ? 'l' : 'is')
    + ', sendo ' + ds.active.length + ' ativo' + (ds.active.length === 1 ? '' : 's')
    + (ds.sold.length ? ', ' + ds.sold.length + ' vendido' + (ds.sold.length === 1 ? '' : 's') : '')
    + (ds.removed.length ? ' e ' + ds.removed.length + ' removido' + (ds.removed.length === 1 ? '' : 's') : '')
    + ', agrupados em ' + groups.length + ' conjunto' + (groups.length === 1 ? '' : 's') + ' comparáve' + (groups.length === 1 ? 'l' : 'is') + '.'
    + (ds.median ? ' A mediana geral de preços é ' + formatCurrency(ds.median) + ', com faixa justa entre ' + formatCurrency(ds.p25) + ' (P25) e ' + formatCurrency(ds.p75) + ' (P75).' : '')
    + (ds.staleCount ? ' ' + ds.staleCount + ' imóve' + (ds.staleCount === 1 ? 'l' : 'is') + ' sem atualização há mais de 90 dias — atenção recomendada.' : '');

  // ── Timeline ──────────────────────────────────────────────
  var timelineSvg = _svgTimeline(items);

  // ── Overall box plots ─────────────────────────────────────
  var overallBoxPlot = ds.prices.length >= 3 ? _svgBoxPlot(ds) : '';
  var sqmBoxPlot     = ds.sqmArr.length >= 3
    ? _svgBoxPlot({ prices: ds.sqmArr, median: ds.sqmMedian, p25: ds.sqmP25, p75: ds.sqmP75, min: ds.sqmMin, max: ds.sqmMax })
    : '';

  // ── Lock block ────────────────────────────────────────────
  var lockHtml = lockedCount > 0 ? '<div class="lock-blk">'
    + '<div class="lock-blk__icon">🔒</div>'
    + '<div class="lock-blk__ttl">' + lockedCount + ' conjunto' + (lockedCount > 1 ? 's' : '') + ' bloqueado' + (lockedCount > 1 ? 's' : '') + ' — Plano Premium</div>'
    + '<p class="lock-blk__txt">Assine o Premium para acessar todos os conjuntos comparáveis e relatórios completos.</p>'
    + '<a href="https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab" class="lock-blk__btn">Assinar Premium</a>'
    + '</div>' : '';

  // ── Ungrouped ─────────────────────────────────────────────
  var ungroupedHtml = ungrouped.length ? '<div class="ung-blk">'
    + '<div class="ung-blk__hdr">Imóveis sem conjunto comparável (' + ungrouped.length + ')</div>'
    + '<div class="ung-blk__body">'
    + ungrouped.slice().sort(function(a, b) { return Number(b.priceCurrent) - Number(a.priceCurrent); }).map(function(item) { return propCard(item, null); }).join('')
    + '</div></div>' : '';

  var CSS = `*{box-sizing:border-box;margin:0;padding:0}
:root{font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;color:#111827;line-height:1.6;-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased}
body{background:#EEF2F7}
a{color:inherit}
strong{font-weight:700}
.tb{position:sticky;top:0;z-index:100;background:#0B1F3A;color:#fff;display:flex;align-items:center;gap:8px;padding:10px 16px;box-shadow:0 2px 12px rgba(0,0,0,.35);flex-wrap:wrap}
.tb__brand{font-size:.78rem;font-weight:700;color:rgba(255,255,255,.75);flex:1;min-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tb__btn{background:#C8872B;color:#fff;border:none;border-radius:7px;padding:9px 20px;font-size:.84rem;font-weight:700;cursor:pointer;white-space:nowrap}
.tb__btn:hover{background:#D9973B}
.tb__close{background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.2);border-radius:7px;padding:9px 13px;font-size:.84rem;cursor:pointer;white-space:nowrap}
.doc{max-width:660px;margin:0 auto;display:flex;flex-direction:column;padding-bottom:48px}
.cover{background:linear-gradient(160deg,#0B1F3A 0%,#15325A 55%,#0B2240 100%);color:#fff;padding:32px 22px 26px;border-bottom:4px solid #C8872B}
.cover__top{display:flex;align-items:center;gap:14px;margin-bottom:18px}
.cover__logo{width:52px;height:52px;object-fit:contain;border-radius:10px;background:rgba(255,255,255,.1);padding:8px;flex-shrink:0}
.cover__company{font-size:.72rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#C8872B;margin-bottom:3px}
.cover__tag{font-size:.72rem;color:rgba(255,255,255,.45)}
.cover__title{font-size:1.5rem;font-weight:800;line-height:1.2;color:#fff;margin-bottom:5px}
.cover__conjunto{font-size:.92rem;color:rgba(255,255,255,.6);font-style:italic;margin-bottom:18px}
.cover__meta{display:flex;flex-direction:column;gap:6px;padding:13px 0;border-top:1px solid rgba(255,255,255,.12);border-bottom:1px solid rgba(255,255,255,.12);margin-bottom:14px}
.cover__meta-row{display:flex;gap:8px;font-size:.82rem}
.cover__meta-k{color:rgba(255,255,255,.48);min-width:86px;flex-shrink:0}
.cover__meta-v{color:#fff;font-weight:600}
.cover__summary{background:rgba(255,255,255,.07);border-left:3px solid #C8872B;border-radius:0 8px 8px 0;padding:12px 14px;font-size:.86rem;color:rgba(255,255,255,.82);line-height:1.65}
.cover__summary-ttl{font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#C8872B;margin-bottom:6px}
.sec{background:#fff;padding:20px;border-top:3px solid transparent;margin-top:10px}
.sec--navy{border-top-color:#0B1F3A}.sec--gold{border-top-color:#C8872B}.sec--green{border-top-color:#166534}.sec--info{border-top-color:#3B82F6}
.sec__eyebrow{font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#94A3B8;margin-bottom:4px}
.sec__title{font-size:1.05rem;font-weight:800;color:#0B1F3A;margin-bottom:14px;line-height:1.3}
.kpi-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
.kpi-grid--3{grid-template-columns:repeat(3,1fr)}
.kpi{border:1px solid #E5E7EB;border-radius:10px;padding:12px 10px;text-align:center;background:#FAFAFA}
.kpi--hl{background:#0B1F3A;border-color:#0B1F3A}.kpi--gold{background:#FEF3C7;border-color:#FCD34D}.kpi--green{background:#DCFCE7;border-color:#86EFAC}.kpi--blue{background:#EFF6FF;border-color:#93C5FD}
.kpi__v{display:block;font-size:1.2rem;font-weight:800;color:#0B1F3A;line-height:1}
.kpi--hl .kpi__v{color:#fff}.kpi--gold .kpi__v{color:#92400E}.kpi--green .kpi__v{color:#166534}.kpi--blue .kpi__v{color:#1E40AF}
.kpi__k{display:block;font-size:.58rem;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:#94A3B8;margin-top:5px}
.kpi--hl .kpi__k{color:rgba(255,255,255,.55)}.kpi--gold .kpi__k{color:#92400E;opacity:.7}.kpi--green .kpi__k{color:#166534;opacity:.65}.kpi--blue .kpi__k{color:#1E40AF;opacity:.7}
.ind-rows{display:flex;flex-direction:column;gap:5px}
.ir{display:flex;justify-content:space-between;align-items:baseline;padding:8px 11px;border-radius:7px;gap:12px;background:#F8FAFC;border:1px solid #F1F5F9}
.ir--hl{background:#0B1F3A;border-color:#0B1F3A}.ir--blue{background:#EFF6FF;border-color:#BFDBFE}.ir--gold{background:#FFFBEB;border-color:#FDE68A}.ir--green{background:#F0FDF4;border-color:#BBF7D0}
.ir__k{font-size:.82rem;color:#64748B;flex:1;min-width:0;line-height:1.4}
.ir--hl .ir__k{color:rgba(255,255,255,.6)}.ir--blue .ir__k{color:#1E40AF}.ir--gold .ir__k{color:#92400E}.ir--green .ir__k{color:#15803D}
.ir__v{font-size:.92rem;font-weight:700;color:#0B1F3A;white-space:nowrap;text-align:right}
.ir--hl .ir__v{color:#fff}.ir--blue .ir__v{color:#1E40AF}.ir--gold .ir__v{color:#92400E}.ir--green .ir__v{color:#15803D}
.chart-block{background:#F8FAFC;border:1px solid #E5E7EB;border-radius:10px;padding:14px;overflow:hidden}
.chart-lbl{font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#64748B;margin-bottom:10px}
.grp-charts{display:flex;flex-direction:column;gap:8px}
.opp-sec{background:#DCFCE7;border:1px solid #86EFAC;border-left:4px solid #15803D;border-radius:0 9px 9px 0;padding:14px 16px;break-inside:avoid}
.opp-sec__ttl{font-size:.62rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#15803D;margin-bottom:10px}
.opp-item{border-bottom:1px solid rgba(22,101,52,.15);padding:8px 0;display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap}
.opp-item:last-child{border-bottom:none;padding-bottom:0}
.opp-item__n{font-size:.86rem;font-weight:600;color:#166534;flex:1;min-width:140px}
.opp-item__right{text-align:right;white-space:nowrap}
.opp-item__p{display:block;font-size:.88rem;font-weight:700;color:#166534}
.opp-item__d{display:block;font-size:.75rem;color:#166534;opacity:.75}
.alt-sec{background:#FEF3C7;border:1px solid #FCD34D;border-left:4px solid #D97706;border-radius:0 9px 9px 0;padding:12px 14px;break-inside:avoid}
.alt-sec__ttl{font-size:.62rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#92400E;margin-bottom:8px}
.alt-item{display:flex;justify-content:space-between;gap:8px;font-size:.82rem;color:#92400E;padding:5px 0;border-bottom:1px solid rgba(217,119,6,.15)}
.alt-item:last-child{border-bottom:none}
.alt-item__n{font-weight:600;flex:1}
.alt-item__d{font-weight:700;white-space:nowrap}
.grp{background:#fff;margin-top:10px;overflow:hidden}
.grp__hdr{background:linear-gradient(135deg,#0B1F3A,#16375E);color:#fff;padding:16px 20px}
.grp__hdr-top{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.grp__stripe{width:4px;height:20px;background:#C8872B;border-radius:2px;flex-shrink:0}
.grp__name{font-size:1rem;font-weight:800;color:#fff;flex:1}
.grp__count{font-size:.68rem;font-weight:700;color:rgba(255,255,255,.7);background:rgba(255,255,255,.1);padding:4px 10px;border-radius:999px;white-space:nowrap}
.grp__sub{font-size:.76rem;color:rgba(255,255,255,.55)}
.grp__body{padding:16px 20px;display:flex;flex-direction:column;gap:10px}
.grp-small-note{font-size:.8rem;color:#92400E;padding:6px 10px;background:#FEF3C7;border-radius:5px;border-left:3px solid #FCD34D}
.stat-box{background:#F8FAFC;border:1px solid #E5E7EB;border-radius:8px;padding:12px;break-inside:avoid}
.stat-box__ttl{font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#94A3B8;margin-bottom:8px}
.stat-box__tip{font-size:.8rem;color:#475569;margin-top:10px;padding-top:8px;border-top:1px solid #E5E7EB;line-height:1.55}
.sqm-blk{background:rgba(3,105,161,.04);border:1px solid rgba(3,105,161,.18);border-radius:8px;padding:12px;break-inside:avoid}
.sqm-blk__ttl{font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#0369A1;margin-bottom:8px}
.cards{display:flex;flex-direction:column;gap:10px}
.card{border:1px solid #E5E7EB;border-left:5px solid #CBD5E1;border-radius:0 9px 9px 0;background:#fff;overflow:hidden;break-inside:avoid;page-break-inside:avoid}
.card--below{border-left-color:#15803D}.card--inrange{border-left-color:#D97706}.card--above{border-left-color:#991B1B}.card--insufficient{border-left-color:#94A3B8}.card--inactive{border-left-color:#CBD5E1;opacity:.8}
.card__hd{padding:11px 14px;border-bottom:1px solid #F3F4F6}
.card__title-row{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:3px}
.card__title{font-size:.95rem;font-weight:800;color:#0B1F3A;flex:1;line-height:1.35}
.card__title a{color:#0B1F3A;text-decoration:underline;text-decoration-color:rgba(11,31,58,.25)}
.card__meta{font-size:.76rem;color:#94A3B8;margin-top:2px}
.card__price-sec{padding:10px 14px;background:#F8FAFC;border-bottom:1px solid #F3F4F6}
.card__price-row{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.card__price{font-size:1.3rem;font-weight:800;color:#0B1F3A}
.card__sqm{font-size:.82rem;color:#0369A1;font-weight:600}
.card__delta{font-size:.78rem;margin-top:4px}
.card__depr{font-size:.82rem;font-weight:600;color:#1D4ED8;margin-top:5px;padding-top:6px;border-top:1px dashed #BFDBFE}
.card__mkt{padding:10px 14px;border-bottom:1px solid #F3F4F6}
.card__mkt-ttl{font-size:.58rem;font-weight:800;text-transform:uppercase;letter-spacing:.07em;color:#94A3B8;margin-bottom:6px}
.card__verdict{padding:10px 14px;border-bottom:1px solid #F3F4F6}
.vbox{border-radius:7px;padding:10px 12px}
.vbox--below{background:#DCFCE7}.vbox--inrange{background:#FEF3C7}.vbox--above{background:#FEE2E2}.vbox--insufficient,.vbox--inactive{background:#F1F5F9}
.vbox__lbl{font-size:.88rem;font-weight:800;margin-bottom:3px}
.vbox--below .vbox__lbl{color:#15803D}.vbox--inrange .vbox__lbl{color:#92400E}.vbox--above .vbox__lbl{color:#991B1B}.vbox--insufficient .vbox__lbl,.vbox--inactive .vbox__lbl{color:#374151}
.vbox__sub{font-size:.79rem;line-height:1.45}
.vbox--below .vbox__sub{color:#166534}.vbox--inrange .vbox__sub{color:#92400E}.vbox--above .vbox__sub{color:#991B1B}.vbox--insufficient .vbox__sub,.vbox--inactive .vbox__sub{color:#64748B}
.card__ft{padding:8px 14px;background:#FAFAFA;display:flex;flex-wrap:wrap;align-items:center;gap:7px}
.card__date{font-size:.72rem;color:#94A3B8;margin-left:auto}
.badge{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;font-size:.7rem;font-weight:700;white-space:nowrap;flex-shrink:0}
.badge--active{background:#DCFCE7;color:#15803D}.badge--price{background:#FEF3C7;color:#92400E}.badge--removed{background:#FEE2E2;color:#991B1B}.badge--sold{background:#DBEAFE;color:#1D4ED8}.badge--paused{background:#F3F4F6;color:#374151}
.days-pill{display:inline-flex;font-size:.74rem;font-weight:700;padding:3px 9px;border-radius:999px}
.days-pill--ok{background:#EFF6FF;color:#0B1F3A}.days-pill--warn{background:#FEF3C7;color:#92400E}.days-pill--danger{background:#FEE2E2;color:#991B1B}
.day-alert{font-size:.72rem;font-weight:600;width:100%}
.day-alert--warn{color:#92400E}.day-alert--danger{color:#991B1B}
.lock-blk{background:linear-gradient(135deg,#0B1F3A,#16375E);border-radius:10px;padding:30px 20px;text-align:center;color:#fff;margin-top:10px}
.lock-blk__icon{font-size:2rem;margin-bottom:10px}
.lock-blk__ttl{font-size:.98rem;font-weight:800;margin-bottom:8px}
.lock-blk__txt{font-size:.84rem;color:rgba(255,255,255,.7);margin-bottom:18px}
.lock-blk__btn{display:inline-block;padding:11px 24px;background:linear-gradient(90deg,#C8872B,#E09A35);color:#fff;font-weight:700;font-size:.86rem;border-radius:8px;text-decoration:none}
.ung-blk{background:#fff;margin-top:10px;overflow:hidden}
.ung-blk__hdr{background:#F1F5F9;padding:12px 18px;font-size:.86rem;font-weight:700;color:#374151;border-top:3px solid #94A3B8;border-bottom:1px solid #E5E7EB}
.ung-blk__body{padding:16px 18px;display:flex;flex-direction:column;gap:10px}
.interp{background:#EFF6FF;border-left:4px solid #3B82F6;padding:16px 18px}
.interp__ttl{font-size:.68rem;font-weight:800;text-transform:uppercase;letter-spacing:.07em;color:#1E40AF;margin-bottom:10px}
.interp__list{display:flex;flex-direction:column;gap:9px}
.interp__item{font-size:.83rem;color:#1E3A5F;line-height:1.6;padding-left:15px;position:relative}
.interp__item::before{content:'';position:absolute;left:0;top:8px;width:5px;height:5px;background:#3B82F6;border-radius:50%}
.meth-blk{background:#F8FAFC;border-top:3px solid #0B1F3A;padding:20px;margin-top:10px}
.meth-blk__eyebrow{font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#94A3B8;margin-bottom:4px}
.meth-blk__title{font-size:.95rem;font-weight:800;color:#0B1F3A;margin-bottom:12px}
.meth-blk__items{display:flex;flex-direction:column;gap:7px}
.mi{border-left:3px solid #0B1F3A;padding:7px 10px;background:rgba(11,31,58,.03);border-radius:0 5px 5px 0}
.mi__t{font-size:.62rem;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:#0B1F3A;margin-bottom:3px}
.mi p{font-size:.8rem;color:#475569;line-height:1.55}
.concl{background:linear-gradient(140deg,#0B1F3A,#16375E);color:#fff;padding:22px 20px;margin-top:10px}
.concl__eyebrow{font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#C8872B;margin-bottom:4px}
.concl__title{font-size:1rem;font-weight:800;color:#fff;margin-bottom:14px}
.concl__rows{display:flex;flex-direction:column;gap:7px}
.concl__row{display:flex;gap:10px;padding:8px 10px;background:rgba(255,255,255,.06);border-radius:6px;align-items:baseline;flex-wrap:wrap}
.concl__k{font-size:.78rem;color:rgba(255,255,255,.55);min-width:110px;flex-shrink:0}
.concl__v{font-size:.84rem;font-weight:600;color:#fff}
.concl__text{font-size:.84rem;color:rgba(255,255,255,.72);line-height:1.65;margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.1)}
.doc-ftr{background:#0B1F3A;color:rgba(255,255,255,.55);padding:22px 20px;display:flex;align-items:flex-start;gap:14px;margin-top:10px}
.doc-ftr__logo{width:32px;height:32px;object-fit:contain;border-radius:5px;opacity:.65;flex-shrink:0;margin-top:2px}
.doc-ftr__right{flex:1}
.doc-ftr__brand{font-size:.82rem;font-weight:700;color:rgba(255,255,255,.8);margin-bottom:5px}
.doc-ftr__disc{font-size:.7rem;line-height:1.6}
.doc-ftr__gen{margin-top:6px;font-size:.62rem;opacity:.4}
@media print{
  *{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}
  @page{size:A4 portrait;margin:10mm 12mm}
  body{background:#fff!important}
  .tb{display:none!important}
  .doc{max-width:100%;padding:0}
  .card{break-inside:avoid;page-break-inside:avoid}
  .grp__hdr{break-after:avoid;page-break-after:avoid}
  .chart-block{break-inside:avoid;page-break-inside:avoid}
  .stat-box,.sqm-blk,.opp-sec,.alt-sec{break-inside:avoid}
  .kpi-grid{break-inside:avoid}
  .concl,.meth-blk{break-inside:avoid}
  .sec__title{break-after:avoid}
}`;

  // ── Full opp list (overall) ───────────────────────────────
  var allOpps = ds.active.filter(function(i) {
    var grp = visibleGroups.find(function(g) { return normalizeGroupKey(i.groupKey) === g.key; });
    return grp && grp.count >= 2 && grp.median && ((Number(i.priceCurrent) - grp.median) / grp.median) * 100 <= -8;
  });

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${esc(title)} — ${esc(company)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>
<div class="tb">
  <span class="tb__brand">📋 ${esc(company)} — PDF Mobile</span>
  <button class="tb__btn" onclick="window.print()">⬇ Salvar como PDF</button>
  <button class="tb__close" onclick="window.close()">Fechar</button>
</div>
<div class="doc">

  <!-- CAPA -->
  <div class="cover">
    <div class="cover__top">
      ${logo ? '<img src="' + logo + '" class="cover__logo" alt="' + esc(company) + '">' : ''}
      <div>
        <div class="cover__company">${esc(company)}</div>
        <div class="cover__tag">Pesquisa de Mercado Imobiliário</div>
      </div>
    </div>
    <div class="cover__title">${esc(title)}</div>
    ${groups.length ? '<div class="cover__conjunto">' + esc(groups.map(function(g){return g.title;}).slice(0,2).join(' · ') + (groups.length > 2 ? ' +' + (groups.length-2) + ' conjuntos' : '')) + '</div>' : ''}
    <div class="cover__meta">
      <div class="cover__meta-row"><span class="cover__meta-k">Data</span><span class="cover__meta-v">${dateStr}</span></div>
      ${clientName  ? '<div class="cover__meta-row"><span class="cover__meta-k">Cliente</span><span class="cover__meta-v">' + esc(clientName) + '</span></div>' : ''}
      ${analystName ? '<div class="cover__meta-row"><span class="cover__meta-k">Responsável</span><span class="cover__meta-v">' + esc(analystName) + '</span></div>' : ''}
      ${firstDate   ? '<div class="cover__meta-row"><span class="cover__meta-k">Período</span><span class="cover__meta-v">' + formatDate(firstDate) + ' — ' + formatDate(lastDate || firstDate) + '</span></div>' : ''}
    </div>
    <div class="cover__summary">
      <div class="cover__summary-ttl">Resumo executivo</div>
      ${summaryText}
    </div>
  </div>

  <!-- RESUMO — KPIs -->
  <div class="sec sec--navy">
    <div class="sec__eyebrow">Visão geral da amostra</div>
    <div class="sec__title">Resumo executivo</div>
    <div class="kpi-grid kpi-grid--3">
      ${kpi(items.length.toString(), 'Imóveis na amostra')}
      ${kpi(ds.active.length.toString(), 'Ativos / monitorados')}
      ${kpi(groups.length.toString(), 'Conjuntos comparáveis')}
    </div>
    <div class="kpi-grid kpi-grid--3">
      ${kpi(ds.sold.length.toString(), 'Vendidos')}
      ${kpi(ds.removed.length.toString(), 'Removidos')}
      ${kpi(ds.withArea.toString(), 'Com R$/m² calculado')}
    </div>
    ${ds.staleCount > 0 ? '<div style="margin-top:8px;font-size:.8rem;color:#92400E;padding:7px 11px;background:#FEF3C7;border-radius:6px;border-left:3px solid #FCD34D">⚠️ ' + ds.staleCount + ' imóve' + (ds.staleCount === 1 ? 'l' : 'is') + ' sem atualização há mais de 90 dias.</div>' : ''}
  </div>

  <!-- INDICADORES -->
  <div class="sec sec--gold">
    <div class="sec__eyebrow">Preços do conjunto geral</div>
    <div class="sec__title">Painel de indicadores</div>
    <div class="ind-rows">
      ${deprRate > 0 && ds.median ? ir('Mediana geral c/ depreciação de ' + deprRate + '%', formatCurrency(ds.median * (1 - deprRate / 100)), 'hl') : ''}
      ${ir('Mediana geral — valor central do mercado', ds.median ? formatCurrency(ds.median) : '—', 'hl')}
      ${ir('P25 — piso da faixa justa de preços', ds.p25 ? formatCurrency(ds.p25) : '—', 'gold')}
      ${ir('P75 — teto da faixa justa de preços', ds.p75 ? formatCurrency(ds.p75) : '—', 'gold')}
      ${ir('Menor preço captado na amostra', ds.min ? formatCurrency(ds.min) : '—')}
      ${ir('Maior preço captado na amostra', ds.max ? formatCurrency(ds.max) : '—')}
      ${ir('Amplitude total (máx − mín)', ds.amplitude ? formatCurrency(ds.amplitude) : '—')}
      ${deprRate > 0 ? ir('Taxa de depreciação configurada', deprRate + '%') : ''}
    </div>
    ${ds.sqmArr.length >= 2 ? '<div style="margin-top:12px"><div style="font-size:.6rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#0369A1;margin-bottom:8px">Preço por m² — ' + ds.sqmArr.length + ' imóve' + (ds.sqmArr.length === 1 ? 'l' : 'is') + ' com área</div><div class="ind-rows">'
      + ir('Mediana R$/m²', formatCurrency(ds.sqmMedian) + '/m²', 'blue')
      + ir('P25 R$/m²', formatCurrency(ds.sqmP25) + '/m²')
      + ir('P75 R$/m²', formatCurrency(ds.sqmP75) + '/m²')
      + ir('Mínimo R$/m²', formatCurrency(ds.sqmMin) + '/m²')
      + ir('Máximo R$/m²', formatCurrency(ds.sqmMax) + '/m²')
      + '</div></div>' : ''}
  </div>

  <!-- GRÁFICOS GERAIS -->
  ${overallBoxPlot || sqmBoxPlot || timelineSvg ? '<div class="sec sec--info"><div class="sec__eyebrow">Análise visual</div><div class="sec__title">Gráficos da amostra</div>'
    + (overallBoxPlot ? '<div class="chart-block"><div class="chart-lbl">Distribuição de preços — amostra completa · faixa P25–P75 em azul · mediana em navy</div>' + overallBoxPlot + '</div>' : '')
    + (sqmBoxPlot ? '<div class="chart-block" style="margin-top:8px"><div class="chart-lbl">Distribuição R$/m² — imóveis com área informada</div>' + sqmBoxPlot + '</div>' : '')
    + (timelineSvg ? '<div class="chart-block" style="margin-top:8px"><div class="chart-lbl">Linha do tempo — registros da amostra por data</div>' + timelineSvg + '</div>' : '')
    + '</div>' : ''}

  <!-- INTERPRETAÇÃO -->
  <div class="interp" style="margin-top:10px">
    <div class="interp__ttl">Como interpretar este relatório</div>
    <div class="interp__list">
      <div class="interp__item"><strong>Mediana:</strong> valor central da amostra — metade dos imóveis vale mais, metade vale menos. É o melhor indicador do preço justo de mercado.</div>
      <div class="interp__item"><strong>Faixa justa (P25–P75):</strong> imóveis nesse intervalo estão dentro do esperado. Abaixo do P25 = oportunidade. Acima do P75 = preço elevado.</div>
      <div class="interp__item"><strong>✅ Abaixo da faixa:</strong> preço competitivo — maior margem de negociação para o comprador.</div>
      <div class="interp__item"><strong>🎯 Dentro da faixa:</strong> preço alinhado ao mercado local — referência equilibrada.</div>
      <div class="interp__item"><strong>⚠️ Acima da faixa:</strong> preço elevado frente ao conjunto comparável — atenção na negociação.</div>
      <div class="interp__item"><strong>R$/m²:</strong> equaliza imóveis de áreas diferentes, permitindo comparar o custo por metro quadrado independentemente do tamanho.</div>
    </div>
  </div>

  <!-- OPORTUNIDADES GERAIS -->
  ${allOpps.length ? '<div class="sec sec--green"><div class="sec__eyebrow">Análise de mercado</div><div class="sec__title">Oportunidades identificadas</div>'
    + '<div class="opp-sec"><div class="opp-sec__ttl">✅ Imóveis abaixo da faixa de mercado — preços competitivos</div>'
    + allOpps.slice(0, 6).map(function(i) {
        var grp2 = visibleGroups.find(function(g) { return normalizeGroupKey(i.groupKey) === g.key; });
        var dev2 = grp2 ? ((Number(i.priceCurrent) - grp2.median) / grp2.median) * 100 : 0;
        return '<div class="opp-item"><span class="opp-item__n">' + esc(i.title) + '</span><div class="opp-item__right"><span class="opp-item__p">' + formatCurrency(i.priceCurrent) + '</span><span class="opp-item__d">' + formatPercent(dev2) + ' vs mediana do conjunto</span></div></div>';
      }).join('')
    + '</div></div>' : ''}

  <!-- CONJUNTOS -->
  ${visibleGroups.map(groupSection).join('')}
  ${lockHtml}
  ${ungroupedHtml}

  <!-- METODOLOGIA -->
  <div class="meth-blk">
    <div class="meth-blk__eyebrow">Informações técnicas</div>
    <div class="meth-blk__title">Metodologia</div>
    <div class="meth-blk__items">
      <div class="mi"><div class="mi__t">Base de dados</div><p>Pesquisa de mercado com ${items.length} imóve${items.length === 1 ? 'l' : 'is'} agrupados em ${groups.length} conjunto${groups.length === 1 ? '' : 's'} comparáve${groups.length === 1 ? 'l' : 'is'} por perfil e localização.</p></div>
      <div class="mi"><div class="mi__t">Cálculo estatístico</div><p>Mediana, quartis (P25, P75), mínimo, máximo e amplitude calculados sobre os imóveis ativos e com preço alterado de cada conjunto.</p></div>
      <div class="mi"><div class="mi__t">Preço por m²</div><p>Calculado para imóveis com área privativa informada. Permite comparação equalizada entre imóveis de tamanhos diferentes.</p></div>
      <div class="mi"><div class="mi__t">Finalidade</div><p>Uso comparativo e informativo. <strong>Não substitui PTAM, laudo pericial ou avaliação técnica formal (ABNT NBR 14653).</strong></p></div>
    </div>
  </div>

  <!-- CONCLUSÃO -->
  <div class="concl">
    <div class="concl__eyebrow">Análise final</div>
    <div class="concl__title">Conclusão executiva</div>
    <div class="concl__rows">
      ${deprRate > 0 && ds.median ? '<div class="concl__row"><span class="concl__k">Mediana c/ depreciação de ' + deprRate + '%</span><span class="concl__v">' + formatCurrency(ds.median * (1 - deprRate / 100)) + '</span></div>' : ''}
      ${ds.median ? '<div class="concl__row"><span class="concl__k">Mediana de mercado</span><span class="concl__v">' + formatCurrency(ds.median) + '</span></div>' : ''}
      ${ds.p25 && ds.p75 ? '<div class="concl__row"><span class="concl__k">Faixa justa</span><span class="concl__v">' + formatCurrency(ds.p25) + ' a ' + formatCurrency(ds.p75) + '</span></div>' : ''}
      ${ds.sqmMedian ? '<div class="concl__row"><span class="concl__k">Mediana R$/m²</span><span class="concl__v">' + formatCurrency(ds.sqmMedian) + '/m²</span></div>' : ''}
      <div class="concl__row"><span class="concl__k">Imóveis na amostra</span><span class="concl__v">${items.length} (${ds.active.length} ativos)</span></div>
      ${allOpps.length ? '<div class="concl__row"><span class="concl__k">Oportunidades</span><span class="concl__v">' + allOpps.length + ' imóve' + (allOpps.length === 1 ? 'l' : 'is') + ' abaixo da faixa</span></div>' : ''}
    </div>
    <div class="concl__text">Os imóveis dentro da faixa P25–P75 estão alinhados ao mercado local. Imóveis abaixo do P25 representam oportunidade de negociação. Imóveis acima do P75 exigem justificativa de localização, acabamento ou diferenciais específicos. Este documento tem finalidade comparativa — para decisões de compra, venda ou avaliação formal, consulte um profissional habilitado.</div>
  </div>

  <!-- RODAPÉ -->
  <div class="doc-ftr">
    ${logo ? '<img src="' + logo + '" class="doc-ftr__logo" alt="' + esc(company) + '">' : ''}
    <div class="doc-ftr__right">
      <div class="doc-ftr__brand">${esc(company)}</div>
      <div class="doc-ftr__disc">Laudo gerado automaticamente com base em amostra de mercado. Os dados apresentados têm finalidade informativa e comparativa, não substituindo avaliação técnica formal, PTAM ou laudo pericial nos termos aplicáveis.</div>
      <div class="doc-ftr__gen">Gerado com Radar de Imóveis · ${dateStr}</div>
    </div>
  </div>

</div>
</body>
</html>`;
}


// ══════════════════════════════════════════════════════════════
//  generateClientPdfA4 — PDF Cliente versão A4 profissional
//  Cabeçalho/rodapé fixos (repetem em todas as páginas via
//  position:fixed), tabela zebra por grupo, gráficos inline.
// ══════════════════════════════════════════════════════════════
function _legacyGenerateClientPdfA4(items, config, branding, groups) {
  var date     = config.generatedAt ? new Date(config.generatedAt) : new Date();
  var dateStr  = date.toLocaleDateString('pt-BR', { year: 'numeric', month: 'long', day: 'numeric' });
  var title    = config.reportTitle  || 'Laudo de Amostragem de Mercado';
  var company  = (branding && branding.companyName) || 'Radar de Imóveis';
  var logo     = (branding && branding.logoBase64)  || null;
  var userPlan = config.userPlan || 'free';
  var deprRate = Number(config.depreciationRate || 0);
  var clientName  = config.clientName  || '';
  var analystName = config.analystName || '';

  var ds = _calcDocStats(items);
  var dates     = items.filter(function(i) { return i.recordDate; }).map(function(i) { return i.recordDate; }).sort();
  var firstDate = dates[0] || null;
  var lastDate  = dates[dates.length - 1] || null;

  var visibleGroups = userPlan === 'premium' ? groups : groups.slice(0, 1);
  var lockedCount   = groups.length - visibleGroups.length;
  var ungrouped     = config.includeUngrouped !== false ? items.filter(function(i) { return !normalizeGroupKey(i.groupKey); }) : [];

  var BADGE_CLS = { active: 'badge--active', price_changed: 'badge--price', removed: 'badge--removed', sold: 'badge--sold', excluded: 'badge--removed', paused: 'badge--paused' };

  function ir(label, value, mod) {
    return '<div class="ir' + (mod ? ' ir--' + mod : '') + '"><span class="ir__k">' + label + '</span><span class="ir__v">' + value + '</span></div>';
  }
  function kpi(value, label, mod) {
    return '<div class="kpi' + (mod ? ' kpi--' + mod : '') + '"><span class="kpi__v">' + value + '</span><span class="kpi__k">' + label + '</span></div>';
  }

  // ── Property table row ────────────────────────────────────
  function tableRow(item, grp) {
    var isActive = item.status === 'active' || item.status === 'price_changed';
    var price    = Number(item.priceCurrent);
    var area     = Number(item.area);
    var sqmVal   = area > 0 && price ? price / area : null;
    var cv       = isActive ? _classifyDev(price, grp) : { tone: 'inactive', icon: '⏸', main: 'Inativo', dev: null };
    var devStr   = cv.dev !== null ? (cv.dev >= 0 ? '+' : '') + cv.dev.toFixed(1).replace('.', ',') + '%' : '—';
    var sqmDevStr = '—';
    if (sqmVal && grp && grp.sqmMedian && isActive) {
      var sqmDev = ((sqmVal - grp.sqmMedian) / grp.sqmMedian) * 100;
      sqmDevStr = (sqmDev >= 0 ? '+' : '') + sqmDev.toFixed(1).replace('.', ',') + '%';
    }
    var dayCount = daysSince(item.recordDate);
    var deprVal  = deprRate > 0 && isActive && price ? formatCurrency(price * (1 - deprRate / 100)) : '';

    return '<tr>'
      + '<td><span class="badge ' + (BADGE_CLS[item.status] || 'badge--paused') + '">' + (STATUS_LABELS[item.status] || item.status) + '</span></td>'
      + '<td><div class="tbl-title">' + (item.url ? '<a href="' + esc(item.url) + '" target="_blank">' + esc(item.title) + '</a>' : esc(item.title)) + '</div>'
        + (item.typology || item.portal ? '<div class="tbl-meta">' + [item.typology, PORTAL_LABELS[item.portal]].filter(Boolean).map(esc).join(' · ') + '</div>' : '')
        + '</td>'
      + '<td>' + esc(item.location || '—') + '</td>'
      + '<td>' + (area > 0 ? area + ' m²' : '—') + '</td>'
      + '<td><div class="tbl-price">' + formatCurrency(price) + '</div></td>'
      + '<td>' + (sqmVal ? '<div class="tbl-sqm">' + formatCurrency(sqmVal) + '/m²</div>' : '—') + '</td>'
      + '<td><span class="tbl-dev tbl-dev--' + cv.tone + '">' + devStr + '</span></td>'
      + '<td><span class="cls-tag cls-tag--' + cv.tone + '">' + cv.icon + ' ' + (cv.tone === 'below' ? 'Abaixo' : cv.tone === 'inrange' ? 'Na faixa' : cv.tone === 'above' ? 'Acima' : cv.tone === 'insufficient' ? 'Insuf.' : 'Inativo') + '</span></td>'
      + '<td>' + (dayCount !== null ? dayCount + 'd' : '—') + '</td>'
      + (deprRate > 0 ? '<td>' + (deprVal || '—') + '</td>' : '')
      + '</tr>';
  }

  // ── Group section (A4) ────────────────────────────────────
  function groupSectionA4(grp) {
    var gi = items.filter(function(i) { return normalizeGroupKey(i.groupKey) === grp.key; });
    var sorted = gi.slice().sort(function(a, b) {
      var aA = (a.status === 'active' || a.status === 'price_changed') ? 0 : 1;
      var bA = (b.status === 'active' || b.status === 'price_changed') ? 0 : 1;
      return aA !== bA ? aA - bA : Number(b.priceCurrent) - Number(a.priceCurrent);
    });

    var grpSqm = gi.filter(function(i) { return (i.status === 'active' || i.status === 'price_changed') && Number(i.area) > 0 && Number(i.priceCurrent) > 0; })
      .map(function(i) { return Number(i.priceCurrent) / Number(i.area); });
    var grpStats = {
      prices: gi.filter(function(i) { return i.status === 'active' || i.status === 'price_changed'; }).map(function(i) { return Number(i.priceCurrent); }).filter(Boolean),
      median: grp.median, p25: grp.p25, p75: grp.p75, min: grp.min, max: grp.max,
      sqmArr: grpSqm,
      sqmMedian: grpSqm.length ? percentile(grpSqm, 0.5) : 0
    };
    // Attach sqmMedian to grp for table row use
    grp.sqmMedian = grpStats.sqmMedian;

    var smallNote = grp.count < 3
      ? '<p class="grp-small-note">⚠️ Conjunto pequeno (' + grp.count + ' imóve' + (grp.count === 1 ? 'l' : 'is') + ' ativo' + (grp.count === 1 ? '' : 's') + ') — estatísticas com validade limitada.</p>' : '';

    var boxPlotSvg = grpStats.prices.length >= 3 ? _svgBoxPlot(grpStats, 500) : '';
    var devBarSvg  = _svgDevBar(gi, grp, 500, 12);

    var chartsHtml = (boxPlotSvg || devBarSvg) ? '<div class="two-col">'
      + (boxPlotSvg ? '<div class="chart-block"><div class="chart-lbl">Distribuição de preços</div>' + boxPlotSvg + '</div>' : '<div></div>')
      + (devBarSvg  ? '<div class="chart-block"><div class="chart-lbl">Imóveis vs mediana (%)</div>' + devBarSvg + '</div>' : '<div></div>')
      + '</div>' : '';

    var sqmBlk = grpSqm.length >= 2 ? '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">'
      + '<div class="sqm-blk"><div class="sqm-blk__ttl">R$/m² — ' + grpSqm.length + ' imóve' + (grpSqm.length === 1 ? 'l' : 'is') + ' com área</div><div class="ind-rows">'
      + ir('Mediana R$/m²', formatCurrency(grpStats.sqmMedian) + '/m²', 'blue')
      + ir('P25 R$/m²', formatCurrency(grpSqm.length ? percentile(grpSqm, 0.25) : 0) + '/m²')
      + ir('P75 R$/m²', formatCurrency(grpSqm.length ? percentile(grpSqm, 0.75) : 0) + '/m²')
      + '</div></div>'
      + '<div class="stat-box"><div class="stat-box__ttl">Estatísticas de preço</div><div class="ind-rows">'
      + ir('Mediana', formatCurrency(grp.median), 'hl')
      + ir('P25 — piso', formatCurrency(grp.p25), 'gold')
      + ir('P75 — teto', formatCurrency(grp.p75), 'gold')
      + ir('Amplitude', formatCurrency(grp.max - grp.min))
      + '</div></div>'
      + '</div>' : '<div class="stat-box" style="margin-bottom:10px"><div class="stat-box__ttl">Estatísticas de preço</div><div class="ind-rows">'
        + ir('Mediana', formatCurrency(grp.median), 'hl')
        + ir('P25 — piso', formatCurrency(grp.p25), 'gold')
        + ir('P75 — teto', formatCurrency(grp.p75), 'gold')
        + ir('Mínimo', formatCurrency(grp.min)) + ir('Máximo', formatCurrency(grp.max))
        + '</div></div>';

    var opps = sorted.filter(function(i) {
      return (i.status === 'active' || i.status === 'price_changed') && Number(i.priceCurrent) && grp.median && ((Number(i.priceCurrent) - grp.median) / grp.median) * 100 <= -8;
    }).slice(0, 4);
    var oppHtml = grp.count >= 2 && opps.length ? '<div class="opp-sec" style="margin-bottom:10px"><div class="opp-sec__ttl">✅ Oportunidades — preços abaixo da faixa</div>'
      + opps.map(function(i) {
          var d = ((Number(i.priceCurrent) - grp.median) / grp.median) * 100;
          return '<div class="opp-item"><span class="opp-item__n">' + esc(i.title) + '</span><span class="opp-item__p">' + formatCurrency(i.priceCurrent) + '</span><span class="opp-item__d">' + formatPercent(d) + ' vs mediana</span></div>';
        }).join('') + '</div>' : '';

    var tblHtml = '<div class="tbl-wrap"><table class="tbl"><thead><tr>'
      + '<th style="width:70px">Status</th>'
      + '<th style="width:200px;text-align:left">Imóvel</th>'
      + '<th style="width:90px;text-align:left">Localização</th>'
      + '<th style="width:55px">Área</th>'
      + '<th style="width:85px">Preço</th>'
      + '<th style="width:72px">R$/m²</th>'
      + '<th style="width:62px">vs Mediana</th>'
      + '<th style="width:80px">Classificação</th>'
      + '<th style="width:42px">Dias</th>'
      + (deprRate > 0 ? '<th style="width:80px">Sugerido</th>' : '')
      + '</tr></thead><tbody>'
      + sorted.map(function(item) { return tableRow(item, grp); }).join('')
      + '</tbody></table></div>';

    return '<div class="grp">'
      + '<div class="grp__hdr">'
      + '<div class="grp__hdr-top"><div class="grp__stripe"></div><div class="grp__name">' + esc(grp.title) + '</div>'
      + '<span class="grp__count">' + grp.count + ' ativo' + (grp.count === 1 ? '' : 's') + ' / ' + grp.total + ' total</span></div>'
      + '<div class="grp__sub">Conjunto comparável — ' + grp.total + ' imóve' + (grp.total === 1 ? 'l' : 'is') + ' monitorados</div>'
      + '</div>'
      + '<div class="grp__body">'
      + smallNote + sqmBlk + chartsHtml + oppHtml + tblHtml
      + '</div>'
      + '</div>';
  }

  // ── Ungrouped table ───────────────────────────────────────
  var ungroupedHtml = '';
  if (ungrouped.length) {
    var fakeGrp = { key: '', title: 'Sem conjunto', count: 0, total: ungrouped.length, median: 0, p25: 0, p75: 0, min: 0, max: 0, sqmMedian: 0 };
    ungroupedHtml = '<div class="ung-blk"><div class="ung-blk__hdr">Imóveis sem conjunto comparável (' + ungrouped.length + ')</div>'
      + '<div class="ung-blk__body"><div class="tbl-wrap"><table class="tbl"><thead><tr>'
      + '<th>Status</th><th style="text-align:left">Imóvel</th><th style="text-align:left">Localização</th><th>Área</th><th>Preço</th><th>R$/m²</th><th>Dias</th>'
      + '</tr></thead><tbody>'
      + ungrouped.map(function(item) {
          var price = Number(item.priceCurrent), area = Number(item.area);
          var sqmVal = area > 0 && price ? formatCurrency(price / area) + '/m²' : '—';
          var dayCount = daysSince(item.recordDate);
          return '<tr>'
            + '<td><span class="badge ' + (BADGE_CLS[item.status] || 'badge--paused') + '">' + (STATUS_LABELS[item.status] || item.status) + '</span></td>'
            + '<td><div class="tbl-title">' + esc(item.title) + '</div>' + (item.location ? '<div class="tbl-meta">' + esc(item.location) + '</div>' : '') + '</td>'
            + '<td>' + esc(item.location || '—') + '</td>'
            + '<td>' + (area > 0 ? area + ' m²' : '—') + '</td>'
            + '<td class="tbl-price">' + formatCurrency(price) + '</td>'
            + '<td>' + sqmVal + '</td>'
            + '<td>' + (dayCount !== null ? dayCount + 'd' : '—') + '</td>'
            + '</tr>';
        }).join('')
      + '</tbody></table></div></div></div>';
  }

  // ── Lock ──────────────────────────────────────────────────
  var lockHtml = lockedCount > 0 ? '<div class="lock-blk">'
    + '<div class="lock-blk__icon">🔒</div>'
    + '<div class="lock-blk__ttl">' + lockedCount + ' conjunto' + (lockedCount > 1 ? 's bloqueados' : ' bloqueado') + ' — Plano Premium</div>'
    + '<p class="lock-blk__txt">Assine o Premium para acessar todos os conjuntos e relatórios completos.</p>'
    + '<a href="https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab" class="lock-blk__btn">Assinar Premium</a>'
    + '</div>' : '';

  // ── Overall charts ────────────────────────────────────────
  var overallBoxPlot = ds.prices.length >= 3 ? _svgBoxPlot(ds, 480) : '';
  var sqmBoxPlot     = ds.sqmArr.length >= 3
    ? _svgBoxPlot({ prices: ds.sqmArr, median: ds.sqmMedian, p25: ds.sqmP25, p75: ds.sqmP75, min: ds.sqmMin, max: ds.sqmMax }, 480)
    : '';
  var timelineSvg    = _svgTimeline(items, 680);

  // ── Summary ───────────────────────────────────────────────
  var summaryText = 'Pesquisa de mercado com ' + items.length + ' imóve' + (items.length === 1 ? 'l' : 'is')
    + ' em ' + groups.length + ' conjunto' + (groups.length === 1 ? '' : 's') + ' comparáve' + (groups.length === 1 ? 'l' : 'is') + '.'
    + (ds.median ? ' Mediana geral: ' + formatCurrency(ds.median) + ' · Faixa justa: ' + formatCurrency(ds.p25) + ' – ' + formatCurrency(ds.p75) + '.' : '')
    + (ds.staleCount ? ' ⚠️ ' + ds.staleCount + ' imóve' + (ds.staleCount === 1 ? 'l' : 'is') + ' sem atualização há mais de 90 dias.' : '');

  var CSS = `*{box-sizing:border-box;margin:0;padding:0}
:root{font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;color:#111827;line-height:1.5;-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased}
body{background:#EEF2F7;padding-top:44px;padding-bottom:36px}
a{color:inherit}
strong{font-weight:700}
.ph{position:fixed;top:0;left:0;right:0;z-index:100;height:36px;background:#0B1F3A;display:flex;align-items:center;padding:0 20px;border-bottom:2px solid #C8872B;gap:10px}
.ph__logo{width:20px;height:20px;object-fit:contain;border-radius:3px;flex-shrink:0;opacity:.85}
.ph__company{font-size:.68rem;font-weight:800;color:rgba(255,255,255,.8);flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ph__sep{font-size:.65rem;color:rgba(255,255,255,.25)}
.ph__title{font-size:.65rem;color:rgba(255,255,255,.5);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:300px}
.ph__date{font-size:.62rem;color:rgba(255,255,255,.4);white-space:nowrap;flex-shrink:0}
.pf{position:fixed;bottom:0;left:0;right:0;z-index:100;height:28px;background:#0B1F3A;display:flex;align-items:center;padding:0 20px;gap:12px;border-top:1px solid rgba(255,255,255,.08)}
.pf__disc{font-size:.58rem;color:rgba(255,255,255,.42);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tb{background:#0B1F3A;display:flex;align-items:center;gap:8px;padding:7px 14px;flex-wrap:wrap;position:sticky;top:36px;z-index:99;box-shadow:0 2px 8px rgba(0,0,0,.25)}
.tb__brand{font-size:.72rem;font-weight:700;color:rgba(255,255,255,.65);flex:1}
.tb__btn{background:#C8872B;color:#fff;border:none;border-radius:6px;padding:7px 16px;font-size:.78rem;font-weight:700;cursor:pointer;white-space:nowrap}
.tb__btn:hover{background:#D9973B}
.tb__close{background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.2);border-radius:6px;padding:7px 12px;font-size:.78rem;cursor:pointer;white-space:nowrap}
.doc{max-width:820px;margin:0 auto;display:flex;flex-direction:column;padding-bottom:40px}
.cover{background:linear-gradient(160deg,#0B1F3A 0%,#15325A 55%,#0B2240 100%);color:#fff;padding:28px;border-bottom:4px solid #C8872B}
.cover__top{display:flex;align-items:center;gap:14px;margin-bottom:14px}
.cover__logo{width:48px;height:48px;object-fit:contain;border-radius:8px;background:rgba(255,255,255,.1);padding:7px;flex-shrink:0}
.cover__company{font-size:.7rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#C8872B;margin-bottom:2px}
.cover__tag{font-size:.68rem;color:rgba(255,255,255,.42)}
.cover__title{font-size:1.35rem;font-weight:800;color:#fff;margin-bottom:4px}
.cover__conjunto{font-size:.88rem;color:rgba(255,255,255,.58);font-style:italic;margin-bottom:14px}
.cover__grid{display:grid;grid-template-columns:1fr 1fr;gap:0;border-top:1px solid rgba(255,255,255,.12);padding-top:12px;margin-bottom:12px}
.cover__meta-row{display:flex;gap:8px;font-size:.79rem;padding:4px 0}
.cover__meta-k{color:rgba(255,255,255,.44);min-width:88px;flex-shrink:0}
.cover__meta-v{color:#fff;font-weight:600}
.cover__summary{background:rgba(255,255,255,.06);border-left:3px solid #C8872B;border-radius:0 6px 6px 0;padding:10px 12px;font-size:.81rem;color:rgba(255,255,255,.78);line-height:1.6}
.cover__summary-ttl{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#C8872B;margin-bottom:4px}
.kpi-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px;break-inside:avoid}
.kpi-grid--2{grid-template-columns:repeat(2,1fr)}.kpi-grid--4{grid-template-columns:repeat(4,1fr)}.kpi-grid--6{grid-template-columns:repeat(6,1fr)}
.kpi{border:1px solid #E5E7EB;border-radius:8px;padding:10px;text-align:center;background:#FAFAFA}
.kpi--hl{background:#0B1F3A;border-color:#0B1F3A}.kpi--gold{background:#FEF3C7;border-color:#FCD34D}.kpi--green{background:#DCFCE7;border-color:#86EFAC}.kpi--blue{background:#EFF6FF;border-color:#93C5FD}
.kpi__v{display:block;font-size:1.05rem;font-weight:800;color:#0B1F3A;line-height:1}
.kpi--hl .kpi__v{color:#fff}.kpi--gold .kpi__v{color:#92400E}.kpi--green .kpi__v{color:#166534}.kpi--blue .kpi__v{color:#1E40AF}
.kpi__k{display:block;font-size:.56rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#94A3B8;margin-top:4px}
.kpi--hl .kpi__k{color:rgba(255,255,255,.5)}.kpi--gold .kpi__k{color:#92400E;opacity:.65}.kpi--green .kpi__k{color:#166534;opacity:.62}.kpi--blue .kpi__k{color:#1E40AF;opacity:.7}
.sec{background:#fff;padding:16px 18px;border-left:4px solid transparent;margin-top:8px}
.sec--navy{border-left-color:#0B1F3A}.sec--gold{border-left-color:#C8872B}.sec--green{border-left-color:#166534}.sec--info{border-left-color:#3B82F6}
.sec__eyebrow{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#94A3B8;margin-bottom:3px}
.sec__title{font-size:.95rem;font-weight:800;color:#0B1F3A;margin-bottom:12px;break-after:avoid}
.ind-rows{display:flex;flex-direction:column;gap:4px}
.ir{display:flex;justify-content:space-between;align-items:baseline;padding:7px 10px;border-radius:6px;gap:10px;background:#F8FAFC;border:1px solid #F1F5F9}
.ir--hl{background:#0B1F3A;border-color:#0B1F3A}.ir--blue{background:#EFF6FF;border-color:#BFDBFE}.ir--gold{background:#FFFBEB;border-color:#FDE68A}.ir--green{background:#F0FDF4;border-color:#BBF7D0}
.ir__k{font-size:.8rem;color:#64748B;flex:1;min-width:0}
.ir--hl .ir__k{color:rgba(255,255,255,.6)}.ir--blue .ir__k{color:#1E40AF}.ir--gold .ir__k{color:#92400E}.ir--green .ir__k{color:#15803D}
.ir__v{font-size:.88rem;font-weight:700;color:#0B1F3A;white-space:nowrap;text-align:right}
.ir--hl .ir__v{color:#fff}.ir--blue .ir__v{color:#1E40AF}.ir--gold .ir__v{color:#92400E}.ir--green .ir__v{color:#15803D}
.two-col{display:grid;grid-template-columns:1fr 1fr;gap:10px;break-inside:avoid;margin-bottom:10px}
.chart-block{background:#F8FAFC;border:1px solid #E5E7EB;border-radius:8px;padding:12px;break-inside:avoid;overflow:hidden}
.chart-lbl{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#64748B;margin-bottom:8px}
.opp-sec{background:#DCFCE7;border:1px solid #86EFAC;border-left:4px solid #15803D;border-radius:0 8px 8px 0;padding:11px 13px;break-inside:avoid}
.opp-sec__ttl{font-size:.58rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#15803D;margin-bottom:7px}
.opp-item{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:.78rem;color:#15803D;padding:4px 0;border-bottom:1px solid rgba(22,101,52,.12)}
.opp-item:last-child{border-bottom:none}
.opp-item__n{font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.opp-item__p{font-weight:700;white-space:nowrap}.opp-item__d{opacity:.72;white-space:nowrap;font-size:.73rem}
.grp{background:#fff;margin-top:8px;overflow:hidden}
.grp__hdr{background:linear-gradient(135deg,#0B1F3A,#16375E);color:#fff;padding:13px 18px;break-after:avoid;page-break-after:avoid}
.grp__hdr-top{display:flex;align-items:center;gap:10px;margin-bottom:4px}
.grp__stripe{width:4px;height:17px;background:#C8872B;border-radius:2px;flex-shrink:0}
.grp__name{font-size:.9rem;font-weight:800;color:#fff;flex:1}
.grp__count{font-size:.62rem;font-weight:700;color:rgba(255,255,255,.65);background:rgba(255,255,255,.1);padding:3px 8px;border-radius:999px;white-space:nowrap}
.grp__sub{font-size:.72rem;color:rgba(255,255,255,.5)}
.grp__body{padding:14px 18px;display:flex;flex-direction:column;gap:9px}
.grp-small-note{font-size:.76rem;color:#92400E;padding:5px 9px;background:#FEF3C7;border-radius:5px;border-left:3px solid #FCD34D}
.stat-box{background:#F8FAFC;border:1px solid #E5E7EB;border-radius:8px;padding:10px;break-inside:avoid}
.stat-box__ttl{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#94A3B8;margin-bottom:6px}
.sqm-blk{background:rgba(3,105,161,.04);border:1px solid rgba(3,105,161,.18);border-radius:8px;padding:10px;break-inside:avoid}
.sqm-blk__ttl{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#0369A1;margin-bottom:6px}
.tbl-wrap{overflow:hidden;border-radius:8px;border:1px solid #E5E7EB;break-inside:auto}
.tbl{width:100%;border-collapse:collapse}
.tbl thead tr{background:#0B1F3A;color:#fff}
.tbl thead th{padding:7px 8px;text-align:right;font-size:.56rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:rgba(255,255,255,.7);white-space:nowrap}
.tbl thead th:nth-child(1),.tbl thead th:nth-child(2),.tbl thead th:nth-child(3){text-align:left}
.tbl tbody tr{border-bottom:1px solid #F1F5F9}
.tbl tbody tr:nth-child(odd){background:#FAFAFA}
.tbl tbody tr:nth-child(even){background:#fff}
.tbl tbody td{padding:6px 8px;vertical-align:middle;font-size:11px;text-align:right}
.tbl tbody td:nth-child(1),.tbl tbody td:nth-child(2),.tbl tbody td:nth-child(3){text-align:left}
.tbl-title{font-weight:700;color:#0B1F3A;font-size:11.5px;line-height:1.3}
.tbl-title a{color:#0B1F3A;text-decoration:underline;text-decoration-color:rgba(11,31,58,.25)}
.tbl-meta{font-size:9.5px;color:#94A3B8;margin-top:1px}
.tbl-price{font-weight:700;color:#0B1F3A;font-size:11.5px}
.tbl-sqm{font-size:10.5px;color:#0369A1}
.tbl-dev{font-size:11px;font-weight:700}
.tbl-dev--below{color:#15803D}.tbl-dev--inrange{color:#D97706}.tbl-dev--above{color:#991B1B}.tbl-dev--inactive,.tbl-dev--insufficient{color:#94A3B8}
.cls-tag{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:700;white-space:nowrap}
.cls-tag--below{background:#DCFCE7;color:#15803D}.cls-tag--inrange{background:#FEF3C7;color:#92400E}.cls-tag--above{background:#FEE2E2;color:#991B1B}.cls-tag--insufficient,.cls-tag--inactive{background:#F3F4F6;color:#94A3B8}
.badge{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:9.5px;font-weight:700;white-space:nowrap}
.badge--active{background:#DCFCE7;color:#15803D}.badge--price{background:#FEF3C7;color:#92400E}.badge--removed{background:#FEE2E2;color:#991B1B}.badge--sold{background:#DBEAFE;color:#1D4ED8}.badge--paused{background:#F3F4F6;color:#374151}
.lock-blk{background:linear-gradient(135deg,#0B1F3A,#16375E);border-radius:8px;padding:24px 18px;text-align:center;color:#fff;margin-top:8px}
.lock-blk__icon{font-size:1.75rem;margin-bottom:8px}
.lock-blk__ttl{font-size:.9rem;font-weight:800;margin-bottom:7px}
.lock-blk__txt{font-size:.79rem;color:rgba(255,255,255,.65);margin-bottom:14px}
.lock-blk__btn{display:inline-block;padding:9px 20px;background:linear-gradient(90deg,#C8872B,#E09A35);color:#fff;font-weight:700;font-size:.78rem;border-radius:7px;text-decoration:none}
.ung-blk{background:#fff;margin-top:8px;overflow:hidden}
.ung-blk__hdr{background:#F1F5F9;padding:10px 16px;font-size:.8rem;font-weight:700;color:#374151;border-top:3px solid #94A3B8;border-bottom:1px solid #E5E7EB}
.ung-blk__body{padding:12px 16px}
.meth-blk{background:#F8FAFC;border-top:3px solid #0B1F3A;padding:16px 18px;margin-top:8px;break-inside:avoid}
.meth-blk__eyebrow{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#94A3B8;margin-bottom:3px}
.meth-blk__title{font-size:.88rem;font-weight:800;color:#0B1F3A;margin-bottom:10px}
.meth-blk__items{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.mi{border-left:3px solid #0B1F3A;padding:6px 9px;background:rgba(11,31,58,.03);border-radius:0 5px 5px 0}
.mi__t{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:#0B1F3A;margin-bottom:3px}
.mi p{font-size:.76rem;color:#475569;line-height:1.5}
.concl{background:linear-gradient(140deg,#0B1F3A,#16375E);color:#fff;padding:18px;margin-top:8px;break-inside:avoid}
.concl__eyebrow{font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.1em;color:#C8872B;margin-bottom:3px}
.concl__title{font-size:.9rem;font-weight:800;color:#fff;margin-bottom:10px}
.concl__grid{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.concl__row{display:flex;gap:8px;padding:7px 9px;background:rgba(255,255,255,.06);border-radius:5px;align-items:baseline}
.concl__k{font-size:.72rem;color:rgba(255,255,255,.5);min-width:100px;flex-shrink:0}
.concl__v{font-size:.8rem;font-weight:600;color:#fff;flex:1}
.concl__text{font-size:.79rem;color:rgba(255,255,255,.7);line-height:1.6;margin-top:10px;padding-top:9px;border-top:1px solid rgba(255,255,255,.1)}
.doc-ftr{background:#0B1F3A;color:rgba(255,255,255,.5);padding:16px 18px;display:flex;align-items:center;gap:12px;margin-top:8px}
.doc-ftr__logo{width:24px;height:24px;object-fit:contain;border-radius:4px;opacity:.65;flex-shrink:0}
.doc-ftr__right{flex:1}
.doc-ftr__brand{font-size:.76rem;font-weight:700;color:rgba(255,255,255,.72);margin-bottom:3px}
.doc-ftr__disc{font-size:.67rem;line-height:1.5}
.doc-ftr__gen{margin-top:4px;font-size:.59rem;opacity:.4}
@media print{
  *{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}
  @page{size:A4 portrait;margin:16mm 16mm 18mm}
  @page{@bottom-center{content:"Página " counter(page) " de " counter(pages);font-size:9pt;font-family:Inter,sans-serif;color:#94A3B8}}
  body{background:#fff!important;padding-top:40px;padding-bottom:32px}
  .tb{display:none!important}
  .doc{max-width:100%;padding:0}
  .tbl tbody tr{break-inside:avoid;page-break-inside:avoid}
  .grp__hdr{break-after:avoid;page-break-after:avoid}
  .chart-block{break-inside:avoid;page-break-inside:avoid}
  .stat-box,.sqm-blk,.opp-sec{break-inside:avoid}
  .two-col{break-inside:avoid}
  .concl,.meth-blk{break-inside:avoid}
  .sec__title{break-after:avoid}
  .cover{break-after:page;page-break-after:page}
  .kpi-grid{break-inside:avoid}
}`;

  var allOpps = ds.active.filter(function(i) {
    var g2 = visibleGroups.find(function(g) { return normalizeGroupKey(i.groupKey) === g.key; });
    return g2 && g2.count >= 2 && g2.median && ((Number(i.priceCurrent) - g2.median) / g2.median) * 100 <= -8;
  });

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>${esc(title)} — ${esc(company)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>

<!-- CABEÇALHO FIXO — repete em todas as páginas no PDF -->
<div class="ph">
  ${logo ? '<img src="' + logo + '" class="ph__logo" alt="' + esc(company) + '">' : ''}
  <span class="ph__company">${esc(company)}</span>
  <span class="ph__sep">·</span>
  <span class="ph__title">${esc(title)}</span>
  <span class="ph__date">${dateStr}</span>
</div>

<!-- RODAPÉ FIXO — repete em todas as páginas no PDF -->
<div class="pf">
  <span class="pf__disc">Laudo gerado automaticamente com base em amostra de mercado. Finalidade comparativa — não substitui PTAM, laudo pericial ou avaliação técnica formal (ABNT NBR 14653).</span>
</div>

<div class="tb">
  <span class="tb__brand">📄 ${esc(company)} — PDF A4 Cliente</span>
  <button class="tb__btn" onclick="window.print()">⬇ Salvar como PDF (A4)</button>
  <button class="tb__close" onclick="window.close()">Fechar</button>
</div>

<div class="doc">

  <!-- CAPA -->
  <div class="cover">
    <div class="cover__top">
      ${logo ? '<img src="' + logo + '" class="cover__logo" alt="' + esc(company) + '">' : ''}
      <div>
        <div class="cover__company">${esc(company)}</div>
        <div class="cover__tag">Pesquisa de Mercado Imobiliário · Relatório A4</div>
      </div>
    </div>
    <div class="cover__title">${esc(title)}</div>
    ${groups.length ? '<div class="cover__conjunto">' + esc(groups.map(function(g){return g.title;}).slice(0,3).join(' · ') + (groups.length > 3 ? ' +' + (groups.length-3) + ' conjuntos' : '')) + '</div>' : ''}
    <div class="cover__grid">
      <div>
        <div class="cover__meta-row"><span class="cover__meta-k">Data de emissão</span><span class="cover__meta-v">${dateStr}</span></div>
        ${clientName  ? '<div class="cover__meta-row"><span class="cover__meta-k">Cliente</span><span class="cover__meta-v">' + esc(clientName) + '</span></div>' : ''}
        ${analystName ? '<div class="cover__meta-row"><span class="cover__meta-k">Responsável</span><span class="cover__meta-v">' + esc(analystName) + '</span></div>' : ''}
      </div>
      <div>
        ${firstDate ? '<div class="cover__meta-row"><span class="cover__meta-k">Período</span><span class="cover__meta-v">' + formatDate(firstDate) + ' — ' + formatDate(lastDate || firstDate) + '</span></div>' : ''}
        <div class="cover__meta-row"><span class="cover__meta-k">Total de imóveis</span><span class="cover__meta-v">${items.length} imóve${items.length === 1 ? 'l' : 'is'}</span></div>
        <div class="cover__meta-row"><span class="cover__meta-k">Conjuntos</span><span class="cover__meta-v">${groups.length} comparáve${groups.length === 1 ? 'l' : 'is'}</span></div>
      </div>
    </div>
    <div class="cover__summary">
      <div class="cover__summary-ttl">Resumo executivo</div>
      ${summaryText}
    </div>
  </div>

  <!-- KPIs + INDICADORES -->
  <div class="sec sec--navy">
    <div class="sec__eyebrow">Visão geral da amostra</div>
    <div class="sec__title">Resumo executivo</div>
    <div class="kpi-grid kpi-grid--6" style="margin-bottom:12px">
      ${kpi(items.length.toString(), 'Total amostra')}
      ${kpi(ds.active.length.toString(), 'Ativos')}
      ${kpi(ds.sold.length.toString(), 'Vendidos')}
      ${kpi(ds.removed.length.toString(), 'Removidos')}
      ${kpi(groups.length.toString(), 'Conjuntos')}
      ${kpi(ds.withArea.toString(), 'Com m²')}
    </div>
    <div class="two-col">
      <div><div style="font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#94A3B8;margin-bottom:6px">Preços — amostra completa</div><div class="ind-rows">
        ${deprRate > 0 && ds.median ? ir('Mediana c/ depreciação de ' + deprRate + '%', formatCurrency(ds.median * (1 - deprRate / 100)), 'hl') : ''}
        ${ir('Mediana geral', ds.median ? formatCurrency(ds.median) : '—', 'hl')}
        ${ir('P25 — piso da faixa justa', ds.p25 ? formatCurrency(ds.p25) : '—', 'gold')}
        ${ir('P75 — teto da faixa justa', ds.p75 ? formatCurrency(ds.p75) : '—', 'gold')}
        ${ir('Mínimo captado', ds.min ? formatCurrency(ds.min) : '—')}
        ${ir('Máximo captado', ds.max ? formatCurrency(ds.max) : '—')}
        ${ir('Amplitude total', ds.amplitude ? formatCurrency(ds.amplitude) : '—')}
      </div></div>
      <div><div style="font-size:.57rem;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#0369A1;margin-bottom:6px">Preço por m² — ${ds.sqmArr.length} imóve${ds.sqmArr.length === 1 ? 'l' : 'is'} com área</div>
      ${ds.sqmArr.length >= 2 ? '<div class="ind-rows">'
        + ir('Mediana R$/m²', formatCurrency(ds.sqmMedian) + '/m²', 'blue')
        + ir('P25 R$/m²', formatCurrency(ds.sqmP25) + '/m²')
        + ir('P75 R$/m²', formatCurrency(ds.sqmP75) + '/m²')
        + ir('Mínimo R$/m²', formatCurrency(ds.sqmMin) + '/m²')
        + ir('Máximo R$/m²', formatCurrency(ds.sqmMax) + '/m²')
        + (deprRate > 0 ? ir('Taxa de depreciação', deprRate + '%') : '')
        + '</div>'
        : '<div style="font-size:.78rem;color:#94A3B8;padding:8px 0">Nenhum imóvel com área informada.</div>'}
      </div>
    </div>
  </div>

  <!-- GRÁFICOS -->
  ${overallBoxPlot || sqmBoxPlot ? '<div class="sec sec--info"><div class="sec__eyebrow">Análise visual</div><div class="sec__title">Distribuição de preços</div><div class="two-col">'
    + (overallBoxPlot ? '<div class="chart-block"><div class="chart-lbl">Preços — faixa P25–P75 em azul · mediana em navy · pontos = imóveis</div>' + overallBoxPlot + '</div>' : '<div></div>')
    + (sqmBoxPlot ? '<div class="chart-block"><div class="chart-lbl">R$/m² — distribuição dos imóveis com área informada</div>' + sqmBoxPlot + '</div>' : '<div></div>')
    + '</div></div>' : ''}

  ${timelineSvg ? '<div class="sec sec--info" style="margin-top:0"><div class="chart-block" style="margin-top:0"><div class="chart-lbl">Linha do tempo — registros da amostra por data de captação</div>' + timelineSvg + '</div></div>' : ''}

  <!-- OPORTUNIDADES GERAIS -->
  ${allOpps.length ? '<div class="sec sec--green"><div class="sec__eyebrow">Destaques de mercado</div><div class="sec__title">Oportunidades identificadas na amostra</div>'
    + '<div class="opp-sec"><div class="opp-sec__ttl">✅ Imóveis com preço abaixo da faixa de mercado do respectivo conjunto</div>'
    + allOpps.slice(0, 8).map(function(i) {
        var g2 = visibleGroups.find(function(g) { return normalizeGroupKey(i.groupKey) === g.key; });
        var d2 = g2 ? ((Number(i.priceCurrent) - g2.median) / g2.median) * 100 : 0;
        return '<div class="opp-item"><span class="opp-item__n">' + esc(i.title) + '</span><span class="opp-item__p">' + formatCurrency(i.priceCurrent) + '</span><span class="opp-item__d">' + formatPercent(d2) + ' vs mediana · ' + esc(g2 ? g2.title : '') + '</span></div>';
      }).join('')
    + '</div></div>' : ''}

  <!-- CONJUNTOS -->
  ${visibleGroups.map(groupSectionA4).join('')}
  ${lockHtml}
  ${ungroupedHtml}

  <!-- METODOLOGIA -->
  <div class="meth-blk">
    <div class="meth-blk__eyebrow">Informações técnicas</div>
    <div class="meth-blk__title">Metodologia</div>
    <div class="meth-blk__items">
      <div class="mi"><div class="mi__t">Base de dados</div><p>Pesquisa de mercado com ${items.length} imóve${items.length === 1 ? 'l' : 'is'} em ${groups.length} conjunto${groups.length === 1 ? '' : 's'} comparáve${groups.length === 1 ? 'l' : 'is'} por perfil e localização.</p></div>
      <div class="mi"><div class="mi__t">Cálculo estatístico</div><p>Mediana, quartis P25 e P75, mínimo, máximo e amplitude calculados sobre imóveis ativos e com preço alterado.</p></div>
      <div class="mi"><div class="mi__t">Preço por m²</div><p>Calculado para imóveis com área privativa informada, permitindo comparação equalizada por tamanho.</p></div>
      <div class="mi"><div class="mi__t">Finalidade e limitações</div><p>Uso comparativo e informativo. <strong>Não substitui PTAM, laudo pericial ou avaliação técnica formal (ABNT NBR 14653).</strong></p></div>
    </div>
  </div>

  <!-- CONCLUSÃO -->
  <div class="concl">
    <div class="concl__eyebrow">Análise final</div>
    <div class="concl__title">Conclusão executiva</div>
    <div class="concl__grid">
      ${deprRate > 0 && ds.median ? '<div class="concl__row"><span class="concl__k">Mediana c/ depreciação de ' + deprRate + '%</span><span class="concl__v">' + formatCurrency(ds.median * (1 - deprRate / 100)) + '</span></div>' : ''}
      ${ds.median ? '<div class="concl__row"><span class="concl__k">Mediana de mercado</span><span class="concl__v">' + formatCurrency(ds.median) + '</span></div>' : ''}
      ${ds.p25 && ds.p75 ? '<div class="concl__row"><span class="concl__k">Faixa justa (P25–P75)</span><span class="concl__v">' + formatCurrency(ds.p25) + ' a ' + formatCurrency(ds.p75) + '</span></div>' : ''}
      ${ds.sqmMedian ? '<div class="concl__row"><span class="concl__k">Mediana R$/m²</span><span class="concl__v">' + formatCurrency(ds.sqmMedian) + '/m²</span></div>' : ''}
      <div class="concl__row"><span class="concl__k">Amostra</span><span class="concl__v">${items.length} imóve${items.length === 1 ? 'l' : 'is'} · ${ds.active.length} ativo${ds.active.length === 1 ? '' : 's'}</span></div>
      ${allOpps.length ? '<div class="concl__row"><span class="concl__k">Oportunidades</span><span class="concl__v">' + allOpps.length + ' imóve' + (allOpps.length === 1 ? 'l' : 'is') + ' abaixo da faixa</span></div>' : ''}
      ${firstDate ? '<div class="concl__row"><span class="concl__k">Período da amostra</span><span class="concl__v">' + formatDate(firstDate) + ' — ' + formatDate(lastDate || firstDate) + '</span></div>' : ''}
    </div>
    <div class="concl__text">Os imóveis dentro da faixa P25–P75 estão alinhados ao mercado local. Imóveis abaixo do P25 representam oportunidade de negociação. Imóveis acima do P75 exigem justificativa por localização, acabamento ou diferenciais específicos. Este documento tem finalidade comparativa e mercadológica — para decisões de compra, venda ou avaliação formal, consulte um profissional habilitado (CRECI / CREA).</div>
  </div>

  <!-- RODAPÉ VISUAL -->
  <div class="doc-ftr">
    ${logo ? '<img src="' + logo + '" class="doc-ftr__logo" alt="' + esc(company) + '">' : ''}
    <div class="doc-ftr__right">
      <div class="doc-ftr__brand">${esc(company)}</div>
      <div class="doc-ftr__disc">Laudo gerado automaticamente com base em amostra de mercado. Os dados apresentados têm finalidade informativa e comparativa, não substituindo avaliação técnica formal, PTAM ou laudo pericial nos termos aplicáveis.</div>
      <div class="doc-ftr__gen">Gerado com Radar de Imóveis · ${dateStr}</div>
    </div>
  </div>

</div>
</body>
</html>`;
}
