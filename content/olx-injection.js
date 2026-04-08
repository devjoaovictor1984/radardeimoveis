const RADAR_CARD_SELECTOR = 'section.olx-adcard';
const RADAR_INJECTED_ATTR = 'data-radar-injected';
const RADAR_STYLE_ID = 'radar-imoveis-injection-style';
const CAPTURE_DRAFT_KEY = 'captureDraft';

boot();

function boot() {
  injectStyles();
  injectIntoDocument();
  const observer = new MutationObserver(() => injectIntoDocument());
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

function injectStyles() {
  if (document.getElementById(RADAR_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = RADAR_STYLE_ID;
  style.textContent = `
    .radar-imoveis-capture-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 0;
      border-radius: 999px;
      background: #16a34a;
      color: #fff;
      padding: 8px 12px;
      font-size: 12px;
      line-height: 1;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 10px 24px rgba(22,163,74,.22);
      transition: transform .15s ease, opacity .15s ease, box-shadow .15s ease;
      white-space: nowrap;
    }
    .radar-imoveis-capture-btn:hover { transform: translateY(-1px); box-shadow: 0 14px 28px rgba(22,163,74,.28); }
    .radar-imoveis-capture-btn:active { transform: translateY(0); }
    .radar-imoveis-capture-btn[disabled] { opacity: .72; cursor: wait; }
    .radar-imoveis-capture-btn svg { width: 14px; height: 14px; flex: 0 0 14px; }
    .radar-imoveis-toast {
      position: fixed;
      right: 18px;
      bottom: 18px;
      z-index: 2147483647;
      background: #111827;
      color: #fff;
      padding: 10px 14px;
      border-radius: 12px;
      box-shadow: 0 16px 38px rgba(0,0,0,.26);
      font: 600 12px/1.3 Arial, sans-serif;
      opacity: 0;
      transform: translateY(8px);
      transition: opacity .2s ease, transform .2s ease;
      max-width: 280px;
    }
    .radar-imoveis-toast.is-visible { opacity: 1; transform: translateY(0); }
    .radar-imoveis-toast[data-tone="success"] { background: #14532d; }
    .radar-imoveis-toast[data-tone="danger"] { background: #7f1d1d; }
  `;
  document.documentElement.appendChild(style);
}

function injectIntoDocument() {
  document.querySelectorAll(RADAR_CARD_SELECTOR).forEach((card) => injectButton(card));
}

function injectButton(card) {
  if (!(card instanceof HTMLElement)) return;
  if (card.getAttribute(RADAR_INJECTED_ATTR) === '1') return;

  const actionHost = card.querySelector('.olx-adcard__contact')
    || card.querySelector('.olx-adcard__bottombody')
    || card.querySelector('.olx-adcard__content')
    || card;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'radar-imoveis-capture-btn';
  button.innerHTML = `${iconSvg()}<span>Capturar</span>`;
  button.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const payload = extractCardData(card);
    if (!payload.url || !payload.title || !payload.priceCurrent) {
      showToast('Não foi possível capturar título, link e preço desse card.', 'danger');
      return;
    }

    button.disabled = true;
    const originalLabel = button.innerHTML;
    button.innerHTML = `${iconSvg()}<span>Enviando...</span>`;

    try {
      const draft = {
        ...payload,
        sourceType: 'site_capture',
        capturedAt: new Date().toISOString(),
        captureToken: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      };

      await chrome.storage.local.set({ [CAPTURE_DRAFT_KEY]: draft });
      console.info('[Radar] captureDraft gravado', draft);

      const response = await chrome.runtime.sendMessage({ type: 'open-sidepanel-with-capture' });
      if (!response?.ok) {
        showToast('Rascunho salvo. Abra o painel lateral para revisar.', 'success');
      } else {
        showToast('Imóvel enviado para revisão no Radar.', 'success');
      }
    } catch (error) {
      console.error('[Radar] Falha ao capturar imóvel:', error);
      showToast('Falha ao enviar o imóvel para o Radar.', 'danger');
    } finally {
      window.setTimeout(() => {
        button.disabled = false;
        button.innerHTML = originalLabel;
      }, 800);
    }
  });

  actionHost.appendChild(button);
  card.setAttribute(RADAR_INJECTED_ATTR, '1');
}

function extractCardData(card) {
  const linkEl = card.querySelector('a[data-testid="adcard-link"]');
  const titleEl = card.querySelector('.olx-adcard__title');
  const priceEl = card.querySelector('.olx-adcard__price');
  const locationEl = card.querySelector('.olx-adcard__location');
  const dateEl = card.querySelector('.olx-adcard__date');
  const detailEls = [...card.querySelectorAll('.olx-adcard__detail')].slice(0, 4);

  const title = sanitizeText(titleEl?.textContent || linkEl?.getAttribute('title') || '');
  const url = normalizeUrl(linkEl?.href || '');
  const priceText = sanitizeText(priceEl?.textContent || '');
  const priceCurrent = parseBrazilianCurrency(priceText);
  const location = sanitizeText(locationEl?.textContent || '');
  const adDateLabel = sanitizeText(dateEl?.textContent || '');
  const detailText = detailEls
    .map((el) => sanitizeText(el.getAttribute('aria-label') || el.textContent || ''))
    .filter(Boolean)
    .join(' · ');

  const noteParts = [
    'Capturado automaticamente do site.',
    adDateLabel ? `Data exibida no anúncio: ${adDateLabel}.` : '',
    detailText ? `Detalhes do card: ${detailText}.` : ''
  ].filter(Boolean);

  return {
    title,
    portal: 'olx',
    url,
    priceCurrent,
    priceInitial: priceCurrent,
    recordDate: todayISO(),
    status: 'active',
    groupKey: '',
    typology: detailText,
    location,
    tagline: adDateLabel || 'Captura automática',
    notes: noteParts.join(' '),
    isManual: false
  };
}

function sanitizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, window.location.href);
    url.hash = '';
    url.searchParams.sort();
    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, '');
    }
    return url.toString();
  } catch {
    return raw;
  }
}

function parseBrazilianCurrency(value) {
  const normalized = String(value || '').replace(/[^\d,\.]/g, '').replace(/\./g, '').replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function todayISO() {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function showToast(message, tone = 'success') {
  let toast = document.querySelector('.radar-imoveis-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'radar-imoveis-toast';
    document.documentElement.appendChild(toast);
  }
  toast.textContent = message;
  toast.dataset.tone = tone;
  toast.classList.add('is-visible');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.remove('is-visible'), 2200);
}

function iconSvg() {
  return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
}
