/* ═══════════════════════════════════════════════════════════
   report/selection-pdf.js — HTML da Seleção para Cliente
   Recebe o modelo de selection-lib.js (já sanitizado) e devolve um
   documento completo, exibido por report/client.html.
   ═══════════════════════════════════════════════════════════ */

export function buildSelectionDocument({ model, branding = {}, variant = 'a4' }) {
  const company = String(branding.companyName || '').trim() || 'Radar de Imóveis';
  const logo = branding.logoBase64 || '';
  const internal = model.mode === 'internal';
  const generated = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long' }).format(new Date(model.generatedAt));

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(model.title)}${model.clientName ? ` — ${esc(model.clientName)}` : ''}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${buildCss(variant)}</style>
</head>
<body class="variant-${variant}${internal ? ' is-internal' : ''}${model.canPrint ? '' : ' print-locked'}">
  <div class="toolbar no-print">
    <div class="toolbar__info">
      <strong>${internal ? 'Versão interna (com links)' : 'Versão do cliente (sem links)'}${model.canPrint ? '' : ' · Prévia do plano gratuito'}</strong>
      <span>${model.canPrint
        ? (internal ? 'Uso do corretor. Não envie este arquivo ao cliente.' : 'Confira as fotos antes de salvar. No diálogo, escolha "Salvar como PDF".')
        : 'Salvar e imprimir a seleção é exclusivo do plano Premium.'}</span>
    </div>
    <div class="toolbar__actions">
      ${model.canPrint
        ? '<button type="button" class="btn btn--primary" data-radar-action="print">Salvar PDF</button>'
        : '<button type="button" class="btn btn--primary" data-radar-action="upgrade">🔒 Salvar PDF · Premium</button>'}
      <button type="button" class="btn" data-radar-action="close">Fechar</button>
    </div>
  </div>

  <main class="doc">
    ${internal ? '<div class="internal-banner">USO INTERNO — NÃO ENVIAR AO CLIENTE</div>' : ''}
    <header class="doc-header">
      <div class="brand">
        ${logo ? `<img class="brand__logo" src="${esc(logo)}" alt="">` : ''}
        <span class="brand__name">${esc(company)}</span>
      </div>
      <div class="doc-header__date">${esc(generated)}</div>
    </header>

    <section class="hero">
      <div class="hero__eyebrow">${model.clientName ? `Preparado para ${esc(model.clientName)}` : 'Seleção exclusiva'}</div>
      <h1 class="hero__title">${esc(model.title)}</h1>
      ${model.message ? `<p class="hero__message">${esc(model.message)}</p>` : ''}
      <div class="hero__stats">
        ${stat(String(model.stats.count), model.stats.count === 1 ? 'imóvel selecionado' : 'imóveis selecionados')}
        ${model.stats.priceMin ? stat(priceRange(model.stats), 'faixa de valores') : ''}
        ${model.stats.medianSqm ? stat(`${money(model.stats.medianSqm)}/m²`, 'valor médio do m²') : ''}
      </div>
    </section>

    <section class="grid">
      ${model.cards.map((card) => renderCard(card, internal)).join('')}
    </section>

    ${model.lockedCount ? renderLocked(model.lockedCount) : ''}
    ${internal ? renderInternalIndex(model.cards) : ''}

    <footer class="doc-footer">
      <div class="doc-footer__cta">
        Gostou de algum? Informe o <strong>código</strong> do imóvel${model.brokerName ? ` a <strong>${esc(model.brokerName)}</strong>` : ''} para agendar a visita.
      </div>
      <div class="doc-footer__legal">Valores, condições e disponibilidade sujeitos a confirmação. Imagens meramente ilustrativas.</div>
      <div class="doc-footer__brand">${esc(company)}</div>
    </footer>
  </main>
</body>
</html>`;
}

function renderCard(card, internal) {
  const specs = [
    card.area ? `${formatArea(card.area)} m²` : '',
    card.bedrooms ? `${card.bedrooms} ${card.bedrooms === 1 ? 'quarto' : 'quartos'}` : '',
    card.bathrooms ? `${card.bathrooms} ${card.bathrooms === 1 ? 'banheiro' : 'banheiros'}` : '',
    card.parking ? `${card.parking} ${card.parking === 1 ? 'vaga' : 'vagas'}` : '',
  ].filter(Boolean);

  return `
