(() => {
  const CARD_SELECTOR = 'li[data-cy="rp-property-cd"]';
  const INJECTED_ATTR = 'data-radar-zap-injected';
  const STYLE_ID = 'radar-zap-capture-style';
  const BUTTON_WRAP_CLASS = 'radar-zap-action-wrap';
  const BUTTON_CLASS = 'radar-zap-capture-btn';

  function text(node) {
    return String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function directText(el) {
    if (!el) return '';
    return [...el.childNodes]
      .filter(n => n.nodeType === 3)
      .map(n => n.textContent.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' ');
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

  function parseAreaNum(value) {
    const match = String(value || '').match(/(\d+[\.,]?\d*)/);
    if (!match) return 0;
    return Number(match[1].replace(',', '.')) || 0;
  }

  function inferTypology(title = '') {
    const pure = String(title || '').trim();
    const match = pure.match(/^(.*?)(?:\s+com\s+\d|,\s*\d+m²|,\s*\d+m2| em\s)/i);
    return (match?.[1] || pure.split(',')[0] || '').trim();
  }

  function inferGroupKey(...sources) {
    const raw = sources.filter(Boolean).join(' | ');
    if (!raw) return '';

    const patterns = [
      /\b(condom[ií]nio|cond\.?|residencial|edif[ií]cio|ed\.?|villagio|village|reserva|parque|portal|spazio|chapada)\s+([a-z0-9à-ÿ'’\-]+(?:\s+[a-z0-9à-ÿ'’\-]+){0,6})/i,
      /\b(?:loteamento|bairro planejado|condom[ií]nio fechado)\s+([a-z0-9à-ÿ'’\-]+(?:\s+[a-z0-9à-ÿ'’\-]+){0,6})/i,
      /\b(?:apartamento|apto|casa|sobrado|cobertura|im[oó]vel|terreno|lote)\s+(?:no|na|em)\s+([a-z0-9à-ÿ'’\-]+(?:\s+[a-z0-9à-ÿ'’\-]+){0,6})/i
    ];

    for (const pattern of patterns) {
      const match = raw.match(pattern);
      if (!match) continue;
      const candidate = String(match[2] || match[1] || '')
        .replace(/\b(completo|mobiliado|novo|reformado|pronto|andar\s+alto|andar\s+baixo|cuiab[aá]|mt)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (candidate && candidate.length >= 4 && !/^(centro|bairro|rua|avenida|av\.?|quadra|lote|terreno|jardim)$/i.test(candidate)) {
        return candidate.replace(/\b\w/g, (char) => char.toUpperCase());
      }
    }

    return '';
  }

  function extractCardData(card) {
    const linkEl    = card.querySelector('a[role="link"][href*="zapimoveis.com.br/imovel/"]')
                   || card.querySelector('a[href*="/imovel/"]')
                   || card.querySelector('a[href]');
    const titleAttr = linkEl?.getAttribute('title') || linkEl?.getAttribute('aria-label') || '';
    const url       = normalizeUrl(linkEl?.href || linkEl?.getAttribute('href') || '');

    // Descrição do tipo fica no primeiro elemento filho (span/p); bairro/cidade é text node direto.
    const h2El        = card.querySelector('[data-cy="rp-cardProperty-location-txt"]');
    const typeDesc    = text(h2El?.firstElementChild);
    const neighborhood = directText(h2El) || text(h2El).replace(typeDesc, '').trim();
    const street      = text(card.querySelector('[data-cy="rp-cardProperty-street-txt"]'));

    // Preço
    const priceContainer = card.querySelector('[data-cy="rp-cardProperty-price-txt"]');
    const priceText = text(priceContainer?.querySelector('p span') || priceContainer?.querySelector('p') || priceContainer);
    const iptuText  = text(priceContainer?.querySelector('p:nth-of-type(2)'));

    const highlight  = text(card.querySelector('[data-cy="rp-cardProperty-tag-txt"]'));
    const advertiser = text(card.querySelector('[data-testid="verified-advertiser-icon"]')?.closest('li'));
    const area       = text(card.querySelector('[data-cy="rp-cardProperty-propertyArea-txt"]'));
    const bedrooms   = text(card.querySelector('[data-cy="rp-cardProperty-bedroomQuantity-txt"]'));
    const bathrooms  = text(card.querySelector('[data-cy="rp-cardProperty-bathroomQuantity-txt"]'));
    const parking    = text(card.querySelector('[data-cy="rp-cardProperty-parkingSpacesQuantity-txt"]'));

    const details      = [area, bedrooms, bathrooms, parking].filter(Boolean);
    const typology     = inferTypology(titleAttr) || inferTypology(typeDesc);
    const location     = [neighborhood, street].filter(Boolean).join(' · ');
    const tagline      = [location, details.join(' · ')].filter(Boolean).join(' · ').slice(0, 180);
    const groupKey     = inferGroupKey(titleAttr, neighborhood, street, advertiser, highlight);

    const priceNum = parseMoney(priceText);
    const areaNum  = parseAreaNum(area);
    const firstImg = [...card.querySelectorAll('img')].find((img) => /^https?:/.test(img.currentSrc || img.getAttribute('src') || ''));
    const imageUrl = firstImg ? (firstImg.currentSrc || firstImg.getAttribute('src')) : '';

    const noteLines = ['ZAP Imóveis — capturado automaticamente'];
    if (advertiser) noteLines.push(`Anunciante: ${advertiser}`);
    if (highlight)  noteLines.push(`Destaque: ${highlight}`);
    if (iptuText)   noteLines.push(`Info adicional: ${iptuText}`);
    if (area)       noteLines.push(`Área: ${area}`);
    if (bedrooms)   noteLines.push(`Quartos: ${bedrooms}`);
    if (bathrooms)  noteLines.push(`Banheiros: ${bathrooms}`);
    if (parking)    noteLines.push(`Vagas: ${parking}`);
    if (priceNum && areaNum) noteLines.push(`Preço/m²: R$ ${Math.round(priceNum / areaNum).toLocaleString('pt-BR')}`);

    return {
      title: titleAttr || [typology, location].filter(Boolean).join(' · ') || 'Imóvel capturado do ZAP Imóveis',
      portal: 'zapimoveis',
      url,
      price: priceNum,
      priceCurrent: priceNum,
      area: areaNum,
      recordDate: todayISO(),
      status: 'active',
      groupKey,
      typology: [typology, ...details].filter(Boolean).join(' · '),
      location,
      tagline,
      notes: noteLines.join('\n'),
      imageUrl,
      advertiserName: advertiser,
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
        display: block;
        width: 100%;
        margin-top: 8px;
      }
      .${BUTTON_CLASS} {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        width: 100%;
        min-height: 40px;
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
      .${BUTTON_CLASS}:active {
        transform: translateY(0);
      }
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
      .radar-zap-toast {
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
      .radar-zap-toast.is-visible { opacity: 1; transform: translateY(0); }
      .radar-zap-toast[data-tone="success"] { background: #14532d; }
      .radar-zap-toast[data-tone="danger"] { background: #7f1d1d; }
    `;
    document.documentElement.appendChild(style);
  }

  function showToast(message, tone = 'success') {
    document.querySelector('.radar-zap-toast')?.remove();
    const toast = document.createElement('div');
    toast.className = 'radar-zap-toast';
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
      showToast('Não foi possível capturar título, link e preço desse card do ZAP Imóveis.', 'danger');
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
      console.error('[Radar ZAP] Falha ao capturar card:', error);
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

    const linkEl = card.querySelector('a[role="link"][href*="zapimoveis.com.br/imovel/"]');
    const priceEl = card.querySelector('[data-cy="rp-cardProperty-price-txt"] p');
    if (!linkEl || !priceEl) return;

    const targetContainer = card.querySelector('.px-2.flex.flex-col.gap-2.justify-between')
      || card.querySelector('[data-cy="rp-cardProperty-price-txt"]')?.parentElement
      || card.querySelector('.flex.flex-col.grow.min-w-0.content-stretch');

    if (!targetContainer) return;

    ensureStyles();

    const wrap = document.createElement('div');
    wrap.className = BUTTON_WRAP_CLASS;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.innerHTML = `${iconSvg()}<span>Salvar no Radar</span>`;
    button.addEventListener('click', (event) => handleCapture(event, card, button));

    wrap.appendChild(button);
    targetContainer.appendChild(wrap);
    card.setAttribute(INJECTED_ATTR, '1');
  }

  function scan(root = document) {
    root.querySelectorAll(CARD_SELECTOR).forEach(injectButton);
  }


  function nextPageUrl() {
    try {
      const url = new URL(location.href);
      const current = Number(url.searchParams.get('pagina') || '1') || 1;
      const hasMore = [...document.querySelectorAll('a[href*="pagina="]')].some((a) => {
        try { return Number(new URL(a.href, location.origin).searchParams.get('pagina')) > current; } catch { return false; }
      });
      if (!hasMore) return '';
      url.searchParams.set('pagina', String(current + 1));
      return url.toString();
    } catch {
      return '';
    }
  }

  // Adaptador para a captura em massa compartilhada (content/bulk-capture.js)
  globalThis.__radarPortal = {
    portal: 'zapimoveis',
    label: 'ZAP Imóveis',
    cardSelector: CARD_SELECTOR,
    // Card "deduplicado" agrupa vários anúncios e não tem link próprio
    extract: (card) => (card.querySelector('[data-cy="listing-card-deduplicated-button"]') ? null : extractCardData(card)),
    isRental: (card) => /\/\s*m[êe]s|aluguel/i.test(text(card.querySelector('[data-cy="rp-cardProperty-price-txt"]'))),
    nextPageUrl,
    // Bairro do filtro de localização: /venda/imoveis/mt+cuiaba++quilombo/
    locationFromUrl: () => {
      const segment = location.pathname.split('/').find((part) => part.includes('++')) || '';
      return decodeURIComponent(segment.split('++').pop() || '').replace(/\+/g, ' ');
    },
    priceRangeFromUrl: () => {
      try {
        const params = new URL(location.href).searchParams;
        return { min: Number(params.get('precoMinimo')) || 0, max: Number(params.get('precoMaximo')) || 0 };
      } catch {
        return { min: 0, max: 0 };
      }
    }
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches?.(CARD_SELECTOR)) injectButton(node);
        scan(node);
      }
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => scan(), { once: true });
  } else {
    scan();
  }

  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
