import { normalizeProperty, normalizeStoredUrl, sameComparableUrl, mergeRecapture, isSaleLocked } from './shared/property.js';
import { classifyVerification, REMOVAL_REASON_LABELS } from './shared/verify.js';

async function configureSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    console.error('Falha ao configurar side panel:', error);
  }
}

async function ensureDefaults() {
  const defaults = {
    properties: [],
    propertyGroups: [],
    settings: {
      currency: 'BRL',
      defaultView: 'all',
      version: 2
    }
  };

  const current = await chrome.storage.local.get(['properties', 'propertyGroups', 'settings']);
  await chrome.storage.local.set({
    properties: Array.isArray(current.properties) ? current.properties : defaults.properties,
    propertyGroups: Array.isArray(current.propertyGroups) ? current.propertyGroups : defaults.propertyGroups,
    settings: current.settings || defaults.settings
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanel();
  await ensureDefaults();
});

chrome.runtime.onStartup.addListener(async () => {
  await configureSidePanel();
});

configureSidePanel().catch(() => {});


function normalizeCapturedItem(item) {
  return normalizeProperty(item, { normalizeUrl: true });
}

const FREE_PLAN_LIMIT = 20;

async function getUserSession() {
  try {
    const stored = await chrome.storage.local.get('userSession');
    return stored?.userSession || null;
  } catch {
    return null;
  }
}

async function getUserPlan() {
  const session = await getUserSession();
  return session?.plan || 'free';
}

// Serializa leituras/escritas de `properties`: a captura em massa dispara upserts
// em sequência e um clique manual no meio poderia sobrescrever a lista (get → set).
let _propertiesQueue = Promise.resolve();
function withPropertiesLock(task) {
  const run = _propertiesQueue.then(task, task);
  _propertiesQueue = run.catch(() => {});
  return run;
}

function upsertCapturedProperty(payload, options) {
  return withPropertiesLock(() => _upsertCapturedProperty(payload, options));
}

async function _upsertCapturedProperty(payload, { setPending = true } = {}) {
  // Verifica login antes de qualquer coisa
  const session = await getUserSession();
  if (!session?.uid) {
    return {
      ok: false,
      needsLogin: true,
      error: 'Faça login no Radar de Imóveis para salvar imóveis.'
    };
  }

  const store = await chrome.storage.local.get(['properties']);
  const items = Array.isArray(store.properties) ? store.properties.map(normalizeCapturedItem) : [];
  const now = new Date().toISOString();
  const incoming = normalizeCapturedItem({ ...payload, isManual: false, updatedAt: now });
  const existingIndex = items.findIndex((item) => sameComparableUrl(item.url, incoming.url));

  // Verifica limite do plano free apenas para novos imóveis (não atualizações)
  if (existingIndex < 0) {
    const plan = session.plan || 'free';
    if (plan !== 'premium' && items.length >= FREE_PLAN_LIMIT) {
      return {
        ok: false,
        limitReached: true,
        error: `Limite de ${FREE_PLAN_LIMIT} imóveis atingido no plano gratuito. Assine o Premium para capturas ilimitadas.`
      };
    }
  }

  if (existingIndex >= 0) {
    const current = items[existingIndex];
    const history = Array.isArray(current.history) ? [...current.history] : [];
    if (Number(current.priceCurrent) !== Number(incoming.priceCurrent) && Number(incoming.priceCurrent) > 0) {
      history.unshift({ type: 'price_update', label: `Preço alterado de ${current.priceCurrent} para ${incoming.priceCurrent}`, at: now });
    }
    // Venda registrada: a recaptura atualiza o anúncio, mas nunca a venda (mergeRecapture)
    if (isSaleLocked(current)) {
      history.unshift({ type: 'recapture_sold', label: 'Anúncio recapturado após a venda: registro da venda preservado', at: now });
    }
    items[existingIndex] = normalizeCapturedItem({
      // Campos estruturados vazios na recaptura não apagam os já salvos (ex.: foto)
      ...mergeRecapture(current, incoming),
      // Preserva a data de entrada no radar e a criação do registro original.
      // Sem isso, recapturar um imóvel já salvo zerava os "dias no radar".
      recordDate: current.recordDate || incoming.recordDate,
      createdAt: current.createdAt || incoming.createdAt,
      priceInitial: current.priceInitial || incoming.priceCurrent,
      history,
      updatedAt: now
    });
    await chrome.storage.local.set(setPending ? { properties: items, pendingCapture: items[existingIndex] } : { properties: items });
    return { ok: true, mode: 'updated', item: items[existingIndex] };
  }

  const next = normalizeCapturedItem({
    ...incoming,
    id: crypto.randomUUID(),
    createdAt: now,
    updatedAt: now,
    history: [{ type: 'created', label: `Capturado com preço ${incoming.priceCurrent}`, at: now }]
  });
  items.unshift(next);
  await chrome.storage.local.set(setPending ? { properties: items, pendingCapture: next } : { properties: items });
  return { ok: true, mode: 'created', item: next };
}

async function openSidePanelForSender(sender) {
  if (!chrome.sidePanel?.open) return { ok: false, error: 'API do side panel indisponível.' };
  try {
    if (sender?.tab?.windowId) {
      await chrome.sidePanel.open({ windowId: sender.tab.windowId });
      return { ok: true };
    }
    if (sender?.tab?.id) {
      await chrome.sidePanel.open({ tabId: sender.tab.id });
      return { ok: true };
    }
    return { ok: false, error: 'Contexto da aba não encontrado.' };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

// ══════════════════════════════════════════════════════════════
//  BOT DE VERIFICAÇÃO AUTOMÁTICA DE PREÇOS
// ══════════════════════════════════════════════════════════════

let _activeJob = null; // flag in-memory para cancelamento

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('Timeout ao carregar aba'));
    }, timeoutMs);

    function listener(id, changeInfo) {
      if (id === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function sendToTabWithRetry(tabId, message, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      return await chrome.tabs.sendMessage(tabId, message);
    } catch {
      if (i < retries - 1) await sleep(1200);
    }
  }
  throw new Error('Sem resposta do content script após tentativas');
}