<article class="card">
  <div class="card__photo${card.imageUrl ? '' : ' card__photo--empty'}">
    <span class="card__placeholder">Foto sob consulta</span>
    ${card.imageUrl ? `<img src="${esc(card.imageUrl)}" alt="" referrerpolicy="no-referrer" loading="eager">` : ''}
    <span class="card__code">Imóvel ${esc(card.code)}</span>
  </div>
  <div class="card__body">
    <h2 class="card__title">${esc(card.title)}</h2>
    ${card.place ? `<div class="card__place">${esc(card.place)}</div>` : ''}
    <div class="card__price">${card.price ? money(card.price) : 'Valor sob consulta'}</div>
    ${card.suggestedPrice ? `<div class="card__suggested">Sugerido c/ depreciação de ${esc(formatArea(card.deprRate))}%: <strong>${money(card.suggestedPrice)}</strong></div>` : ''}
    ${specs.length ? `<div class="card__specs">${specs.map((s) => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
    <div class="card__extra">
      ${card.pricePerSqm ? `<span>${money(card.pricePerSqm)}/m²</span>` : ''}
      ${card.condoFee ? `<span>Condomínio ${money(card.condoFee)}</span>` : ''}
      ${card.listingAge ? `<span>${esc(card.listingAge)}</span>` : ''}
      ${card.sqmPosition ? `<span class="tone tone--${card.sqmPosition.tone}">${esc(card.sqmPosition.label)}</span>` : ''}
    </div>
    ${card.note ? `<p class="card__note">${esc(card.note)}</p>` : ''}
    ${internal ? `
    <div class="card__internal">
      <div><b>Portal:</b> ${esc(card.portalLabel)}${card.advertiserName ? ` · <b>Anunciante:</b> ${esc(card.advertiserName)}` : ''}</div>
      <div><b>Anúncio:</b> ${esc(card.originalTitle)}</div>
      ${card.url ? `<div class="card__link"><a href="${esc(card.url)}" target="_blank" rel="noreferrer">${esc(card.url)}</a></div>` : ''}
    </div>` : ''}
  </div>
</article>`;
}

function renderLocked(count) {
  return `
<section class="locked no-print">
  <div class="locked__icon">🔒</div>
  <h2>${count} imóve${count === 1 ? 'l bloqueado' : 'is bloqueados'} nesta prévia</h2>
  <p>O plano gratuito mostra parte da seleção. Assine o Premium para incluir todos os imóveis e salvar o PDF.</p>
  <button type="button" class="btn btn--primary" data-radar-action="upgrade">Assinar Premium</button>
</section>`;
}

function renderInternalIndex(cards) {
  return `
<section class="index">
  <h2>Índice interno — código × anúncio</h2>
  <table>
    <thead><tr><th>Código</th><th>Imóvel</th><th>Valor</th><th>Portal</th><th>Link</th></tr></thead>
    <tbody>
      ${cards.map((c) => `<tr>
        <td>${esc(c.code)}</td>
        <td>${esc(c.title)}</td>
        <td>${c.price ? money(c.price) : '—'}</td>
        <td>${esc(c.portalLabel)}</td>
        <td>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noreferrer">abrir</a>` : '—'}</td>
      </tr>`).join('')}
    </tbody>
  </table>
</section>`;
}

function stat(value, label) {
  return `<div class="stat"><div class="stat__value">${esc(value)}</div><div class="stat__label">${esc(label)}</div></div>`;
}

function priceRange({ priceMin, priceMax }) {
  return priceMin === priceMax ? money(priceMin) : `${money(priceMin)} a ${money(priceMax)}`;
}

function money(value) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(Number(value) || 0);
}

