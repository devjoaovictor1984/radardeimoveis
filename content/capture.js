const CAPTURE_DRAFT_KEY = 'captureDraft';
const CARD_SELECTOR = 'section.olx-adcard';
const BUTTON_CLASS = 'radar-capture-button';
const INJECTED_ATTR = 'data-radar-capture-ready';
const STYLE_ID = 'radar-capture-style';

init();

function init() {
  injectStyle();
  scanAndInject(document);
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches?.(CARD_SELECTOR)) {
          injectButton(node);
        } else if (node.querySelector?.(CARD_SELECTOR)) {
          scanAndInject(node);
        }
      }
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
}

function injectStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    ${CARD_SELECTOR} { position: relative; }
    .${BUTTON_CLASS} {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 34px;
      padding: 0 12px;
      border-radius: 999px;
      border: 1px solid rgba(21, 128, 61, 0.28);
      background: linear-gradient(135deg, #22c55e, #15803d);
      color: #ffffff;
      font: 700 13px/1 Inter, Arial, sans-serif;
      box-shadow: 0 10px 24px rgba(21, 128, 61, 0.28);
      cursor: pointer;
      transition: transform .16s ease, box-shadow .16s ease, opacity .16s ease;
      margin-left: 8px;
      white-space: nowrap;
    }
    .${BUTTON_CLASS}:hover { transform: translateY(-1px); box-shadow: 0 14px 28px rgba(21, 128, 61, 0.34); }
    .${BUTTON_CLASS}[data-state='loading'] { opacity: .72; pointer-events: none; }
    .${BUTTON_CLASS} svg { width: 14px; height: 14px; flex: 0 0 14px; }
    .radar-capture-toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483647;
      padding: 12px 14px;
      border-radius: 12px;
      background: rgba(11, 16, 32, 0.94);
      color: #ecf2ff;
      border: 1px solid rgba(255,255,255,.08);
      box-shadow: 0 18px 42px rgba(0,0,0,.28);
      font: 600 13px/1.4 Inter, Arial, sans-serif;
      max-width: 320px;
    }
    .radar-capture-toast[data-tone='success'] { border-color: rgba(34,197,94,.42); }
    .radar-capture-toast[data-tone='danger'] { border-color: rgba(239,68,68,.42); }
  `;
  document.documentElement.appendChild(style);
}

function scanAndInject(root) {
  root.querySelectorAll?.(CARD_SELECTOR).forEach(injectButton);
}

function injectButton(card) {
  if (!(card instanceof Element)) return;
  if (card.getAttribute(INJECTED_ATTR) === '1') return;

  const link = card.querySelector('a[data-testid="adcard-link"]');
  if (!link) return;

  const actionContainer = card.querySelector('.olx-adcard__contact')
    || card.querySelector('.olx-adcard__bottombody')
    || card.querySelector('.olx-adcard__mediumbody')
    || card.querySelector('.olx-adcard__content');

  if (!actionContainer) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = BUTTON_CLASS;
  button.innerHTML = `${captureIcon()}<span>Capturar</span>`;

  button.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();

    try {
      button.dataset.state = 'loading';
      const draft = extractCardDraft(card);
      await chrome.storage.local.set({ [CAPTURE_DRAFT_KEY]: draft });
      console.info('[Radar] captureDraft gravado', draft);
      await chrome.runtime.sendMessage({ type: 'radar/open-panel' });
      toast('Imóvel enviado para revisão no Radar.', 'success');
    } catch (error) {
      console.error('[Radar] Falha ao capturar imóvel', error);
      toast('Não foi possível enviar o imóvel para o Radar.', 'danger');
    } finally {
      delete button.dataset.state;
    }
  });

  actionContainer.appendChild(button);
  card.setAttribute(INJECTED_ATTR, '1');
}

function extractCardDraft(card) {
  const linkEl = card.querySelector('a[data-testid="adcard-link"]');
  const title = cleanText(
    card.querySelector('.olx-adcard__title')?.textContent
      || linkEl?.getAttribute('title')
      || linkEl?.textContent
      || 'Imóvel capturado'
  );
  const url = normalizeUrl(linkEl?.href || '');
  const priceText = cleanText(card.querySelector('.olx-adcard__price')?.textContent || '');
  const location = cleanText(card.querySelector('.olx-adcard__location')?.textContent || '');
  const sourceDate = cleanText(card.querySelector('.olx-adcard__date')?.textContent || '');
  const details = [...card.querySelectorAll('.olx-adcard__detail[aria-label]')]
    .map((node) => cleanText(node.getAttribute('aria-label') || ''))
    .filter(Boolean);
  const extras = [...card.querySelectorAll('[data-testid="adcard-price-info"]')]
    .map((node) => cleanText(node.textContent || ''))
    .filter(Boolean);

  const taglineParts = [];
  if (location) taglineParts.push(location);
  if (details.length) taglineParts.push(details.join(' · '));

  const noteParts = ['Capturado automaticamente da listagem.'];
  if (sourceDate) noteParts.push(`Data exibida no anúncio: ${sourceDate}.`);
  if (extras.length) noteParts.push(`Informações adicionais: ${extras.join(' · ')}.`);

  return {
    title,
    portal: 'olx',
    url,
    price: parseCurrency(priceText),
    recordDate: todayISO(),
    status: 'active',
    location,
    typology: details.join(' · '),
    tagline: taglineParts.join(' · ').slice(0, 120),
    notes: noteParts.join(' '),
    isManual: false,
    capturedAt: new Date().toISOString(),
    capturedFrom: window.location.href
  };
}

function normalizeUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    url.hash = '';
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    url.hostname = url.hostname.toLowerCase();
    return url.toString();
  } catch {
    return String(value || '').trim();
  }
}

function parseCurrency(text) {
  const digits = String(text || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.');
  const value = Number(digits);
  return Number.isFinite(value) ? value : 0;
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function captureIcon() {
  return `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3v4m0 10v4M3 12h4m10 0h4M5.64 5.64l2.83 2.83m7.06 7.06l2.83 2.83m0-12.72-2.83 2.83M8.47 15.53l-2.83 2.83" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
}

function toast(message, tone = 'success') {
  document.querySelector('.radar-capture-toast')?.remove();
  const node = document.createElement('div');
  node.className = 'radar-capture-toast';
  node.dataset.tone = tone;
  node.textContent = message;
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 2600);
}
