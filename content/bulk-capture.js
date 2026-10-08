/* ═══════════════════════════════════════════════════════════
   content/bulk-capture.js — captura em massa (todos os portais)
   Carregado DEPOIS do script do portal, que registra um adaptador:

   globalThis.__radarPortal = {
     portal: 'olx',
     label: 'OLX',
     cardSelector: 'section.olx-adcard',
     extract(card)        → payload do imóvel (obrigatório: title, url, price)
     nextPageUrl()        → URL da próxima página ('' se não houver)
     isRental?(card, payload) → true para anúncio de locação
     prepareCard?(card)   → Promise; ex.: rolar até o card para carregar a foto
     priceRangeFromUrl?() → { min, max } do filtro do próprio portal
     searchKeywords?()    → termos distintivos da busca
   }

   O salvamento passa pelo service worker (RADAR_UPSERT_PROPERTY), que aplica
   login, limite do plano, normalização e a trava de concorrência.
   ═══════════════════════════════════════════════════════════ */
(() => {
  if (globalThis.__radarBulkBooted) return;
  const adapter = globalThis.__radarPortal;
  if (!adapter?.cardSelector || typeof adapter.extract !== 'function') return;
  globalThis.__radarBulkBooted = true;

  const JOB_KEY = 'radarBulkJob';
  const BTN_ID = 'radar-bulk-launch';
  const MODAL_ID = 'radar-bulk-modal';
  const PANEL_ID = 'radar-bulk-progress';
  const MAX_PAGES = 50;
  let loopStarted = false; // o loop roda 1x por carregamento de página

  const KEYWORD_STOPWORDS = new Set([
    'de', 'da', 'do', 'das', 'dos', 'e', 'em', 'no', 'na', 'nos', 'nas', 'a', 'o', 'as', 'os',
    'para', 'com', 'condominio', 'condominios', 'cond', 'residencial', 'edificio', 'ed',
    'casa', 'casas', 'apartamento', 'apartamentos', 'apto', 'aptos', 'sobrado', 'terreno',
    'venda', 'aluguel', 'locacao', 'imovel', 'imoveis', 'cuiaba', 'varzea', 'grande', 'mt',
    'rua', 'avenida', 'av', 'bairro', 'jardim', 'centro'
  ]);

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const text = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
  const debug = (...args) => console.log(`[Radar ${adapter.label || adapter.portal}]`, ...args);

  function normalizeText(value) {
    return String(value || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  }

  function normalizeUrl(value) {
    try {
      const url = new URL(String(value || ''), location.origin);
      url.hash = '';
      if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
      url.hostname = url.hostname.toLowerCase();
      return url.toString();
    } catch {
      return String(value || '');
    }
  }

  function escAttr(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  // ── Estado do job (persistido: sobrevive à troca de página) ──
  async function readJob() {
    try {
      const job = (await chrome.storage.local.get(JOB_KEY))[JOB_KEY] || null;
      return job && job.portal === adapter.portal ? job : null;
    } catch {
      return null;
    }
  }

  async function writeJob(job) {
    await chrome.storage.local.set({ [JOB_KEY]: job });
  }

  async function isCancelled() {
    const job = await readJob();
    return !job || job.cancelled === true || job.active === false;
  }

  async function isLoggedIn() {
    try {
      return Boolean((await chrome.storage.local.get('userSession'))?.userSession?.uid);
    } catch {
      return false;
    }
  }

  async function getExistingGroups() {
    try {
      const store = await chrome.storage.local.get(['propertyGroups', 'properties']);
      const labels = new Map();
      const add = (raw) => {
        const label = String(raw || '').replace(/\s+/g, ' ').trim();
        if (label) labels.set(normalizeText(label), label);
      };
      (Array.isArray(store.propertyGroups) ? store.propertyGroups : []).forEach((e) => add(e?.label || e?.name || e));
      (Array.isArray(store.properties) ? store.properties : []).forEach((i) => add(i?.groupKey));
      return [...labels.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    } catch {
      return [];
    }
  }

  // ── Inferências para pré-preencher o modal ────────────────
  function inferGroupName() {
    const suggested = typeof adapter.suggestGroupName === 'function' ? adapter.suggestGroupName() : '';
    const base = suggested || text(document.querySelector('h1')) || (document.title || '').replace(/\s*[|–-].*$/, '');
    return base.replace(/\s+/g, ' ').trim().slice(0, 60);
  }

  function inferKeywords() {
    const raw = typeof adapter.searchKeywords === 'function' ? adapter.searchKeywords() : '';
    return normalizeText(raw).split(' ').filter((t) => t.length >= 3 && !KEYWORD_STOPWORDS.has(t));
  }

  function waitForCards(timeoutMs = 10000) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        const cards = [...document.querySelectorAll(adapter.cardSelector)];
        if (cards.length) return resolve(cards);
        if (Date.now() - started >= timeoutMs) return resolve([]);
        setTimeout(tick, 500);
      };
      tick();
    });
  }

  /** Motivo para ignorar o card ('' = captura). */
  function rejectReason(card, payload, job) {
    if (job.skipRentals !== false && typeof adapter.isRental === 'function' && adapter.isRental(card, payload)) return 'rental';
    const price = Number(payload.price ?? payload.priceCurrent) || 0;
    if (job.priceMin && price && price < job.priceMin) return 'price';
    if (job.priceMax && price && price > job.priceMax) return 'price';
    if (Array.isArray(job.places) && job.places.length && !matchesPlace(payload, job.places)) return 'place';
    if (Array.isArray(job.keywords) && job.keywords.length) {
      const haystack = normalizeText(`${payload.title} ${payload.typology} ${payload.location} ${payload.notes || ''}`);
      if (!job.keywords.every((kw) => haystack.includes(kw))) return 'keywords';
    }
    return '';
  }

  // Busca por texto (ex.: OLX ?q=) é ordenada por relevância e o portal completa a
  // lista com anúncios "parecidos". Depois que os resultados reais aparecem, uma
  // sequência de cards sem as palavras-chave indica que a busca de verdade acabou.
  const RELEVANCE_END_RUN = 12;

  // ── Bairro: confere só a LOCALIZAÇÃO do anúncio, nunca o título ──
  // (título "próximo ao Jardim Itália" de um imóvel no Carumbé não pode passar)
  const PLACE_ABBREVIATIONS = [
    [/\bjd\b/g, 'jardim'], [/\bres\b/g, 'residencial'], [/\bpq\b/g, 'parque'],
    [/\bvl\b/g, 'vila'], [/\bcond\b/g, 'condominio'], [/\bst\b/g, 'setor'],
  ];

  function normalizePlace(value) {
    let result = normalizeText(value).replace(/\./g, ' ');
    for (const [pattern, full] of PLACE_ABBREVIATIONS) result = result.replace(pattern, full);
    return result.replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function locationParts(payload) {
    return [payload.neighborhood, ...String(payload.location || '').split(/[,·\/|–—]| - /)]
      .map((part) => String(part || '').trim())
      .filter(Boolean);
  }

  function matchesPlace(payload, places) {
    const parts = locationParts(payload).map(normalizePlace);
    return places.some((place) => parts.includes(place));
  }

  function parsePlaces(value) {
    return String(value || '').split(',').map(normalizePlace).filter(Boolean);
  }

  /** Se o texto buscado no portal é o nome de um bairro presente nos cards da página, devolve esse bairro. */
  function detectPlaceFromSearch(searchText) {
    const target = normalizePlace(searchText);
    if (!target) return '';
    for (const card of document.querySelectorAll(adapter.cardSelector)) {
      let payload = null;
      try { payload = adapter.extract(card); } catch { continue; }
      const hit = payload && locationParts(payload).find((part) => normalizePlace(part) === target);
      if (hit) return hit;
    }
    return '';
  }

  // ── UI ─────────────────────────────────────────────────────
  function ensureStyles() {
    if (document.getElementById('radar-bulk-style')) return;
    const style = document.createElement('style');
    style.id = 'radar-bulk-style';
    style.textContent = `
      #${BTN_ID}{position:fixed;left:20px;bottom:20px;z-index:2147483646;display:flex;align-items:center;gap:8px;
        padding:12px 16px;border:none;border-radius:12px;background:#111827;color:#fff;font:700 13px -apple-system,Arial,sans-serif;
        cursor:pointer;box-shadow:0 8px 28px rgba(0,0,0,.45),0 0 0 1px rgba(255,255,255,.08);transition:transform .15s,background .15s}
      #${BTN_ID}:hover{background:#1f2937;transform:translateY(-2px)}
      #${BTN_ID} .rbk-dot{width:8px;height:8px;border-radius:50%;background:#f97316}
      #${MODAL_ID}{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;
        background:rgba(2,6,23,.62);backdrop-filter:blur(2px);font-family:-apple-system,Arial,sans-serif}
      #${MODAL_ID} .rbk-card{width:340px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);overflow-y:auto;box-sizing:border-box;background:#0f172a;color:#e5e7eb;border-radius:16px;padding:20px;
        box-shadow:0 24px 60px rgba(0,0,0,.6),0 0 0 1px rgba(255,255,255,.08)}
      #${MODAL_ID} h3{margin:0 0 6px;font-size:16px;color:#fff}
      #${MODAL_ID} p{margin:0 0 14px;font-size:12px;line-height:1.5;color:#94a3b8}
      #${MODAL_ID} label{display:block;font-size:11px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;color:#64748b;margin-bottom:6px}
      #${MODAL_ID} input{width:100%;box-sizing:border-box;padding:11px 12px;margin-bottom:16px;border-radius:10px;
        border:1px solid rgba(255,255,255,.12);background:#1e293b;color:#fff;font-size:14px}
      #${MODAL_ID} input:focus{outline:none;border-color:#f97316}
      #${MODAL_ID} .rbk-hint{font-size:11px;margin:-10px 0 14px;min-height:14px}
      #${MODAL_ID} .rbk-hint--ok{color:#4ade80}
      #${MODAL_ID} .rbk-hint--new{color:#94a3b8}
      #${MODAL_ID} .rbk-hint--warn{color:#fbbf24}
      #${MODAL_ID} .rbk-range{display:flex;align-items:center;gap:8px}
      #${MODAL_ID} .rbk-range input{margin-bottom:12px}
      #${MODAL_ID} .rbk-range-sep{color:#64748b;font-size:12px;margin-bottom:12px}
      #${MODAL_ID} .rbk-check{display:flex;align-items:center;gap:8px;text-transform:none;letter-spacing:0;font-weight:500;color:#cbd5e1;font-size:12px;margin-bottom:16px;cursor:pointer}
      #${MODAL_ID} .rbk-check input{width:auto;margin:0}
      #${MODAL_ID} .rbk-actions{display:flex;gap:10px}
      #${MODAL_ID} button{flex:1;padding:11px;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer}
      #${MODAL_ID} .rbk-cancel{background:#1e293b;color:#cbd5e1}
      #${MODAL_ID} .rbk-start{background:#f97316;color:#fff}
      #${MODAL_ID} .rbk-start:hover{background:#ea6c0c}
      #${PANEL_ID}{position:fixed;left:20px;bottom:20px;z-index:2147483646;width:280px;max-width:calc(100vw - 40px);
        background:#0f172a;color:#e5e7eb;border-radius:14px;padding:14px 16px;font:12px -apple-system,Arial,sans-serif;
        box-shadow:0 12px 40px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.08)}
      #${PANEL_ID} .rbk-title{font-weight:700;color:#fff;margin-bottom:8px}
      #${PANEL_ID} .rbk-sub{color:#94a3b8;margin-bottom:10px}
      #${PANEL_ID} .rbk-bar{height:6px;border-radius:6px;background:rgba(255,255,255,.08);overflow:hidden;margin-bottom:10px}
      #${PANEL_ID} .rbk-bar>span{display:block;height:100%;background:linear-gradient(90deg,#f97316,#fb923c);width:0;transition:width .3s}
      #${PANEL_ID} .rbk-counts{display:flex;flex-wrap:wrap;gap:4px 12px;color:#cbd5e1;margin-bottom:10px}
      #${PANEL_ID} .rbk-counts b{color:#fff}
      #${PANEL_ID} button{width:100%;padding:9px;border:none;border-radius:9px;font-size:12px;font-weight:700;cursor:pointer}
      #${PANEL_ID} .rbk-stop{background:#7f1d1d;color:#fecaca}
      #${PANEL_ID} .rbk-open{background:#f97316;color:#fff}
    `;
    document.documentElement.appendChild(style);
  }

  function ensureLaunchButton() {
    if (loopStarted) return;
    const hasCards = Boolean(document.querySelector(adapter.cardSelector));
    const existing = document.getElementById(BTN_ID);
    if (!hasCards) { existing?.remove(); return; }
    if (existing) return;
    ensureStyles();
    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.innerHTML = '<span class="rbk-dot"></span> Capturar todos no Radar';
    btn.addEventListener('click', openModal);
    document.body.appendChild(btn);
  }

  async function openModal() {
    if (!(await isLoggedIn())) {
      try { await chrome.runtime.sendMessage({ type: 'RADAR_OPEN_PANEL' }); } catch { /* ignora */ }
      return;
    }
    if (document.getElementById(MODAL_ID)) return;
    ensureStyles();

    const range = typeof adapter.priceRangeFromUrl === 'function' ? adapter.priceRangeFromUrl() : { min: 0, max: 0 };
    const groups = await getExistingGroups();
    const groupKeys = new Set(groups.map(normalizeText));
    const overlay = document.createElement('div');
    overlay.id = MODAL_ID;
    overlay.innerHTML = `
      <div class="rbk-card">
        <h3>Capturar imóveis da busca</h3>
        <p>O Radar percorre a listagem do ${escAttr(adapter.label || adapter.portal)} página por página e salva os imóveis no conjunto escolhido. Use a faixa de preço para ignorar anúncios fora do filtro.</p>
        <label for="rbk-group">Conjunto comparável</label>
        <input id="rbk-group" type="text" maxlength="60" list="rbk-existing-groups" placeholder="Ex.: Apartamentos 3Q Jardim Itália" autocomplete="off" />
        <datalist id="rbk-existing-groups">${groups.map((g) => `<option value="${escAttr(g)}"></option>`).join('')}</datalist>
        <div class="rbk-hint" id="rbk-group-hint"></div>
        <label for="rbk-places">Bairro(s), conferido na localização do anúncio</label>
        <input id="rbk-places" type="text" maxlength="120" placeholder="Opcional. Ex.: Jardim Itália, Santa Rosa" />
        <label for="rbk-keywords">Só capturar anúncios que mencionem</label>
        <input id="rbk-keywords" type="text" maxlength="80" placeholder="Opcional. Ex.: primor torres" />
        <label>Faixa de preço (R$), opcional</label>
        <div class="rbk-range">
          <input id="rbk-price-min" type="number" min="0" step="1000" placeholder="mínimo" />
          <span class="rbk-range-sep">até</span>
          <input id="rbk-price-max" type="number" min="0" step="1000" placeholder="máximo" />
        </div>
        <label class="rbk-check">
          <input id="rbk-skip-rentals" type="checkbox" checked />
          <span>Ignorar anúncios de locação (preço por mês)</span>
        </label>
        <div class="rbk-actions">
          <button class="rbk-cancel" type="button">Cancelar</button>
          <button class="rbk-start" type="button">Iniciar varredura</button>
        </div>
      </div>`;

    const groupInput = overlay.querySelector('#rbk-group');
    const hint = overlay.querySelector('#rbk-group-hint');
    const updateHint = () => {
      const key = normalizeText(groupInput.value);
      if (!key) { hint.textContent = ''; hint.className = 'rbk-hint'; return; }
      const exists = groupKeys.has(key);
      hint.textContent = exists
        ? '✓ Conjunto existente. Novos anúncios entram nele e os já salvos são atualizados.'
        : '+ Um novo conjunto será criado.';
      hint.className = `rbk-hint ${exists ? 'rbk-hint--ok' : 'rbk-hint--new'}`;
    };
    groupInput.value = inferGroupName();
    groupInput.addEventListener('input', updateHint);
    updateHint();

    const placesInput = overlay.querySelector('#rbk-places');
    const kwInput = overlay.querySelector('#rbk-keywords');
    // Busca por texto: o portal mistura anúncios parecidos e de outros bairros.
    // Se o texto buscado é um bairro, confere a localização; senão, usa palavra-chave.
    const searchText = typeof adapter.searchKeywords === 'function' ? adapter.searchKeywords().trim() : '';
    const placeFromSearch = detectPlaceFromSearch(searchText);
    // Bairro escolhido no filtro do portal (ex.: OLX /cuiaba/quilombo) também vira filtro:
    // se o portal "completar" a listagem com outros bairros, eles ficam de fora.
    const placeFromUrl = typeof adapter.locationFromUrl === 'function'
      ? detectPlaceFromSearch(adapter.locationFromUrl())
      : '';
    placesInput.value = [...new Set([placeFromSearch, placeFromUrl].filter(Boolean))].join(', ');
    if (!placeFromSearch) kwInput.value = inferKeywords().join(' ');

    const kwHint = document.createElement('div');
    kwInput.insertAdjacentElement('afterend', kwHint);
    const updateKwHint = () => {
      if (!searchText) { kwHint.textContent = ''; kwHint.className = 'rbk-hint'; return; }
      const hasKeyword = normalizeText(kwInput.value).split(' ').some((t) => t.length >= 3);
      const hasPlace = parsePlaces(placesInput.value).length > 0;
      const ok = hasKeyword || hasPlace;
      kwHint.textContent = ok
        ? '✓ O Radar confere cada anúncio e para sozinho quando os resultados da sua busca acabarem.'
        : '⚠ Sem bairro ou palavra-chave, o Radar também salva anúncios de outros bairros que o portal mistura na busca.';
      kwHint.className = `rbk-hint ${ok ? 'rbk-hint--ok' : 'rbk-hint--warn'}`;
    };
    kwInput.addEventListener('input', updateKwHint);
    placesInput.addEventListener('input', updateKwHint);
    updateKwHint();
    const minInput = overlay.querySelector('#rbk-price-min');
    const maxInput = overlay.querySelector('#rbk-price-max');
    if (range?.min) minInput.value = range.min;
    if (range?.max) maxInput.value = range.max;

    const close = () => overlay.remove();
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.rbk-cancel').addEventListener('click', close);
    overlay.querySelector('.rbk-start').addEventListener('click', async () => {
      const groupKey = groupInput.value.replace(/\s+/g, ' ').trim();
      if (!groupKey) { groupInput.focus(); return; }
      close();
      await startJob({
        groupKey,
        priceMin: Number(minInput.value) || 0,
        priceMax: Number(maxInput.value) || 0,
        skipRentals: overlay.querySelector('#rbk-skip-rentals').checked,
        keywords: normalizeText(kwInput.value).split(' ').filter((t) => t.length >= 3),
        places: parsePlaces(placesInput.value),
        textSearch: Boolean(searchText),
      });
    });

    document.body.appendChild(overlay);
    requestAnimationFrame(() => groupInput.focus());
  }

  function renderPanel(job, { done = false, summary = '' } = {}) {
    ensureStyles();
    let panel = document.getElementById(PANEL_ID);
    if (!panel) {
      panel = document.createElement('div');
      panel.id = PANEL_ID;
      document.body.appendChild(panel);
    }
    const pct = Math.min(100, Math.round((job.pagesVisited / job.maxPages) * 100));
    panel.innerHTML = `
      <div class="rbk-title">${done ? '✓ Captura concluída' : '⏳ Capturando…'}</div>
      <div class="rbk-sub"></div>
      ${done ? '' : `<div class="rbk-bar"><span style="width:${pct}%"></span></div>`}
      <div class="rbk-counts">
        <span><b>${job.captured}</b> novos</span>
        <span><b>${job.updated}</b> atualizados</span>
        ${job.skipped ? `<span><b>${job.skipped}</b> fora do filtro</span>` : ''}
      </div>
      <button class="${done ? 'rbk-open' : 'rbk-stop'}" type="button">${done ? 'Abrir Radar' : 'Cancelar captura'}</button>`;
    panel.querySelector('.rbk-sub').textContent = summary || `Conjunto: ${job.groupKey} · página ${job.pagesVisited + (done ? 0 : 1)}`;
    panel.querySelector('button').addEventListener('click', async () => {
      if (done) {
        try { await chrome.runtime.sendMessage({ type: 'RADAR_OPEN_PANEL' }); } catch { /* ignora */ }
        panel.remove();
        return;
      }
      const current = await readJob();
      if (current) { current.cancelled = true; await writeJob(current); }
    });
  }

  // ── Loop ───────────────────────────────────────────────────
  async function startJob(filters) {
    await writeJob({
      active: true,
      cancelled: false,
      portal: adapter.portal,
      startUrl: location.href,
      ...filters,
      pagesVisited: 0,
      captured: 0,
      updated: 0,
      skipped: 0,
      limitReached: false,
      lastFirstUrl: '',
      emptyStreak: 0,
      maxPages: MAX_PAGES,
      startedAt: new Date().toISOString(),
    });
    document.getElementById(BTN_ID)?.remove();
    runIfActive();
  }

  async function finish(job, reason) {
    job.active = false;
    job.finishReason = reason;
    await writeJob(job);
    const total = job.captured + job.updated;
    const ignored = job.skipped ? ` · ${job.skipped} fora do filtro` : '';
    const summary = {
      cancelled: `Cancelada: ${total} imóvel(is) salvos em "${job.groupKey}"${ignored}.`,
      limit: `Limite do plano atingido: ${total} salvos em "${job.groupKey}". Veja o Premium no Radar.`,
      login: 'Sessão expirada. Entre novamente no Radar para continuar.',
      end: `Fim dos resultados da sua busca: ${total} imóvel(is) salvos em "${job.groupKey}" (${job.pagesVisited} página(s)). Os anúncios seguintes eram sugestões do portal.`,
    }[reason] || `${total} imóvel(is) salvos em "${job.groupKey}" (${job.pagesVisited} página(s))${ignored}.`;
    renderPanel(job, { done: true, summary });
    debug('captura em massa finalizada:', reason, job);
  }

  async function runIfActive() {
    if (loopStarted) return;
    let job = await readJob();
    if (!job || !job.active || job.cancelled) return;
    loopStarted = true;
    document.getElementById(BTN_ID)?.remove();
    renderPanel(job);

    const allCards = await waitForCards();
    if (await isCancelled()) return finish((await readJob()) || job, 'cancelled');
    // Se o portal informa quantos resultados há nesta página ("1 - 21 de 21"),
    // cards além disso são sugestões e não entram.
    const cardLimit = typeof adapter.resultCardLimit === 'function' ? adapter.resultCardLimit() : 0;
    const cards = cardLimit > 0 ? allCards.slice(0, cardLimit) : allCards;
    if (!cards.length) return finish(job, 'done');

    // Anti-loop: se a primeira URL repetir, o portal devolveu a mesma página
    const firstUrl = normalizeUrl(adapter.extract(cards[0])?.url);
    if (firstUrl && firstUrl === job.lastFirstUrl) return finish(job, 'done');
    job.lastFirstUrl = firstUrl;

    let savedThisPage = 0;
    let cardsOnPage = 0;
    let searchMatchesThisPage = 0;
    let searchMissRun = 0;
    // Só a busca por texto vem ordenada por relevância. Com filtros do próprio portal
    // (ex.: bairro na URL do Viva Real) a ordem é outra e parar cedo perderia imóveis.
    const detectsSearchEnd = Boolean(job.textSearch)
      && ((job.keywords || []).length > 0 || (job.places || []).length > 0);
    for (const card of cards) {
      if (await isCancelled()) return finish((await readJob()) || job, 'cancelled');
      if (typeof adapter.prepareCard === 'function') {
        try { await adapter.prepareCard(card); } catch { /* segue sem foto */ }
      }
      const payload = adapter.extract(card);
      if (!payload?.title || !payload?.url || !(Number(payload.price ?? payload.priceCurrent) > 0)) continue;
      payload.groupKey = job.groupKey;
      cardsOnPage++;
      const reason = rejectReason(card, payload, job);
      if (detectsSearchEnd) {
        if (reason === 'keywords' || reason === 'place') {
          searchMissRun++;
          if ((job.searchMatches || 0) > 0 && searchMissRun >= RELEVANCE_END_RUN) {
            job.skipped++;
            job.endOfResults = true;
            break;
          }
        } else {
          searchMissRun = 0;
          searchMatchesThisPage++;
          job.searchMatches = (job.searchMatches || 0) + 1;
        }
      }
      if (reason) { job.skipped++; continue; }

      let response;
      try {
        response = await chrome.runtime.sendMessage({ type: 'RADAR_UPSERT_PROPERTY', payload });
      } catch (error) {
        response = { ok: false, error: error?.message };
      }
      if (response?.limitReached) { job.limitReached = true; break; }
      if (response?.needsLogin) { await writeJob(job); return finish(job, 'login'); }
      if (response?.ok) {
        if (response.mode === 'created') job.captured++; else job.updated++;
        savedThisPage++;
      } else {
        job.skipped++;
        debug('falha ao salvar card:', response?.error);
      }
      // Relê o cancelamento feito pelo botão sem perder os contadores locais
      const stored = await readJob();
      job = { ...job, cancelled: stored?.cancelled === true };
      await writeJob(job);
      renderPanel(job);
    }

    job.pagesVisited += 1;
    if (job.limitReached) return finish(job, 'limit');
    if (job.endOfResults) return finish(job, 'end');
    // Página inteira sem nenhum anúncio da busca, depois de já ter achado resultados: acabou
    if (detectsSearchEnd && cardsOnPage > 0 && searchMatchesThisPage === 0 && (job.searchMatches || 0) > 0) {
      return finish(job, 'end');
    }
    if (await isCancelled()) return finish((await readJob()) || job, 'cancelled');
    if (job.pagesVisited >= job.maxPages) return finish(job, 'done');

    // Página com cards mas nenhum dentro do filtro = provável fim dos resultados reais
    // (o resto é recomendado/fora do filtro). Tolera 1 página e encerra na 2ª seguida.
    job.emptyStreak = cardsOnPage > 0 && savedThisPage === 0 ? (job.emptyStreak || 0) + 1 : 0;
    await writeJob(job);
    if (job.emptyStreak >= 2) return finish(job, 'done');

    const nextUrl = adapter.nextPageUrl();
    if (!nextUrl || normalizeUrl(nextUrl) === normalizeUrl(location.href)) return finish(job, 'done');

    renderPanel(job, { summary: `Conjunto: ${job.groupKey} · indo para a próxima página…` });
    await sleep(1500 + Math.floor(Math.random() * 1500));
    if (await isCancelled()) return finish((await readJob()) || job, 'cancelled');
    window.location.href = nextUrl;
  }

  const observer = new MutationObserver(() => ensureLaunchButton());
  observer.observe(document.documentElement, { childList: true, subtree: true });
  ensureLaunchButton();
  runIfActive().catch((error) => debug('erro no loop de captura em massa:', error?.message));
})();
