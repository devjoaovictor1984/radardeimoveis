(() => {
  const PENDING_CAPTURE_KEY = 'pendingCapture';
  const DEBUG_KEY = 'debugCaptureState';
  const CARD_SELECTOR = 'section.olx-adcard';
  const INJECTED_ATTR = 'data-radar-injected';
  const BUTTON_CLASS = 'radar-imoveis-capture-btn';


  function debug(...args) {
    console.log('[Radar OLX]', ...args);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function parseMoney(value) {
    const raw = String(value || '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.');
    const number = Number(raw);
    return Number.isFinite(number) ? number : 0;
  }

  function text(el) {
    return (el?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeStoredUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const url = new URL(raw);
      url.hash = '';
      if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
      url.hostname = url.hostname.toLowerCase();
      return url.toString();
    } catch {
      return raw;
    }
  }

  async function setDebugState(payload) {
    try {
      await chrome.storage.local.set({
        [DEBUG_KEY]: {
          at: new Date().toISOString(),
          source: 'content/olx.js',
          ...payload
        }
      });
    } catch (error) {
      console.error('[Radar OLX] erro ao gravar debugState:', error);
    }
  }

  function collectCardData(card) {
    const link = card.querySelector('[data-testid="adcard-link"], a.olx-adcard__link');
    const title = text(card.querySelector('.olx-adcard__title')) || text(link);
    const priceText = text(card.querySelector('.olx-adcard__price'));
    const location = text(card.querySelector('.olx-adcard__location'));
    const publishedAt = text(card.querySelector('.olx-adcard__date'));
    const image = card.querySelector('picture img')?.getAttribute('src') || '';

    const details = [...card.querySelectorAll('.olx-adcard__detail')]
      .map((node) => node.getAttribute('aria-label') || text(node))
      .map((value) => String(value || '').trim())
      .filter(Boolean);

    const priceInfos = [...card.querySelectorAll('.olx-adcard__price-info')]
      .map((node) => text(node))
      .filter(Boolean);

    let area = 0;
    for (const label of details) {
      const match = label.match(/(\d+[\.,]?\d*)\s*metros?\s*quadrados?/i);
      if (match) { area = Number(match[1].replace(',', '.')); break; }
    }

    const typology = details.join(' · ');
    const taglineParts = [location, details.slice(0, 2).join(' · ')].filter(Boolean);
    const notes = [
      'Capturado da OLX em card de listagem.',
      publishedAt ? `Publicado na OLX: ${publishedAt}` : '',
      details.length ? `Detalhes: ${details.join(' | ')}` : '',
      priceInfos.length ? `Infos de preço: ${priceInfos.join(' | ')}` : '',
      image ? `Imagem: ${image}` : ''
    ].filter(Boolean).join('\n');

    return {
      title,
      portal: 'olx',
      url: normalizeStoredUrl(link?.href || ''),
      price: parseMoney(priceText),
      area,
      recordDate: new Date().toISOString().slice(0, 10),
      status: 'active',
      groupKey: '',
      typology,
      location,
      tagline: taglineParts.join(' · ').slice(0, 120),
      notes,
      imageUrl: image
    };
  }

  // Salva pelo service worker: mesma normalização, trava de concorrência e
  // regra de recaptura (não zera dias no radar nem apaga foto) de todos os portais.
  async function upsertCapturedProperty(payload) {
    const response = await chrome.runtime.sendMessage({ type: 'RADAR_UPSERT_PROPERTY', payload });
    if (!response?.ok) throw new Error(response?.error || 'Falha ao salvar captura.');
    return response;
  }


  async function isLoggedIn() {
    try {
      const stored = await chrome.storage.local.get('userSession');
      return Boolean(stored?.userSession?.uid);
    } catch {
      return false;
    }
  }

  async function isWithinLimit() {
    try {
      const stored = await chrome.storage.local.get(['userSession', 'properties']);
      const plan = stored?.userSession?.plan || 'free';
      if (plan === 'premium') return true;
      const count = Array.isArray(stored.properties) ? stored.properties.length : 0;
      return count < 20;
    } catch {
      return true;
    }
  }

  function showFeedback(button, message, originalText, tone = 'neutral') {
    button.disabled = false;
    button.textContent = message;
    button.style.background = tone === 'error' ? '#ef4444' : tone === 'success' ? '#22c55e' : '#6b7280';
    setTimeout(() => {
      button.textContent = originalText;
      button.style.background = '#ff8a1d';
    }, 2200);
  }

  async function handleCapture(event, card, button) {
    event.preventDefault();
    event.stopPropagation();

    const originalText = button.textContent;
    const payload = collectCardData(card);
    debug('botão clicado', payload);

    // Verifica login
    if (!(await isLoggedIn())) {
      showFeedback(button, 'Faça login no Radar', originalText, 'error');
      try { await chrome.runtime.sendMessage({ type: 'RADAR_OPEN_PANEL' }); } catch { /* ignora */ }
      return;
    }

    // Verifica limite do plano
    if (!(await isWithinLimit())) {
      showFeedback(button, 'Limite atingido — veja o Radar', originalText, 'error');
      try { await chrome.runtime.sendMessage({ type: 'RADAR_OPEN_PANEL' }); } catch { /* ignora */ }
      return;
    }

    if (!payload.title || !payload.url) {
      console.error('[Radar OLX] Não foi possível capturar título ou URL do card.', card);
      await setDebugState({ phase: 'validation_error', error: 'Payload sem título ou URL.', payload });
      showFeedback(button, 'Erro ao capturar', originalText, 'error');
      return;
    }

    button.disabled = true;
    button.textContent = 'Salvando...';

    try {
      await setDebugState({ phase: 'click_received', title: payload.title, url: payload.url });
      const upsertResult = await upsertCapturedProperty(payload);
      await chrome.storage.local.set({ [PENDING_CAPTURE_KEY]: payload });
      await setDebugState({ phase: 'saved_in_content', title: payload.title, url: payload.url, mode: upsertResult.mode });

      let opened = false;
      let openError = null;
      try {
        const response = await chrome.runtime.sendMessage({ type: 'RADAR_OPEN_PANEL', payload: { title: payload.title, url: payload.url } });
        opened = Boolean(response?.ok);
        openError = response?.error || null;
      } catch (error) {
        openError = error?.message || String(error);
      }

      await setDebugState({ phase: 'completed', title: payload.title, url: payload.url, mode: upsertResult.mode, opened, openError });
      showFeedback(button, opened ? 'Salvo ✓' : 'Salvo (abra o Radar)', originalText, 'success');
    } catch (error) {
      console.error('[Radar OLX] Falha ao salvar captura:', error);
      await setDebugState({ phase: 'fatal_error', error: error?.message || String(error), title: payload.title, url: payload.url });
      showFeedback(button, error?.message?.slice(0, 30) || 'Erro ao salvar', originalText, 'error');
    }
  }

  function injectIntoCard(card) {
    if (!(card instanceof HTMLElement) || card.getAttribute(INJECTED_ATTR) === '1') return;
    const contactArea = card.querySelector('.olx-adcard__contact');
    if (!contactArea) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.textContent = '✓ Salvar no Radar';
    button.style.cssText = [
      'margin-top:8px','padding:8px 12px','border-radius:10px','border:1px solid rgba(0,0,0,.12)',
      'background:#ff8a1d','color:#111','font-weight:700','cursor:pointer','width:100%'
    ].join(';');

    button.addEventListener('click', (event) => handleCapture(event, card, button), true);
    button.addEventListener('mousedown', (event) => { event.preventDefault(); event.stopPropagation(); }, true);
    button.addEventListener('mouseup', (event) => { event.preventDefault(); event.stopPropagation(); }, true);

    contactArea.appendChild(button);
    card.setAttribute(INJECTED_ATTR, '1');
    debug('botão injetado em card', collectCardData(card).title);
  }

  // ══════════════════════════════════════════════════════════════
  //  CAPTURA EM MASSA — varre a listagem inteira paginando à vista
  // ══════════════════════════════════════════════════════════════


  // Cabeçalho da listagem: "1 - 21 de 21 resultados". É o sinal mais confiável de
  // fim da busca: depois do último resultado a OLX "completa" com qualquer anúncio.
  function readResultsRange() {
    for (const el of document.querySelectorAll('p, span, h2')) {
      if (el.children.length) continue;
      const match = (el.textContent || '').trim().match(/^([\d.]+)\s*-\s*([\d.]+)\s+de\s+([\d.]+)\s+resultados?$/i);
      if (match) {
        const toNumber = (value) => Number(value.replace(/\./g, ''));
        return { start: toNumber(match[1]), end: toNumber(match[2]), total: toNumber(match[3]) };
      }
    }
    return null;
  }

  // Bairro escolhido no filtro de localização: /estado-mt/regiao-de-cuiaba/cuiaba/quilombo
  function locationFromUrl() {
    const segments = location.pathname.split('/').filter(Boolean);
    const stateIndex = segments.findIndex((segment) => /^estado-[a-z]{2}$/.test(segment));
    return stateIndex >= 0 && segments.length - stateIndex >= 4 ? segments[segments.length - 1] : '';
  }

  // Avança a paginação SEM perder os filtros: reconstrói a partir da URL atual
  // (que já carrega o filtro do usuário) e só altera o parâmetro de página ?o=.
  // Só avança se o cabeçalho ou o botão de próxima página indicarem que há mais.
  function findNextPageUrl() {
    const range = readResultsRange();
    if (range && range.end >= range.total) return '';
    let targetPage = 0;
    const selectors = [
      'a[data-lurker-detail="next_page"]',
      'a[data-lurker-detail="forward_button"]',
      'a[rel="next"]',
      'a[aria-label*="Próxima" i]',
      'a[aria-label*="seguinte" i]'
    ];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (el?.href) {
        try { targetPage = Number(new URL(el.href).searchParams.get('o')) || 0; } catch { /* ignora */ }
        break;
      }
    }
    // Sem botão e sem cabeçalho não há como saber se existe próxima página: para.
    if (!targetPage && !range) return '';
    try {
      const url = new URL(location.href);
      const current = Number(url.searchParams.get('o') || '1') || 1;
      const next = targetPage > current ? targetPage : current + 1;
      url.searchParams.set('o', String(next));
      return url.toString();
    } catch {
      return '';
    }
  }

  // Lê a faixa de preço do filtro da OLX na URL (ps = preço inicial, pe = preço final)
  function readUrlPriceRange() {
    try {
      const params = new URL(location.href).searchParams;
      const min = Number(params.get('ps')) || 0;
      const max = Number(params.get('pe')) || 0;
      return { min, max };
    } catch {
      return { min: 0, max: 0 };
    }
  }

  // Detecta cards de locação/temporada (preço por mês) para não misturar com venda
  function cardIsRental(card) {
    const priceText = text(card.querySelector('.olx-adcard__price')).toLowerCase();
    if (/m[êe]s|mensal|tempor[áa]da/.test(priceText)) return true;
    const infos = [...card.querySelectorAll('.olx-adcard__price-info, .olx-adcard__detail')]
      .map((n) => (n.textContent || '').toLowerCase()).join(' ');
    return /aluguel|loca[çc][ãa]o|tempor[áa]da|\/m[êe]s/.test(infos);
  }

  // Adaptador para a captura em massa compartilhada (content/bulk-capture.js)
  globalThis.__radarPortal = {
    portal: 'olx',
    label: 'OLX',
    cardSelector: CARD_SELECTOR,
    extract: collectCardData,
    isRental: (card) => cardIsRental(card),
    nextPageUrl: findNextPageUrl,
    resultCardLimit: () => {
      const range = readResultsRange();
      return range ? Math.max(0, range.end - range.start + 1) : 0;
    },
    locationFromUrl,
    priceRangeFromUrl: () => readUrlPriceRange(),
    searchKeywords: () => {
      try { return new URL(location.href).searchParams.get('q') || ''; } catch { return ''; }
    },
    suggestGroupName: () => {
      try { return (new URL(location.href).searchParams.get('q') || '').replace(/\+/g, ' '); } catch { return ''; }
    }
  };

  function scan() {
    document.querySelectorAll(CARD_SELECTOR).forEach(injectIntoCard);
  }

  const observer = new MutationObserver(() => scan());
  observer.observe(document.documentElement, { childList: true, subtree: true });

  scan();
  setInterval(scan, 1500);
  setDebugState({ phase: 'content_loaded', href: location.href }).catch(() => {});
  debug('content script carregado');
})();