function formatArea(value) {
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(Number(value) || 0);
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildCss(variant) {
  const mobile = variant === 'mobile';
  return `
${mobile ? '@page{size:110mm 190mm;margin:7mm}' : '@page{size:A4 portrait;margin:12mm 11mm 14mm}'}
:root{--ink:#102a43;--muted:#52606d;--line:#d9e2ec;--paper:#eef2f7;--card:#fff;--accent:#c58b2b;--navy:#0b1f32;
  --good:#137752;--good-bg:#e7f8ef;--warn:#9a6212;--warn-bg:#fff3da;--mid:#334e68;--mid-bg:#eef2f7}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--paper);color:var(--ink);font-family:Manrope,-apple-system,'Segoe UI',Arial,sans-serif;
  -webkit-print-color-adjust:exact;print-color-adjust:exact}
body{padding:${mobile ? '12px' : '24px'} 16px 40px}
.toolbar{position:sticky;top:0;z-index:5;max-width:900px;margin:0 auto 16px;display:flex;gap:12px;align-items:center;
  justify-content:space-between;flex-wrap:wrap;background:var(--navy);color:#fff;padding:12px 16px;border-radius:14px}
.toolbar__info{display:flex;flex-direction:column;gap:2px;font-size:13px}
.toolbar__info span{color:#9fb3c8;font-size:12px}
.toolbar__actions{display:flex;gap:8px}
.btn{border:1px solid rgba(255,255,255,.25);background:transparent;color:#fff;font:700 13px Manrope,Arial,sans-serif;
  padding:9px 14px;border-radius:10px;cursor:pointer}
.btn--primary{background:var(--accent);border-color:var(--accent)}
.doc{max-width:900px;margin:0 auto;background:var(--card);border-radius:18px;padding:${mobile ? '18px' : '32px'};
  box-shadow:0 20px 50px rgba(16,42,67,.12)}
.internal-banner{background:#b33a3a;color:#fff;font-weight:800;letter-spacing:.08em;text-align:center;
  padding:10px;border-radius:10px;margin-bottom:18px;font-size:13px}
.doc-header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:16px;border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px}
.brand__logo{max-height:40px;max-width:140px;object-fit:contain}
.brand__name{font-weight:800;font-size:15px}
.doc-header__date{font-size:12px;color:var(--muted)}
.hero{padding:${mobile ? '18px 0' : '28px 0 24px'}}
.hero__eyebrow{font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
.hero__title{font-size:${mobile ? '22px' : '30px'};line-height:1.15;margin:6px 0 10px;font-weight:800}
.hero__message{font-size:14px;line-height:1.6;color:var(--muted);max-width:640px;white-space:pre-line}
.hero__stats{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}
.stat{background:var(--paper);border-radius:12px;padding:10px 14px;min-width:140px}
.stat__value{font-weight:800;font-size:16px}
.stat__label{font-size:11px;color:var(--muted);margin-top:2px}
.grid{display:grid;grid-template-columns:${mobile ? '1fr' : 'repeat(2,minmax(0,1fr))'};gap:16px}
.card{border:1px solid var(--line);border-radius:16px;overflow:hidden;background:#fff;break-inside:avoid;page-break-inside:avoid;display:flex;flex-direction:column}
.card__photo{position:relative;aspect-ratio:16/10;background:linear-gradient(135deg,#dde6f0,#c7d3e0);overflow:hidden}
.card__photo img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.card__placeholder{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#627d98;font-size:12px;font-weight:600}
.card__code{position:absolute;left:10px;top:10px;background:rgba(11,31,50,.88);color:#fff;font-size:11px;font-weight:800;
  letter-spacing:.04em;padding:5px 9px;border-radius:999px}
.card__body{padding:14px 16px 16px;display:flex;flex-direction:column;gap:6px}
.card__title{font-size:15px;font-weight:800;line-height:1.3}
.card__place{font-size:12px;color:var(--muted)}
.card__price{font-size:20px;font-weight:800;margin-top:4px}
.card__suggested{font-size:12.5px;color:var(--good);background:var(--good-bg);border-radius:8px;padding:4px 8px;align-self:flex-start}
.card__suggested strong{font-weight:800}
.card__specs{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.card__specs span{background:var(--paper);border-radius:8px;padding:4px 8px;font-size:11.5px;font-weight:600}
.card__extra{display:flex;flex-wrap:wrap;gap:6px 10px;font-size:11.5px;color:var(--muted);margin-top:2px}
.tone{border-radius:8px;padding:2px 7px;font-weight:700}
.tone--below{background:var(--good-bg);color:var(--good)}
.tone--range{background:var(--mid-bg);color:var(--mid)}
.tone--above{background:var(--warn-bg);color:var(--warn)}
.card__note{margin-top:6px;font-size:12.5px;line-height:1.5;border-left:3px solid var(--accent);padding:6px 10px;background:#fbf7ef;border-radius:0 8px 8px 0;white-space:pre-line}
.card__internal{margin-top:8px;padding-top:8px;border-top:1px dashed #e5b4b4;font-size:11px;color:#7a2e2e;display:flex;flex-direction:column;gap:3px;word-break:break-all}
.card__internal a{color:#b33a3a}
.locked{margin-top:18px;padding:22px;border:1px dashed #c9d6e3;border-radius:16px;text-align:center;background:var(--paper)}
.locked__icon{font-size:24px}
.locked h2{font-size:16px;margin:6px 0}
.locked p{font-size:12.5px;color:var(--muted);margin-bottom:12px}
.index{margin-top:28px;break-before:page;page-break-before:always}
.index h2{font-size:16px;margin-bottom:10px}
.index table{width:100%;border-collapse:collapse;font-size:11.5px}
.index th,.index td{border-bottom:1px solid var(--line);padding:7px 6px;text-align:left;vertical-align:top}
.index a{color:#b33a3a;word-break:break-all}
.doc-footer{margin-top:28px;padding-top:16px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--muted)}
.doc-footer__cta{font-size:13px;color:var(--ink)}
.doc-footer__brand{font-weight:700;color:var(--ink)}
@media print{
  html,body{background:#fff}
  body{padding:0}
  .no-print{display:none!important}
  .doc{box-shadow:none;border-radius:0;padding:0;max-width:none}
  .print-locked .doc{display:none!important}
  .print-locked::before{content:"Impressão da seleção exclusiva do plano Premium.";display:block;padding:40px 0;font:700 18px Manrope,Arial,sans-serif;color:#102a43;text-align:center}
}
@media (max-width:640px){.grid{grid-template-columns:1fr}}
`;
}
