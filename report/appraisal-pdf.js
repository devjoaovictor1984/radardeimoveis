/* ═══════════════════════════════════════════════════════════
   report/appraisal-pdf.js — HTML do Laudo de Avaliação (v2)
   Recebe o modelo de appraisal-lib.js (comparáveis já sanitizados,
   números do valuation-engine) e devolve um documento completo,
   exibido por report/client.html.

   O texto NUNCA recalcula nada: tudo vem de model.valuation, para
   que painel, memória de cálculo e PDF sejam sempre idênticos.
   ═══════════════════════════════════════════════════════════ */

import { qrSvg } from './qr.js';

const TONE_TEXT = {
  above: 'O valor pretendido está acima da faixa de mercado observada. Imóveis acima da faixa tendem a demorar mais para vender.',
  below: 'O valor pretendido está abaixo da faixa de mercado observada. Há espaço para ajustar o preço para cima.',
  range: 'O valor pretendido está dentro da faixa de mercado observada para imóveis semelhantes.',
};

const SOURCE_NOTE = {
  manual: 'definido pelo profissional',
  paired: 'desconto médio observado em vendas pareadas (anúncio → venda do mesmo imóvel)',
  offer_depr: 'mesma depreciação aplicada aos anúncios',
  none: 'sem desconto de negociação informado',
};

/**
 * @param {{ model: object, branding?: object, edition?: null | {
 *   kind: 'trial'|'premium', reportId: string, issuedAt: string, verifyUrl: string } }} args
 *   edition: laudo registrado no Firestore (número verificável). 'trial' = Free
 *   verificado: sai completo, mas com marca d'água em todas as páginas.
 */
export function buildAppraisalDocument({ model, branding = {}, edition = null }) {
  const company = String(branding.companyName || '').trim() || 'Radar de Imóveis';
  const isTrial = model.canPrint && edition?.kind === 'trial';
  const logo = branding.logoBase64 || '';
  const generated = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long' }).format(new Date(model.generatedAt));
  const { subject, valuation: v } = model;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(model.title)}${model.ownerName ? ` — ${esc(model.ownerName)}` : ''}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body class="${model.canPrint ? '' : 'print-locked'}${isTrial ? ' edition-trial' : ''}">
  ${isTrial ? '<div class="watermark" aria-hidden="true"><span>Versão gratuita · Radar de Imóveis</span></div>' : ''}
  <div class="toolbar no-print">
    <div class="toolbar__info">
      <strong>Avaliação mercadológica${model.canPrint ? '' : ' · Prévia do plano gratuito'}${edition?.reportId && model.canPrint ? ` · nº ${esc(edition.reportId)}` : ''}</strong>
      <span>${model.canPrint
        ? (isTrial
          ? 'Laudo do plano gratuito (com marca d\'água). No diálogo, escolha "Salvar como PDF".'
          : 'Confira os dados antes de salvar. No diálogo, escolha "Salvar como PDF".')
        : `Prévia calculada com ${model.cards.length} comparáve${model.cards.length === 1 ? 'l' : 'is'}. Salvar o laudo é exclusivo do plano Premium.`}</span>
    </div>
    <div class="toolbar__actions">
      ${model.canPrint
        ? '<button type="button" class="btn btn--primary" data-radar-action="print">Salvar PDF</button>'
        : '<button type="button" class="btn btn--primary" data-radar-action="upgrade">🔒 Salvar PDF · Premium</button>'}
      <button type="button" class="btn" data-radar-action="close">Fechar</button>
    </div>
  </div>

  <main class="doc">
    ${renderCover(model, { company, logo, generated })}

    ${renderSubject(subject)}
    ${renderFindings(subject.findings)}
    ${subject.observations ? `
    <section class="observations">
      <strong>⚠ Observações importantes</strong>
      <p>${esc(subject.observations)}</p>
    </section>` : ''}

    ${v.ok ? renderValue(model) : renderNoValue(v)}
    ${v.ok ? renderEvidenceStrip(v) : ''}
    ${v.ok ? renderMethod(model) : ''}
    ${v.ok ? renderStatsTable(v) : ''}
    ${v.ok && v.method === 'sqm' ? renderSqmChart(model) : ''}
    ${v.ok ? renderStrategy(model) : ''}

    ${model.soldCards.length ? `
    <section class="section">
      <h2 class="section__title"><span class="dot dot--sold"></span>Comparáveis efetivamente vendidos</h2>
      <p class="section__note">Valores efetivos de negociação. Não recebem fator oferta nem margem de negociação.</p>
      <div class="grid">${model.soldCards.map(renderCard).join('')}</div>
    </section>` : ''}

    ${model.offerCards.length ? `
    <section class="section">
      <h2 class="section__title"><span class="dot dot--offer"></span>Comparáveis em oferta</h2>
      <p class="section__note">Preços pedidos em anúncios de imóveis semelhantes${v.ok && v.mode === 'sold' ? ' — referência complementar, fora do valor estimado' : ''}.</p>
      <div class="grid">${model.offerCards.map(renderCard).join('')}</div>
    </section>` : ''}

    ${model.otherCards.length ? `
    <section class="section">
      <h2 class="section__title"><span class="dot dot--other"></span>Desconsiderados</h2>
      <div class="grid">${model.otherCards.map(renderCard).join('')}</div>
    </section>` : ''}

    ${model.lockedCount ? renderLocked(model.lockedCount) : ''}
    ${v.ok ? renderFactors(model) : ''}
    ${renderLimitations(model)}
    ${renderProfessional(model)}
    ${model.canPrint ? renderVerification(edition) : ''}

    <footer class="doc-footer">
      ${model.brokerName ? `<div class="doc-footer__cta">Dúvidas sobre este estudo? Fale com <strong>${esc(model.brokerName)}</strong>.</div>` : ''}
      <div class="doc-footer__legal">Estudo de apoio à avaliação mercadológica pelo Método Comparativo Direto de Dados de Mercado, elaborado com ofertas e transações cadastradas pelo profissional responsável. Referências consultadas: Resolução COFECI nº 1.066/2007, Ato Normativo COFECI nº 001/2011 e ABNT NBR 14653-1/-2. Este documento não constitui, por si só, Parecer Técnico de Avaliação Mercadológica (PTAM) nem laudo de avaliação nos termos da NBR 14653, e não atribui grau de fundamentação ou de precisão normativo.</div>
      <div class="doc-footer__brand">${esc(company)}${isTrial ? ' · Gerado com Radar de Imóveis, plano gratuito' : ''}</div>
    </footer>
  </main>
