(() => {
  const STORAGE_KEY = 'properties';
  const PENDING_CAPTURE_KEY = 'pendingCapture';
  const DEBUG_KEY = 'debugCaptureState';
  const CARD_SELECTOR = 'section.olx-adcard';
  const INJECTED_ATTR = 'data-radar-injected';
  const BUTTON_CLASS = 'radar-imoveis-capture-btn';

  function debug(...args) {
    console.log('[Radar OLX]', ...args);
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

  function sameComparableUrl(left, right) {
    return normalizeStoredUrl(left) && normalizeStoredUrl(left) === normalizeStoredUrl(right);
  }

  function normalizeItem(item) {
    const price = Number(item.priceCurrent ?? item.price ?? 0);
    return {
      id: item.id || crypto.randomUUID(),
      title: item.title || 'Sem título',
      portal: item.portal || 'manual',
      url: item.url || '',
      price,
      priceInitial: Number(item.priceInitial ?? price),
      priceCurrent: price,
      recordDate: item.recordDate || new Date().toISOString().slice(0, 10),
      status: item.status || 'active',
      groupKey: (item.groupKey || item.group || '').trim(),
      typology: (item.typology || '').trim(),
      location: (item.location || '').trim(),
      tagline: (item.tagline || '').trim(),
      notes: (item.notes || '').trim(),
      isManual: item.isManual !== false,
      createdAt: item.createdAt || new Date().toISOString(),
      updatedAt: item.updatedAt || new Date().toISOString(),
      history: Array.isArray(item.history) ? item.history : []
    };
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
      recordDate: new Date().toISOString().slice(0, 10),
      status: 'active',
      groupKey: '',
      typology,
      location,
      tagline: taglineParts.join(' · ').slice(0, 120),
      notes
    };
  }

  async function upsertCapturedProperty(payload) {
    const store = await chrome.storage.local.get([STORAGE_KEY]);
    const items = Array.isArray(store[STORAGE_KEY]) ? store[STORAGE_KEY].map(normalizeItem) : [];
    const now = new Date().toISOString();
    const existingIndex = items.findIndex((item) => sameComparableUrl(item.url, payload.url));

    if (existingIndex >= 0) {
      const current = items[existingIndex];
      const history = Array.isArray(current.history) ? [...current.history] : [];
      const nextPrice = Number(payload.price || current.priceCurrent || 0);

      if (Number(current.priceCurrent) !== nextPrice && nextPrice > 0) {
        history.unshift({
          type: 'price_update',
          label: `Preço alterado de ${current.priceCurrent} para ${nextPrice}`,
          at: now
        });
      }

      items[existingIndex] = normalizeItem({
        ...current,
        ...payload,
        price: nextPrice || current.priceCurrent,
        priceCurrent: nextPrice || current.priceCurrent,
        priceInitial: current.priceInitial || nextPrice || current.priceCurrent,
        updatedAt: now,
        history
      });

      await chrome.storage.local.set({ [STORAGE_KEY]: items });
      return { mode: 'updated', item: items[existingIndex] };
    }

    const next = normalizeItem({
      ...payload,
      id: crypto.randomUUID(),
      price: Number(payload.price || 0),
      priceInitial: Number(payload.price || 0),
      priceCurrent: Number(payload.price || 0),
      createdAt: now,
      updatedAt: now,
      history: [{ type: 'created', label: `Capturado da OLX com preço ${Number(payload.price || 0)}`, at: now }]
    });

    items.unshift(next);
    await chrome.storage.local.set({ [STORAGE_KEY]: items });
    return { mode: 'created', item: next };
  }

  async function handleCapture(event, card, button) {
    event.preventDefault();
    event.stopPropagation();

    const payload = collectCardData(card);
    debug('botão clicado', payload);

    if (!payload.title || !payload.url) {
      console.error('[Radar OLX] Não foi possível capturar título ou URL do card.', card);
      await setDebugState({ phase: 'validation_error', error: 'Payload sem título ou URL.', payload });
      button.textContent = 'Erro ao capturar';
      setTimeout(() => { button.textContent = '✓ Salvar no Radar'; }, 1800);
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
      button.textContent = opened ? 'Salvo' : 'Salvo (abra o Radar)';
      setTimeout(() => {
        button.disabled = false;
        button.textContent = '✓ Salvar no Radar';
      }, 1800);
    } catch (error) {
      console.error('[Radar OLX] Falha ao salvar captura:', error);
      await setDebugState({ phase: 'fatal_error', error: error?.message || String(error), title: payload.title, url: payload.url });
      button.disabled = false;
      button.textContent = 'Erro ao salvar';
      setTimeout(() => { button.textContent = '✓ Salvar no Radar'; }, 1800);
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

  function scan() { document.querySelectorAll(CARD_SELECTOR).forEach(injectIntoCard); }

  const observer = new MutationObserver(() => scan());
  observer.observe(document.documentElement, { childList: true, subtree: true });

  scan();
  setInterval(scan, 1500);
  setDebugState({ phase: 'content_loaded', href: location.href }).catch(() => {});
  debug('content script carregado');
})();
