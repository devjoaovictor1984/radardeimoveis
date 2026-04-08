const RADAR_CAPTURE_SELECTOR = 'section.olx-adcard';
const RADAR_CAPTURE_BUTTON_CLASS = 'radar-imoveis-capture-btn';
const RADAR_CAPTURE_FLAG = 'data-radar-injected';
const RADAR_PENDING_CAPTURE_KEY = 'pendingPropertyCapture';

initRadarOlxCapture();

function initRadarOlxCapture() {
  injectStyles();
  scanAndInject();

  const observer = new MutationObserver(() => {
    scanAndInject();
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });
}

function injectStyles() {
  if (document.getElementById('radar-imoveis-olx-style')) return;

  const style = document.createElement('style');
  style.id = 'radar-imoveis-olx-style';
  style.textContent = `
    .${RADAR_CAPTURE_BUTTON_CLASS} {
      appearance: none;
      border: 0;
      border-radius: 999px;
      padding: 8px 12px;
      font: 600 13px/1.1 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      cursor: pointer;
      background: #f97316;
      color: #fff;
      box-shadow: 0 6px 18px rgba(249, 115, 22, 0.25);
      transition: transform .16s ease, opacity .16s ease, box-shadow .16s ease;
      white-space: nowrap;
      min-width: 126px;
    }

    .${RADAR_CAPTURE_BUTTON_CLASS}:hover {
      transform: translateY(-1px);
      box-shadow: 0 10px 24px rgba(249, 115, 22, 0.32);
    }

    .${RADAR_CAPTURE_BUTTON_CLASS}:disabled {
      cursor: wait;
      opacity: .72;
      transform: none;
      box-shadow: none;
    }
  `;

  document.documentElement.appendChild(style);
}

function scanAndInject() {
  const cards = document.querySelectorAll(RADAR_CAPTURE_SELECTOR);
  cards.forEach((card) => injectCaptureButton(card));
}

function injectCaptureButton(card) {
  if (!(card instanceof HTMLElement)) return;
  if (card.querySelector(`.${RADAR_CAPTURE_BUTTON_CLASS}`)) return;

  const contactWrap = card.querySelector('.olx-adcard__contact');
  if (!contactWrap) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = RADAR_CAPTURE_BUTTON_CLASS;
  button.textContent = 'Salvar no Radar';

  button.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const originalLabel = button.textContent;

    try {
      button.disabled = true;
      button.textContent = 'Capturando...';

      const payload = buildPropertyPayload(card);
      await chrome.runtime.sendMessage({
        type: 'radar:capture-card',
        payload
      });

      button.textContent = 'Enviado';
      window.setTimeout(() => {
        button.textContent = originalLabel;
        button.disabled = false;
      }, 1400);
    } catch (error) {
      console.error('Radar de Imóveis: falha ao capturar card da OLX.', error);
      button.textContent = 'Falhou';
      window.setTimeout(() => {
        button.textContent = originalLabel;
        button.disabled = false;
      }, 1800);
    }
  });

  contactWrap.appendChild(button);
  card.setAttribute(RADAR_CAPTURE_FLAG, '1');
}

function buildPropertyPayload(card) {
  const link = card.querySelector('a[data-testid="adcard-link"]');
  const title = cleanText(
    link?.getAttribute('title') ||
    card.querySelector('.olx-adcard__title')?.textContent ||
    ''
  );
  const url = normalizeUrl(link?.href || '');
  const priceText = cleanText(card.querySelector('.olx-adcard__price')?.textContent || '');
  const price = parsePriceToNumber(priceText);
  const location = cleanText(card.querySelector('.olx-adcard__location')?.textContent || '');
  const adDate = cleanText(card.querySelector('.olx-adcard__date')?.textContent || '');
  const details = extractDetails(card);
  const priceInfo = [...card.querySelectorAll('[data-testid="adcard-price-info"]')]
    .map((item) => cleanText(item.textContent))
    .filter(Boolean);
  const imageUrl = card.querySelector('.olx-adcard__media img')?.currentSrc || card.querySelector('.olx-adcard__media img')?.src || '';

  const summaryBits = [details.rooms, details.area, details.garages, details.bathrooms].filter(Boolean);
  const typology = summaryBits.join(' · ');

  const notes = [
    'Capturado automaticamente do card da OLX.',
    location ? `Localização: ${location}` : '',
    adDate ? `Publicado na OLX: ${adDate}` : '',
    summaryBits.length ? `Resumo do card: ${summaryBits.join(' · ')}` : '',
    priceInfo.length ? `Custos informados: ${priceInfo.join(' · ')}` : '',
    imageUrl ? `Imagem principal: ${imageUrl}` : ''
  ].filter(Boolean).join('\n');

  return {
    source: 'olx-card',
    portal: 'olx',
    title,
    url,
    price,
    recordDate: todayISO(),
    status: 'active',
    groupKey: '',
    typology,
    location,
    tagline: summaryBits.join(' · ').slice(0, 120),
    notes,
    imageUrl,
    adDate,
    details,
    capturedAt: new Date().toISOString(),
    storageKey: RADAR_PENDING_CAPTURE_KEY
  };
}

function extractDetails(card) {
  const detailNodes = [...card.querySelectorAll('.olx-adcard__detail')];
  const detailTexts = detailNodes.map((node) => cleanText(node.getAttribute('aria-label') || node.textContent || ''));

  const findByTerm = (terms) => detailTexts.find((text) => terms.some((term) => text.toLowerCase().includes(term)));

  return {
    rooms: normalizeDetail(findByTerm(['quarto', 'quartos', 'suíte', 'suítes'])),
    area: normalizeDetail(findByTerm(['metro quadrado', 'metros quadrados', 'm²', 'm2'])),
    garages: normalizeDetail(findByTerm(['vaga', 'vagas', 'garagem', 'garagens'])),
    bathrooms: normalizeDetail(findByTerm(['banheiro', 'banheiros']))
  };
}

function normalizeDetail(value) {
  return cleanText(value || '');
}

function parsePriceToNumber(value) {
  const normalized = String(value || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.');
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
}

function normalizeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  try {
    const url = new URL(raw, window.location.origin);
    url.hash = '';
    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, '');
    }
    return url.toString();
  } catch {
    return raw;
  }
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}
