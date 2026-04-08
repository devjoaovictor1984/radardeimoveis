
const CARD_SELECTORS = [
  'section.olx-adcard',
  'article.olx-adcard',
  '[data-testid="adcard-wrapper"]',
  '[data-testid="adcard-container"]',
  'section[data-testid="adcard"]',
  'article[data-testid="adcard"]'
];

const CARD_SELECTOR = CARD_SELECTORS.join(', ');
const PROCESSED_FLAG = 'radarInjected';
const PAGE_BUTTON_ID = 'radar-page-capture-btn';

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function parsePrice(text) {
  const clean = normalizeText(text).replace(/[^\d,\.]/g, '');
  if (!clean) return 0;
  if (clean.includes(',') && clean.includes('.')) return Number(clean.replace(/\./g, '').replace(',', '.')) || 0;
  if (clean.includes(',')) return Number(clean.replace(/\./g, '').replace(',', '.')) || 0;
  return Number(clean.replace(/\./g, '')) || 0;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function buildTagline({ location, adDate, details }) {
  return [location, adDate, details].filter(Boolean).join(' · ');
}

function queryOne(root, selectors) {
  for (const selector of selectors) {
    const node = root.querySelector(selector);
    if (node) return node;
  }
  return null;
}

function getText(root, selectors) {
  const node = queryOne(root, selectors);
  return normalizeText(node?.textContent || '');
}

function getHref(root, selectors) {
  const node = queryOne(root, selectors);
  return node?.href || node?.getAttribute?.('href') || '';
}

function canonicalizeUrl(value) {
  try {
    const url = new URL(value, location.href);
    url.hash = '';
    const keep = [];
    for (const [key, val] of url.searchParams.entries()) {
      if (/^(o|q|ps|sf|pe|reco|lis|search|reason|utm_)/i.test(key)) continue;
      keep.push([key, val]);
    }
    url.search = '';
    for (const [key, val] of keep) url.searchParams.append(key, val);
    return url.toString();
  } catch {
    return String(value || '').trim();
  }
}

function makePayload(base) {
  const payload = {
    title: normalizeText(base.title),
    portal: 'olx',
    url: canonicalizeUrl(base.url),
    price: Number(base.price || 0),
    priceCurrent: Number(base.price || 0),
    recordDate: todayISO(),
    status: 'active',
    groupKey: '',
    typology: normalizeText(base.typology || ''),
    location: normalizeText(base.location || ''),
    tagline: normalizeText(base.tagline || ''),
    notes: normalizeText(base.notes || ''),
    isManual: false
  };
  return payload;
}

function extractCardPayload(card) {
  const linkEl = queryOne(card, [
    'a[data-testid="adcard-link"]',
    'a.olx-adcard__link',
    'a[href*="/imoveis/"]'
  ]);

  const title = normalizeText(
    linkEl?.getAttribute('title') ||
    getText(card, ['.olx-adcard__title', 'h2', 'h3']) ||
    document.title
  );

  const priceText = getText(card, [
    '.olx-adcard__price',
    '[data-testid="adcard-price"]',
    'h3[class*="price"]'
  ]);
  const location = getText(card, ['.olx-adcard__location']);
  const adDate = getText(card, ['.olx-adcard__date']);
  const detailEls = [...card.querySelectorAll('.olx-adcard__detail, [aria-label]')]
    .map((element) => normalizeText(element.textContent))
    .filter(Boolean)
    .slice(0, 6);
  const details = detailEls.join(' · ');

  return makePayload({
    title,
    url: linkEl?.href || '',
    price: parsePrice(priceText),
    location,
    tagline: buildTagline({ location, adDate, details }),
    notes: [details ? `Detalhes: ${details}` : '', adDate ? `Data visível no anúncio: ${adDate}` : ''].filter(Boolean).join('\n')
  });
}

function extractPagePayload() {
  const title = normalizeText(
    getText(document, ['h1[data-testid="ad-title"]', 'h1', '.olx-text--title-medium']) || document.title
  );
  const priceText = getText(document, [
    '[data-testid="ad-price-container"] h2',
    '[data-testid="ad-price"]',
    'h2',
    'h3'
  ]);
  const location = getText(document, [
    '[data-testid="location-info"]',
    '[data-testid="ad-location"]',
    '[aria-label*="Localização"]'
  ]);
  const detailCandidates = [
    ...document.querySelectorAll('[data-testid="ad-properties"] li'),
    ...document.querySelectorAll('[data-testid="ad-attributes"] li'),
    ...document.querySelectorAll('main li')
  ].map((el) => normalizeText(el.textContent)).filter(Boolean).slice(0, 8);
  const details = detailCandidates.join(' · ');

  return makePayload({
    title,
    url: window.location.href,
    price: parsePrice(priceText),
    location,
    tagline: buildTagline({ location, adDate: '', details }),
    notes: details ? `Detalhes: ${details}` : ''
  });
}

function isValidPayload(payload) {
  return Boolean(payload && payload.title && payload.url && Number(payload.price) > 0);
}

function showToast(message, tone = 'success') {
  const id = 'radar-inject-toast';
  let node = document.getElementById(id);
  if (!node) {
    node = document.createElement('div');
    node.id = id;
    node.className = 'radar-inject-toast';
    document.documentElement.appendChild(node);
  }
  node.textContent = message;
  node.dataset.tone = tone;
  node.classList.add('is-visible');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => node.classList.remove('is-visible'), 2600);
}