</body>
</html>`;
}

/** Número do laudo + QR: quem recebe confere a autenticidade na página pública. */
function renderVerification(edition) {
  if (!edition?.reportId) return '';
  const when = edition.issuedAt
    ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(edition.issuedAt))
    : '';
  const shortUrl = String(edition.verifyUrl || '').replace(/^https?:\/\//, '');
  return `
    <section class="verify">
      <div class="verify__qr">${qrSvg(edition.verifyUrl, { title: `Verificar laudo ${edition.reportId}` })}</div>
      <div class="verify__text">
        <span class="verify__label">Laudo nº</span>
        <strong class="verify__id">${esc(edition.reportId)}</strong>
        ${when ? `<span>Emitido em ${esc(when)}</span>` : ''}
        <span>Confira a autenticidade em <strong>${esc(shortUrl)}</strong> ou aponte a câmera para o código.</span>
      </div>
    </section>`;
}

/** Capa: quem recebe, quem elaborou e o volume de trabalho por trás do número. */
function renderCover(model, { company, logo, generated }) {
  const w = model.workSummary || {};
  const v = model.valuation;
  const period = w.periodFrom
    ? (w.periodFrom === w.periodTo ? formatDate(w.periodFrom) : `${formatDate(w.periodFrom)} a ${formatDate(w.periodTo)}`)
    : '—';
  const stat = (value, label, tone = '') => `<div class="cover__stat${tone ? ` cover__stat--${tone}` : ''}"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`;
  const author = model.brokerName || company;
  return `
<section class="cover">
  <div class="cover__top">
    <div class="brand brand--cover">
      ${logo ? `<img class="brand__logo" src="${esc(logo)}" alt="">` : ''}
      <span class="brand__name">${esc(company)}</span>
    </div>
    <span class="cover__badge">Método comparativo de mercado</span>
  </div>

  <h1 class="cover__title">${esc(model.title)}</h1>
  ${model.subject?.label || model.subject?.title ? `<div class="cover__subject">${esc(model.subject.label || model.subject.title)}</div>` : ''}

  <div class="cover__people">
    <div class="cover__person">
      <span class="cover__role">Preparado para</span>
      <strong class="cover__name">${esc(model.ownerName || 'Proprietário')}</strong>
    </div>
    <div class="cover__person cover__person--author">
      <span class="cover__role">Elaborado por</span>
      <strong class="cover__name">${esc(author)}</strong>
      <span class="cover__meta">${[model.brokerCreci ? `CRECI ${model.brokerCreci}` : '', model.brokerName && company !== 'Radar de Imóveis' ? company : ''].filter(Boolean).map(esc).join(' · ')}</span>
    </div>
  </div>

  <div class="cover__stats">
    ${stat(String(w.analyzed || 0), `imóve${w.analyzed === 1 ? 'l analisado' : 'is analisados'}`)}
    ${stat(String(w.sold || 0), `venda${w.sold === 1 ? ' efetivada' : 's efetivadas'}`, 'sold')}
    ${stat(String(w.offers || 0), `anúncio${w.offers === 1 ? '' : 's'} de mercado`, 'offer')}
    ${stat(String(w.valid || 0), 'no cálculo final')}
    ${w.neighborhoods ? stat(String(w.neighborhoods), `bairro${w.neighborhoods === 1 ? '' : 's'} pesquisado${w.neighborhoods === 1 ? '' : 's'}`) : ''}
  </div>

  <div class="cover__foot">
    <span><b>Data de referência</b> ${esc(formatDate(model.referenceDate))}</span>
    <span><b>Período dos dados</b> ${esc(period)}</span>
    ${v?.ok ? `<span><b>Metodologia</b> ${esc(v.modeLabel)}</span>` : ''}
    <span><b>Emitido em</b> ${esc(generated)}</span>
  </div>
</section>
${model.message ? `<p class="cover__message">${esc(model.message)}</p>` : ''}`;
}

function renderSubject(subject) {
  const place = [subject.condoName, subject.neighborhood, subject.city].filter(Boolean).join(' · ');
  const specs = [
    subject.area ? `${formatArea(subject.area)} m²${subject.areaTypeLabel ? ` (${subject.areaTypeLabel.toLowerCase()})` : ''}` : '',
    subject.bedrooms ? `${subject.bedrooms} ${subject.bedrooms === 1 ? 'quarto' : 'quartos'}` : '',
    subject.bathrooms ? `${subject.bathrooms} ${subject.bathrooms === 1 ? 'banheiro' : 'banheiros'}` : '',
    subject.parking ? `${subject.parking} ${subject.parking === 1 ? 'vaga' : 'vagas'}` : '',
  ].filter(Boolean);

  return `
<section class="subject">
  <div class="subject__photo${subject.photo ? '' : ' subject__photo--empty'}">
    ${subject.photo ? `<img src="${esc(subject.photo)}" alt="">` : '<span>Sem foto</span>'}
    <span class="subject__tag">Imóvel avaliando</span>
  </div>
  <div class="subject__body">
    <h2 class="subject__title">${esc(subject.label || subject.title)}</h2>
    ${subject.label ? `<div class="subject__type">${esc(subject.title)}</div>` : ''}
    ${place ? `<div class="subject__place">${esc(place)}</div>` : ''}
    ${specs.length ? `<div class="specs">${specs.map((s) => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
    ${subject.description ? `<p class="subject__desc">${esc(subject.description)}</p>` : ''}
  </div>
</section>`;
}

