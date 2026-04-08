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

function normalizeCapturedItem(item) {
  const price = Number(item.priceCurrent ?? item.price ?? 0);
  return {
    id: item.id || crypto.randomUUID(),
    title: item.title || 'Sem título',
    portal: item.portal || 'manual',
    url: normalizeStoredUrl(item.url || ''),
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

async function upsertCapturedProperty(payload) {
  const store = await chrome.storage.local.get(['properties']);
  const items = Array.isArray(store.properties) ? store.properties.map(normalizeCapturedItem) : [];
  const now = new Date().toISOString();
  const incoming = normalizeCapturedItem({ ...payload, isManual: false, updatedAt: now });
  const existingIndex = items.findIndex((item) => sameComparableUrl(item.url, incoming.url));

  if (existingIndex >= 0) {
    const current = items[existingIndex];
    const history = Array.isArray(current.history) ? [...current.history] : [];
    if (Number(current.priceCurrent) !== Number(incoming.priceCurrent) && Number(incoming.priceCurrent) > 0) {
      history.unshift({ type: 'price_update', label: `Preço alterado de ${current.priceCurrent} para ${incoming.priceCurrent}`, at: now });
    }
    items[existingIndex] = normalizeCapturedItem({
      ...current,
      ...incoming,
      priceInitial: current.priceInitial || incoming.priceCurrent,
      history,
      updatedAt: now
    });
    await chrome.storage.local.set({ properties: items, pendingCapture: items[existingIndex] });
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
  await chrome.storage.local.set({ properties: items, pendingCapture: next });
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message?.type === 'RADAR_CAPTURE_PROPERTY') {
      const result = await upsertCapturedProperty(message.payload || {});
      const panel = await openSidePanelForSender(sender);
      sendResponse({ ...result, panel });
      return;
    }

    if (message?.type === 'RADAR_OPEN_PANEL' || message?.type === 'radar/open-panel') {
      const result = await openSidePanelForSender(sender);
      sendResponse(result);
      return;
    }

    sendResponse({ ok: false, error: 'Mensagem não tratada.' });
  })().catch((error) => {
    sendResponse({ ok: false, error: error?.message || String(error) });
  });
  return true;
});