async function sendPayload(payload, button) {
  if (!isValidPayload(payload)) {
    showToast('Não foi possível capturar título, link e preço.', 'error');
    return false;
  }

  const original = button ? button.innerHTML : '';
  if (button) {
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = '<span class="radar-inject__icon">✓</span><span>Enviando</span>';
  }

  try {
    const response = await chrome.runtime.sendMessage({ type: 'RADAR_CAPTURE_PROPERTY', payload });
    if (!response?.ok) throw new Error(response?.error || 'Falha ao enviar anúncio para o Radar.');
    if (button) {
      button.classList.remove('is-loading');
      button.classList.add('is-saved');
      button.innerHTML = '<span class="radar-inject__icon">✓</span><span>No Radar</span>';
    }
    showToast('Imóvel enviado para o Radar.', 'success');
    return true;
  } catch (error) {
    console.error('[Radar] falha ao enviar imóvel', error);
    if (button) {
      button.disabled = false;
      button.classList.remove('is-loading');
      button.innerHTML = original;
    }
    showToast('Falha ao enviar o imóvel para o Radar.', 'error');
    return false;
  }
}

function buildButton(mode = 'card') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `radar-inject__button radar-inject__button--${mode}`;
  button.innerHTML = `
    <span class="radar-inject__icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
    </span>
    <span>Radar</span>
  `;
  return button;
}

function injectIntoCard(card) {
  if (!card || card.dataset[PROCESSED_FLAG] === 'true') return;

  const payload = extractCardPayload(card);
  const linkEl = queryOne(card, ['a[data-testid="adcard-link"]', 'a.olx-adcard__link', 'a[href*="/imoveis/"]']);
  if (!linkEl || !payload.url) return;

  card.dataset[PROCESSED_FLAG] = 'true';
  card.classList.add('radar-inject-host');

  const wrapper = document.createElement('div');
  wrapper.className = 'radar-inject__overlay';

  const button = buildButton('card');
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    sendPayload(payload, button);
  });

  wrapper.appendChild(button);
  card.appendChild(wrapper);
}

function shouldShowPageButton() {
  return !document.querySelector(CARD_SELECTOR) && /\/imoveis\//.test(location.pathname);
}

function ensurePageButton() {
  const existing = document.getElementById(PAGE_BUTTON_ID);
  if (!shouldShowPageButton()) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;

  const button = buildButton('page');
  button.id = PAGE_BUTTON_ID;
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const payload = extractPagePayload();
    sendPayload(payload, button);
  });
  document.documentElement.appendChild(button);
}

function scan() {
  document.querySelectorAll(CARD_SELECTOR).forEach(injectIntoCard);
  ensurePageButton();
}

let scheduled = false;
function scheduleScan() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    scan();
  });
}

let lastHref = location.href;
const observer = new MutationObserver(() => {
  if (location.href !== lastHref) {
    lastHref = location.href;
    document.querySelectorAll('[data-radar-injected]').forEach((node) => { delete node.dataset.radarInjected; });
  }
  scheduleScan();
});

window.addEventListener('load', scheduleScan, { once: true });
window.addEventListener('popstate', scheduleScan);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleScan();
});

scan();
observer.observe(document.documentElement, { childList: true, subtree: true });
