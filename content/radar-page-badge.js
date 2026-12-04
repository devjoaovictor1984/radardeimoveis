(() => {
  const BADGE_ID = 'radar-page-price-badge';
  const STYLE_ID = 'radar-page-badge-style';

  function parseMoney(value) {
    const raw = String(value || '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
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
    } catch { return raw; }
  }

  // Dados estruturados (schema.org em <script type="application/ld+json">):
  // os portais publicam isso para o Google e mudam bem menos que o layout.
  // Devolve a primeira oferta com preço: { price, availability }.
  function ldOffer() {
    const seen = new Set();
    const pick = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 8 || seen.has(node)) return null;
      seen.add(node);
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = pick(child, depth + 1);
          if (hit) return hit;
        }
        return null;
      }
      const offers = node.offers;
      for (const offer of Array.isArray(offers) ? offers : offers ? [offers] : []) {
        const price = Number(String(offer?.price ?? '').replace(/[^\d.]/g, ''));
        if (price > 0) return { price, availability: String(offer.availability || '') };
      }
      for (const key of ['@graph', 'mainEntity', 'about', 'Object', 'itemOffered']) {
        const hit = pick(node[key], depth + 1);
        if (hit) return hit;
      }
      return null;
    };
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      let data = null;
      try { data = JSON.parse(script.textContent); } catch { continue; }
      const hit = pick(data, 0);
      if (hit) return hit;
    }
    return null;
  }
  const ldPrice = () => ldOffer()?.price || 0;

  function fmt(n) {
    return Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  }

  const PORTALS = {
    'olx.com.br': {
      isIndividualPage: () =>
        !document.querySelector('section.olx-adcard') &&
        !!(
          /-\d{7,}\/?$/.test(window.location.pathname) ||
          ldPrice() > 0 ||
          document.querySelector('span.typo-title-large') ||
          document.querySelector('[class*="ad__sc-q5xder"]')
        ),
      getCurrentPrice: () => {
        const fromLd = ldPrice();
        if (fromLd) return fromLd;
        const el =
          document.querySelector('span.typo-title-large') ||
          document.querySelector('[class*="ad__sc-q5xder"] p.text-primary') ||
          document.querySelector('p.text-primary[class*="typo-title-small"]');
        return parseMoney(el?.textContent);
      },
      getPageDate: () => {
        const el = document.querySelector('span.typo-caption.text-neutral-100.font-semibold');
        return el?.textContent?.trim() || '';
      }
    },
    'vivareal.com.br': {
      isIndividualPage: () => /\/imovel\//.test(window.location.pathname),
      getCurrentPrice: () => {
        const fromLd = ldPrice();
        if (fromLd) return fromLd;
        const el =
          document.querySelector('.value-item.value-item__value-highlight .value-item__value') ||
          document.querySelector('.value-item__value');
        return parseMoney(el?.textContent);
      },
      getPageDate: () => {
        const el = document.querySelector('p.text-1-5.font-secondary.text-neutral-130.font-semibold');
        return el?.textContent?.trim() || '';
      }
    },
    'zapimoveis.com.br': {
      isIndividualPage: () => /\/imovel\//.test(window.location.pathname),
      getCurrentPrice: () => {
        const fromLd = ldPrice();
        if (fromLd) return fromLd;
        const el =
          document.querySelector('.value-item.value-item__value-highlight .value-item__value') ||
          document.querySelector('p.value-item__value');
        return parseMoney(el?.textContent);
      },
      getPageDate: () => {
        const el = document.querySelector('p.text-1-5.font-secondary.text-neutral-130.font-semibold');
        return el?.textContent?.trim() || '';
      }
    },
    'chavesnamao.com.br': {
      isIndividualPage: () => /\/imovel\//.test(window.location.pathname),
      getCurrentPrice: () => {
        const fromLd = ldPrice();
        if (fromLd) return fromLd;
        const el = document.querySelector('[class*="style_priceValue"]') || document.querySelector('span.style_clamp__m7txb');
        return parseMoney(el?.textContent);
      },
      getPageDate: () => {
        const el = document.querySelector('time[datetime]');
        const dt = el?.getAttribute('datetime') || '';
        return dt ? dt.split(' ')[0] : (el?.textContent?.trim() || '');
      }
    },
    'imovelweb.com.br': {
      isIndividualPage: () => /\/propriedades\//.test(window.location.pathname),
      getCurrentPrice: () => {
        const fromLd = ldPrice();
        if (fromLd) return fromLd;
        const el =
          document.querySelector('.price-value span span') ||
          document.querySelector('.price-value span') ||
          document.querySelector('[data-qa="PRICE"]');
        return parseMoney(el?.textContent);
      },
      getPageDate: () => {
        const el = document.querySelector('p[class*="post-antiquity-views"]')
          || document.querySelector('[class*="post-antiquity"]');
        return el?.textContent?.trim() || '';
      }
    }
  };

  const portalKey = Object.keys(PORTALS).find((k) => window.location.hostname.includes(k));
  if (!portalKey) return;
  const portal = PORTALS[portalKey];

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = `
      #${BADGE_ID} {
        position: fixed;
        bottom: 20px;
        right: 20px;
        z-index: 2147483647;
        width: 236px;
        background: #111827;
        border-radius: 14px;
        padding: 12px 14px 14px;
        box-shadow: 0 8px 32px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.07);
        font-family: -apple-system, Arial, sans-serif;
        color: #fff;
        font-size: 12px;
        line-height: 1.4;
        opacity: 0;
        transform: translateY(10px);
        transition: opacity .22s ease, transform .22s ease;
      }
      #${BADGE_ID}.is-visible { opacity: 1; transform: translateY(0); }
      #${BADGE_ID} .rb-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 10px;
        font-weight: 700;
        font-size: 10px;
        letter-spacing: .6px;
        color: #6b7280;
        text-transform: uppercase;
      }
      #${BADGE_ID} .rb-close {
        background: none;
        border: none;
        color: #6b7280;
        cursor: pointer;
        font-size: 15px;
        padding: 0;
        line-height: 1;
      }
      #${BADGE_ID} .rb-close:hover { color: #e5e7eb; }
      #${BADGE_ID} .rb-row {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        margin-bottom: 4px;
      }
      #${BADGE_ID} .rb-label { color: #6b7280; font-size: 11px; }
      #${BADGE_ID} .rb-price-saved {
        font-size: 12px;
        font-weight: 600;
        color: #6b7280;
        text-decoration: line-through;
      }
      #${BADGE_ID} .rb-price-current {
        font-size: 14px;
        font-weight: 700;
        color: #f9fafb;
      }
      #${BADGE_ID} .rb-price-same {
        font-size: 14px;
        font-weight: 700;
        color: #4ade80;
      }
      #${BADGE_ID} .rb-delta {
        font-size: 11px;
        font-weight: 600;
        margin: 2px 0 8px;
      }
      #${BADGE_ID} .rb-delta--down { color: #4ade80; }
      #${BADGE_ID} .rb-delta--up { color: #f87171; }
      #${BADGE_ID} .rb-page-date {
        font-size: 10px;
        color: #4b5563;
        margin-bottom: 10px;
        border-top: 1px solid rgba(255,255,255,.06);
        padding-top: 8px;
      }
      #${BADGE_ID} .rb-same-msg {
        color: #4ade80;
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 8px;
        text-align: center;
      }
      #${BADGE_ID} .rb-btn {
        display: block;
        width: 100%;
        padding: 9px 12px;
        border: none;
        border-radius: 8px;
        background: #f97316;
        color: #fff;
        font-weight: 700;
        font-size: 12px;
        cursor: pointer;
        text-align: center;
        transition: background .15s;
      }
      #${BADGE_ID} .rb-btn:hover { background: #ea6c0c; }
      #${BADGE_ID} .rb-btn[disabled] { opacity: .6; cursor: wait; }
      #${BADGE_ID} .rb-btn--success { background: #15803d !important; }
    `;
    document.documentElement.appendChild(s);
  }

  async function tryInject() {
    if (document.getElementById(BADGE_ID)) return;
    if (!portal.isIndividualPage()) return;

    const pageUrl = normalizeUrl(window.location.href);

    let savedItem = null;
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'RADAR_GET_ITEM_BY_URL', url: pageUrl });
      if (resp?.ok) savedItem = resp.item;
    } catch { return; }

    if (!savedItem) return;

    const currentPrice = portal.getCurrentPrice();
    if (!currentPrice) return;

    const pageDate = portal.getPageDate();
    const savedPrice = Number(savedItem.priceCurrent);
    const same = currentPrice === savedPrice;
    const diffPct = savedPrice ? ((currentPrice - savedPrice) / savedPrice) * 100 : 0;
    const isDown = diffPct < 0;

    ensureStyles();

    const badge = document.createElement('div');
    badge.id = BADGE_ID;
    badge.innerHTML = `
      <div class="rb-header">
        <span>🏠 Radar de Imóveis</span>
        <button class="rb-close" type="button" title="Fechar">✕</button>
      </div>
      ${same ? `
        <div class="rb-same-msg">Valor igual ao salvo ✓</div>
        <div class="rb-row">
          <span class="rb-label">Registrado</span>
          <span class="rb-price-same">${fmt(savedPrice)}</span>
        </div>
      ` : `
        <div class="rb-row">
          <span class="rb-label">Salvo</span>
          <span class="rb-price-saved">${fmt(savedPrice)}</span>
        </div>
        <div class="rb-row">
          <span class="rb-label">Na página</span>
          <span class="rb-price-current">${fmt(currentPrice)}</span>
        </div>
        <div class="rb-delta ${isDown ? 'rb-delta--down' : 'rb-delta--up'}">
          ${isDown ? '▼' : '▲'} ${Math.abs(diffPct).toFixed(1).replace('.', ',')}% ${isDown ? 'de redução' : 'de aumento'}
        </div>
      `}
      ${pageDate ? `<div class="rb-page-date">Portal: ${pageDate}</div>` : ''}
      ${!same ? `<button class="rb-btn" type="button">Atualizar valor no Radar</button>` : ''}
    `;

    badge.querySelector('.rb-close').addEventListener('click', () => badge.remove());

    if (!same) {
      const updateBtn = badge.querySelector('.rb-btn');
      updateBtn.addEventListener('click', async () => {
        updateBtn.disabled = true;
        updateBtn.textContent = 'Atualizando…';
        try {
          const resp = await chrome.runtime.sendMessage({
            type: 'RADAR_UPDATE_PRICE',
            url: pageUrl,
            newPrice: currentPrice,
            pageDate
          });
          if (resp?.ok) {
            updateBtn.textContent = 'Atualizado ✓';
            updateBtn.classList.add('rb-btn--success');
          } else {
            updateBtn.textContent = resp?.error || 'Erro ao atualizar';
            updateBtn.disabled = false;
          }
        } catch {
          updateBtn.textContent = 'Erro ao atualizar';
          updateBtn.disabled = false;
        }
      });
    }

    document.body.appendChild(badge);
    requestAnimationFrame(() => badge.classList.add('is-visible'));
  }

  // Tries injection with retries to wait for dynamic content to load
  function bootBadge() {
    const delays = [800, 2000, 4000];
    for (const delay of delays) {
      window.setTimeout(tryInject, delay);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootBadge, { once: true });
  } else {
    bootBadge();
  }

  // ── Responde ao bot de verificação automática ─────────────────
  const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

  // Frases que os portais usam quando o anúncio saiu do ar. Procuradas só no
  // título e nos cabeçalhos/avisos da página (não no corpo inteiro, onde
  // menus e outros anúncios poderiam ter as mesmas palavras).
  const REMOVED_PHRASES = [
    'nao encontrad', 'not found', 'pagina nao existe',
    'nao esta mais disponivel', 'nao estao mais disponiveis',
    'anuncio removido', 'anuncio foi removido', 'anuncio expirado', 'anuncio expirou',
    'anuncio desativado', 'anuncio encerrado', 'anuncio inativo',
    'imovel indisponivel', 'imovel ja foi vendido', 'imovel foi vendido',
  ];

  function isPageRemoved() {
    if (/(SoldOut|Discontinued|OutOfStock)$/i.test(ldOffer()?.availability || '')) return true;
    const title = fold(document.title);
    if (/\b404\b/.test(title)) return true;
    if (document.querySelector('[class*="notFound"],[class*="not-found"],[class*="errorPage"],[class*="error-page"],[class*="adUnavailable"],[class*="ad-unavailable"],[class*="listing-unavailable"]')) return true;
    const texts = [title, ...[...document.querySelectorAll('h1, h2, [role="alert"], [class*="unavailable" i], [class*="expired" i]')]
      .slice(0, 20).map((el) => fold(el.textContent).slice(0, 200))];
    return texts.some((t) => REMOVED_PHRASES.some((p) => t.includes(p)));
  }

  function isBlocked() {
    const title = fold(document.title);
    if (/just a moment|attention required|access denied|acesso negado|captcha|verificacao de seguranca|are you a robot|robo/.test(title)) return true;
    return Boolean(document.querySelector('#challenge-form, #cf-challenge-running, iframe[src*="captcha"], iframe[src*="challenges.cloudflare"], [class*="captcha" i]'));
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'RADAR_SCAN_PAGE_PRICE') {
      const isIndividual = Boolean(portal.isIndividualPage());
      const price = isIndividual ? (portal.getCurrentPrice() || 0) : 0;
      sendResponse({ ok: true, price, isIndividual, isRemoved: isPageRemoved(), isBlocked: isBlocked(), url: location.href });
      return true;
    }
  });
})();