function primaryLabel(v) {
  const n = v.primaryStats.count;
  if (v.mode === 'sold') return `${n} venda${n === 1 ? '' : 's'} efetivada${n === 1 ? '' : 's'}`;
  if (v.mode === 'offer') return `${n} oferta${n === 1 ? '' : 's'}`;
  return `${n} comparáveis (vendas + ofertas tratadas)`;
}

function renderValue(model) {
  const { valuation: v, subject, askingPosition } = model;
  return `
<section class="value">
  <div class="value__main">
    <div class="value__label">Valor de mercado estimado</div>
    <div class="value__amount">${money(v.marketValue)}</div>
    ${v.method === 'sqm' && subject.area ? `<div class="value__sub">${money(v.marketValue / subject.area)}/m² · ${esc(v.modeLabel)}</div>` : `<div class="value__sub">${esc(v.modeLabel)}</div>`}
    <span class="confidence confidence--${v.quality.level}" title="${esc(v.quality.hint)}">${esc(v.quality.label)} · ${esc(primaryLabel(v))}</span>
  </div>
  <div class="value__side">
    ${kv('Faixa de mercado observada', range(v.rangeLow, v.rangeHigh))}
    ${v.offerTreatedReference ? kv(`Anúncios depreciados (−${pct(v.offerFactor.discountPct)})`, money(v.offerTreatedReference)) : ''}
    ${v.offerReference ? kv('Referência dos preços pedidos', money(v.offerReference)) : ''}
    ${v.soldReference ? kv('Referência das vendas (complementar)', money(v.soldReference)) : ''}
    ${kv('Preço estratégico de anúncio', money(v.strategy.listingPrice))}
    ${v.repairCost > 0 ? kv('Reformas apontadas', `− ${money(v.repairCost)}`) : ''}
    ${subject.askingPrice ? kv('Valor pretendido pelo proprietário', money(subject.askingPrice)) : ''}
  </div>
</section>
${askingPosition ? `
<section class="asking asking--${askingPosition.tone}">
  <strong>${esc(askingPosition.label)} (${signed(askingPosition.deviation)} vs. valor estimado)</strong>
  <span>${esc(TONE_TEXT[askingPosition.tone])}</span>
</section>` : ''}`;
}

function renderNoValue(v) {
  return `
<section class="asking asking--above">
  <strong>Sem base para estimar o valor</strong>
  <span>${esc((v.warnings || [])[0] || 'Adicione comparáveis com valor (e de preferência área) para gerar a estimativa.')}</span>
</section>`;
}

function renderEvidenceStrip(v) {
  const unit = v.method === 'sqm' ? '/m²' : '';
  const diff = v.groupDifferencePct;
  return `
<section class="evidence">
  <div class="evidence__cell evidence__cell--sold">
    <span>Vendidos válidos · ${v.soldStats.count}</span>
    <strong>${v.soldStats.count ? `${money(v.soldStats.median)}${unit}` : '—'}</strong>
    <small>mediana do valor efetivo</small>
  </div>
  <div class="evidence__cell evidence__cell--offer">
    <span>Anunciados válidos · ${v.offerStats.count}</span>
    ${v.offerStats.count && v.offerFactor.factor !== 1
      ? `<strong>${money(v.offerTreatedStats.median)}${unit}</strong>
    <small class="evidence__dep">mediana depreciada (−${pct(v.offerFactor.discountPct)})</small>
    <small>mediana anunciada ${money(v.offerStats.median)}${unit}</small>`
      : `<strong>${v.offerStats.count ? `${money(v.offerStats.median)}${unit}` : '—'}</strong>
    <small>mediana anunciada</small>`}
  </div>
  <div class="evidence__cell">
    <span>Diferença entre grupos</span><strong>${diff === null ? '—' : signed(diff)}</strong>
    <small>Ofertas vs. vendas (não é desconto de negociação)</small>
  </div>
  <div class="evidence__cell">
    <span>Desconto observado</span><strong>${v.paired.count ? pct(v.paired.discountPct) : '—'}</strong>
    <small>${v.paired.count ? `${v.paired.count} par${v.paired.count === 1 ? '' : 'es'} anúncio → venda` : 'Sem vendas pareadas'}</small>
  </div>
</section>`;
}

