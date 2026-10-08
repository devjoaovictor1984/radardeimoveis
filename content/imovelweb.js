(() => {
  const PORTAL = 'imovelweb';
  const INJECTED_ATTR = 'data-radar-iw';
  const CARD_SELECTOR = '[data-posting-type="PROPERTY"]';

  function parseMoney(value) {
    const raw = String(value || '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function text(el) {
    return (el?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeUrl(href) {
    if (!href) return '';
    try {
      const url = new URL(href, window.location.origin);
      url.hash = '';
      if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
      url.hostname = url.hostname.toLowerCase();
      return url.toString();
    } catch { return href; }
  }

  async function isLoggedIn() {
    try {
      const stored = await chrome.storage.local.get('userSession');
      return Boolean(stored?.userSession?.uid);
    } catch { return false; }
  }

  async function isWithinLimit() {
    try {
      const stored = await chrome.storage.local.get(['userSession', 'properties']);
      if (stored?.userSession?.plan === 'premium') return true;
      return (Array.isArray(stored.properties) ? stored.properties.length : 0) < 20;
    } catch { return true; }
  }

  function showFeedback(btn, msg, orig, tone = 'neutral') {
    btn.disabled = false;
    btn.textContent = msg;
    btn.style.background = tone === 'error' ? '#ef4444' : tone === 'success' ? '#22c55e' : '#6b7280';
    setTimeout(() => { btn.textContent = orig; btn.style.background = '#ff8a1d'; }, 2500);
  }

  function collectCardData(card) {
    const linkEl = card.querySelector('a[href*="/propriedades/"]');
    const url = normalizeUrl(linkEl?.href || '');
    const price = parseMoney(text(card.querySelector('h2[data-qa="POSTING_CARD_PRICE"]')));

    const featureSpans = [...(card.querySelectorAll('h3[data-qa="POSTING_CARD_FEATURES"] span') || [])];
    const features = featureSpans.map((s) => text(s)).filter(Boolean);
    let area = 0;
    for (const f of features) {
      const m = f.match(/(\d+[\.,]?\d*)\s*m/i);
      if (m) { area = Number(m[1].replace(',', '.')); break; }
    }
    const typology = features.join(' · ');

    const locationEl = card.querySelector('h4[data-qa="POSTING_CARD_LOCATION"]');
    const streetEl = card.querySelector('h4.postingLocations-module__location-address');
    const location = [text(streetEl), text(locationEl)].filter(Boolean).join(' · ');

    const titleParts = [typology || 'Imóvel', location].filter(Boolean);
    const title = titleParts.join(' — ').slice(0, 140) || 'Imóvel ImovelWeb';

    const img = card.querySelector('[data-qa="POSTING_CARD_GALLERY"] img') || card.querySelector('img');
    const imageUrl = /^https?:/.test(img?.currentSrc || img?.getAttribute('src') || '') ? (img.currentSrc || img.getAttribute('src')) : '';
    const description = text(card.querySelector('[data-qa="POSTING_CARD_DESCRIPTION"]'));
    const notes = ['ImovelWeb — capturado automaticamente', description ? `Descrição: ${description.slice(0, 280)}` : '']
      .filter(Boolean).join('\n');

    return { title, portal: PORTAL, url, price, area, typology, location, tagline: location.slice(0, 120), notes, imageUrl };
  }

  async function handleCapture(event, card, btn) {
    event.preventDefault();
    event.stopPropagation();

    const orig = btn.textContent;

    if (!(await isLoggedIn())) {
      showFeedback(btn, 'Faça login no Radar', orig, 'error');
      try { await chrome.runtime.sendMessage({ type: 'RADAR_OPEN_PANEL' }); } catch { }
      return;
    }
    if (!(await isWithinLimit())) {
      showFeedback(btn, 'Limite atingido', orig, 'error');
      try { await chrome.runtime.sendMessage({ type: 'RADAR_OPEN_PANEL' }); } catch { }
      return;
    }

    const payload = collectCardData(card);
    if (!payload.url || !payload.price) {
      showFeedback(btn, 'Dados incompletos', orig, 'error');
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Salvando…';

    try {
      const resp = await chrome.runtime.sendMessage({ type: 'RADAR_CAPTURE_PROPERTY', payload });
      if (resp?.ok) {
        showFeedback(btn, 'Salvo ✓', orig, 'success');
      } else if (resp?.needsLogin) {
        showFeedback(btn, 'Faça login', orig, 'error');
      } else if (resp?.limitReached) {
        showFeedback(btn, 'Limite atingido', orig, 'error');
      } else {
        showFeedback(btn, 'Erro ao salvar', orig, 'error');
      }
    } catch {
      showFeedback(btn, 'Erro ao salvar', orig, 'error');
    }
  }

  function injectIntoCard(card) {
    if (!(card instanceof HTMLElement) || card.getAttribute(INJECTED_ATTR)) return;
    card.setAttribute(INJECTED_ATTR, '1');

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '✓ Salvar no Radar';
    btn.style.cssText = [
      'margin-top:8px', 'padding:6px 12px', 'border-radius:8px',
      'border:1px solid rgba(0,0,0,.12)', 'background:#ff8a1d',
      'color:#111', 'font-weight:700', 'cursor:pointer', 'width:100%', 'font-size:12px'
    ].join(';');

    btn.addEventListener('click', (e) => handleCapture(e, card, btn), true);

    const footer = card.querySelector('[class*="postingCardBottom"]')
      || card.querySelector('[class*="postingCardActions"]')
      || card.querySelector('[class*="card-actions"]')
      || card;
    footer.appendChild(btn);
  }

  // Paginação no caminho: imoveis-venda-cuiaba-mt.html → imoveis-venda-cuiaba-mt-pagina-2.html
  function nextPageUrl() {
    const match = location.pathname.match(/-pagina-(\d+)\.html$/);
    const current = match ? Number(match[1]) : 1;
    const hasMore = [...document.querySelectorAll('a[href*="-pagina-"]')]
      .some((a) => Number((a.getAttribute('href') || '').match(/-pagina-(\d+)/)?.[1]) > current);
    if (!hasMore) return '';
    const url = new URL(location.href);
    url.pathname = match
      ? url.pathname.replace(/-pagina-\d+\.html$/, `-pagina-${current + 1}.html`)
      : url.pathname.replace(/\.html$/, `-pagina-${current + 1}.html`);
    return url.toString();
  }

  // Adaptador para a captura em massa compartilhada (content/bulk-capture.js)
  globalThis.__radarPortal = {
    portal: PORTAL,
    label: 'ImovelWeb',
    cardSelector: CARD_SELECTOR,
    extract: collectCardData,
    isRental: (card) => /\/\s*m[êe]s|aluguel/i.test(text(card.querySelector('[data-qa="POSTING_CARD_PRICE"]'))),
    nextPageUrl,
    // Bairro do filtro de localização: imoveis-venda-quilombo-cuiaba(-pagina-2).html → "quilombo"
    // (o último trecho é a cidade; o Radar só usa se bater com o bairro dos anúncios da página)
    locationFromUrl: () => {
      const slug = (location.pathname.split('/').pop() || '')
        .replace(/\.html$/, '')
        .replace(/-pagina-\d+$/, '')
        .split('-venda-')[1] || '';
      const tokens = slug.split('-').filter(Boolean);
      return tokens.length > 1 ? tokens.slice(0, -1).join(' ') : '';
    }
  };

  function scan() {
    document.querySelectorAll(CARD_SELECTOR).forEach(injectIntoCard);
  }

  const observer = new MutationObserver(scan);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  scan();
  setInterval(scan, 2000);
})();