async function updateJobState(patch) {
  _activeJob = { ..._activeJob, ...patch };
  await chrome.storage.local.set({ verificationJob: _activeJob });
}

// Motivo do último 'error' de verifyOneItem (vai para job.errorReasons).
let _lastErrorReason = '';

async function verifyOneItem(item) {
  let tab = null;
  _lastErrorReason = '';
  try {
    tab = await chrome.tabs.create({ url: item.url, active: false });
    await waitForTabComplete(tab.id, 20000);
    await sleep(1800); // aguarda conteúdo dinâmico

    let scan = null;
    try {
      scan = await sendToTabWithRetry(tab.id, { type: 'RADAR_SCAN_PAGE_PRICE' });
    } catch { /* página sem o content script (outro domínio, erro): fica sem scan */ }
    const finalUrl = scan?.url || (await chrome.tabs.get(tab.id).catch(() => null))?.url || '';

    const store = await chrome.storage.local.get(['properties']);
    const stored = (Array.isArray(store.properties) ? store.properties : []).find((i) => i.id === item.id);
    if (!stored) { _lastErrorReason = 'sem-resposta'; return 'error'; }

    const result = classifyVerification({
      originalUrl: item.url,
      finalUrl,
      scan,
      prevMisses: Number(stored.verifyMisses) || 0,
    });

    if (result.outcome === 'removed') {
      if (stored.status === 'removed') return 'unchanged'; // continua fora do ar
      await _applyStatusUpdate(item.id, 'removed', REMOVAL_REASON_LABELS[result.reason]);
      return 'removed';
    }
    if (result.outcome === 'suspect') {
      await _patchItem(item.id, (it) => ({ ...it, verifyMisses: (Number(it.verifyMisses) || 0) + 1 }));
      return 'suspect';
    }
    if (result.outcome === 'price') {
      const oldPrice = Number(stored.priceCurrent || 0);
      const wasOff = stored.status === 'removed';
      if (oldPrice !== result.price) {
        await _applyPriceUpdate(item.id, oldPrice, result.price);
        return 'updated';
      }
      if (wasOff || Number(stored.verifyMisses)) {
        await _patchItem(item.id, (it) => {
          const back = it.status === 'removed' && !isSaleLocked(it);
          const now = new Date().toISOString();
          return {
            ...it,
            verifyMisses: 0,
            ...(back ? {
              status: 'active',
              updatedAt: now,
              history: [{ type: 'status_update', label: 'Anúncio voltou ao ar (verificação automática)', at: now }, ...(it.history || [])],
            } : {}),
          };
        });
        if (wasOff) return 'updated';
      }
      return 'unchanged';
    }
    _lastErrorReason = result.reason;
    return 'error';
  } finally {
    if (tab) {
      try { await chrome.tabs.remove(tab.id); } catch { /* aba já fechada */ }
    }
  }
}

function _patchItem(itemId, fn) {
  return withPropertiesLock(async () => {
    const store = await chrome.storage.local.get(['properties']);
    const items = Array.isArray(store.properties) ? store.properties.map(normalizeCapturedItem) : [];
    const idx = items.findIndex((i) => i.id === itemId);
    if (idx < 0) return;
    items[idx] = normalizeCapturedItem(fn(items[idx]));
    await chrome.storage.local.set({ properties: items });
  });
}

function _applyPriceUpdate(itemId, oldPrice, newPrice) {
  return withPropertiesLock(() => _applyPriceUpdateUnlocked(itemId, oldPrice, newPrice));
}

