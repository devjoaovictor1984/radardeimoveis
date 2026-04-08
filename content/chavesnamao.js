(() => {
  const CARD_SELECTOR = 'div[data-template="list"].styles_card__nU2_D';
  const INJECTED_ATTR = 'data-radar-chaves-injected';
  const STYLE_ID = 'radar-chaves-capture-style';
  const BUTTON_CLASS = 'radar-chaves-capture-btn';
  const BUTTON_WRAP_CLASS = 'radar-chaves-action-wrap';

  function text(node) {
    return String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const url = new URL(raw, window.location.origin);
      url.hash = '';
      if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
      url.hostname = url.hostname.toLowerCase();
      return url.toString();
    } catch {
      return raw;
    }
  }

  function parseMoney(value) {
    const raw = String(value || '')
      .replace(/[^\d,.-]/g, '')
      .replace(/\.(?=\d{3}(\D|$))/g, '')
      .replace(',', '.');
    const number = Number(raw);
    return Number.isFinite(number) ? number : 0;
  }

  function todayISO() {
    return new Date().toISOString().slice(0, 10);
  }

  function inferTypology(title = '') {
    const pure = String(title || '').trim();
    const match = pure.match(/^(.*?)(?:\s+com\s+\d|\s+à\s+(?:venda|alugar)|,\s*\d+m²|,\s*\d+m2| em\s)/i);
    return (match?.[1] || pure.split(',')[0] || '').trim();
  }

  function inferGroupKey(...sources) {
    const raw = sources.filter(Boolean).join(' | ');
    if (!raw) return '';

    const patterns = [
      /\b(condom[ií]nio|cond\.?|residencial|edif[ií]cio|ed\.?|villagio|village|reserva|parque|portal|spazio|chapada|solar|florais|supremo|vernissage|belvedere|goiabeiras)\s+([a-z0-9à-ÿ'’\-]+(?:\s+[a-z0-9à-ÿ'’\-]+){0,6})/i,
      /\btorre\s+([a-z0-9à-ÿ'’\-]+(?:\s+[a-z0-9à-ÿ'’\-]+){0,3})/i
    ];

    for (const pattern of patterns) {
      const match = raw.match(pattern);
      if (!match) continue;
      const candidate = String(match[2] || match[1] || '')
        .replace(/\b(completo|mobiliado|novo|reformado|pronto|andar\s+alto|andar\s+baixo)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (candidate && candidate.length >= 4 && !/^(cuiab[aá]|mt|mato grosso|centro|bairro|rua|avenida|av\.?|quadra|casa|apartamento)$/i.test(candidate)) {
        return candidate.replace(/\b\w/g, (char) => char.toUpperCase());
      }
    }

    return '';
  }

  function collectSpecs(card) {
    const rows = [...card.querySelectorAll('.style_list__XnasM p[title], .style_list__XnasM p[aria-label]')];
    const specs = {
      area: '',
      bedrooms: '',
      bathrooms: '',
      parking: ''
    };

    for (const row of rows) {
      const label = text(row.getAttribute('title') || row.getAttribute('aria-label') || row);
      if (!label) continue;
      if (!specs.area && /(área|area|m²|m2)/i.test(label)) specs.area = label;
      else if (!specs.bedrooms && /(quarto|quartos)/i.test(label)) specs.bedrooms = label;
      else if (!specs.bathrooms && /(banheiro|banheiros)/i.test(label)) specs.bathrooms = label;
      else if (!specs.parking && /(garagem|garagens|vaga|vagas)/i.test(label)) specs.parking = label;
    }

    return specs;
  }

  function extractCardData(card) {
    const linkEl = card.querySelector('a.link_rawLink__Tabnf[href*="/imovel/"]');
    const title = text(card.querySelector('h2')) || text(linkEl?.getAttribute('title'));
    const addressLines = [...card.querySelectorAll('address p')].map(text).filter(Boolean);
    const visibleAddress = addressLines.filter((line) => !/endere[cç]o indispon[ií]vel/i.test(line));
    const neighborhoodCity = addressLines.find((line) => /\/MT$/i.test(line) || /,\s*[A-Za-zÀ-ÿ\s]+\/?[A-Z]{2}$/i.test(line)) || addressLines.at(-1) || '';
    const priceStrong = text(card.querySelector('[aria-label="Preço"] b'));
    const condoText = text(card.querySelector('[aria-label="Condominio"]'));
    const specs = collectSpecs(card);
    const details = [specs.area, specs.bedrooms, specs.bathrooms, specs.parking].filter(Boolean);
    const url = normalizeUrl(linkEl?.getAttribute('href') || '');
    const typology = inferTypology(title) || inferTypology(neighborhoodCity);
    const location = [...visibleAddress, neighborhoodCity].filter(Boolean).join(' · ');
    const tagline = [location, details.join(' · ')].filter(Boolean).join(' · ').slice(0, 180);
    const groupKey = inferGroupKey(title, ...addressLines, condoText);

    const notes = [
      'Capturado automaticamente do card do Chaves na Mão.',
      condoText ? `Condomínio no card: ${condoText}` : '',
      details.length ? `Detalhes do card: ${details.join(' | ')}` : ''
    ].filter(Boolean).join('\n');

    return {
      title: title || [typology, neighborhoodCity].filter(Boolean).join(' · ') || 'Imóvel capturado do Chaves na Mão',
      portal: 'chavesnamao',
      url,
      price: parseMoney(priceStrong),
      priceCurrent: parseMoney(priceStrong),
      recordDate: todayISO(),
      status: 'active',
      groupKey,
      typology: [typology, ...details].filter(Boolean).join(' · '),
      location,
      tagline,
      notes,
      isManual: false
    };
  }

  function iconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3v4m0 10v4M3 12h4m10 0h4M5.64 5.64l2.83 2.83m7.06 7.06l2.83 2.83m0-12.72-2.83 2.83M8.47 15.53l-2.83 2.83" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .${BUTTON_WRAP_CLASS} {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1 1 100%;
        width: 100%;
        margin-top: 10px;
      }
      .${BUTTON_CLASS} {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 40px;
        width: 100%;
        padding: 10px 14px;
        border: 0;
        border-radius: 12px;
        background: #f97316;
        color: #ffffff;
        font-size: 13px;
        line-height: 1;
        font-weight: 700;
        cursor: pointer;
        box-shadow: 0 10px 24px rgba(249, 115, 22, 0.28);
        transition: transform .15s ease, opacity .15s ease, box-shadow .15s ease;
      }
      .${BUTTON_CLASS}:hover {
        transform: translateY(-1px);
        box-shadow: 0 14px 28px rgba(249, 115, 22, 0.34);
      }
      .${BUTTON_CLASS}:active { transform: translateY(0); }
      .${BUTTON_CLASS}[disabled] {
        opacity: .75;
        cursor: wait;
        box-shadow: none;
      }
      .${BUTTON_CLASS} svg {
        width: 14px;
        height: 14px;
        flex: 0 0 14px;
      }
      .radar-chaves-toast {
        position: fixed;
        right: 18px;
        bottom: 18px;
        z-index: 2147483647;
        max-width: 300px;
        padding: 10px 14px;
        border-radius: 12px;
        background: #111827;
        color: #fff;
        box-shadow: 0 16px 38px rgba(0,0,0,.26);
        font: 600 12px/1.35 Arial, sans-serif;
        opacity: 0;
        transform: translateY(8px);
        transition: opacity .2s ease, transform .2s ease;
      }
      .radar-chaves-toast.is-visible { opacity: 1; transform: translateY(0); }
      .radar-chaves-toast[data-tone="success"] { background: #14532d; }
      .radar-chaves-toast[data-tone="danger"] { background: #7f1d1d; }
    `;
    document.documentElement.appendChild(style);
  }

  function showToast(message, tone = 'success') {
    document.querySelector('.radar-chaves-toast')?.remove();
    const toast = document.createElement('div');
    toast.className = 'radar-chaves-toast';
    toast.dataset.tone = tone;
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    window.setTimeout(() => {
      toast.classList.remove('is-visible');
      window.setTimeout(() => toast.remove(), 220);
    }, 2600);
  }

  async function handleCapture(event, card, button) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const payload = extractCardData(card);
    if (!payload.url || !payload.title || !payload.priceCurrent) {
      showToast('Não foi possível capturar título, link e preço desse card do Chaves na Mão.', 'danger');
      return;
    }

    const original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `${iconSvg()}<span>Enviando...</span>`;

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'RADAR_CAPTURE_PROPERTY',
        payload
      });

      if (!response?.ok) {
        throw new Error(response?.error || 'Falha ao salvar captura.');
      }

      const modeLabel = response.mode === 'updated' ? 'atualizado' : 'capturado';
      const panelWarning = response.panel?.ok ? '' : ' Abra o Radar manualmente.';
      showToast(`Imóvel ${modeLabel} no Radar.${panelWarning}`, 'success');
      button.innerHTML = `${iconSvg()}<span>Enviado</span>`;
    } catch (error) {
      console.error('[Radar Chaves na Mão] Falha ao capturar card:', error);
      showToast(error?.message || 'Não foi possível enviar o imóvel para o Radar.', 'danger');
      button.innerHTML = `${iconSvg()}<span>Falhou</span>`;
    } finally {
      window.setTimeout(() => {
        button.disabled = false;
        button.innerHTML = original;
      }, 1600);
    }
  }

  function injectButton(card) {
    if (!(card instanceof HTMLElement)) return;
    if (card.getAttribute(INJECTED_ATTR) === '1') return;

    const ctaButton = card.querySelector('button.card_cta___34_S');
    const bookmarkButton = card.querySelector('button[aria-label="Favoritar"]');
    const portalContainer = card.querySelector('.style_portalContainer__q0yju');

    const wrap = document.createElement('div');
    wrap.className = BUTTON_WRAP_CLASS;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.innerHTML = `${iconSvg()}<span>Salvar no Radar</span>`;
    button.addEventListener('click', (event) => handleCapture(event, card, button), true);
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, true);
    button.addEventListener('mouseup', (event) => {
      event.preventDefault();
      event.stopPropagation();
    }, true);

    wrap.appendChild(button);

    if (ctaButton?.parentElement === card) {
      card.insertBefore(wrap, bookmarkButton || ctaButton.nextSibling);
    } else if (portalContainer?.parentElement === card) {
      card.insertBefore(wrap, bookmarkButton || portalContainer.nextSibling);
    } else {
      card.appendChild(wrap);
    }

    card.setAttribute(INJECTED_ATTR, '1');
  }

  function scan() {
    document.querySelectorAll(CARD_SELECTOR).forEach(injectButton);
  }

  function boot() {
    ensureStyles();
    scan();
    const observer = new MutationObserver(() => scan());
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.setInterval(scan, 1800);
  }

  boot();
})();