function renderMethod(model) {
  const v = model.valuation;
  return `
<section class="section">
  <h2 class="section__title">Metodologia e memória de cálculo</h2>
  <p class="method-text">${esc(v.narrative)}</p>
  <div class="method-meta">
    <span><strong>Modalidade:</strong> ${esc(v.modeLabel)}${v.requestedMode === 'auto' ? ' (seleção automática)' : ''}</span>
    <span><strong>Método:</strong> ${v.method === 'sqm' ? 'mediana do valor unitário × área de referência' : 'mediana dos valores totais'}</span>
  </div>
  ${v.modeReason ? `<p class="section__note">${esc(v.modeReason)}</p>` : ''}
  <ol class="steps">${v.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
  ${v.warnings.length ? `<div class="alerts"><strong>Alertas da amostra</strong><ul>${v.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
</section>`;
}

function renderStatsTable(v) {
  const unitLabel = v.method === 'sqm' ? 'Valor por m²' : 'Valor total';
  const row = (label, a, b, fmt = money) => `<tr><th>${label}</th><td>${a.count ? fmt(a) : '—'}</td><td>${b.count ? fmt(b) : '—'}</td></tr>`;
  const s = v.soldStats;
  const o = v.offerStats;
  const sp = v.soldPriceStats || { count: 0 };
  const op = v.offerPriceStats || { count: 0 };
  return `
<section class="section">
  <h2 class="section__title">Estatísticas separadas</h2>
  <table class="stats">
    <thead><tr><th></th><th class="th-sold">Vendidos</th><th class="th-offer">Anunciados</th></tr></thead>
    <tbody>
      <tr><th>Quantidade válida</th><td>${s.count}</td><td>${o.count}</td></tr>
      ${row('Mediana dos valores totais', sp, op, (x) => money(x.median))}
      ${row(`${unitLabel} — mediana`, s, o, (x) => money(x.median))}
      ${row(`${unitLabel} — P25`, s, o, (x) => money(x.p25))}
      ${row(`${unitLabel} — P75`, s, o, (x) => money(x.p75))}
      ${row(`${unitLabel} — mínimo`, s, o, (x) => money(x.min))}
      ${row(`${unitLabel} — máximo`, s, o, (x) => money(x.max))}
      ${row('Amplitude', s, o, (x) => money(x.amplitude))}
      ${row('Dispersão (P75 − P25) / mediana', s, o, (x) => pct(x.iqrRatio * 100))}
      ${row('Coeficiente de variação', s, o, (x) => pct(x.cv * 100))}
      ${v.offerFactor.factor !== 1 ? `<tr><th>${unitLabel} tratado (× fator oferta) — mediana</th><td>não se aplica</td><td>${v.offerTreatedStats.count ? money(v.offerTreatedStats.median) : '—'}</td></tr>` : ''}
    </tbody>
  </table>
  <p class="section__note">Percentis por interpolação linear entre postos (mesmo método de PERCENTIL.INC). A faixa P25–P75 descreve a amostra e não é um intervalo de confiança estatístico.</p>
</section>`;
}

function renderSqmChart(model) {
  const v = model.valuation;
  const factor = v.offerFactor.factor;
  const rows = model.cards
    .filter((c) => c.unitUsed > 0 && (c.kind === 'sold' || c.kind === 'offer'))
    .map((c) => ({ ...c, value: c.unitUsed }))
    .sort((a, b) => a.value - b.value);
  if (rows.length < 2) return '';
  const max = Math.max(...rows.map((r) => r.value)) * 1.08;
  const p = (value) => Math.max(2, Math.min(100, (value / max) * 100)).toFixed(1);
  return `
<section class="section chart">
  <h2 class="section__title">Valor do m² dos comparáveis</h2>
  <div class="chart__rows">
    ${rows.map((c) => `
    <div class="chart__row${c.eligible ? '' : ' chart__row--out'}">
      <span class="chart__code">${esc(c.code)}</span>
      <div class="chart__track">
        <div class="chart__bar chart__bar--${c.kind}" style="width:${p(c.value)}%"></div>
        ${v.soldStats.count ? `<div class="chart__median chart__median--sold" style="left:${p(v.soldStats.median)}%"></div>` : ''}
        ${v.offerStats.count ? `<div class="chart__median chart__median--offer" style="left:${p(v.offerStats.median)}%"></div>` : ''}
      </div>
      <span class="chart__value">${money(c.value)}</span>
    </div>`).join('')}
  </div>
  <div class="chart__legend">
    <span><i class="sw sw--sold"></i>Vendido</span>
    <span><i class="sw sw--offer"></i>Anunciado</span>
    ${v.soldStats.count ? `<span><i class="ln ln--sold"></i>Mediana vendidos ${money(v.soldStats.median)}/m²</span>` : ''}
    ${v.offerStats.count ? `<span><i class="ln ln--offer"></i>Mediana anunciados ${money(v.offerStats.median)}/m²${factor !== 1 ? ' (sem fator)' : ''}</span>` : ''}
    <span class="chart__muted">Barras claras: fora do cálculo</span>
  </div>
</section>`;
}

function renderStrategy(model) {
  const v = model.valuation;
  const st = v.strategy;
  return `
<section class="section strategy">
  <h2 class="section__title">Estratégia comercial</h2>
  <div class="strategy__grid">
    ${kvLight('Valor de mercado estimado', money(v.marketValue))}
    ${kvLight('Valor pretendido de fechamento', money(st.targetClose))}
    ${kvLight('Margem de negociação esperada', `${pct(st.discountPct)} (${SOURCE_NOTE[st.discountSource]})`)}
    ${kvLight('Preço estratégico de anúncio', money(st.listingPrice), true)}
  </div>
  <p class="section__note">${st.listingSource === 'manual'
    ? 'Preço de anúncio definido pelo profissional, considerando o valor estimado, a concorrência e a estratégia comercial.'
    : `Preço estratégico = valor pretendido de fechamento ÷ (1 − margem esperada) = ${money(st.targetClose)} ÷ (1 − ${pct(st.discountPct)}).`}
  A margem não altera o valor de mercado e nunca é aplicada sobre preços de vendas já realizadas.</p>
</section>`;
}

function renderFactors(model) {
  const v = model.valuation;
  const adjusted = model.cards.filter((c) => c.adjFactor !== 1 && c.eligible);
  const offerApplied = v.offerFactor.factor !== 1 && v.mode !== 'sold';
  if (!adjusted.length && !offerApplied) return '';
  return `
<section class="section">
  <h2 class="section__title">Fatores aplicados</h2>
  <table class="stats stats--factors">
    <thead><tr><th>Fator</th><th>Valor</th><th>Aplicado sobre</th><th>Fundamentação</th></tr></thead>
    <tbody>
      ${offerApplied ? `<tr><td>Fator oferta</td><td>${factorFmt(v.offerFactor.factor)}</td><td>Somente ofertas</td><td>${esc(v.offerFactor.label)}</td></tr>` : ''}
      ${adjusted.map((c) => `<tr><td>Homogeneização · comparável ${esc(c.code)}</td><td>${factorFmt(c.adjFactor)}</td><td>${c.kind === 'sold' ? 'Venda' : 'Oferta'}</td><td>${esc(c.adjReason)}</td></tr>`).join('')}
    </tbody>
  </table>
</section>`;
}

function renderLimitations(model) {
  const v = model.valuation;
  const items = [...(v.limitations || [])];
  if (model.excludedCount) items.unshift(`${model.excludedCount} comparáve${model.excludedCount === 1 ? 'l ficou' : 'is ficaram'} fora do cálculo (motivos indicados em cada card).`);
  if (!items.length) return '';
  return `
<section class="section limits">
  <h2 class="section__title">Limitações da avaliação</h2>
  <ul>${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
</section>`;
}

function renderProfessional(model) {
  if (!model.brokerName && !model.brokerCreci) return '';
  return `
<section class="signature">
  <div class="signature__line"></div>
  <strong>${esc(model.brokerName || 'Profissional responsável')}</strong>
  ${model.brokerCreci ? `<span>CRECI ${esc(model.brokerCreci)}</span>` : ''}
  <span>Profissional responsável pela análise</span>
</section>`;
}

function renderFindings(findings = []) {
  if (!findings.length) return '';
  const repairs = findings.filter((f) => f.cost > 0);
  const caveats = findings.filter((f) => !(f.cost > 0));
  return `
<section class="findings">
  <h2 class="section__title">Apontamentos da vistoria</h2>
  ${repairs.length ? `
  <ul class="findings__list">
    ${repairs.map((f) => `<li><span>${esc(f.text)}</span><strong>${money(f.cost)}</strong></li>`).join('')}
    ${repairs.length > 1 ? `<li class="findings__total"><span>Total estimado de reformas</span><strong>${money(repairs.reduce((s, f) => s + f.cost, 0))}</strong></li>` : ''}
  </ul>` : ''}
  ${caveats.length ? `
  <div class="findings__caveats">
    <strong>${repairs.length ? 'Outros pontos de atenção' : 'Pontos de atenção'}</strong>
    <ul>${caveats.map((f) => `<li>${esc(f.text)}</li>`).join('')}</ul>
  </div>` : ''}
</section>`;
}

function renderCard(card) {
  const specs = [
    card.area ? `${formatArea(card.area)} m²` : '',
    card.bedrooms ? `${card.bedrooms} ${card.bedrooms === 1 ? 'quarto' : 'quartos'}` : '',
    card.bathrooms ? `${card.bathrooms} ${card.bathrooms === 1 ? 'banheiro' : 'banheiros'}` : '',
    card.parking ? `${card.parking} ${card.parking === 1 ? 'vaga' : 'vagas'}` : '',
  ].filter(Boolean);
  const dev = card.sqmDeviation;
  const tone = dev == null ? '' : dev >= 8 ? 'above' : dev <= -8 ? 'below' : 'range';
  const isSold = card.kind === 'sold';

  return `
<article class="card card--${card.kind}${card.eligible ? '' : ' card--out'}">
  <div class="card__photo${card.imageUrl ? '' : ' card__photo--empty'}">
    <span class="card__placeholder">Sem foto</span>
    ${card.imageUrl ? `<img src="${esc(card.imageUrl)}" alt="" referrerpolicy="no-referrer" loading="eager">` : ''}
    <span class="card__code">${esc(card.code)}</span>
    <span class="card__kind card__kind--${card.kind}">${esc(card.kindLabel)}</span>
  </div>
  <div class="card__body">
    <h3 class="card__title">${esc(card.title)}</h3>
    ${card.place ? `<div class="card__place">${esc(card.place)}</div>` : ''}
    ${card.kind === 'offer' && card.depreciationPct > 0 && card.price
      ? `<div class="card__dep">
      <span class="card__dep-label">Depreciado (−${pct(card.depreciationPct)})</span>
      <div class="card__price card__price--dep">${money(card.treatedPrice)}</div>
      ${card.treatedSqm ? `<div class="card__dep-sqm">${money(card.treatedSqm)}/m²</div>` : ''}
      <div class="card__asked">Anunciado ${money(card.price)}${card.pricePerSqm ? ` · ${money(card.pricePerSqm)}/m²` : ''}</div>
    </div>`
      : `<div class="card__price">${card.price ? money(card.price) : (isSold ? 'Valor não confirmado' : 'Valor não informado')}</div>`}
    ${isSold ? `<div class="card__sale">${card.saleDate ? `Vendido em ${esc(card.saleDate)}` : 'Data não informada'} · <span class="ver ver--${esc(card.verification)}">${esc(card.verificationLabel)}</span></div>
    <div class="card__source">${esc(card.sourceLabel)}${card.discountPct !== null ? ` · ${card.discountPct >= 0 ? 'desconto' : 'acima do anúncio'} de ${pct(Math.abs(card.discountPct))}` : ''}</div>` : ''}
    ${specs.length ? `<div class="specs specs--sm">${specs.map((s) => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
    <div class="card__extra">
      ${card.pricePerSqm && !(card.kind === 'offer' && card.depreciationPct > 0) ? `<span>${money(card.pricePerSqm)}/m²${card.areaTypeLabel ? ` · ${esc(card.areaTypeLabel.toLowerCase())}` : ''}</span>` : ''}
      ${card.kind === 'offer' && card.depreciationPct > 0 && card.areaTypeLabel ? `<span>${esc(card.areaTypeLabel.toLowerCase())}</span>` : ''}
      ${tone ? `<span class="tone tone--${tone}">${tone === 'range' ? 'na mediana' : `${signed(dev)} vs. mediana`}</span>` : ''}
    </div>
    ${card.eligible ? '' : `<div class="card__out">Fora do cálculo: ${esc(card.issues.join('; '))}</div>`}
    ${card.eligible && card.warnings.length ? `<div class="card__warn">${esc(card.warnings.join('; '))}</div>` : ''}
  </div>
</article>`;
}

function renderLocked(count) {
  return `
<section class="locked no-print">
  <div class="locked__icon">🔒</div>
  <h2>${count} comparáve${count === 1 ? 'l fora' : 'is fora'} desta prévia</h2>
  <p>O plano gratuito calcula com parte dos comparáveis. Assine o Premium para usar a amostra completa e salvar o laudo em PDF.</p>
  <button type="button" class="btn btn--primary" data-radar-action="upgrade">Assinar Premium</button>
</section>`;
}

function range(low, high) {
  return Math.round(low) === Math.round(high) ? money(low) : `${money(low)} a ${money(high)}`;
}

function kv(label, value) {
  return `<div class="kv"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
}

function kvLight(label, value, highlight = false) {
  return `<div class="kvl${highlight ? ' kvl--hi' : ''}"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
}

function signed(value) {
  const n = Math.round((Number(value) || 0) * 10) / 10;
  return `${n > 0 ? '+' : ''}${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(n)}%`;
}

function pct(value) {
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(Number(value) || 0)}%`;
}

function factorFmt(value) {
  return new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(Number(value) || 0);
}

function money(value) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(Number(value) || 0);
}

function formatArea(value) {
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(Number(value) || 0);
}

function formatDate(iso) {
  const [y, m, d] = String(iso || '').split('-');
  return d ? `${d}/${m}/${y}` : '—';
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CSS = `
@page{size:A4 portrait;margin:12mm 11mm 14mm}
:root{--ink:#102a43;--muted:#52606d;--line:#d9e2ec;--paper:#eef2f7;--card:#fff;--accent:#c58b2b;--navy:#0b1f32;
  --sold:#15803d;--sold-bg:#e7f8ef;--offer:#1d4ed8;--offer-bg:#e8efff;--pend:#a16207;--pend-bg:#fef6d8;--gray:#64748b;--gray-bg:#f1f5f9;
  --good:#137752;--good-bg:#e7f8ef;--warn:#9a6212;--warn-bg:#fff3da;--mid:#334e68;--mid-bg:#eef2f7}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--paper);color:var(--ink);font-family:Manrope,-apple-system,'Segoe UI',Arial,sans-serif;
  -webkit-print-color-adjust:exact;print-color-adjust:exact}
body{padding:24px 16px 40px}
.toolbar{position:sticky;top:0;z-index:5;max-width:900px;margin:0 auto 16px;display:flex;gap:12px;align-items:center;
  justify-content:space-between;flex-wrap:wrap;background:var(--navy);color:#fff;padding:12px 16px;border-radius:14px}
.toolbar__info{display:flex;flex-direction:column;gap:2px;font-size:13px}
.toolbar__info span{color:#9fb3c8;font-size:12px}
.toolbar__actions{display:flex;gap:8px}
.btn{border:1px solid rgba(255,255,255,.25);background:transparent;color:#fff;font:700 13px Manrope,Arial,sans-serif;
  padding:9px 14px;border-radius:10px;cursor:pointer}
.btn--primary{background:var(--accent);border-color:var(--accent)}
.doc{max-width:900px;margin:0 auto;background:var(--card);border-radius:18px;padding:32px;box-shadow:0 20px 50px rgba(16,42,67,.12)}
.doc-header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:16px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px}
.brand__logo{max-height:40px;max-width:140px;object-fit:contain}
.brand__name{font-weight:800;font-size:15px}
.doc-header__date{font-size:12px;color:var(--ink);text-align:right;font-weight:700}
.doc-header__date small{font-weight:500;color:var(--muted)}
.hero{padding:24px 0 18px}
.cover{position:relative;overflow:hidden;border-radius:18px;padding:26px 28px 20px;color:#fff;
  background:radial-gradient(600px 260px at 100% 0%,rgba(197,139,43,.35),transparent 70%),linear-gradient(150deg,#0b1f32 0%,#12304d 100%);
  break-inside:avoid;page-break-inside:avoid;margin-bottom:18px}
.cover::after{content:"";position:absolute;left:0;right:0;bottom:0;height:4px;background:linear-gradient(90deg,var(--accent),#f0c27a,var(--accent))}
.cover__top{display:flex;justify-content:space-between;align-items:center;gap:12px}
.brand--cover .brand__name{color:#fff}
.brand--cover .brand__logo{background:#fff;border-radius:8px;padding:4px}
.cover__badge{font-size:10.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:#f0c27a;border:1px solid rgba(240,194,122,.5);padding:5px 10px;border-radius:999px}
.cover__title{font-size:30px;line-height:1.12;font-weight:800;margin:22px 0 4px}
.cover__subject{font-size:14px;color:#c9d6e3;font-weight:600}
.cover__people{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:20px}
.cover__person{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:3px}
.cover__person--author{border-color:rgba(240,194,122,.45)}
.cover__role{font-size:10.5px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#f0c27a}
.cover__name{font-size:22px;font-weight:800;line-height:1.2}
.cover__meta{font-size:12px;color:#c9d6e3}
.cover__stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin-top:14px}
.cover__stat{background:rgba(255,255,255,.05);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:1px}
.cover__stat strong{font-size:24px;font-weight:800;line-height:1.1}
.cover__stat span{font-size:11px;color:#c9d6e3}
.cover__stat--sold strong{color:#6ee7b7}
.cover__stat--offer strong{color:#93b4ff}
.cover__foot{display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:16px;padding-top:12px;border-top:1px solid rgba(255,255,255,.12);font-size:11.5px;color:#c9d6e3}
.cover__foot b{color:#fff;font-weight:700;margin-right:4px}
.cover__message{font-size:14px;line-height:1.6;color:var(--muted);margin:0 0 18px;white-space:pre-line;border-left:3px solid var(--accent);padding-left:12px}
@media (max-width:720px){.cover__people{grid-template-columns:1fr}.cover__title{font-size:24px}}
.hero__eyebrow{font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
.hero__title{font-size:28px;line-height:1.15;margin:6px 0 8px;font-weight:800}
.hero__message{font-size:14px;line-height:1.6;color:var(--muted);max-width:640px;white-space:pre-line}
.subject{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:20px;align-items:start;
  border:1px solid var(--line);border-radius:16px;padding:14px;break-inside:avoid;page-break-inside:avoid}
.subject__photo{position:relative;aspect-ratio:4/3;border-radius:12px;overflow:hidden;background:linear-gradient(135deg,#dde6f0,#c7d3e0);
  display:flex;align-items:center;justify-content:center;color:#627d98;font-size:12px;font-weight:600}
.subject__photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.subject__tag{position:absolute;left:10px;top:10px;background:var(--accent);color:#fff;font-size:11px;font-weight:800;padding:5px 10px;border-radius:999px}
.subject__body{display:flex;flex-direction:column;gap:8px;padding-top:4px}
.subject__title{font-size:20px;font-weight:800;line-height:1.25}
.subject__type{font-size:13px;font-weight:700;color:var(--mid)}
.subject__place{font-size:13px;color:var(--muted)}
.subject__desc{font-size:13px;line-height:1.55;color:var(--muted);white-space:pre-line}
.specs{display:flex;flex-wrap:wrap;gap:6px}
.specs span{background:var(--paper);border-radius:8px;padding:5px 9px;font-size:12.5px;font-weight:700}
.specs--sm span{font-size:11.5px;padding:4px 8px;font-weight:600}
.findings{margin-top:14px;border:1px solid var(--line);border-radius:14px;padding:14px 16px;break-inside:avoid;page-break-inside:avoid}
.findings .section__title{font-size:15px;margin-bottom:8px}
.findings__list{list-style:none;display:flex;flex-direction:column;gap:6px}
.findings__list li{display:flex;justify-content:space-between;gap:12px;font-size:13px;border-bottom:1px dashed var(--line);padding-bottom:6px}
.findings__list strong{color:var(--warn);white-space:nowrap}
.findings__total{border-bottom:none!important;font-weight:800}
.findings__caveats{margin-top:10px;background:var(--warn-bg);color:var(--warn);border-radius:10px;padding:10px 12px;font-size:12.5px;line-height:1.5}
.findings__caveats ul{margin:4px 0 0 18px}
.observations{margin-top:14px;border-left:4px solid #b33a3a;background:#fdecec;color:#7a2e2e;border-radius:0 12px 12px 0;
  padding:12px 16px;font-size:13px;line-height:1.55;break-inside:avoid;page-break-inside:avoid}
.observations p{margin-top:4px;white-space:pre-line}
.value{margin-top:18px;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;background:var(--navy);color:#fff;
  border-radius:16px;padding:22px;break-inside:avoid;page-break-inside:avoid}
.value__label{font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#f0c27a}
.value__amount{font-size:34px;font-weight:800;line-height:1.1;margin:6px 0 2px}
.value__sub{font-size:13px;color:#9fb3c8}
.confidence{display:inline-block;margin-top:12px;font-size:11px;font-weight:700;padding:4px 9px;border-radius:999px}
.confidence--high{background:#1d5a43;color:#c9f2dc}
.confidence--medium{background:#5a4a1d;color:#ffe7a8}
.confidence--low{background:#5a2a1d;color:#ffcfbf}
.value__side{display:flex;flex-direction:column;gap:8px;justify-content:center}
.kv{display:flex;justify-content:space-between;gap:12px;border-bottom:1px solid rgba(255,255,255,.12);padding-bottom:7px;font-size:13px}
.kv span{color:#9fb3c8}
.kv strong{text-align:right}
.asking{margin-top:12px;border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:3px;font-size:13px;line-height:1.5;break-inside:avoid}
.asking--above{background:var(--warn-bg);color:var(--warn)}
.asking--below{background:var(--good-bg);color:var(--good)}
.asking--range{background:var(--mid-bg);color:var(--mid)}
.evidence{margin-top:12px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;break-inside:avoid}
.evidence__cell{border:1px solid var(--line);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:2px}
.evidence__cell span{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.evidence__cell strong{font-size:18px}
.evidence__cell small{font-size:11px;color:var(--muted)}
.evidence__cell--sold{border-color:#a7e3c0;background:var(--sold-bg)}
.evidence__cell--sold strong{color:var(--sold)}
.evidence__cell--offer{border-color:#bcd0ff;background:var(--offer-bg)}
.evidence__cell--offer strong{color:var(--offer)}
.section{margin-top:26px}
.section__title{font-size:17px;font-weight:800;margin-bottom:6px;display:flex;align-items:center;gap:8px}
.section__note{font-size:12px;color:var(--muted);margin:6px 0 10px;line-height:1.5}
.dot{display:inline-block;width:10px;height:10px;border-radius:50%}
.dot--sold{background:var(--sold)}.dot--offer{background:var(--offer)}.dot--other{background:var(--gray)}
.method-text{font-size:13.5px;line-height:1.6;background:var(--paper);border-radius:12px;padding:12px 14px}
.method-meta{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:12.5px;margin-top:10px}
.steps{padding-left:20px;display:flex;flex-direction:column;gap:7px;font-size:13px;line-height:1.55;margin-top:8px}
.alerts{margin-top:12px;background:var(--pend-bg);color:var(--pend);border-radius:12px;padding:10px 14px;font-size:12.5px;line-height:1.5;break-inside:avoid}
.alerts ul{margin:4px 0 0 18px}
.stats{width:100%;border-collapse:collapse;font-size:12.5px;break-inside:avoid}
.stats th,.stats td{padding:7px 10px;border-bottom:1px solid var(--line);text-align:right}
.stats tbody th,.stats--factors td:first-child,.stats--factors td:last-child{text-align:left;font-weight:600;color:var(--mid)}
.stats--factors td,.stats--factors th{text-align:left}
.stats thead th{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.th-sold{color:var(--sold)!important}.th-offer{color:var(--offer)!important}
.chart{break-inside:avoid;page-break-inside:avoid}
.chart__rows{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.chart__row{display:grid;grid-template-columns:28px minmax(0,1fr) 92px;gap:10px;align-items:center;font-size:12px}
.chart__row--out{opacity:.4}
.chart__code{font-weight:800;color:var(--muted)}
.chart__track{position:relative;height:14px;background:var(--paper);border-radius:7px}
.chart__bar{height:100%;border-radius:7px}
.chart__bar--sold{background:var(--sold)}.chart__bar--offer{background:#6b8ef0}
.chart__median{position:absolute;top:-4px;bottom:-4px;width:2px}
.chart__median--sold{background:var(--sold)}.chart__median--offer{background:var(--offer);opacity:.7}
.chart__value{text-align:right;font-weight:700}
.chart__legend{margin-top:10px;font-size:11.5px;color:var(--muted);display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px}
.chart__legend span{display:flex;align-items:center;gap:5px}
.sw{display:inline-block;width:10px;height:10px;border-radius:3px}.sw--sold{background:var(--sold)}.sw--offer{background:#6b8ef0}
.ln{display:inline-block;width:2px;height:12px}.ln--sold{background:var(--sold)}.ln--offer{background:var(--offer)}
.chart__muted{font-style:italic}
.strategy{break-inside:avoid}
.strategy__grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.kvl{border:1px solid var(--line);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:3px}
.kvl span{font-size:11px;color:var(--muted);font-weight:600}
.kvl strong{font-size:14px}
.kvl--hi{background:var(--navy);color:#fff;border-color:var(--navy)}
.kvl--hi span{color:#f0c27a}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.card{border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#fff;break-inside:avoid;page-break-inside:avoid;display:flex;flex-direction:column}
.card--sold{border-top:3px solid var(--sold)}.card--offer{border-top:3px solid var(--offer)}.card--other{border-top:3px solid var(--gray)}
.card--out{opacity:.72}
.card__photo{position:relative;aspect-ratio:16/10;background:linear-gradient(135deg,#dde6f0,#c7d3e0);overflow:hidden}
.card__photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.card__placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#627d98;font-size:11px;font-weight:600}
.card__code{position:absolute;left:8px;top:8px;background:rgba(11,31,50,.88);color:#fff;font-size:10px;font-weight:800;padding:4px 8px;border-radius:999px}
.card__kind{position:absolute;right:8px;top:8px;font-size:10px;font-weight:800;padding:4px 8px;border-radius:999px;color:#fff}
.card__kind--sold{background:var(--sold)}.card__kind--offer{background:var(--offer)}.card__kind--other{background:var(--gray)}
.card__body{padding:10px 12px 12px;display:flex;flex-direction:column;gap:5px}
.card__title{font-size:13px;font-weight:800;line-height:1.3}
.card__place{font-size:11px;color:var(--muted)}
.card__price{font-size:16px;font-weight:800}
.card__sale,.card__source{font-size:11px;color:var(--muted)}
.card__dep{display:flex;flex-direction:column;gap:1px;background:var(--offer-bg);border-radius:10px;padding:7px 9px}
.card__dep-label{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:var(--offer)}
.card__price--dep{color:var(--offer);font-size:17px}
.card__dep-sqm{font-size:13px;font-weight:800;color:var(--offer)}
.card__asked{font-size:10.5px;color:var(--muted);margin-top:2px}
.evidence__dep{color:var(--offer)!important;font-weight:700}
.ver{font-weight:700;border-radius:6px;padding:1px 6px}
.ver--documented{background:var(--sold-bg);color:var(--sold)}
.ver--identified{background:var(--offer-bg);color:var(--offer)}
.ver--pending{background:var(--pend-bg);color:var(--pend)}
.card__extra{display:flex;flex-wrap:wrap;gap:5px 8px;font-size:11px;color:var(--muted)}
.card__out{font-size:10.5px;background:var(--gray-bg);color:var(--gray);border-radius:8px;padding:5px 7px;font-weight:600}
.card__warn{font-size:10.5px;background:var(--pend-bg);color:var(--pend);border-radius:8px;padding:5px 7px}
.tone{border-radius:8px;padding:2px 7px;font-weight:700}
.tone--below{background:var(--good-bg);color:var(--good)}
.tone--range{background:var(--mid-bg);color:var(--mid)}
.tone--above{background:var(--warn-bg);color:var(--warn)}
.limits ul{margin-left:18px;font-size:12.5px;line-height:1.6;color:var(--muted)}
.signature{margin-top:36px;display:flex;flex-direction:column;align-items:center;gap:2px;font-size:12.5px;break-inside:avoid}
.signature__line{width:260px;border-top:1px solid var(--ink);margin-bottom:6px}
.signature span{color:var(--muted);font-size:11.5px}
.locked{margin-top:18px;padding:22px;border:1px dashed #c9d6e3;border-radius:16px;text-align:center;background:var(--paper)}
.locked__icon{font-size:24px}
.locked h2{font-size:16px;margin:6px 0}
.locked p{font-size:12.5px;color:var(--muted);margin-bottom:12px}
.doc-footer{margin-top:28px;padding-top:16px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--muted)}
.doc-footer__cta{font-size:13px;color:var(--ink)}
.doc-footer__legal{font-size:10.5px;line-height:1.5}
.doc-footer__brand{font-weight:700;color:var(--ink)}
.verify{margin-top:22px;display:flex;gap:16px;align-items:center;padding:14px 16px;border:1px solid var(--line);border-radius:14px;background:var(--paper);break-inside:avoid}
.verify__qr{width:88px;height:88px;flex-shrink:0}
.verify__qr svg{width:100%;height:100%;display:block}
.verify__text{display:flex;flex-direction:column;gap:2px;font-size:11.5px;color:var(--muted)}
.verify__label{font-size:10px;text-transform:uppercase;letter-spacing:.08em;font-weight:700}
.verify__id{font-size:17px;color:var(--ink);letter-spacing:.04em}
.watermark{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:4;overflow:hidden}
.watermark span{transform:rotate(-32deg);font:800 64px/1 Manrope,Arial,sans-serif;color:rgba(16,42,67,.07);white-space:nowrap;letter-spacing:.02em}
@media print{
  .watermark{z-index:9999}
  .watermark span{color:rgba(16,42,67,.09);-webkit-print-color-adjust:exact;print-color-adjust:exact}
  html,body{background:#fff}
  body{padding:0}
  .no-print{display:none!important}
  .doc{box-shadow:none;border-radius:0;padding:0;max-width:none}
  .print-locked .doc{display:none!important}
  .print-locked::before{content:"Impressão do laudo exclusiva do plano Premium.";display:block;padding:40px 0;font:700 18px Manrope,Arial,sans-serif;color:#102a43;text-align:center}
}
@media (max-width:720px){
  .subject,.value{grid-template-columns:1fr}
  .grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .evidence,.strategy__grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:480px){.grid{grid-template-columns:1fr}.doc{padding:18px}}
`;