async function _applyPriceUpdateUnlocked(itemId, oldPrice, newPrice) {
  const store = await chrome.storage.local.get(['properties']);
  const items = Array.isArray(store.properties) ? store.properties.map(normalizeCapturedItem) : [];
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx < 0) return;
  const now = new Date().toISOString();
  const history = [...(items[idx].history || [])];
  history.unshift({
    type: 'price_update',
    oldPrice,
    newPrice,
    label: `Preço atualizado via verificação automática: ${oldPrice} → ${newPrice}`,
    at: now
  });
  // Imóvel vendido continua vendido: o preço novo do anúncio vira só histórico
  const status = isSaleLocked(items[idx]) ? items[idx].status : 'price_changed';
  items[idx] = normalizeCapturedItem({ ...items[idx], priceCurrent: newPrice, price: newPrice, status, verifyMisses: 0, updatedAt: now, history });
  await chrome.storage.local.set({ properties: items });
}

function _applyStatusUpdate(itemId, newStatus, reason = '') {
  return withPropertiesLock(() => _applyStatusUpdateUnlocked(itemId, newStatus, reason));
}

async function _applyStatusUpdateUnlocked(itemId, newStatus, reason = '') {
  const store = await chrome.storage.local.get(['properties']);
  const items = Array.isArray(store.properties) ? store.properties.map(normalizeCapturedItem) : [];
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx < 0) return;
  // Anúncio removido depois da venda não muda a venda (removido ≠ vendido, e vice-versa)
  if (isSaleLocked(items[idx])) return;
  const now = new Date().toISOString();
  const history = [...(items[idx].history || [])];
  const label = newStatus === 'removed'
    ? `Saiu do ar (verificação automática)${reason ? `: ${reason}` : ''}`
    : `Status alterado para "${newStatus}" via verificação automática`;
  history.unshift({ type: 'status_update', label, at: now });
  items[idx] = normalizeCapturedItem({ ...items[idx], status: newStatus, verifyMisses: 0, updatedAt: now, history });
  await chrome.storage.local.set({ properties: items });
}

async function runVerificationQueue(items, groupKey, groupTitle) {
  for (let i = 0; i < items.length; i++) {
    if (_activeJob?.cancelled) break;

    await updateJobState({ current: i + 1 });

    let outcome = 'error';
    try {
      outcome = await verifyOneItem(items[i]);
    } catch (err) {
      console.error('[Radar Bot] Erro em', items[i]?.url, err?.message);
      _lastErrorReason = /timeout/i.test(err?.message || '') ? 'demorou' : 'sem-resposta';
    }

    const patch = {};
    if (outcome === 'updated')   patch.updated   = (_activeJob.updated   || 0) + 1;
    if (outcome === 'removed') {
      patch.removed = (_activeJob.removed || 0) + 1;
      patch.removedIds = [...(_activeJob.removedIds || []), items[i].id];
    }
    if (outcome === 'suspect')   patch.suspect   = (_activeJob.suspect   || 0) + 1;
    if (outcome === 'unchanged') patch.unchanged = (_activeJob.unchanged || 0) + 1;
    if (outcome === 'error') {
      patch.errors = (_activeJob.errors || 0) + 1;
      const why = _lastErrorReason || 'sem-resposta';
      patch.errorReasons = { ...(_activeJob.errorReasons || {}), [why]: ((_activeJob.errorReasons || {})[why] || 0) + 1 };
    }
    if (Object.keys(patch).length) await updateJobState(patch);

    if (i < items.length - 1 && !_activeJob?.cancelled) {
      // Delay aleatório entre 4s e 9s para não parecer bot
      const delay = 4000 + Math.floor(Math.random() * 5000);
      await sleep(delay);
    }
  }

  const finalJob = { ..._activeJob, running: false, doneAt: new Date().toISOString() };
  await chrome.storage.local.set({
    verificationJob: finalJob,
    [`lastVerified_${groupKey}`]: Date.now()
  });

  // Notificação Chrome ao terminar
  try {
    const cancelled = finalJob.cancelled ? ' (cancelada)' : '';
    const parts = [];
    if (finalJob.updated)   parts.push(`${finalJob.updated} atualizado(s)`);
    if (finalJob.removed)   parts.push(`${finalJob.removed} saíram do ar`);
    if (finalJob.suspect)   parts.push(`${finalJob.suspect} a confirmar`);
    if (finalJob.unchanged) parts.push(`${finalJob.unchanged} sem alteração`);
    if (finalJob.errors)    parts.push(`${finalJob.errors} erro(s)`);
    chrome.notifications.create(`verify_done_${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon-48.png',
      title: `Radar de Imóveis — Verificação concluída${cancelled}`,
      message: parts.length
        ? `${groupTitle}: ${parts.join(', ')}.`
        : `${groupTitle}: ${finalJob.total} imóvel(eis) verificado(s).`
    });
  } catch { /* notificações não disponíveis */ }

  _activeJob = null;
}

async function startVerification(groupKey, groupTitle, items) {
  if (_activeJob?.running) {
    return { ok: false, error: 'Uma verificação já está em andamento.' };
  }

  const rateKey = `lastVerified_${groupKey}`;
  const stored = await chrome.storage.local.get([rateKey]);
  const lastAt = stored[rateKey] || 0;
  const hoursSince = (Date.now() - lastAt) / 3600000;
  if (hoursSince < 24) {
    const left = Math.ceil(24 - hoursSince);
    return { ok: false, error: `Verificado recentemente. Aguarde ${left}h para verificar novamente.` };
  }

  _activeJob = {
    running: true,
    cancelled: false,
    groupKey,
    groupTitle,
    total: items.length,
    current: 0,
    updated: 0,
    removed: 0,
    removedIds: [],
    suspect: 0,
    unchanged: 0,
    errors: 0,
    errorReasons: {},
    startedAt: new Date().toISOString(),
    doneAt: null
  };
  await chrome.storage.local.set({ verificationJob: _activeJob });

  // Roda em background sem bloquear a resposta ao side panel
  runVerificationQueue(items, groupKey, groupTitle).catch(console.error);

  return { ok: true };
}

async function updatePriceFromPage(message) {
  const store = await chrome.storage.local.get(['properties']);
  const items = Array.isArray(store.properties) ? store.properties.map(normalizeCapturedItem) : [];
  const url = normalizeStoredUrl(message.url || '');
  const idx = items.findIndex((i) => sameComparableUrl(i.url, url));
  if (idx < 0) return { ok: false, error: 'Imóvel não encontrado no Radar.' };

  const current = items[idx];
  const now = new Date().toISOString();
  const oldPrice = Number(current.priceCurrent);
  const newPrice = Number(message.newPrice || 0);
  if (!newPrice || oldPrice === newPrice) return { ok: true, mode: 'unchanged' };

  const history = Array.isArray(current.history) ? [...current.history] : [];
  history.unshift({
    type: 'price_update',
    oldPrice,
    newPrice,
    label: `Preço atualizado via página: ${oldPrice} → ${newPrice}${message.pageDate ? ` (portal: ${message.pageDate})` : ''}`,
    at: now
  });
  items[idx] = normalizeCapturedItem({
    ...current,
    priceCurrent: newPrice,
    price: newPrice,
    status: isSaleLocked(current) ? current.status : 'price_changed',
    updatedAt: now,
    history
  });
  await chrome.storage.local.set({ properties: items });
  return { ok: true, mode: 'updated', item: items[idx] };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message?.type === 'RADAR_CAPTURE_PROPERTY') {
      const result = await upsertCapturedProperty(message.payload || {});
      const panel = await openSidePanelForSender(sender);
      sendResponse({ ...result, panel });
      return;
    }

    // Captura em massa: salva sem abrir o painel nem o formulário de revisão
    if (message?.type === 'RADAR_UPSERT_PROPERTY') {
      sendResponse(await upsertCapturedProperty(message.payload || {}, { setPending: false }));
      return;
    }

    if (message?.type === 'RADAR_OPEN_PANEL' || message?.type === 'radar/open-panel') {
      const result = await openSidePanelForSender(sender);
      sendResponse(result);
      return;
    }

    if (message?.type === 'RADAR_GET_ITEM_BY_URL') {
      const store = await chrome.storage.local.get(['properties']);
      const items = Array.isArray(store.properties) ? store.properties : [];
      const url = normalizeStoredUrl(message.url || '');
      const item = items.find((i) => sameComparableUrl(i.url, url)) || null;
      sendResponse({ ok: true, item });
      return;
    }

    if (message?.type === 'RADAR_UPDATE_PRICE') {
      sendResponse(await withPropertiesLock(() => updatePriceFromPage(message)));
      return;
    }

    if (message?.type === 'RADAR_START_VERIFICATION') {
      const result = await startVerification(
        message.groupKey || '',
        message.groupTitle || '',
        message.items || []
      );
      sendResponse(result);
      return;
    }

    if (message?.type === 'RADAR_CANCEL_VERIFICATION') {
      if (_activeJob) {
        _activeJob.cancelled = true;
        _activeJob.running = false;
        await chrome.storage.local.set({ verificationJob: { ..._activeJob } });
      }
      sendResponse({ ok: true });
      return;
    }

    sendResponse({ ok: false, error: 'Mensagem não tratada.' });
  })().catch((error) => {
    sendResponse({ ok: false, error: error?.message || String(error) });
  });
  return true;
});
