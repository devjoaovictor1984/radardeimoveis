import { signInWithGoogle, signOut as firebaseSignOut, fetchUserPlan, fetchUserRole, fetchUserProfile, ensureUserDocument, adminListUsers, adminSetPlanMode, adminSetTrialLimit, adminDeleteUser, adminGetReport, adminSetReportRevoked, isReportRevoked, cancelOwnReport, refreshIdToken, claimPlan, createSubscriptionCheckout, registerCpf, issueReport } from '../firebase/api.js';
import { describePlan } from '../shared/plan-status.js';
import { buildGroupChartData } from '../shared/group-chart.js';
import { renderGroupChart } from './group-chart-view.js';
import { cleanCpf, cpfHash, formatCpfInput, isValidCpf, maskedCpf, normalizeReportId, trialStatus } from '../shared/trial.js';
import { PLAN_LIMITS, MERCADO_PAGO_FALLBACK_URL } from '../firebase/config.js';
import {
  normalizeProperty, matchesFilters, hasActiveFilters, EMPTY_FILTERS, PROPERTY_TYPE_LABELS,
  commercialStatus, isSold, isSaleLocked, registerSale, undoSale, effectivePrice, normalizeSale,
  matchesSaleFilters, hasActiveSaleFilters, EMPTY_SALE_FILTERS, compareSalesByDate, saleAgeDays,
  SALE_SOURCE_LABELS, VERIFICATION_LABELS, PAYMENT_LABELS, AREA_TYPE_LABELS, pairedOfferFactor,
} from '../shared/property.js';
import { buildMarketComparison } from '../report/valuation-engine.js';
import { buildCsv } from '../shared/csv.js';
import { PHOTO_STORAGE_KEY, mergePhotoMaps, normalizePhotoList, normalizePhotoMap, photoLimit, withPhotos } from '../shared/photos.js';
import { createPhotoGallery } from './photo-utils.js';
import { createSelectionPanel } from './selection-panel.js';
import { createAppraisalPanel } from './appraisal-panel.js';
import { mergeSavedDocs, mergeBranding } from '../shared/backup.js';
import { SELECTION_STORAGE_KEY } from '../report/selection-lib.js';
import { APPRAISAL_STORAGE_KEY } from '../report/appraisal-lib.js';

const STORAGE_KEY = 'properties';
const GROUP_STORAGE_KEY = 'propertyGroups';
const GROUP_NEW_VALUE = '__new__';
const PENDING_CAPTURE_KEY = 'pendingCapture';
const CAPTURE_DRAFT_KEY = 'captureDraft';
const DEFAULT_PAGE_SIZE = 20;
const AUTH_SESSION_KEY = 'userSession';

// Mercado Pago — link estático do plano, usado só como fallback.
// O caminho normal é o backend gerar um checkout com o uid embutido
// (ver createSubscriptionCheckout), o que torna a liberação automática.
const MERCADO_PAGO_URL = MERCADO_PAGO_FALLBACK_URL;

const STATUS_LABELS = {
  active: 'Ativo',
  price_changed: 'Preço alterado',
  removed: 'Saiu do ar',
  sold: 'Vendido',
  excluded: 'Excluído',
  paused: 'Pausado',
  unknown: 'Situação desconhecida'
};

const PORTAL_LABELS = {
  manual: 'Manual',
  olx: 'OLX',
  vivareal: 'Viva Real',
  chavesnamao: 'Chaves na Mão',
  zapimoveis: 'ZAP Imóveis',
  imovelweb: 'ImovelWeb',
  outro: 'Outro'
};

// Estatísticas de OFERTA: só anúncios em oferta. Vendas têm estatística própria
// (valor efetivo), nunca misturada com preço pedido.
const ACTIVE_FOR_ANALYSIS = new Set(['active', 'price_changed']);

// Filtros de captação: campo do estado → id do input no painel.
// Fica no topo: bindFilterEvents roda dentro do init(), antes do fim do módulo.
const FILTER_INPUTS = {
  priceMin: 'flt-price-min',
  priceMax: 'flt-price-max',
  areaMin: 'flt-area-min',
  areaMax: 'flt-area-max',
  sqmMin: 'flt-sqm-min',
  sqmMax: 'flt-sqm-max',
  bedroomsMin: 'flt-bedrooms',
  parkingMin: 'flt-parking',
  propertyType: 'flt-type',
  portal: 'flt-portal',
  place: 'flt-place',
};

const TEXT_FILTERS = new Set(['propertyType', 'portal', 'place']);

// Galerias de fotos (formulário e diálogo de venda). No topo: init() roda antes do fim do módulo.
let formGallery = null;
let saleGallery = null;

const state = {
  items: [],
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  editingId: null,
  groupCatalog: [],
  listFilterGroupKey: null,
  searchQuery: '',
  statusFilter: null,       // null = todos; string = status específico
  commercialFilter: 'all',  // 'all' | 'offer' | 'sold' (Todos | Anunciados | Vendidos)
  saleFilters: { ...EMPTY_SALE_FILTERS },
  saleDialogId: null,       // imóvel com o diálogo "Registrar venda" aberto
  photos: {},               // fotos enviadas: id → [data URL] (chave própria no storage)
  sortOrder: 'price-desc',  // 'price-desc'|'price-asc'|'date-desc'|'date-asc'|'days-desc'|'sqm-asc'
  bulkMode: false,
  bulkSelection: new Set(),
  dupIndex: new Map(),       // itemId -> { clusterId, size } (deduplicação)
  filters: { ...EMPTY_FILTERS }, // filtros avançados de captação
};

// Estado de autenticação (em memória + persiste em chrome.storage via AUTH_SESSION_KEY)
const authState = {
  uid: null,
  email: null,
  displayName: null,
  idToken: null,
  refreshToken: null,
  plan: 'free',      // 'free' | 'premium'
  planStatus: '',    // status da assinatura no Mercado Pago
  role: '',          // '' | 'admin'
  idTokenAt: 0,      // quando o idToken foi obtido (expira em 1h)
  cpfVerified: false, // CPF vinculado (Free verificado)
  cpfLast2: '',
  trialUsed: 0,      // laudos gratuitos já emitidos (fonte: Firestore)
  trialLimit: null,  // null = padrão do plano; admin pode dar cortesia
  loaded: false,
  firestoreOk: undefined,
  firestoreError: null,
};

const BRANDING_KEY = 'brandingConfig';

// Estado do painel admin
const adminState = {
  allUsers: [],      // lista completa carregada do Firestore
  filtered: [],      // após busca
  page: 1,
  pageSize: 20,
};

const els = {
  verificationStatus: document.querySelector('#verification-status'),
  vsTitle: document.querySelector('#vs-title'),
  vsSubtitle: document.querySelector('#vs-subtitle'),
  vsProgressFill: document.querySelector('#vs-progress-fill'),
  vsCounters: document.querySelector('#vs-counters'),
  vsReview: document.querySelector('#vs-review'),
  vsCancel: document.querySelector('#vs-cancel'),
  formPanel: document.querySelector('#form-panel'),
  formTitle: document.querySelector('#form-title'),
  form: document.querySelector('#property-form'),
  list: document.querySelector('#list'),
  emptyState: document.querySelector('#empty-state'),
  insightsPanel: document.querySelector('#insights-panel'),
  exportPanel: document.querySelector('#export-panel'),
  exportGroupList: document.querySelector('#export-group-list'),
  exportUngrouped: document.querySelector('#export-ungrouped'),
  groupList: document.querySelector('#group-list'),
  propertyTemplate: document.querySelector('#property-card-template'),
  groupTemplate: document.querySelector('#group-card-template'),
  tutorialPanel: document.querySelector('#tutorial-panel'),
  toggleTutorial: document.querySelector('#toggle-tutorial'),
  closeTutorial: document.querySelector('#close-tutorial'),
  toggleForm: document.querySelector('#toggle-form'),
  cancelEdit: document.querySelector('#cancel-edit'),
  resetForm: document.querySelector('#reset-form'),
  saveBtn: document.querySelector('#save-property'),
  exportBtn: document.querySelector('#export-json'),
  importInput: document.querySelector('#import-json'),
  clearAllBtn: document.querySelector('#clear-all'),
  statTotal: document.querySelector('#stat-total'),
  statActive: document.querySelector('#stat-active'),
  statGroups: document.querySelector('#stat-groups'),
  statMedian: document.querySelector('#stat-median'),
  resultsSummary: document.querySelector('#results-summary'),
  resultsHeader: document.querySelector('#results-header'),
  paginationBottom: document.querySelector('#pagination-bottom'),
  prevPageTop: document.querySelector('#prev-page-top'),
  nextPageTop: document.querySelector('#next-page-top'),
  prevPageBottom: document.querySelector('#prev-page-bottom'),
  nextPageBottom: document.querySelector('#next-page-bottom'),
  pageInfoTop: document.querySelector('#page-info-top'),
  pageInfoBottom: document.querySelector('#page-info-bottom'),
  fields: {
    id: document.querySelector('#property-id'),
    title: document.querySelector('#title'),
    portal: document.querySelector('#portal'),
    url: document.querySelector('#url'),
    price: document.querySelector('#price'),
    recordDate: document.querySelector('#record-date'),
    status: document.querySelector('#status'),
    groupSelect: document.querySelector('#group-select'),
    groupNewWrap: document.querySelector('#group-new-wrap'),
    groupKey: document.querySelector('#group-key'),
    typology: document.querySelector('#typology'),
    location: document.querySelector('#location'),
    tagline: document.querySelector('#tagline'),
    notes: document.querySelector('#notes'),
    area: document.querySelector('#area'),
    areaType: document.querySelector('#area-type'),
    condoName: document.querySelector('#condo-name'),
    salePrice: document.querySelector('#sale-price'),
    saleDate: document.querySelector('#sale-date'),
    saleSource: document.querySelector('#sale-source'),
    saleVerification: document.querySelector('#sale-verification'),
    saleOriginalAsking: document.querySelector('#sale-original-asking'),
    saleLastAsking: document.querySelector('#sale-last-asking'),
    salePayment: document.querySelector('#sale-payment'),
    saleGoods: document.querySelector('#sale-goods'),
    saleFurnished: document.querySelector('#sale-furnished'),
    saleSwap: document.querySelector('#sale-swap'),
    saleNotes: document.querySelector('#sale-notes'),
  }
};

// Seleção para cliente (captação). Criada antes do init: bindEvents já a referencia.
const selectionPanel = createSelectionPanel({
  getItems: () => withPhotos(state.items, state.photos),
  getFilteredItems: () => getFilteredItems(),
  getBulkSelectionIds: () => [...state.bulkSelection],
  getPlan: () => authState.plan || 'free',
  onOpen: () => closeAllPanels(),
  onUpgrade: () => openUpgradePage(),
  saveCondoName: async (id, condoName) => {
    const index = state.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    state.items[index] = normalizeItem({ ...state.items[index], condoName, updatedAt: new Date().toISOString() });
    await persistItems();
  },
  showToast: (message, tone) => showToast(message, tone),
  confirmDialog: (options) => confirmDialog(options),
  formatCurrency: (value) => formatCurrency(value),
});

// Laudo de avaliação (imóvel avaliando × comparáveis)
const appraisalPanel = createAppraisalPanel({
  getItems: () => withPhotos(state.items, state.photos),
  getFilteredItems: () => getFilteredItems(),
  getBulkSelectionIds: () => [...state.bulkSelection],
  getPlan: () => authState.plan || 'free',
  getTrial: () => currentTrialStatus(),
  onVerifyCpf: () => openCpfModal(),
  issueReport: (args) => issueAppraisalReport(args),
  isReportRevoked: (reportId) => isReportRevoked(reportId),
  cancelReport: (reportId, reason) => cancelAppraisalReport(reportId, reason),
  onOpen: () => closeAllPanels(),
  onUpgrade: () => openUpgradePage(),
  saveArea: async (id, area) => {
    const index = state.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    state.items[index] = normalizeItem({ ...state.items[index], area, updatedAt: new Date().toISOString() });
    await persistItems();
  },
  showToast: (message, tone) => showToast(message, tone),
  confirmDialog: (options) => confirmDialog(options),
  formatCurrency: (value) => formatCurrency(value),
});

init().catch((error) => {
  console.error(error);
  alert('Falha ao inicializar o Radar de Imóveis.');
});

async function init() {
  bindEvents();
  bindAuthEvents();
  bindSettingsEvents();
  bindAdminEvents();
  bindVerificationEvents();
  bindFilterEvents();
  await initAuth();           // carrega sessão antes de renderizar
  await loadItems();
  await selectionPanel.init();
  await appraisalPanel.init();
  fillToday();
  populateGroupOptions();
  bindCaptureListeners();
  await hydratePendingCapture();
  render();
  updatePlanLimitBar();
  // Restaura barra de progresso se havia verificação em andamento
  const stored = await chrome.storage.local.get(['verificationJob']);
  if (stored.verificationJob) renderVerificationStatus(stored.verificationJob);
}

function bindEvents() {
  els.toggleForm.addEventListener('click', () => toggleFormPanel());
  document.getElementById('toggle-sold-form')?.addEventListener('click', () => openSoldForm());
  populateSaleSelects();
  initPhotoGalleries();
  els.fields.status.addEventListener('change', () => syncSaleFields());
  bindCommercialEvents();
  bindSaleModalEvents();
  els.toggleTutorial.addEventListener('click', () => toggleTutorialPanel());
  els.closeTutorial.addEventListener('click', () => closeTutorialPanel());
  els.cancelEdit.addEventListener('click', () => closeAndResetForm());
  els.resetForm.addEventListener('click', () => resetForm());

  // Seleção para cliente
  document.querySelector('#toggle-selection').addEventListener('click', () => selectionPanel.toggle());
  document.getElementById('bulk-to-selection')?.addEventListener('click', () => selectionPanel.open([...state.bulkSelection]));
  document.getElementById('filters-to-selection')?.addEventListener('click', () => selectionPanel.open(getFilteredItems().map((item) => item.id)));

  // Laudo de avaliação
  document.querySelector('#toggle-appraisal').addEventListener('click', () => appraisalPanel.toggle());
  document.getElementById('bulk-to-appraisal')?.addEventListener('click', () => appraisalPanel.open([...state.bulkSelection]));

  // Export PDF
  document.querySelector('#toggle-export').addEventListener('click', () => toggleExportPanel());
  document.querySelector('#close-export').addEventListener('click', () => closeExportPanel());
  document.querySelector('#generate-report').addEventListener('click', () => generateReport());
  document.querySelector('#export-select-all').addEventListener('click', () => {
    els.exportGroupList.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = true; });
  });

  els.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    await saveFromForm();
  });

  els.fields.groupSelect.addEventListener('change', () => {
    syncGroupFieldBySelection();
  });

  for (const button of [els.prevPageTop, els.prevPageBottom]) {
    button.addEventListener('click', () => {
      state.page = Math.max(1, state.page - 1);
      render();
    });
  }

  for (const button of [els.nextPageTop, els.nextPageBottom]) {
    button.addEventListener('click', () => {
      state.page += 1;
      render();
    });
  }

  if (els.exportBtn) els.exportBtn.addEventListener('click', exportJson);
  if (els.importInput) els.importInput.addEventListener('change', importJson);
  if (els.clearAllBtn) els.clearAllBtn.addEventListener('click', clearAll);

  document.getElementById('export-csv')?.addEventListener('click', exportCsv);

  // Sort order
  const listSort = document.getElementById('list-sort');
  if (listSort) {
    listSort.addEventListener('change', () => {
      state.sortOrder = listSort.value;
      resetPagination();
      render();
    });
  }

  // Status filter chips
  document.getElementById('status-filter-bar')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.status-filter-chip');
    if (!chip) return;
    state.statusFilter = chip.dataset.status || null;
    resetPagination();
    render();
  });

  // Bulk mode toggle
  document.getElementById('bulk-toggle')?.addEventListener('click', () => {
    state.bulkMode = !state.bulkMode;
    state.bulkSelection.clear();
    render();
  });

  // Bulk action bar
  document.getElementById('bulk-delete')?.addEventListener('click', bulkDelete);
  document.getElementById('bulk-csv')?.addEventListener('click', bulkExportCsv);
  document.querySelectorAll('.bulk-status-btn').forEach((btn) => {
    btn.addEventListener('click', () => bulkChangeStatus(btn.dataset.status));
  });

  // Chart modal close
  document.getElementById('chart-modal-close')?.addEventListener('click', () => {
    document.getElementById('chart-modal').classList.add('hidden');
  });
  document.getElementById('chart-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });

  document.getElementById('toggle-settings')?.addEventListener('click', toggleSettingsPanel);
  document.getElementById('toggle-admin')?.addEventListener('click', toggleAdminPanel);

  // Busca na lista de imóveis
  const listSearch = document.getElementById('list-search');
  const listSearchClear = document.getElementById('list-search-clear');
  if (listSearch) {
    listSearch.addEventListener('input', () => {
      state.searchQuery = listSearch.value;
      listSearchClear?.classList.toggle('hidden', !state.searchQuery);
      resetPagination();
      render();
    });
  }
  if (listSearchClear) {
    listSearchClear.addEventListener('click', () => {
      if (listSearch) listSearch.value = '';
      state.searchQuery = '';
      listSearchClear.classList.add('hidden');
      resetPagination();
      render();
      listSearch?.focus();
    });
  }
}

// ══════════════════════════════════════════════════════════════
//  BOT DE VERIFICAÇÃO
// ══════════════════════════════════════════════════════════════

function bindVerificationEvents() {
  if (els.vsCancel) {
    els.vsCancel.addEventListener('click', async () => {
      if (!lastVerificationJob?.running) {
        // Verificação terminada: o botão fecha o aviso
        await chrome.storage.local.remove('verificationJob');
        return;
      }
      els.vsCancel.disabled = true;
      try {
        await chrome.runtime.sendMessage({ type: 'RADAR_CANCEL_VERIFICATION' });
      } catch { /* sw não respondeu */ }
    });
  }
  els.vsReview?.addEventListener('click', () => {
    openOffMarketReview(lastVerificationJob?.removedIds || [], lastVerificationJob?.groupTitle || '');
  });
  bindOffMarketModal();

  // Escuta mudanças no storage para atualizar o progresso em tempo real
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.verificationJob) {
      const job = changes.verificationJob.newValue;
      renderVerificationStatus(job);
      // Recarrega itens quando a verificação termina para refletir preços atualizados
      if (job && !job.running) {
        loadItems().then(() => render());
      }
    }
  });
}

let lastVerificationJob = null;

function renderVerificationStatus(job) {
  lastVerificationJob = job || null;
  if (!els.verificationStatus) return;

  if (!job) {
    els.verificationStatus.classList.add('hidden');
    return;
  }

  els.verificationStatus.classList.remove('hidden');

  const pct = job.total > 0 ? Math.round((job.current / job.total) * 100) : 0;
  if (els.vsProgressFill) els.vsProgressFill.style.width = `${pct}%`;

  if (job.running) {
    if (els.vsTitle) els.vsTitle.textContent = `Verificando ${job.groupTitle || 'conjunto'}…`;
    if (els.vsSubtitle) els.vsSubtitle.textContent = `${job.current} de ${job.total} imóveis`;
    if (els.vsCancel) { els.vsCancel.disabled = false; els.vsCancel.textContent = 'Cancelar'; }
  } else {
    const cancelled = job.cancelled ? ' (cancelado)' : '';
    if (els.vsTitle) els.vsTitle.textContent = `Verificação concluída${cancelled}`;
    if (els.vsSubtitle) els.vsSubtitle.textContent = job.groupTitle || '';
    if (els.vsCancel) { els.vsCancel.disabled = false; els.vsCancel.textContent = 'Fechar'; }
  }

  if (els.vsCounters) {
    const parts = [];
    if (job.updated)   parts.push(`<span class="vs-count vs-count--updated">↑↓ ${job.updated} atualizado${job.updated !== 1 ? 's' : ''}</span>`);
    if (job.removed)   parts.push(`<span class="vs-count vs-count--removed">✕ ${job.removed} ${job.removed !== 1 ? 'saíram' : 'saiu'} do ar</span>`);
    if (job.suspect)   parts.push(`<span class="vs-count vs-count--error" title="Não apareceu desta vez. Se não aparecer na próxima verificação, sai do ar.">? ${job.suspect} a confirmar</span>`);
    if (job.unchanged) parts.push(`<span class="vs-count vs-count--ok">✓ ${job.unchanged} sem alteração</span>`);
    if (job.errors) {
      const why = Object.entries(job.errorReasons || {}).sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${n} ${VERIFY_ERROR_LABELS[k] || k}`).join('\n');
      const tip = `Nada foi alterado nesses imóveis.${why ? `\n${why}` : ''}`;
      parts.push(`<span class="vs-count vs-count--error" title="${esc(tip)}">⚠ ${job.errors} erro${job.errors !== 1 ? 's' : ''}</span>`);
    }
    els.vsCounters.innerHTML = parts.join('');
  }

  if (els.vsReview) {
    const pending = (job.removedIds || []).filter((id) => state.items.some((i) => i.id === id && i.status === 'removed'));
    els.vsReview.classList.toggle('hidden', job.running || !pending.length);
    els.vsReview.textContent = `Revisar ${pending.length} que saí${pending.length === 1 ? 'u' : 'ram'} do ar →`;
  }
}

const VERIFY_ERROR_LABELS = {
  'sem-preco': 'abriram, mas o preço não foi encontrado na página',
  'sem-resposta': 'não responderam (página não carregou)',
  demorou: 'demoraram demais para abrir',
  bloqueado: 'o portal pediu verificação (captcha ou login)',
};

// ── Revisão dos anúncios que saíram do ar ─────────────────────
let offMarketIds = [];

function bindOffMarketModal() {
  const modal = document.getElementById('offmarket-modal');
  if (!modal) return;
  const close = () => modal.classList.add('hidden');
  document.getElementById('offmarket-close')?.addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.getElementById('offmarket-delete-all')?.addEventListener('click', async () => {
    const ids = offMarketIds.filter((id) => state.items.some((i) => i.id === id && i.status === 'removed'));
    if (!ids.length) return;
    const ok = await confirmDialog({
      title: 'Excluir os que saíram do ar',
      message: `Excluir ${ids.length} imóve${ids.length === 1 ? 'l' : 'is'} que saí${ids.length === 1 ? 'u' : 'ram'} do ar? Essa ação não pode ser desfeita.\n\nSe algum foi vendido, registre a venda em vez de excluir: ela vira referência de preço para os laudos.`,
      confirmText: 'Excluir todos',
    });
    if (!ok) return;
    await removeItemsById(ids);
    close();
    showToast(`${ids.length} imóve${ids.length === 1 ? 'l excluído' : 'is excluídos'}.`, 'success');
  });
  document.getElementById('offmarket-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.act === 'sold') {
      close();
      openSaleDialog(id);
    } else if (btn.dataset.act === 'delete') {
      await removeItemsById([id]);
      showToast('Imóvel excluído.', 'success');
      renderOffMarketList();
    } else if (btn.dataset.act === 'keep') {
      offMarketIds = offMarketIds.filter((x) => x !== id);
      renderOffMarketList();
    }
  });
}

async function removeItemsById(ids) {
  const drop = new Set(ids);
  if (state.editingId && drop.has(state.editingId)) closeAndResetForm();
  state.items = state.items.filter((item) => !drop.has(item.id));
  await persistItems();
  render();
}

function openOffMarketReview(ids, title = '') {
  offMarketIds = [...new Set(ids)];
  const heading = document.getElementById('offmarket-title');
  if (heading) heading.textContent = `Saíram do ar${title ? ` — ${title}` : ''}`;
  renderOffMarketList();
  document.getElementById('offmarket-modal')?.classList.remove('hidden');
}

function renderOffMarketList() {
  const list = document.getElementById('offmarket-list');
  if (!list) return;
  const items = offMarketIds
    .map((id) => state.items.find((i) => i.id === id))
    .filter((i) => i && i.status === 'removed');
  document.getElementById('offmarket-delete-all')?.classList.toggle('hidden', !items.length);
  if (!items.length) {
    list.innerHTML = '<li class="gc-empty">Tudo revisado. Os que você manteve continuam no histórico, fora da mediana.</li>';
    renderVerificationStatus(lastVerificationJob);
    return;
  }
  list.innerHTML = items.map((item) => {
    const days = daysOnRadar(item);
    const reason = (item.history || []).find((h) => h.type === 'status_update' && /^Saiu do ar/.test(h.label || ''))?.label?.replace(/^Saiu do ar \(verificação automática\):?\s*/, '') || '';
    return `<li class="om-item">
      <div class="om-item__title" title="${esc(item.title)}">${esc(item.title || 'Imóvel')}</div>
      <div class="om-item__meta">Último preço ${formatCurrency(item.priceCurrent)}${days ? ` · ${days} dias no radar` : ''}${item.url ? ` · <a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">conferir ↗</a>` : ''}</div>
      ${reason ? `<div class="om-item__reason">${esc(reason)}</div>` : ''}
      <div class="om-item__actions">
        <button class="admin-plan-btn admin-plan-btn--free" data-act="sold" data-id="${esc(item.id)}" type="button">Vendido</button>
        <button class="admin-plan-btn admin-plan-btn--danger" data-act="delete" data-id="${esc(item.id)}" type="button">Excluir</button>
        <button class="admin-plan-btn" data-act="keep" data-id="${esc(item.id)}" type="button">Manter</button>
      </div>
    </li>`;
  }).join('');
}

function daysOnRadar(item) {
  const start = Date.parse(item.recordDate || item.createdAt || '');
  return Number.isFinite(start) ? Math.max(0, Math.round((Date.now() - start) / 86400000)) : 0;
}

async function startGroupVerification(group) {
  // Vendas registradas não são verificadas: o anúncio pode seguir no ar após o fechamento
  const itemsToCheck = state.items.filter(
    (item) => normalizeGroupKey(item.groupKey) === group.key && item.url && !isSaleLocked(item)
  );

  if (itemsToCheck.length === 0) {
    showToast('Nenhum imóvel com URL neste conjunto para verificar.', 'error');
    return;
  }

  const lastKey = `lastVerified_${group.key}`;
  const stored = await chrome.storage.local.get([lastKey]);
  const lastAt = stored[lastKey] || 0;
  const hoursSince = (Date.now() - lastAt) / 3600000;
  if (hoursSince < 24) {
    const left = Math.ceil(24 - hoursSince);
    showToast(`Conjunto verificado recentemente. Aguarde ${left}h para verificar novamente.`, 'info');
    return;
  }

  const confirmMsg = `Verificar ${itemsToCheck.length} imóvel${itemsToCheck.length !== 1 ? 'is' : ''} do conjunto "${group.title}"? O processo abre e fecha abas em segundo plano (${Math.ceil(itemsToCheck.length * 6.5 / 60)} min estimado).`;
  const confirmed = await confirmDialog({
    title: 'Verificar preços',
    message: confirmMsg,
    confirmText: 'Verificar',
    tone: 'primary'
  });
  if (!confirmed) return;

  try {
    const resp = await chrome.runtime.sendMessage({
      type: 'RADAR_START_VERIFICATION',
      groupKey: group.key,
      groupTitle: group.title,
      items: itemsToCheck.map((i) => ({ id: i.id, url: i.url }))
    });

    if (!resp?.ok) {
      showToast(resp?.error || 'Não foi possível iniciar a verificação.', 'error');
    }
  } catch (err) {
    showToast('Erro ao iniciar verificação: ' + (err?.message || String(err)), 'error');
  }
}

// ══════════════════════════════════════════════════════════════
//  AUTH
// ══════════════════════════════════════════════════════════════

function bindAuthEvents() {
  document.getElementById('btn-signin')?.addEventListener('click', handleSignIn);
  document.getElementById('btn-signout')?.addEventListener('click', handleSignOut);
  document.getElementById('btn-upgrade')?.addEventListener('click', openUpgradePage);
  bindCpfEvents();
  document.getElementById('btn-upgrade-bar')?.addEventListener('click', openUpgradePage);
  const mpBtn = document.getElementById('btn-upgrade-mp');
  if (mpBtn) {
    mpBtn.href = MERCADO_PAGO_URL;   // fallback se o JS falhar
    mpBtn.addEventListener('click', (e) => { e.preventDefault(); openUpgradePage(); });
  }
  document.getElementById('btn-upgrade-close')?.addEventListener('click', () => {
    document.getElementById('upgrade-modal').classList.add('hidden');
  });

  document.getElementById('btn-copy-uid')?.addEventListener('click', () => {
    if (!authState.uid) return;
    navigator.clipboard.writeText(authState.uid).then(() => {
      const btn = document.getElementById('btn-copy-uid');
      const orig = btn.textContent;
      btn.textContent = 'Copiado ✓';
      setTimeout(() => { btn.textContent = orig; }, 1800);
    });
  });

  document.getElementById('btn-retry-sync')?.addEventListener('click', async () => {
    if (!authState.uid || !authState.idToken) return;
    const btn = document.getElementById('btn-retry-sync');
    btn.disabled = true;
    btn.textContent = 'Sincronizando...';
    try {
      const syncResult = await ensureUserDocument(authState.uid, authState.email, authState.displayName, authState.idToken);
      authState.plan         = await fetchUserPlan(authState.uid, authState.idToken);
      authState.role         = await fetchUserRole(authState.uid, authState.idToken);
      authState.firestoreOk  = syncResult.ok;
      authState.firestoreError = syncResult.error || null;
      await persistSession();
      showAuthState('user');
      updatePlanLimitBar();
      if (syncResult.ok) render();
    } catch (err) {
      authState.firestoreOk = false;
      authState.firestoreError = err?.message || null;
      showAuthState('user');
    }
  });
}

/**
 * Inicializa auth:
 * 1. Tenta carregar sessão cacheada do chrome.storage.
 * 2. Se existir, usa diretamente (sem nova chamada de rede).
 * 3. Se não, mostra botão de login.
 */
async function initAuth() {
  showAuthState('loading');
  try {
    const stored = await chrome.storage.local.get(AUTH_SESSION_KEY);
    const session = stored[AUTH_SESSION_KEY];
    if (session?.uid && session?.idToken) {
      Object.assign(authState, session, { loaded: true });
      showAuthState('user');
      // Atualiza plano em background sem travar a UI
      refreshPlanInBackground();
      resumePendingUpgrade();
    } else {
      authState.loaded = true;
      showAuthState('login');
    }
  } catch {
    authState.loaded = true;
    showAuthState('login');
  }
}

/** Atualiza plano silenciosamente sem bloquear a UI */
async function refreshPlanInBackground() {
  if (!authState.uid || !authState.idToken) return;
  try {
    // Tenta renovar o idToken automaticamente se tiver refreshToken
    if (authState.refreshToken) {
      try {
        const renewed = await refreshIdToken(authState.refreshToken);
        authState.idToken     = renewed.idToken;
        authState.refreshToken = renewed.refreshToken;
        authState.idTokenAt   = Date.now();
        await persistSession();
      } catch (refreshErr) {
        console.warn('[Radar] Falha ao renovar token, tentando com token atual:', refreshErr?.message);
      }
    }
    // O backend tem a palavra final: ele aplica assinaturas que chegaram
    // pelo webhook antes deste usuário existir. Se estiver fora do ar,
    // cai na leitura direta do Firestore.
    const claimed = await claimPlan(authState.idToken);
    const profile = await fetchUserProfile(authState.uid, authState.idToken);
    const plan = claimed?.plan || profile.plan;
    if (claimed?.planStatus) authState.planStatus = claimed.planStatus;
    const trialChanged = applyTrialProfile(profile);
    if (plan !== authState.plan || trialChanged) {
      authState.plan = plan;
      await persistSession();
      showAuthState('user');
      updatePlanLimitBar();
      render();
      appraisalPanel.refreshIfOpen();
    }
  } catch (err) {
    // Token expirado ou sem rede — mantém plano cacheado, não sobrescreve com 'free'
    console.warn('[Radar] refreshPlan falhou, mantendo plano cacheado:', err?.message);
  }
}

async function handleSignIn() {
  showAuthState('loading');
  try {
    const result = await signInWithGoogle();
    authState.uid         = result.localId;
    authState.email       = result.email;
    authState.displayName = result.displayName || result.email?.split('@')[0] || 'Usuário';
    authState.idToken     = result.idToken;
    authState.refreshToken = result.refreshToken || null;
    authState.idTokenAt   = Date.now();
    authState.loaded      = true;

    // Garante documento no Firestore e busca plano + role + créditos
    const syncResult = await ensureUserDocument(authState.uid, authState.email, authState.displayName, authState.idToken);
    // Reivindica assinatura paga antes deste primeiro login (webhook → mp_pending).
    const claimed = await claimPlan(authState.idToken);
    const profile = await fetchUserProfile(authState.uid, authState.idToken);
    authState.plan         = claimed?.plan || profile.plan;
    authState.planStatus   = claimed?.planStatus || '';
    authState.role         = profile.role;
    applyTrialProfile(profile);
    authState.firestoreOk  = syncResult.ok;
    authState.firestoreError = syncResult.error || null;

    await persistSession();
    location.reload();          // reinicia a extensão com a sessão já salva
  } catch (err) {
    console.error('Erro no login:', err);
    authState.loaded = true;
    showAuthState('login');
    showToast(`Falha no login: ${err.message}`, 'error');
  }
}

async function handleSignOut() {
  showAuthState('loading');
  try {
    await firebaseSignOut();
  } catch { /* ignora erros de revogação */ }

  try {
    await chrome.storage.local.remove(AUTH_SESSION_KEY);
  } catch { /* ignora */ }

  location.reload();            // reinicia a extensão limpa, sem estado fantasma
}

async function persistSession() {
  await chrome.storage.local.set({
    [AUTH_SESSION_KEY]: {
      uid:          authState.uid,
      email:        authState.email,
      displayName:  authState.displayName,
      idToken:      authState.idToken,
      refreshToken: authState.refreshToken || null,
      plan:         authState.plan,
      planStatus:   authState.planStatus || '',
      role:         authState.role || '',
      idTokenAt:    authState.idTokenAt || 0,
      // Só cache de exibição: quem decide se há crédito é o Firestore.
      cpfVerified:  Boolean(authState.cpfVerified),
      cpfLast2:     authState.cpfLast2 || '',
      trialUsed:    authState.trialUsed || 0,
      trialLimit:   authState.trialLimit ?? null,
    }
  });
}

// ══════════════════════════════════════════════════════════════
//  FREE VERIFICADO (CPF) E LAUDOS NUMERADOS
// ══════════════════════════════════════════════════════════════

/** Copia CPF/créditos do perfil do Firestore. Retorna true se algo mudou. */
function applyTrialProfile(profile) {
  if (!profile) return false;
  const before = JSON.stringify([authState.cpfVerified, authState.cpfLast2, authState.trialUsed, authState.trialLimit, authState.role]);
  authState.cpfVerified = Boolean(profile.cpfVerified);
  authState.cpfLast2    = profile.cpfLast2 || '';
  authState.trialUsed   = Number(profile.trialUsed) || 0;
  authState.trialLimit  = profile.trialLimit ?? null;
  if (typeof profile.role === 'string') authState.role = profile.role;
  return before !== JSON.stringify([authState.cpfVerified, authState.cpfLast2, authState.trialUsed, authState.trialLimit, authState.role]);
}

function currentTrialStatus() {
  return trialStatus({
    uid: authState.uid,
    plan: authState.plan,
    cpfVerified: authState.cpfVerified,
    trialUsed: authState.trialUsed,
    trialLimit: authState.trialLimit ?? undefined,
  });
}

/** idToken válido para escrever no Firestore (expira em 1h; renova com folga). */
async function freshIdToken() {
  const age = Date.now() - (authState.idTokenAt || 0);
  if (authState.refreshToken && age > 45 * 60 * 1000) {
    const renewed = await refreshIdToken(authState.refreshToken);
    authState.idToken      = renewed.idToken;
    authState.refreshToken = renewed.refreshToken;
    authState.idTokenAt    = Date.now();
    await persistSession();
  }
  return authState.idToken;
}

/** Relê o perfil no Firestore (créditos podem ter mudado em outro computador). */
async function reloadTrialProfile() {
  const token = await freshIdToken();
  const profile = await fetchUserProfile(authState.uid, token);
  authState.plan = profile.plan;
  applyTrialProfile(profile);
  await persistSession();
  showAuthState('user');
  return profile;
}

/**
 * Registra o laudo no Firestore e devolve { reportId, issuedAt, kind }.
 * Free: gasta 1 crédito (as regras recusam se não houver).
 */
async function issueAppraisalReport({ reportId, pub }) {
  if (!authState.uid) throw new Error('Entre com o Google para emitir o laudo.');
  const kind = authState.plan === 'premium' ? 'premium' : 'trial';
  // Lê o valor real do servidor antes: evita usar um contador velho do cache.
  if (kind === 'trial') await reloadTrialProfile().catch(() => {});
  if (kind === 'trial' && currentTrialStatus().status !== 'trial') {
    throw new Error(currentTrialStatus().status === 'needs-cpf'
      ? 'Verifique seu CPF para usar os laudos gratuitos.'
      : 'Seus laudos gratuitos acabaram. Assine o Premium para continuar emitindo.');
  }
  const token = await freshIdToken();
  const result = await issueReport(authState.uid, { reportId, kind, trialUsed: authState.trialUsed, pub }, token);
  if (kind === 'trial') {
    authState.trialUsed += 1;
    await persistSession();
    showAuthState('user');
  }
  return { ...result, kind };
}

/** O emissor cancela um laudo dele (reativar fica só com o admin). */
async function cancelAppraisalReport(reportId, reason) {
  if (!authState.uid) throw new Error('Entre com o Google (a mesma conta que emitiu o laudo) para cancelar.');
  return cancelOwnReport(reportId, { uid: authState.uid, reason }, await freshIdToken());
}

function renderTrialChip() {
  const chip = document.getElementById('auth-trial');
  if (!chip) return;
  const t = currentTrialStatus();
  chip.classList.toggle('hidden', t.status === 'premium' || t.status === 'needs-login');
  chip.dataset.status = t.status;
  const text = document.getElementById('auth-trial-text');
  const btn = document.getElementById('btn-verify-cpf');
  if (t.status === 'needs-cpf') {
    text.textContent = `Verifique seu CPF e ganhe ${t.limit} laudos completos grátis.`;
    btn.classList.remove('hidden');
  } else if (t.status === 'trial') {
    text.textContent = `Laudos grátis: ${t.remaining} de ${t.limit} restantes · CPF ${maskedCpf(authState.cpfLast2)}`;
    btn.classList.add('hidden');
  } else if (t.status === 'exhausted') {
    text.textContent = `Você usou os ${t.limit} laudos grátis. Assine o Premium para emitir sem limite.`;
    btn.classList.add('hidden');
  }
}

function openCpfModal() {
  if (!authState.uid) {
    showToast('Entre com o Google primeiro.', 'info');
    return;
  }
  if (authState.cpfVerified) {
    showToast(`Seu CPF ${maskedCpf(authState.cpfLast2)} já está verificado.`, 'info');
    return;
  }
  const input = document.getElementById('cpf-input');
  input.value = '';
  document.getElementById('cpf-consent').checked = false;
  document.getElementById('cpf-error').textContent = '';
  document.getElementById('cpf-modal-trials').textContent = String(currentTrialStatus().limit);
  updateCpfSubmit();
  document.getElementById('cpf-modal').classList.remove('hidden');
  setTimeout(() => input.focus(), 30);
}

function closeCpfModal() {
  document.getElementById('cpf-modal').classList.add('hidden');
}

function updateCpfSubmit() {
  const value = document.getElementById('cpf-input').value;
  const consent = document.getElementById('cpf-consent').checked;
  const complete = cleanCpf(value).length === 11;
  const valid = complete && isValidCpf(value);
  document.getElementById('cpf-error').textContent = complete && !valid ? 'CPF inválido. Confira os números.' : '';
  document.getElementById('cpf-submit').disabled = !(valid && consent);
}

async function submitCpf() {
  const input = document.getElementById('cpf-input');
  const errorEl = document.getElementById('cpf-error');
  const btn = document.getElementById('cpf-submit');
  if (!isValidCpf(input.value)) { errorEl.textContent = 'CPF inválido. Confira os números.'; return; }
  btn.disabled = true;
  btn.textContent = 'Verificando…';
  try {
    const digits = cleanCpf(input.value);
    const hash = await cpfHash(digits);
    const token = await freshIdToken();
    const result = await registerCpf(authState.uid, { hash, last2: digits.slice(-2) }, token);
    if (!result.ok) {
      errorEl.textContent = result.message;
      if (result.reason === 'already-verified') await reloadTrialProfile().catch(() => {});
      return;
    }
    await reloadTrialProfile().catch(() => {
      authState.cpfVerified = true;
      authState.cpfLast2 = digits.slice(-2);
    });
    closeCpfModal();
    showAuthState('user');
    appraisalPanel.refreshIfOpen();
    showToast(`CPF verificado. Você tem ${currentTrialStatus().remaining} laudos completos grátis.`, 'success');
  } catch (err) {
    console.error('[Radar] verificação de CPF', err);
    errorEl.textContent = err?.message || 'Não foi possível verificar agora. Tente de novo.';
  } finally {
    btn.textContent = 'Verificar CPF';
    updateCpfSubmit();
  }
}

function bindCpfEvents() {
  document.getElementById('btn-verify-cpf')?.addEventListener('click', openCpfModal);
  document.getElementById('cpf-cancel')?.addEventListener('click', closeCpfModal);
  document.getElementById('cpf-submit')?.addEventListener('click', submitCpf);
  document.getElementById('cpf-consent')?.addEventListener('change', updateCpfSubmit);
  const input = document.getElementById('cpf-input');
  input?.addEventListener('input', () => {
    input.value = formatCpfInput(input.value);
    updateCpfSubmit();
  });
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !document.getElementById('cpf-submit').disabled) submitCpf();
  });
}

/**
 * Atualiza a UI do banner de auth.
 * @param {'loading'|'login'|'user'} state
 */
function showAuthState(s) {
  document.getElementById('auth-loading').classList.toggle('hidden', s !== 'loading');
  document.getElementById('auth-login').classList.toggle('hidden', s !== 'login');
  document.getElementById('auth-user').classList.toggle('hidden', s !== 'user');

  if (s === 'user') {
    const isPremium = authState.plan === 'premium';
    document.getElementById('auth-username').textContent = authState.displayName || authState.email || '';
    const badge = document.getElementById('auth-plan-badge');
    badge.textContent = isPremium ? 'PREMIUM' : 'FREE';
    badge.className   = `plan-badge ${isPremium ? 'plan-badge--premium' : 'plan-badge--free'}`;
    document.getElementById('btn-upgrade').classList.toggle('hidden', isPremium);
    document.getElementById('toggle-settings')?.classList.toggle('hidden', !isPremium);
    document.getElementById('toggle-admin')?.classList.toggle('hidden', authState.role !== 'admin');
    renderTrialChip();

    // Mostra aviso se Firestore não sincronizou
    const syncWarning = document.getElementById('auth-sync-warning');
    if (syncWarning) {
      const failed = authState.firestoreOk === false;
      syncWarning.classList.toggle('hidden', !failed);
      if (failed) {
        const msgEl = document.getElementById('auth-sync-warning-msg');
        if (msgEl) {
          const detail = authState.firestoreError ? ` (${authState.firestoreError})` : '';
          msgEl.textContent = `⚠ Banco não sincronizado${detail}`;
        }
        const retryBtn = document.getElementById('btn-retry-sync');
        if (retryBtn) { retryBtn.disabled = false; retryBtn.textContent = 'Tentar Sincronizar'; }
      }
    }
  } else {
    document.getElementById('auth-sync-warning')?.classList.add('hidden');
    document.getElementById('auth-trial')?.classList.add('hidden');
  }
}

// "Assinar" sem login: guarda a intenção, faz o login e, depois do reload
// que o handleSignIn faz, abre o checkout já vinculado à conta.
const PENDING_UPGRADE_KEY = 'radar_pending_upgrade';
const PENDING_UPGRADE_TTL = 10 * 60 * 1000;

async function openUpgradePage() {
  // Sem login não há como vincular o pagamento a ninguém: exige o login antes.
  if (!authState.idToken) {
    showToast('Entre com sua conta Google para assinar: o Premium fica vinculado a ela, sem depender do e-mail do Mercado Pago.', 'info');
    try { await chrome.storage.local.set({ [PENDING_UPGRADE_KEY]: Date.now() }); } catch { /* ignora */ }
    await handleSignIn();
    // Se chegou aqui, o login falhou ou foi cancelado (sucesso recarrega a página).
    try { await chrome.storage.local.remove(PENDING_UPGRADE_KEY); } catch { /* ignora */ }
    return;
  }
  if (authState.plan === 'premium') {
    showToast('Sua conta já é Premium.', 'success');
    return;
  }
  // Checkout com external_reference = uid: o webhook sabe exatamente
  // quem pagou, sem depender de o e-mail do MP bater com o do Google.
  const url = await createSubscriptionCheckout(authState.idToken);
  window.open(url || MERCADO_PAGO_URL, '_blank');
}

/** Retoma o "Assinar" que pediu login. Sem gesto do usuário, então abre por chrome.tabs. */
async function resumePendingUpgrade() {
  let at = 0;
  try {
    at = (await chrome.storage.local.get(PENDING_UPGRADE_KEY))[PENDING_UPGRADE_KEY] || 0;
    if (at) await chrome.storage.local.remove(PENDING_UPGRADE_KEY);
  } catch { return; }
  if (!at || Date.now() - at > PENDING_UPGRADE_TTL || !authState.idToken) return;
  if (authState.plan === 'premium') {
    showToast('Sua conta já é Premium.', 'success');
    return;
  }
  showToast('Abrindo o pagamento vinculado à sua conta…', 'info');
  const url = await createSubscriptionCheckout(authState.idToken);
  chrome.tabs.create({ url: url || MERCADO_PAGO_URL });
}

/** Mostra modal de upgrade com mensagem customizada */
function showUpgradeModal(msg = '') {
  if (msg) document.getElementById('upgrade-modal-msg').textContent = msg;
  document.getElementById('upgrade-modal').classList.remove('hidden');
}

/** Mostra/oculta a barra de limite do plano free */
function updatePlanLimitBar() {
  const bar = document.getElementById('plan-limit-bar');
  if (!bar) return;
  if (authState.plan === 'premium') {
    bar.classList.add('hidden');
    return;
  }
  const count = state.items.length;
  const warn  = PLAN_LIMITS.free.warnAt;
  if (count >= warn) {
    const counter = document.getElementById('plan-limit-count');
    if (counter) counter.textContent = count;
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }
}

// ══════════════════════════════════════════════════════════════

async function loadItems() {
  const result = await chrome.storage.local.get([STORAGE_KEY, GROUP_STORAGE_KEY, PHOTO_STORAGE_KEY]);
  const items = Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
  const storedCatalog = Array.isArray(result[GROUP_STORAGE_KEY]) ? result[GROUP_STORAGE_KEY] : [];
  state.items = items.map(normalizeItem);
  state.photos = normalizePhotoMap(result[PHOTO_STORAGE_KEY], new Set(state.items.map((item) => item.id)));
  state.groupCatalog = mergeGroupCatalog(storedCatalog, state.items.map((item) => item.groupKey));
}

function normalizeItem(item) {
  return normalizeProperty(item);
}

async function persistItems() {
  const payload = {
    [STORAGE_KEY]: state.items,
    [GROUP_STORAGE_KEY]: state.groupCatalog
  };
  // Imóvel excluído leva as fotos junto (só regrava as fotos quando há o que limpar)
  const ids = new Set(state.items.map((item) => item.id));
  if (Object.keys(state.photos).some((id) => !ids.has(id))) {
    state.photos = normalizePhotoMap(state.photos, ids);
    payload[PHOTO_STORAGE_KEY] = state.photos;
  }
  await chrome.storage.local.set(payload);
}

/** Salva as fotos de um imóvel. Não corta fotos já existentes acima do limite (ex.: Premium que expirou). */
async function savePhotos(id, list) {
  const clean = normalizePhotoList(list);
  const next = { ...state.photos };
  if (clean.length) next[id] = clean;
  else delete next[id];
  try {
    await chrome.storage.local.set({ [PHOTO_STORAGE_KEY]: next });
    state.photos = next;
    return true;
  } catch (error) {
    console.error(error);
    showToast('Não foi possível salvar as fotos: espaço local insuficiente.', 'error');
    return false;
  }
}

function fillToday() {
  if (!els.fields.recordDate.value) {
    els.fields.recordDate.value = todayISO();
  }
}

function toggleFormPanel(forceOpen = false) {
  const isClosed = els.formPanel.classList.contains('hidden');
  const shouldOpen = forceOpen || isClosed;

  if (!shouldOpen) {
    closeAndResetForm();
    return;
  }

  // Bloqueia novo cadastro se não estiver logado (edição de item existente é permitida)
  if (!state.editingId && !authState.uid) {
    const banner = document.getElementById('auth-banner');
    if (banner) {
      banner.classList.remove('auth-banner--pulse');
      // força reflow para reiniciar animação
      void banner.offsetWidth;
      banner.classList.add('auth-banner--pulse');
      banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      setTimeout(() => banner.classList.remove('auth-banner--pulse'), 1500);
    }
    return;
  }

  els.formPanel.classList.remove('hidden');
  els.fields.title.focus();
}

function closeAndResetForm() {
  const hadEditing = Boolean(state.editingId);
  resetForm();
  els.formPanel.classList.add('hidden');

  if (hadEditing) {
    render();
  }
}

function toggleTutorialPanel(forceOpen = false) {
  const isClosed = els.tutorialPanel.classList.contains('hidden');
  const shouldOpen = forceOpen || isClosed;

  els.tutorialPanel.classList.toggle('hidden', !shouldOpen);

  if (shouldOpen) {
    els.tutorialPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function closeTutorialPanel() {
  els.tutorialPanel.classList.add('hidden');
}

function resetForm() {
  state.editingId = null;
  els.form.reset();
  els.fields.id.value = '';
  els.fields.portal.value = 'manual';
  els.fields.status.value = 'active';
  els.fields.groupSelect.value = '';
  els.fields.groupKey.value = '';
  els.formTitle.textContent = 'Novo imóvel anunciado';
  fillSaleFields(null);
  syncSaleFields();
  formGallery?.set([]);
  els.saveBtn.textContent = 'Salvar';
  els.cancelEdit.classList.add('hidden');
  els.formPanel.classList.remove('is-editing');
  fillToday();
  populateGroupOptions();
}

function resetPagination() {
  state.page = 1;
}

async function saveFromForm() {
  const formData = readForm();

  const soldForm = formData.status === 'sold';
  if (!formData.title) {
    showToast('Informe a identificação (título) do imóvel.', 'error');
    return;
  }
  if (soldForm) {
    // Vendido não exige link nem preço anunciado; exige os dados essenciais da venda
    const sale = formData.sale;
    if (!(sale.price > 0) || !sale.date || !sale.source) {
      showToast('Informe valor efetivo, data da negociação e fonte da venda.', 'error');
      return;
    }
    if (sale.date > todayISO()) {
      showToast('A data da negociação não pode estar no futuro.', 'error');
      return;
    }
  } else if (!formData.url || Number.isNaN(formData.price) || formData.price <= 0) {
    showToast('Preencha link e preço anunciado corretamente.', 'error');
    return;
  }

  // Verifica limite do plano free apenas para novos registros
  const isNew = !formData.id;
  if (isNew && authState.plan !== 'premium') {
    const limit = PLAN_LIMITS.free.maxProperties;
    if (state.items.length >= limit) {
      showUpgradeModal(`Você atingiu o limite de ${limit} imóveis do plano gratuito. Assine o Premium para cadastros ilimitados.`);
      return;
    }
  }

  if (els.fields.groupSelect.value === GROUP_NEW_VALUE && !formData.groupKey) {
    showToast('Digite o nome do novo conjunto para cadastrá-lo.', 'error');
    els.fields.groupKey.focus();
    return;
  }

  const duplicate = formData.url && state.items.find((item) => item.id !== formData.id && sameComparableUrl(item.url, formData.url));
  if (duplicate) {
    showToast('Já existe um imóvel salvo com esse link. Edite o registro existente.', 'error');
    return;
  }

  const now = new Date().toISOString();
  const existingIndex = state.items.findIndex((item) => item.id === formData.id);

  if (existingIndex >= 0) {
    const current = state.items[existingIndex];
    const history = Array.isArray(current.history) ? [...current.history] : [];

    if (Number(current.priceCurrent) !== Number(formData.price)) {
      history.unshift({
        type: 'price_update',
        label: `Preço alterado de ${formatCurrency(current.priceCurrent)} para ${formatCurrency(formData.price)}`,
        at: now
      });
    }

    if (current.status !== formData.status) {
      history.unshift({
        type: 'status_update',
        label: `Status alterado de ${statusLabel(current.status)} para ${statusLabel(formData.status)}`,
        at: now
      });
    }

    if ((current.groupKey || '') !== formData.groupKey) {
      history.unshift({
        type: 'group_update',
        label: `Conjunto alterado para ${formData.groupKey || 'sem grupo'}`,
        at: now
      });
    }

    let next = {
      ...current,
      ...formData,
      price: formData.price,
      priceCurrent: formData.price,
      priceInitial: current.priceInitial,
      updatedAt: now,
      history
    };
    if (soldForm) {
      next = registerSale({ ...next, sale: current.sale }, formData.sale);
      next.history = [...next.history];
    } else if (isSold(current)) {
      next = { ...undoSale(next), status: formData.status };
    } else {
      delete next.sale;
    }
    state.items[existingIndex] = normalizeItem(next);
  } else {
    const base = {
      ...formData,
      id: crypto.randomUUID(),
      price: formData.price,
      priceInitial: soldForm ? (formData.sale.originalAskingPrice || formData.price) : formData.price,
      priceCurrent: formData.price,
      createdAt: now,
      updatedAt: now,
      history: [{
        type: 'created',
        label: soldForm
          ? 'Registro de venda criado manualmente'
          : `Registro criado com preço ${formatCurrency(formData.price)}`,
        at: now
      }]
    };
    delete base.sale;
    state.items.unshift(normalizeItem(soldForm ? registerSale(base, formData.sale) : base));
  }

  ensureGroupCatalogValue(formData.groupKey);
  await persistItems();
  const savedId = existingIndex >= 0 ? formData.id : state.items[0].id;
  if (formGallery) await savePhotos(savedId, formGallery.get());
  await chrome.storage.local.remove([PENDING_CAPTURE_KEY, CAPTURE_DRAFT_KEY]);
  populateGroupOptions();
  closeAndResetForm();
  resetPagination();
  render();
  updatePlanLimitBar();
}

function readForm() {
  const price = Number(els.fields.price.value);
  const selectedGroupKey = els.fields.groupSelect.value;
  const manualGroup = sanitizeGroupLabel(els.fields.groupKey.value);
  const selectedGroup = getCatalogLabelByKey(selectedGroupKey);
  const resolvedGroup = selectedGroupKey === GROUP_NEW_VALUE ? manualGroup : (selectedGroup || '');

  return {
    id: els.fields.id.value,
    title: els.fields.title.value.trim(),
    portal: els.fields.portal.value,
    url: normalizeStoredUrl(els.fields.url.value),
    price,
    priceCurrent: price,
    recordDate: els.fields.recordDate.value,
    status: els.fields.status.value,
    groupKey: resolvedGroup,
    typology: els.fields.typology.value.trim(),
    location: els.fields.location.value.trim(),
    tagline: els.fields.tagline.value.trim(),
    notes: els.fields.notes.value.trim(),
    area: Number(els.fields.area?.value || 0),
    areaType: els.fields.areaType?.value || '',
    condoName: els.fields.condoName?.value.trim() || '',
    sale: els.fields.status.value === 'sold' ? readSaleFields(price) : undefined,
    isManual: state.editingId
      ? (state.items.find((item) => item.id === state.editingId)?.isManual ?? true)
      : true
  };
}

function render() {
  // Detecta imóveis duplicados (mesmo imóvel, imobiliárias diferentes) antes da análise
  state.dupIndex = buildDuplicateIndex(state.items);
  // Análise de conjuntos sempre usa TODOS os itens (filtro não afeta estatísticas)
  const allGroups = buildGroupMetrics(state.items);

  // Valida filtro de grupo ANTES de computar filtered — evita stale filter
  if (state.listFilterGroupKey !== null) {
    const visibleGroups = allGroups.filter((g) => g.count >= 1);
    if (!visibleGroups.some((g) => g.key === state.listFilterGroupKey)) {
      state.listFilterGroupKey = null;
    }
  }

  const filtered = getFilteredItems();
  renderStats(filtered, allGroups);
  renderGroupInsights(allGroups);
  renderList(filtered, allGroups);
  selectionPanel.refreshIfOpen();
  appraisalPanel.refreshIfOpen();
}

function renderStats(filtered, groups) {
  const comparablePrices = dedupeComparableValues(getComparableItems(state.items), state.dupIndex);
  els.statTotal.textContent = String(state.items.length);
  els.statActive.textContent = String(state.items.filter((item) => commercialStatus(item) === 'offer').length);
  els.statGroups.textContent = String(state.items.filter((item) => commercialStatus(item) === 'sold').length);
  els.statMedian.textContent = comparablePrices.length ? formatCurrency(percentile(comparablePrices, 0.5)) : '—';

  const baseText = `${filtered.length} resultado${filtered.length === 1 ? '' : 's'} · ${groups.length} conjunto${groups.length === 1 ? '' : 's'} comparáve${groups.length === 1 ? 'l' : 'is'}`;
  const filterParts = [];
  if (state.listFilterGroupKey !== null) filterParts.push(`conjunto: ${getCatalogLabelByKey(state.listFilterGroupKey) || state.listFilterGroupKey}`);
  if (state.searchQuery.trim()) filterParts.push(`busca: "${state.searchQuery.trim()}"`);
  if (state.statusFilter) filterParts.push(`status: ${statusLabel(state.statusFilter)}`);
  if (state.commercialFilter !== 'all') filterParts.push(state.commercialFilter === 'sold' ? 'vendidos' : 'anunciados');
  if (hasActiveSaleFilters(state.saleFilters)) filterParts.push('filtros de venda');
  if (hasActiveFilters(state.filters)) filterParts.push('filtros de captação');
  els.resultsSummary.textContent = filterParts.length ? `${baseText} · ${filterParts.join(' · ')}` : baseText;

  // Sync sort select
  const sortEl = document.getElementById('list-sort');
  if (sortEl && sortEl.value !== state.sortOrder) sortEl.value = state.sortOrder;

  syncCommercialUi();

  // Sync status filter chips
  document.querySelectorAll('#status-filter-bar .status-filter-chip').forEach((chip) => {
    const chipStatus = chip.dataset.status || null;
    chip.classList.toggle('is-active', chipStatus === state.statusFilter);
  });

  // Sync bulk toggle button
  const bulkToggle = document.getElementById('bulk-toggle');
  if (bulkToggle) {
    bulkToggle.textContent = state.bulkMode ? '☑ Selecionando' : '☐ Selecionar';
    bulkToggle.classList.toggle('is-active', state.bulkMode);
  }

  // Show/hide bulk bar
  const bulkBar = document.getElementById('bulk-bar');
  if (bulkBar) {
    bulkBar.classList.toggle('hidden', !state.bulkMode || state.bulkSelection.size === 0);
    const countEl = document.getElementById('bulk-count');
    if (countEl) countEl.textContent = `${state.bulkSelection.size} selecionado${state.bulkSelection.size !== 1 ? 's' : ''}`;
  }
}

function getFilteredItems() {
  let items = [...state.items];

  // Natureza comercial: Todos | Anunciados | Vendidos
  if (state.commercialFilter !== 'all') {
    items = items.filter((item) => commercialStatus(item) === state.commercialFilter);
  }
  if (hasActiveSaleFilters(state.saleFilters)) {
    items = items.filter((item) => matchesSaleFilters(item, state.saleFilters));
  }

  // Status filter
  if (state.statusFilter) {
    items = items.filter((item) => item.status === state.statusFilter);
  }

  // Filtros avançados de captação (preço, m², quartos, vagas, tipo, local, portal)
  if (hasActiveFilters(state.filters)) {
    items = items.filter((item) => matchesFilters(item, state.filters));
  }

  // Filtro por conjunto selecionado
  if (state.listFilterGroupKey !== null) {
    items = items.filter((item) => normalizeGroupKey(item.groupKey) === state.listFilterGroupKey);
  }

  // Filtro de busca por ID, título, localização ou valor
  const q = state.searchQuery.trim();
  if (q) {
    const ql = q.toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    items = items.filter((item) => {
      if (item.id.toLowerCase().includes(ql)) return true;
      if (item.title.toLowerCase().includes(ql)) return true;
      if ((item.location || '').toLowerCase().includes(ql)) return true;
      if (qDigits.length >= 2) {
        const priceDigits = String(Math.round(item.priceCurrent || item.price || 0));
        if (priceDigits.includes(qDigits)) return true;
        if (item.sale?.price && String(Math.round(item.sale.price)).includes(qDigits)) return true;
      }
      return false;
    });
  }

  // Sort
  switch (state.sortOrder) {
    case 'price-asc':
      items.sort((a, b) => effectivePrice(a) - effectivePrice(b));
      break;
    case 'sale-desc':
      items.sort((a, b) => (isSold(b) - isSold(a)) || compareSalesByDate(a, b));
      break;
    case 'date-desc':
      items.sort((a, b) => (b.recordDate || '').localeCompare(a.recordDate || ''));
      break;
    case 'date-asc':
      items.sort((a, b) => (a.recordDate || '').localeCompare(b.recordDate || ''));
      break;
    case 'days-desc':
      items.sort((a, b) => (daysSince(b.recordDate) || 0) - (daysSince(a.recordDate) || 0));
      break;
    case 'sqm-asc':
      items.sort((a, b) => {
        const aSqm = a.area > 0 && effectivePrice(a) > 0 ? (effectivePrice(a) / a.area) : Infinity;
        const bSqm = b.area > 0 && effectivePrice(b) > 0 ? (effectivePrice(b) / b.area) : Infinity;
        return aSqm - bSqm;
      });
      break;
    default: // price-desc
      items.sort((a, b) => effectivePrice(b) - effectivePrice(a));
  }

  return items;
}

function buildGroupMetrics(items) {
  const bucket = new Map();
  const soldByGroup = new Map();
  for (const item of items) {
    const key = normalizeGroupKey(item.groupKey);
    if (!key || !isSold(item)) continue;
    if (!soldByGroup.has(key)) soldByGroup.set(key, []);
    soldByGroup.get(key).push(item);
  }

  for (const item of items) {
    const key = normalizeGroupKey(item.groupKey);
    if (!key || !ACTIVE_FOR_ANALYSIS.has(item.status) || !Number(item.priceCurrent)) continue;

    if (!bucket.has(key)) {
      bucket.set(key, []);
    }
    bucket.get(key).push(item);
  }

  return [...bucket.entries()]
    .map(([key, groupedItems]) => {
      // Deduplica: um valor por imóvel único (anúncios repetidos não distorcem a estatística)
      const values = dedupeComparableValues(groupedItems, state.dupIndex);
      const uniqueCount = values.length;
      return {
        key,
        title: groupedItems[0]?.groupKey || key,
        items: groupedItems,
        count: uniqueCount,                 // imóveis únicos (base da análise)
        rawCount: groupedItems.length,      // total de anúncios capturados
        median: percentile(values, 0.5),
        p25: percentile(values, 0.25),
        p75: percentile(values, 0.75),
        min: values.length ? Math.min(...values) : 0,
        max: values.length ? Math.max(...values) : 0,
        market: buildMarketComparison([...groupedItems, ...(soldByGroup.get(key) || [])])
      };
    })
    .sort((a, b) => b.count - a.count || a.median - b.median);
}

function renderGroupInsights(groups) {
  els.groupList.innerHTML = '';

  const visibleGroups = groups.filter((group) => group.count >= 1);
  // Painel visível sempre que há itens — mesmo sem conjuntos, exibe "Todos"
  const hasItems = state.items.length > 0;
  els.insightsPanel.classList.toggle('hidden', !hasItems);

  if (!hasItems) return;

  // ── Card "Todos os anúncios" — sempre presente quando há itens ──
  const totalCount = state.items.length;
  const ungroupedCount = state.items.filter((i) => !String(i.groupKey || '').trim()).length;
  const allCard = document.createElement('article');
  allCard.className = 'group-card group-card--all';
  allCard.classList.toggle('is-selected', state.listFilterGroupKey === null);
  allCard.innerHTML = `
    <div class="group-card__top">
      <div>
        <h3 class="group-card__title">Todos os anúncios</h3>
        <p class="group-card__sub">${totalCount} imóvel${totalCount !== 1 ? 'is' : ''} · ${visibleGroups.length} conjunto${visibleGroups.length !== 1 ? 's' : ''}${ungroupedCount ? ` · ${ungroupedCount} sem conjunto` : ''}</p>
      </div>
      <span class="group-card__count">${totalCount}</span>
    </div>
  `;
  allCard.addEventListener('click', () => {
    state.listFilterGroupKey = null;
    resetPagination();
    render();
    refreshExportGroupsIfOpen();
  });
  els.groupList.appendChild(allCard);

  // ── Cards de cada conjunto ────────────────────────────────
  for (const group of visibleGroups) {
    const node = els.groupTemplate.content.firstElementChild.cloneNode(true);
    node.querySelector('.group-card__title').textContent = group.title;
    const dupCount = (group.rawCount || group.count) - group.count;
    const subBase = `${group.count} imóve${group.count === 1 ? 'l' : 'is'} único${group.count === 1 ? '' : 's'}`;
    node.querySelector('.group-card__sub').textContent = dupCount > 0
      ? `${subBase} · ${dupCount} duplicado${dupCount === 1 ? '' : 's'} · clique para filtrar`
      : `${subBase} · clique para filtrar`;
    node.querySelector('.group-card__count').textContent = `${group.count} amostra${group.count === 1 ? '' : 's'}`;
    node.querySelector('.group-median').textContent = formatCurrency(group.median);
    node.querySelector('.group-p25').textContent = formatCurrency(group.p25);
    node.querySelector('.group-p75').textContent = formatCurrency(group.p75);
    node.querySelector('.group-min').textContent = formatCurrency(group.min);
    node.querySelector('.group-max').textContent = formatCurrency(group.max);
    node.querySelector('.group-spread').textContent = formatCurrency(group.max - group.min);
    renderGroupSoldLine(node.querySelector('.group-card__sold'), group.market);
    node.classList.toggle('is-selected', group.key === state.listFilterGroupKey);

    // Clique no card filtra a lista
    node.addEventListener('click', () => {
      state.listFilterGroupKey = group.key;
      resetPagination();
      render();
      refreshExportGroupsIfOpen();
    });

    // Botão gráfico
    const chartBtn = node.querySelector('.group-chart-btn');
    if (chartBtn) {
      chartBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openChartModal(group);
      });
    }

    // Anúncios do conjunto que saíram do ar: atalho para revisar
    const offBtn = node.querySelector('.group-offmarket-btn');
    if (offBtn) {
      const offIds = state.items
        .filter((item) => normalizeGroupKey(item.groupKey) === group.key && item.status === 'removed')
        .map((item) => item.id);
      offBtn.classList.toggle('hidden', !offIds.length);
      offBtn.textContent = `🧹 ${offIds.length} fora do ar`;
      offBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openOffMarketReview(offIds, group.title);
      });
    }

    // Botão verificar preços (não propaga o clique para o card)
    const verifyBtn = node.querySelector('.group-verify-btn');
    if (verifyBtn) {
      verifyBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await startGroupVerification(group);
      });
    }

    // Notas do conjunto
    const notesToggle = node.querySelector('.group-notes-toggle');
    const notesWrap = node.querySelector('.group-card__notes-wrap');
    const notesInput = node.querySelector('.group-notes-input');
    const notesSave = node.querySelector('.group-notes-save');
    const catalogEntry = state.groupCatalog.find((e) => e.key === group.key);
    if (notesInput && catalogEntry) notesInput.value = catalogEntry.notes || '';
    if (notesToggle) {
      notesToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        notesWrap?.classList.toggle('hidden');
      });
    }
    if (notesSave) {
      notesSave.addEventListener('click', async (e) => {
        e.stopPropagation();
        const notes = notesInput?.value?.trim() || '';
        const idx = state.groupCatalog.findIndex((e) => e.key === group.key);
        if (idx >= 0) {
          state.groupCatalog[idx] = { ...state.groupCatalog[idx], notes };
          await persistItems();
          notesSave.textContent = 'Salvo ✓';
          setTimeout(() => { notesSave.textContent = 'Salvar nota'; }, 1800);
        }
      });
    }

    // Botão excluir conjunto (não propaga o clique para o card)
    const deleteBtn = node.querySelector('.group-delete-btn');
    deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteGroupByKey(group.key, group.title);
    });

    els.groupList.appendChild(node);
  }
}


function focusGroupAnalysis(groupKey) {
  const normalized = normalizeGroupKey(groupKey);
  if (!normalized) return;

  state.listFilterGroupKey = normalized;
  resetPagination();
  render();
  els.insightsPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderList(items, groups) {
  els.list.innerHTML = '';

  const totalPages = Math.max(1, Math.ceil(items.length / state.pageSize));
  if (state.page > totalPages) {
    state.page = totalPages;
  }

  const start = (state.page - 1) * state.pageSize;
  const pageItems = items.slice(start, start + state.pageSize);

  const hasData = state.items.length > 0;
  const hasFiltered = items.length > 0;

  els.emptyState.classList.toggle('hidden', hasData && hasFiltered);
  els.resultsHeader.classList.toggle('hidden', !hasData);

  // Barra de busca: visível quando há dados
  const listSearchBar = document.getElementById('list-search-bar');
  if (listSearchBar) listSearchBar.classList.toggle('hidden', !hasData);
  document.getElementById('status-filter-bar')?.classList.toggle('hidden', !hasData);
  document.getElementById('commercial-bar')?.classList.toggle('hidden', !hasData);
  els.paginationBottom.classList.toggle('hidden', !hasData || !hasFiltered);

  if (!hasData) {
    els.emptyState.querySelector('h2').textContent = 'Nenhum imóvel salvo';
    els.emptyState.querySelector('p').textContent = 'Cadastre manualmente o primeiro link para começar sua base de comparação.';
    updatePaginationInfo(1, 1, false);
    return;
  }

  if (!hasFiltered) {
    els.emptyState.classList.remove('hidden');
    els.emptyState.querySelector('h2').textContent = 'Nenhum imóvel salvo';
    els.emptyState.querySelector('p').textContent = 'Cadastre ou capture imóveis para exibir a base local monitorada.';
    updatePaginationInfo(1, 1, false);
    return;
  }

  els.emptyState.classList.add('hidden');
  const groupsByKey = new Map(groups.map((group) => [normalizeGroupKey(group.key), group]));

  for (const item of pageItems) {
    const node = els.propertyTemplate.content.firstElementChild.cloneNode(true);
    node.dataset.id = item.id;
    node.dataset.status = item.status;
    const nature = commercialStatus(item);
    node.dataset.nature = nature;
    if (nature === 'sold' && item.sale?.verification === 'pending') node.dataset.pending = 'true';
    node.classList.toggle('is-editing', state.editingId === item.id);

    // Bulk checkbox
    const bulkCb = node.querySelector('.property-bulk-cb');
    if (bulkCb) {
      bulkCb.classList.toggle('hidden', !state.bulkMode);
      bulkCb.checked = state.bulkSelection.has(item.id);
      bulkCb.addEventListener('change', () => {
        if (bulkCb.checked) state.bulkSelection.add(item.id);
        else state.bulkSelection.delete(item.id);
        renderStats(getFilteredItems(), buildGroupMetrics(state.items));
      });
    }

    // Selo de duplicado — mesmo imóvel anunciado por imobiliárias diferentes
    const dupCluster = state.dupIndex.get(item.id);
    if (dupCluster && dupCluster.size > 1) {
      const topline = node.querySelector('.property-topline');
      if (topline) {
        const badge = document.createElement('span');
        badge.className = 'dup-badge';
        badge.title = 'Provável mesmo imóvel anunciado por imobiliárias diferentes. Conta como 1 na análise.';
        badge.textContent = `≈ Duplicado (${dupCluster.size})`;
        topline.appendChild(badge);
      }
    }

    node.querySelector('.portal-badge').textContent = portalLabel(item.portal);

    const groupBadge = node.querySelector('.group-badge');
    if (item.groupKey) {
      groupBadge.textContent = item.groupKey;
      groupBadge.classList.remove('hidden');
      groupBadge.addEventListener('click', () => focusGroupAnalysis(item.groupKey));
    }

    const statusBadge = node.querySelector('.status-badge');
    statusBadge.textContent = statusLabel(item.status);
    statusBadge.dataset.status = item.status;
    const verBadge = node.querySelector('.verification-badge');
    if (verBadge && nature === 'sold') {
      const ver = item.sale?.price > 0 ? (item.sale?.verification || 'pending') : 'unconfirmed';
      verBadge.textContent = ver === 'unconfirmed' ? 'Valor não confirmado' : VERIFICATION_LABELS[ver];
      verBadge.dataset.ver = ver;
      verBadge.classList.remove('hidden');
    }

    node.querySelector('.property-title').textContent = item.title;
    const thumb = node.querySelector('.property-thumb');
    const uploaded = state.photos[item.id] || [];
    const coverUrl = uploaded[0] || item.imageUrl;
    if (thumb && coverUrl) {
      thumb.src = coverUrl;
      thumb.classList.remove('hidden');
      thumb.addEventListener('error', () => thumb.classList.add('hidden'), { once: true });
    }
    const taglineEl = node.querySelector('.property-tagline');
    if (taglineEl) taglineEl.textContent = item.tagline || item.location || '';
    const priceInitial = Number(item.priceInitial);
    const priceCurrent = Number(item.priceCurrent ?? item.price);

    const shownPrice = effectivePrice(item);
    const priceEl = node.querySelector('.property-price');
    priceEl.textContent = nature === 'sold' && !(item.sale?.price > 0) ? 'Valor não confirmado' : formatCurrency(shownPrice);

    // Previous price (strikethrough) — anúncio: preço inicial; venda: último anunciado
    const pricePrevEl = node.querySelector('.property-price-prev');
    const prevPrice = nature === 'sold' ? Number(item.sale?.lastAskingPrice || priceCurrent) : priceInitial;
    if (pricePrevEl && prevPrice && prevPrice !== shownPrice) {
      pricePrevEl.textContent = formatCurrency(prevPrice);
      pricePrevEl.title = nature === 'sold' ? 'Último preço anunciado' : 'Preço inicial';
      pricePrevEl.classList.remove('hidden');
    }

    // Price per m²
    const priceSqmEl = node.querySelector('.property-price-sqm');
    if (priceSqmEl && item.area > 0 && shownPrice > 0) {
      priceSqmEl.textContent = `${formatCurrency(shownPrice / item.area)}/m²`;
      priceSqmEl.classList.remove('hidden');
    }

    const saleLine = node.querySelector('.property-sale-line');
    if (saleLine && nature === 'sold') {
      const age = saleAgeDays(item);
      saleLine.textContent = item.sale?.date ? `Vendido em ${formatDate(item.sale.date)}` : 'Venda sem data';
      saleLine.classList.toggle('is-stale', age !== null && age > 180);
      if (age !== null && age > 180) saleLine.title = 'Venda com mais de 180 dias: verifique a contemporaneidade';
      saleLine.classList.remove('hidden');
    }

    // Price variation indicator
    const priceDeltaEl = node.querySelector('.price-delta');
    const pair = nature === 'sold' ? pairedOfferFactor(item) : null;
    if (pair) {
      const down = pair.discountPct >= 0;
      priceDeltaEl.textContent = `${down ? '▼' : '▲'} ${Math.abs(pair.discountPct).toFixed(1).replace('.', ',')}% vs anunciado`;
      priceDeltaEl.className = `price-delta ${down ? 'price-delta--down' : 'price-delta--up'}`;
      priceDeltaEl.title = `Fator oferta ${pair.factor.toFixed(4).replace('.', ',')} (vendido ÷ último anunciado)`;
    } else if (nature !== 'sold' && priceInitial && priceInitial !== priceCurrent) {
      const diffPct = ((priceCurrent - priceInitial) / priceInitial) * 100;
      const isDown = diffPct < 0;
      priceDeltaEl.textContent = `${isDown ? '▼' : '▲'} ${Math.abs(diffPct).toFixed(1).replace('.', ',')}% do inicial`;
      priceDeltaEl.className = `price-delta ${isDown ? 'price-delta--down' : 'price-delta--up'}`;
    } else {
      priceDeltaEl.classList.add('hidden');
    }

    const dateEl = node.querySelector('.property-date');
    if (dateEl) dateEl.textContent = item.recordDate ? formatDate(item.recordDate) : '';
    // Monitoring days
    const days = daysSince(item.recordDate);
    node.querySelector('.monitoring-days').textContent = days !== null ? `${days}d monitorando` : '';

    node.querySelector('.property-location').textContent = item.location || 'Não informado';
    node.querySelector('.property-updated').textContent = formatDateTime(item.updatedAt);
    node.querySelector('.property-group').textContent = item.groupKey || 'Sem conjunto';
    node.querySelector('.property-typology').textContent = item.typology || 'Não informada';
    node.querySelector('.property-notes').textContent = item.notes || 'Sem observações adicionais.';

    const openLink = node.querySelector('.open-link');
    if (item.url) openLink.href = item.url;
    else openLink.classList.add('hidden');

    const registerBtn = node.querySelector('.register-sale-btn');
    if (registerBtn) {
      registerBtn.title = nature === 'sold' ? 'Editar dados da venda' : 'Registrar venda';
      registerBtn.classList.toggle('is-sold', nature === 'sold');
      registerBtn.addEventListener('click', () => openSaleDialog(item.id));
    }
    renderSaleBox(node, item);
    renderCardPhotos(node.querySelector('.card-photos'), uploaded);
    const saleEdit = node.querySelector('.sale-edit-btn');
    const saleUndo = node.querySelector('.sale-undo-btn');
    saleEdit?.classList.toggle('hidden', nature !== 'sold');
    saleUndo?.classList.toggle('hidden', nature !== 'sold');
    saleEdit?.addEventListener('click', () => openSaleDialog(item.id));
    saleUndo?.addEventListener('click', () => undoSaleFor(item.id));

    node.querySelector('.quick-edit-btn').addEventListener('click', () => editItem(item.id));

    renderHistory(node.querySelector('.history-content'), item.history || []);
    renderComparableBox(node, item, groupsByKey.get(normalizeGroupKey(item.groupKey)));

    const details = node.querySelector('.property-card__details');
    const expandBtn = node.querySelector('.expand-btn');
    expandBtn.addEventListener('click', () => {
      const isHidden = details.classList.contains('hidden');
      details.classList.toggle('hidden', !isHidden);
      expandBtn.textContent = isHidden ? '✕' : '⤢';
      expandBtn.classList.toggle('expand-btn--open', isHidden);
      node.classList.toggle('is-expanded', isHidden);
      if (isHidden) {
        requestAnimationFrame(() => node.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
      }
    });

    node.querySelector('.edit-btn').addEventListener('click', () => editItem(item.id));
    node.querySelector('.duplicate-btn').addEventListener('click', () => duplicateItem(item.id));
    node.querySelector('.delete-btn').addEventListener('click', () => deleteItem(item.id));

    for (const button of node.querySelectorAll('.status-chip')) {
      if (button.dataset.status === item.status) {
        button.classList.add('is-active');
      }
      button.addEventListener('click', () => quickUpdateStatus(item.id, button.dataset.status));
    }

    els.list.appendChild(node);
  }

  updatePaginationInfo(state.page, totalPages, true);
}

function renderComparableBox(node, item, group) {
  const box = node.querySelector('.comparable-box');
  // Venda efetivada não é comparada com a faixa de PREÇOS PEDIDOS do conjunto
  if (!group || group.count < 1 || commercialStatus(item) !== 'offer') {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  const delta = group.median ? ((Number(item.priceCurrent) - group.median) / group.median) * 100 : 0;
  const estimation = classifyEstimation(delta, group, item);

  node.querySelector('.comp-median').textContent = formatCurrency(group.median);
  node.querySelector('.comp-p25').textContent = formatCurrency(group.p25);
  node.querySelector('.comp-p75').textContent = formatCurrency(group.p75);
  node.querySelector('.comp-delta').textContent = formatPercent(delta);

  const chip = node.querySelector('.estimation-chip');
  chip.textContent = estimation.label;
  chip.dataset.tone = estimation.tone;
  box.dataset.tone = estimation.tone;

  node.querySelector('.comparable-note').textContent = estimation.note;
}

function classifyEstimation(delta, group, item) {
  if (group.count < 3) {
    return {
      label: 'Base fraca',
      tone: 'neutral',
      note: 'Há poucos comparáveis no grupo. Use a leitura estatística com cautela antes de tomar decisão.'
    };
  }

  const price = Number(item.priceCurrent);
  const isBelowRange = price < group.p25 || delta <= -8;
  const isAboveRange = price > group.p75 || delta >= 8;

  if (isBelowRange) {
    return {
      label: delta <= -12 ? 'Muito abaixo' : 'Abaixo da faixa',
      tone: 'success',
      note: 'Preço abaixo da faixa central do conjunto. Pode indicar oportunidade ou diferença real de padrão.'
    };
  }

  if (isAboveRange) {
    return {
      label: delta >= 12 ? 'Muito acima' : 'Acima da faixa',
      tone: 'danger',
      note: 'Preço acima da faixa central do conjunto. Exige justificativa comercial forte ou revisão.'
    };
  }

  return {
    label: 'Na média',
    tone: 'warning',
    note: 'Preço dentro da faixa central do conjunto comparável. Leitura visual em amarelo para destacar equilíbrio.'
  };
}

function updatePaginationInfo(currentPage, totalPages, enabled) {
  const text = `${currentPage} / ${totalPages}`;
  els.pageInfoTop.textContent = text;
  els.pageInfoBottom.textContent = text;

  for (const button of [els.prevPageTop, els.prevPageBottom]) {
    button.disabled = !enabled || currentPage <= 1;
  }
  for (const button of [els.nextPageTop, els.nextPageBottom]) {
    button.disabled = !enabled || currentPage >= totalPages;
  }
}

function renderHistory(container, history) {
  if (!history.length) {
    container.textContent = 'Sem histórico.';
    return;
  }

  const list = document.createElement('ol');
  list.className = 'history-list';

  history.slice(0, 8).forEach((entry) => {
    const li = document.createElement('li');
    li.textContent = `${entry.label} · ${formatDateTime(entry.at)}`;
    list.appendChild(li);
  });

  container.replaceChildren(list);
}

function editItem(id) {
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;

  state.editingId = item.id;
  els.fields.id.value = item.id;
  els.fields.title.value = item.title;
  els.fields.portal.value = item.portal;
  els.fields.url.value = item.url;
  els.fields.price.value = item.priceCurrent ?? item.price;
  els.fields.recordDate.value = item.recordDate || todayISO();
  els.fields.status.value = item.status;
  populateGroupOptions(item.groupKey || '');
  els.fields.typology.value = item.typology || '';
  els.fields.location.value = item.location || '';
  els.fields.tagline.value = item.tagline || '';
  els.fields.notes.value = item.notes || '';
  if (els.fields.area) els.fields.area.value = item.area || '';
  if (els.fields.condoName) els.fields.condoName.value = item.condoName || '';
  if (els.fields.areaType) els.fields.areaType.value = item.areaType || '';
  fillSaleFields(isSold(item) ? item.sale : null, item);
  syncSaleFields();
  formGallery?.set(state.photos[item.id] || []);
  els.formTitle.textContent = isSold(item) ? 'Editar imóvel vendido' : 'Editar imóvel existente';
  els.saveBtn.textContent = 'Salvar alterações';
  els.cancelEdit.classList.remove('hidden');
  els.formPanel.classList.add('is-editing');
  toggleFormPanel(true);
  render();
}

async function duplicateItem(id) {
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;

  const clone = structuredClone(item);
  const now = new Date().toISOString();
  clone.id = crypto.randomUUID();
  clone.title = `${item.title} (cópia)`;
  clone.createdAt = now;
  clone.updatedAt = now;
  clone.history = [{
    type: 'created',
    label: `Cópia criada com preço ${formatCurrency(clone.priceCurrent)}`,
    at: now
  }];

  state.items.unshift(clone);
  await persistItems();
  if (state.photos[item.id]) await savePhotos(clone.id, state.photos[item.id]);
  resetPagination();
  render();
}

async function deleteItem(id) {
  const confirmed = await confirmDialog({
    title: 'Excluir imóvel',
    message: 'Excluir este imóvel da base local? Essa ação não pode ser desfeita.',
    confirmText: 'Excluir'
  });
  if (!confirmed) return;

  if (state.editingId === id) {
    closeAndResetForm();
  }

  state.items = state.items.filter((item) => item.id !== id);
  await persistItems();
  render();
  showToast('Imóvel excluído.', 'success');
}

async function deleteGroupByKey(groupKey, groupTitle) {
  const groupItems = state.items.filter(
    (item) => normalizeGroupKey(item.groupKey) === groupKey
  );
  if (groupItems.length === 0) return;

  const label = groupTitle || groupItems[0].groupKey || groupKey;
  const confirmed = await confirmDialog({
    title: 'Excluir conjunto comparável',
    message: `Excluir todos os ${groupItems.length} imóve${groupItems.length === 1 ? 'l' : 'is'} do conjunto "${label}"? Essa ação não pode ser desfeita.`,
    confirmText: 'Excluir conjunto'
  });
  if (!confirmed) return;

  const idsToRemove = new Set(groupItems.map((item) => item.id));
  if (state.editingId && idsToRemove.has(state.editingId)) {
    closeAndResetForm();
  }

  state.items = state.items.filter((item) => !idsToRemove.has(item.id));
  // Remove o conjunto do catálogo para o rótulo vazio não persistir no dropdown
  state.groupCatalog = state.groupCatalog.filter((entry) => entry.key !== groupKey);
  if (state.listFilterGroupKey === groupKey) state.listFilterGroupKey = null;
  await persistItems();
  populateGroupOptions();
  render();
  updatePlanLimitBar();
  showToast(`Conjunto "${label}" excluído (${idsToRemove.size} imóve${idsToRemove.size === 1 ? 'l' : 'is'}).`, 'success');
}

async function quickUpdateStatus(id, status) {
  const index = state.items.findIndex((item) => item.id === id);
  if (index < 0) return;

  const item = state.items[index];
  if (item.status === status) return;

  // Vendido exige os dados da venda: abre o diálogo em vez de só trocar o status
  if (status === 'sold') {
    openSaleDialog(id);
    return;
  }
  if (isSold(item)) {
    await undoSaleFor(id, status);
    return;
  }

  const updated = {
    ...item,
    status,
    updatedAt: new Date().toISOString(),
    history: [{
      type: 'status_update',
      label: `Status alterado de ${statusLabel(item.status)} para ${statusLabel(status)}`,
      at: new Date().toISOString()
    }, ...(item.history || [])]
  };

  state.items[index] = updated;
  await persistItems();
  render();
}

// ══════════════════════════════════════════════════════════════
//  CSV EXPORT
// ══════════════════════════════════════════════════════════════

function itemsToCsvBlob(items) {
  const csv = buildCsv(items, { portalLabel, statusLabel });
  return new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
}

function exportCsv() {
  const blob = itemsToCsvBlob(state.items);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `radar-imoveis-${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ══════════════════════════════════════════════════════════════
//  BULK ACTIONS
// ══════════════════════════════════════════════════════════════

async function bulkDelete() {
  if (!state.bulkSelection.size) return;
  const n = state.bulkSelection.size;
  const confirmed = await confirmDialog({
    title: 'Excluir selecionados',
    message: `Excluir ${n} imóvel${n !== 1 ? 'is' : ''} selecionado${n !== 1 ? 's' : ''}? Essa ação não pode ser desfeita.`,
    confirmText: 'Excluir'
  });
  if (!confirmed) return;
  const idsToRemove = new Set(state.bulkSelection);
  if (state.editingId && idsToRemove.has(state.editingId)) closeAndResetForm();
  state.items = state.items.filter((item) => !idsToRemove.has(item.id));
  state.bulkSelection.clear();
  state.bulkMode = false;
  await persistItems();
  render();
  showToast(`${n} imóvel${n !== 1 ? 'is' : ''} excluído${n !== 1 ? 's' : ''}.`, 'success');
}

async function bulkChangeStatus(newStatus) {
  if (!state.bulkSelection.size) return;
  const now = new Date().toISOString();
  state.items = state.items.map((item) => {
    if (!state.bulkSelection.has(item.id) || item.status === newStatus) return item;
    // Em massa não há valor: a venda entra pendente e sem valor confirmado
    if (newStatus === 'sold') return normalizeItem(registerSale(item, { verification: 'pending' }));
    if (isSold(item)) return normalizeItem({ ...undoSale(item), status: newStatus });
    const history = [{
      type: 'status_update',
      label: `Status alterado em massa de ${statusLabel(item.status)} para ${statusLabel(newStatus)}`,
      at: now
    }, ...(item.history || [])];
    return { ...item, status: newStatus, updatedAt: now, history };
  });
  state.bulkSelection.clear();
  state.bulkMode = false;
  await persistItems();
  render();
  if (newStatus === 'sold') showToast('Marcados como vendidos sem valor (pendentes). Abra cada card e registre o valor da venda.', 'info');
}

function bulkExportCsv() {
  if (!state.bulkSelection.size) return;
  const selected = state.items.filter((item) => state.bulkSelection.has(item.id));
  const blob = itemsToCsvBlob(selected);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `radar-selecionados-${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ══════════════════════════════════════════════════════════════
//  PRICE CHART MODAL
// ══════════════════════════════════════════════════════════════

function openChartModal(group) {
  const modal = document.getElementById('chart-modal');
  const title = document.getElementById('chart-modal-title');
  const body = document.getElementById('chart-modal-body');
  if (!modal || !body) return;

  title.textContent = `Conjunto — ${group.title}`;
  // Todos os imóveis do conjunto: anúncios, vendidos e fora do ar
  const items = state.items.filter((item) => normalizeGroupKey(item.groupKey) === group.key);
  const data = buildGroupChartData(items, {
    clusterOf: (id) => state.dupIndex?.get(id)?.clusterId || id,
  });
  body.innerHTML = renderGroupChart(data);

  // Toque numa bolinha ou num imóvel da lista: mostra o imóvel e o link do anúncio
  const info = body.querySelector('.gc-selected');
  const select = (id) => {
    const item = items.find((i) => i.id === id);
    if (!item || !info) return;
    const point = data.points.find((p) => p.id === id);
    const area = Number(item.area) || 0;
    const price = point?.price || Number(item.priceCurrent) || 0;
    info.innerHTML = `
      <strong>${esc(item.title || 'Imóvel')}</strong>
      <span>${formatCurrency(price)}${area ? ` · ${area.toLocaleString('pt-BR')} m² · ${formatCurrency(price / area)}/m²` : ''} · ${esc(statusLabel(item.status))}</span>
      ${item.url ? `<a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">Abrir anúncio ↗</a>` : ''}`;
    info.classList.remove('hidden');
    body.querySelectorAll('.is-selected').forEach((el) => el.classList.remove('is-selected'));
    body.querySelectorAll(`[data-id="${CSS.escape(id)}"]`).forEach((el) => el.classList.add('is-selected'));
  };
  body.querySelectorAll('.gc-dot, .gc-mover').forEach((el) => {
    el.addEventListener('click', () => select(el.dataset.id));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(el.dataset.id); } });
  });

  modal.classList.remove('hidden');
}

async function exportJson() {
  const stored = await chrome.storage.local.get([SELECTION_STORAGE_KEY, APPRAISAL_STORAGE_KEY, BRANDING_KEY]);
  const payload = {
    exportedAt: new Date().toISOString(),
    extension: 'Radar de Imóveis',
    version: 6,
    groupCatalog: state.groupCatalog,
    items: state.items,
    photos: state.photos,
    // v6: seleções, avaliações salvas e marca também vão no backup
    selections: Array.isArray(stored[SELECTION_STORAGE_KEY]) ? stored[SELECTION_STORAGE_KEY] : [],
    appraisals: Array.isArray(stored[APPRAISAL_STORAGE_KEY]) ? stored[APPRAISAL_STORAGE_KEY] : [],
    branding: stored[BRANDING_KEY] || null,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `radar-imoveis-backup-${todayISO()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

// Retorna a data ISO mais antiga entre duas (compara lexicograficamente — válido para
// 'YYYY-MM-DD' e ISO completo). Preserva os "dias no radar" ao mesclar.
function earliestISO(a, b) {
  if (!a) return b;
  if (!b) return a;
  return String(a) <= String(b) ? a : b;
}

// Une dois históricos removendo duplicatas (mesma data+tipo+rótulo), do mais novo ao mais antigo.
function mergeHistories(a = [], b = []) {
  const seen = new Set();
  const out = [];
  for (const entry of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    const key = `${entry?.at || ''}|${entry?.type || ''}|${entry?.label || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  out.sort((x, y) => String(y?.at || '').localeCompare(String(x?.at || '')));
  return out;
}

// Mescla um item existente com o importado: datas pegam a mais antiga; os demais
// campos vêm de quem tem updatedAt mais recente; histórico é unido.
function mergeImportedItem(existing, incoming) {
  const incomingNewer = String(incoming.updatedAt || '') > String(existing.updatedAt || '');
  const base = incomingNewer ? incoming : existing;
  // Uma venda registrada nunca é perdida por um backup mais antigo/sem venda
  const saleKeeper = isSaleLocked(base) ? base : isSaleLocked(existing) ? existing : isSaleLocked(incoming) ? incoming : null;
  return normalizeItem({
    ...base,
    ...(saleKeeper ? { status: saleKeeper.status, sale: saleKeeper.sale } : {}),
    id: existing.id,
    recordDate: earliestISO(existing.recordDate, incoming.recordDate),
    createdAt: earliestISO(existing.createdAt, incoming.createdAt),
    priceInitial: existing.priceInitial || incoming.priceInitial || base.priceInitial,
    updatedAt: incomingNewer ? incoming.updatedAt : existing.updatedAt,
    history: mergeHistories(existing.history, incoming.history)
  });
}

async function importJson(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const importedItems = Array.isArray(parsed.items) ? parsed.items.map(normalizeItem) : [];
    const importedCatalog = Array.isArray(parsed.groupCatalog) ? parsed.groupCatalog : [];

    const importedSelections = Array.isArray(parsed.selections) ? parsed.selections : [];
    const importedAppraisals = Array.isArray(parsed.appraisals) ? parsed.appraisals : [];

    if (!importedItems.length && !importedSelections.length && !importedAppraisals.length) {
      showToast('O JSON não contém itens válidos.', 'error');
      return;
    }

    const extras = [
      importedSelections.length ? `${importedSelections.length} seleção(ões)` : '',
      importedAppraisals.length ? `${importedAppraisals.length} avaliação(ões)` : '',
    ].filter(Boolean).join(' e ');
    const confirmed = await confirmDialog({
      title: 'Importar backup',
      message: `Importar ${importedItems.length} imóveis${extras ? ` e ${extras}` : ''} e mesclar com a base atual? Imóveis com o mesmo link serão atualizados (sem zerar os dias) e os novos serão adicionados. Nada da base atual é apagado.`,
      confirmText: 'Importar e mesclar'
    });
    if (!confirmed) return;

    // Mescla por URL (e por id como fallback para itens sem link).
    const merged = [...state.items];
    const photoIdMap = new Map(); // id do backup → id na base
    let added = 0;
    let updated = 0;
    for (const incoming of importedItems) {
      let idx = -1;
      if (normalizeStoredUrl(incoming.url)) {
        idx = merged.findIndex((item) => sameComparableUrl(item.url, incoming.url));
      }
      if (idx < 0 && incoming.id) {
        idx = merged.findIndex((item) => item.id === incoming.id);
      }
      if (idx >= 0) {
        if (incoming.id) photoIdMap.set(incoming.id, merged[idx].id);
        merged[idx] = mergeImportedItem(merged[idx], incoming);
        updated++;
      } else {
        merged.push(incoming);
        added++;
      }
    }

    state.items = merged;
    state.groupCatalog = mergeGroupCatalog(
      [...state.groupCatalog, ...importedCatalog],
      merged.map((item) => item.groupKey)
    );
    state.listFilterGroupKey = null;
    state.searchQuery = '';
    const listSearchEl = document.getElementById('list-search');
    if (listSearchEl) listSearchEl.value = '';
    document.getElementById('list-search-clear')?.classList.add('hidden');
    populateGroupOptions();
    closeAndResetForm();
    if (parsed.photos && typeof parsed.photos === 'object') {
      state.photos = mergePhotoMaps(state.photos, parsed.photos, photoIdMap);
      await chrome.storage.local.set({ [PHOTO_STORAGE_KEY]: state.photos });
    }
    await persistItems();

    // Seleções, avaliações e marca (backups v6). Os ids de imóveis que
    // casaram com outro id na base são traduzidos por photoIdMap.
    const stored = await chrome.storage.local.get([SELECTION_STORAGE_KEY, APPRAISAL_STORAGE_KEY, BRANDING_KEY]);
    const sel = mergeSavedDocs(stored[SELECTION_STORAGE_KEY], importedSelections, photoIdMap);
    const apr = mergeSavedDocs(stored[APPRAISAL_STORAGE_KEY], importedAppraisals, photoIdMap);
    const brand = mergeBranding(stored[BRANDING_KEY], parsed.branding);
    const extraWrites = {};
    if (sel.added || sel.updated) extraWrites[SELECTION_STORAGE_KEY] = sel.docs;
    if (apr.added || apr.updated) extraWrites[APPRAISAL_STORAGE_KEY] = apr.docs;
    if (brand) extraWrites[BRANDING_KEY] = brand;
    if (Object.keys(extraWrites).length) {
      await chrome.storage.local.set(extraWrites);
      await selectionPanel.reload();
      await appraisalPanel.reload();
    }

    resetPagination();
    render();
    const extraMsg = [
      sel.added + sel.updated ? `${sel.added + sel.updated} seleção(ões)` : '',
      apr.added + apr.updated ? `${apr.added + apr.updated} avaliação(ões)` : '',
      brand ? 'marca' : '',
    ].filter(Boolean).join(', ');
    showToast(`Importação concluída: ${added} novo(s), ${updated} atualizado(s)${extraMsg ? ` · ${extraMsg}` : ''}.`, 'success');
  } catch (error) {
    console.error(error);
    showToast('Falha ao importar JSON.', 'error');
  } finally {
    event.target.value = '';
  }
}

async function clearAll() {
  if (!state.items.length) return;
  const confirmed = await confirmDialog({
    title: 'Apagar tudo',
    message: 'Apagar TODOS os imóveis da base local? Essa ação não pode ser desfeita. Exporte um backup antes, se necessário.',
    confirmText: 'Apagar tudo'
  });
  if (!confirmed) return;

  state.items = [];
  state.groupCatalog = [];
  state.listFilterGroupKey = null;
  state.searchQuery = '';
  const listSearch = document.getElementById('list-search');
  if (listSearch) listSearch.value = '';
  document.getElementById('list-search-clear')?.classList.add('hidden');
  populateGroupOptions();
  closeAndResetForm();
  await persistItems();
  resetPagination();
  render();
}


function bindCaptureListeners() {
  if (chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes[PENDING_CAPTURE_KEY]?.newValue) {
        openDraftInForm(changes[PENDING_CAPTURE_KEY].newValue);
      } else if (changes[CAPTURE_DRAFT_KEY]?.newValue) {
        openDraftInForm(changes[CAPTURE_DRAFT_KEY].newValue);
      }

      // Captura em massa (qualquer portal) terminou → recarrega a lista e avisa
      if (changes.radarBulkJob) {
        const job = changes.radarBulkJob.newValue;
        if (job && job.active === false) {
          loadItems().then(() => {
            populateGroupOptions();
            render();
            updatePlanLimitBar();
            const total = (job.captured || 0) + (job.updated || 0);
            if (total > 0) {
              showToast(`Captura em massa: ${total} imóve${total === 1 ? 'l' : 'is'} em "${job.groupKey}".`, 'success');
            }
          });
        }
      }
    });
  }
}

async function hydratePendingCapture() {
  const result = await chrome.storage.local.get([PENDING_CAPTURE_KEY, CAPTURE_DRAFT_KEY]);
  const draft = result[PENDING_CAPTURE_KEY] || result[CAPTURE_DRAFT_KEY] || null;
  if (draft) {
    openDraftInForm(draft);
  }
}

function openDraftInForm(rawDraft) {
  const draft = normalizeIncomingDraft(rawDraft);
  if (!draft.title && !draft.url) return;

  const existing = state.items.find((item) => sameComparableUrl(item.url, draft.url));
  const merged = existing ? { ...existing, ...draft } : draft;
  const suggestedGroup = merged.groupKey || inferGroupFromDraft(merged);

  state.editingId = existing?.id || null;
  els.fields.id.value = existing?.id || '';
  els.fields.title.value = merged.title || '';
  els.fields.portal.value = merged.portal || 'manual';
  els.fields.url.value = merged.url || '';
  els.fields.price.value = Number(merged.priceCurrent ?? merged.price ?? 0) || '';
  els.fields.recordDate.value = merged.recordDate || todayISO();
  els.fields.status.value = merged.status || 'active';
  populateGroupOptions(suggestedGroup || existing?.groupKey || '');
  els.fields.typology.value = merged.typology || '';
  els.fields.location.value = merged.location || '';
  els.fields.tagline.value = merged.tagline || '';
  els.fields.notes.value = merged.notes || '';
  if (els.fields.area) els.fields.area.value = merged.area || '';
  if (els.fields.condoName) els.fields.condoName.value = merged.condoName || '';
  if (els.fields.areaType) els.fields.areaType.value = merged.areaType || '';
  fillSaleFields(isSold(merged) ? merged.sale : null, merged);
  syncSaleFields();
  formGallery?.set(existing ? state.photos[existing.id] || [] : []);
  els.formTitle.textContent = existing ? 'Revisar imóvel capturado' : 'Novo imóvel capturado';
  els.saveBtn.textContent = existing ? 'Salvar alterações' : 'Salvar';
  els.cancelEdit.classList.toggle('hidden', !existing);
  els.formPanel.classList.toggle('is-editing', Boolean(existing));
  toggleFormPanel(true);
}

function normalizeIncomingDraft(rawDraft) {
  return normalizeItem({
    ...rawDraft,
    price: Number(rawDraft?.priceCurrent ?? rawDraft?.price ?? 0),
    priceCurrent: Number(rawDraft?.priceCurrent ?? rawDraft?.price ?? 0),
    recordDate: rawDraft?.recordDate || todayISO(),
    status: rawDraft?.status || 'active',
    isManual: false
  });
}

function inferGroupFromDraft(item) {
  const existing = sanitizeGroupLabel(item.groupKey || item.group || '');
  if (existing) return existing;

  const title = sanitizeGroupLabel(item.title || '');
  const location = sanitizeGroupLabel(item.location || '');
  if (!title) return '';

  const directPatterns = [
    /\b(condom[ií]nio|cond\.?|residencial|edif[ií]cio|ed\.?|villagio|village|reserva|parque)\s+([a-z0-9áàâãéêíóôõúç'’\-]+(?:\s+[a-z0-9áàâãéêíóôõúç'’\-]+){0,5})/i,
    /\b(?:apartamento|apto|casa|sobrado|cobertura|terreno|im[oó]vel|sala|flat|kitnet)\s+(?:no|na|em)\s+([a-z0-9áàâãéêíóôõúç'’\-]+(?:\s+[a-z0-9áàâãéêíóôõúç'’\-]+){0,5})/i
  ];

  for (const pattern of directPatterns) {
    const match = title.match(pattern);
    if (!match) continue;
    const raw = sanitizeGroupLabel(match[2] || match[1] || '');
    const candidate = formatGroupCandidate(raw, title);
    if (candidate) return candidate;
  }

  const separators = [' - ', ' | ', ' · ', ' – ', ' — ', ', '];
  for (const sep of separators) {
    const head = title.split(sep)[0];
    const candidate = sanitizeGroupLabel(head);
    if (candidate && candidate.length >= 6 && !isGenericGroupCandidate(candidate, location)) {
      return candidate;
    }
  }

  return '';
}

function formatGroupCandidate(rawValue, title = '') {
  const value = sanitizeGroupLabel(rawValue)
    .replace(/^(condom[ií]nio|cond\.?|residencial|edif[ií]cio|ed\.?|apartamento|apto|casa|sobrado|im[oó]vel|terreno|sala|flat|kitnet)\s+/i, '')
    .replace(/\b(completo|mobiliado|pronto|novo|reformado|andar\s+alto|andar\s+baixo|sol\s+da\s+manha|sol\s+da\s+tarde)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!value || value.length < 4) return '';
  if (isGenericGroupCandidate(value, title)) return '';
  // Maiúscula no início de cada palavra (usar borda de palavra do regex quebraria acentos: "Itália" viraria "ItáLia")
  return value.replace(/(^|\s)(\S)/g, (_, space, char) => space + char.toUpperCase());
}

function isGenericGroupCandidate(value, context = '') {
  const pure = String(value || '').toLowerCase().trim();
  if (!pure) return true;
  if (['cuiaba', 'cuiabá', 'mt', 'mato grosso', 'apartamento', 'apto', 'casa', 'sobrado', 'terreno', 'imovel', 'imóvel'].includes(pure)) return true;
  if (/\b(centro|bairro|regiao|região|quadra|rua|avenida|av\.?|jardim)\b/i.test(pure)) return true;
  return false;
}

function populateGroupOptions(selectedValue = '') {
  const selectedLabel = sanitizeGroupLabel(selectedValue);
  const selectedKey = normalizeGroupKey(selectedLabel);
  const select = els.fields.groupSelect;
  if (!select) return;

  select.innerHTML = '';

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = state.groupCatalog.length
    ? 'Selecionar conjunto comparável'
    : 'Nenhum conjunto salvo ainda';
  select.appendChild(placeholder);

  const createOption = document.createElement('option');
  createOption.value = GROUP_NEW_VALUE;
  createOption.textContent = state.groupCatalog.length ? '+ Criar novo conjunto' : '+ Criar primeiro conjunto';
  select.appendChild(createOption);

  let matchedCatalogEntry = false;
  state.groupCatalog.forEach((entry) => {
    const option = document.createElement('option');
    option.value = entry.key;
    option.textContent = entry.label;
    if (entry.key === selectedKey) {
      option.selected = true;
      matchedCatalogEntry = true;
    }
    select.appendChild(option);
  });

  if (selectedLabel && !matchedCatalogEntry) {
    select.value = GROUP_NEW_VALUE;
    els.fields.groupKey.value = selectedLabel;
  } else if (!state.groupCatalog.length) {
    select.value = GROUP_NEW_VALUE;
    els.fields.groupKey.value = selectedLabel;
  } else if (matchedCatalogEntry) {
    els.fields.groupKey.value = '';
  } else {
    select.value = '';
    els.fields.groupKey.value = '';
  }

  syncGroupFieldBySelection();
}

function ensureGroupCatalogValue(value) {
  const label = sanitizeGroupLabel(value);
  if (!label) return;

  state.groupCatalog = mergeGroupCatalog(state.groupCatalog, [label]);
}

function syncGroupFieldBySelection() {
  const selectedValue = els.fields.groupSelect.value;
  const shouldCreateNew = selectedValue === GROUP_NEW_VALUE;

  els.fields.groupNewWrap.classList.toggle('hidden', !shouldCreateNew);

  if (shouldCreateNew) {
    requestAnimationFrame(() => els.fields.groupKey.focus());
    return;
  }

  els.fields.groupKey.value = '';
}

function mergeGroupCatalog(existingEntries = [], incomingValues = []) {
  const bucket = new Map();

  for (const entry of existingEntries) {
    const normalized = normalizeCatalogEntry(entry);
    if (!normalized) continue;
    bucket.set(normalized.key, normalized);
  }

  for (const value of incomingValues) {
    const normalized = normalizeCatalogEntry(value);
    if (!normalized) continue;
    if (!bucket.has(normalized.key)) {
      bucket.set(normalized.key, normalized);
    } else {
      // Preserve notes from existing entry when merging from string values
      const existing = bucket.get(normalized.key);
      if (!existing.notes && normalized.notes) {
        bucket.set(normalized.key, { ...existing, notes: normalized.notes });
      }
    }
  }

  return [...bucket.values()].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
}

function normalizeCatalogEntry(entry) {
  const rawLabel = typeof entry === 'string'
    ? entry
    : typeof entry?.label === 'string'
      ? entry.label
      : typeof entry?.name === 'string'
        ? entry.name
        : '';

  const label = sanitizeGroupLabel(rawLabel);
  if (!label) return null;

  return {
    key: normalizeGroupKey(label),
    label,
    notes: typeof entry?.notes === 'string' ? entry.notes : ''
  };
}

function getCatalogLabelByKey(key) {
  const normalized = normalizeGroupKey(key);
  return state.groupCatalog.find((entry) => entry.key === normalized)?.label || '';
}

function sanitizeGroupLabel(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeStoredUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  try {
    const url = new URL(raw);
    url.hash = '';
    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, '');
    }
    url.hostname = url.hostname.toLowerCase();
    return url.toString();
  } catch {
    return raw;
  }
}

function sameComparableUrl(left, right) {
  return normalizeStoredUrl(left) && normalizeStoredUrl(left) === normalizeStoredUrl(right);
}

function getComparableItems(items) {
  return items.filter((item) => ACTIVE_FOR_ANALYSIS.has(item.status) && Number(item.priceCurrent));
}

// ══════════════════════════════════════════════════════════════
//  DEDUPLICAÇÃO — mesmo imóvel anunciado por imobiliárias diferentes
// ══════════════════════════════════════════════════════════════

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Máximo de anúncios num cluster de duplicados. Acima disso é quase certo que
// são imóveis DIFERENTES com a mesma planta (condomínio padronizado) → não consolida.
const MAX_DUP_CLUSTER = 4;

// Palavras genéricas de título que não distinguem uma unidade de outra.
const TITLE_STOPWORDS = new Set([
  'casa', 'casas', 'apartamento', 'apartamentos', 'apto', 'aptos', 'sobrado', 'sobrados',
  'cobertura', 'terreno', 'lote', 'imovel', 'imoveis', 'venda', 'vende', 'vendo', 'compra',
  'aluguel', 'alugue', 'locacao', 'oportunidade', 'lindo', 'linda', 'lindissima', 'otimo',
  'otima', 'excelente', 'novo', 'nova', 'condominio', 'condominios', 'cond', 'residencial',
  'no', 'na', 'em', 'de', 'da', 'do', 'com', 'para', 'mt', 'cuiaba', 'varzea', 'grande'
]);

/** Extrai um número associado a uma unidade (ex.: "3 quartos") de um texto normalizado. */
function parseAttr(normalized, pattern) {
  const match = normalized.match(pattern);
  return match ? Number(match[1]) : 0;
}

/** Chave do condomínio/bairro de um imóvel (usa o conjunto, senão a localização). */
function propertyCondoKey(item) {
  return normalizeGroupKey(item.groupKey) || normalizeText(item.location);
}

/** Conjunto de palavras distintivas do título (sem genéricas nem nome do condomínio). */
function titleTokens(item, condoKey) {
  const condoWords = new Set(condoKey.split(' ').filter(Boolean));
  return new Set(
    normalizeText(item.title).split(' ')
      .filter((t) => t.length >= 3 && !TITLE_STOPWORDS.has(t) && !condoWords.has(t))
  );
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Pré-computa a assinatura física do imóvel (uma vez por item). */
function buildPropertySignature(item) {
  const details = normalizeText(`${item.typology || ''} ${item.notes || ''}`);
  const condoKey = propertyCondoKey(item);
  return {
    condoKey,
    area: Number(item.area) || 0,
    rooms: parseAttr(details, /(\d+)\s*(?:quartos?|qtos?|dorm)/),
    baths: parseAttr(details, /(\d+)\s*banheiros?/),
    parking: parseAttr(details, /(\d+)\s*vagas?/),
    price: Number(item.priceCurrent) || 0,
    tokens: titleTokens(item, condoKey)
  };
}

/**
 * Decide se dois anúncios são o MESMO imóvel (repost por imobiliárias diferentes).
 * Critério estrito (prioriza precisão): mesmos atributos físicos + preço quase idêntico
 * + título muito parecido. Em condomínio padronizado, unidades distintas têm a mesma
 * planta, então só preço+título quase iguais indicam mesma unidade.
 */
function signaturesMatch(a, b) {
  // Atributos físicos precisam ser conhecidos e iguais
  if (!(a.area > 0 && b.area > 0) || Math.abs(a.area - b.area) > 1) return false;
  if (!(a.rooms && b.rooms) || a.rooms !== b.rooms) return false;
  if (a.baths && b.baths && a.baths !== b.baths) return false;
  if (a.parking && b.parking && a.parking !== b.parking) return false;

  if (!(a.price && b.price)) return false;
  const priceDiff = Math.abs(a.price - b.price) / Math.max(a.price, b.price);
  if (priceDiff > 0.02) return false;

  // Exatamente iguais (mesmo m² + valor praticamente idêntico) → duplicado, mesmo sem título igual
  if (priceDiff <= 0.005) return true;

  // Caso contrário (preço só próximo), exige título distintivo muito parecido
  return jaccard(a.tokens, b.tokens) >= 0.6;
}

/**
 * Agrupa os imóveis em clusters de "mesmo imóvel" (union-find por condomínio).
 * Clusters grandes demais (> MAX_DUP_CLUSTER) são dissolvidos — provável falso
 * positivo de plantas idênticas. Retorna Map: itemId -> { clusterId, size }.
 */
function buildDuplicateIndex(items) {
  const byCondo = new Map();
  for (const item of items) {
    const sig = buildPropertySignature(item);
    const key = sig.condoKey || `__id_${item.id}`;
    if (!byCondo.has(key)) byCondo.set(key, []);
    byCondo.get(key).push({ item, sig });
  }

  const index = new Map();
  let clusterSeq = 0;

  for (const group of byCondo.values()) {
    const parent = group.map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (x, y) => { parent[find(x)] = find(y); };

    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (signaturesMatch(group[i].sig, group[j].sig)) union(i, j);
      }
    }

    const clusters = new Map();
    group.forEach((entry, i) => {
      const root = find(i);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(entry.item);
    });

    for (const members of clusters.values()) {
      // Trava de segurança: cluster grande demais = plantas iguais, não duplicata
      if (members.length > MAX_DUP_CLUSTER) continue;
      const clusterId = `dup-${clusterSeq++}`;
      members.forEach((item) => index.set(item.id, { clusterId, size: members.length }));
    }
  }

  return index;
}

/** Retorna um valor representativo por cluster (mediana), para não contar duplicados 2x. */
function dedupeComparableValues(items, dupIndex) {
  const clusters = new Map();
  for (const item of items) {
    const price = Number(item.priceCurrent);
    if (!price) continue;
    const clusterId = dupIndex?.get(item.id)?.clusterId || item.id;
    if (!clusters.has(clusterId)) clusters.set(clusterId, []);
    clusters.get(clusterId).push(price);
  }
  return [...clusters.values()].map((prices) => percentile(prices, 0.5)).filter(Boolean);
}

function percentile(values, ratio) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * ratio;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  const weight = index - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function normalizeGroupKey(value) {
  return sanitizeGroupLabel(value).toLowerCase();
}

function formatCurrency(value) {
  const number = Number(value || 0);
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 2
  }).format(number);
}

function formatDate(value) {
  if (!value) return 'Não informada';
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' }).format(new Date(`${value}T00:00:00`));
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

function formatPercent(value) {
  const signal = value > 0 ? '+' : '';
  return `${signal}${value.toFixed(1).replace('.', ',')}%`;
}

function statusLabel(status) {
  return STATUS_LABELS[status] || 'Desconhecido';
}

function portalLabel(portal) {
  return PORTAL_LABELS[portal] || 'Outro';
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

// ══════════════════════════════════════════════════════════════
//  UI FEEDBACK — toasts e modal de confirmação (sem alert/confirm)
// ══════════════════════════════════════════════════════════════

/**
 * Exibe um toast temporário.
 * @param {string} message
 * @param {'success'|'error'|'info'} tone
 */
function showToast(message, tone = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) { console.log('[toast]', message); return; }
  const toast = document.createElement('div');
  toast.className = `toast toast--${tone}`;
  const icon = tone === 'success' ? '✓' : tone === 'error' ? '⚠' : 'ℹ';
  toast.innerHTML = `<span class="toast__icon">${icon}</span><span class="toast__msg"></span>`;
  toast.querySelector('.toast__msg').textContent = message;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('is-visible'));
  setTimeout(() => {
    toast.classList.remove('is-visible');
    setTimeout(() => toast.remove(), 250);
  }, 3200);
}

/**
 * Modal de confirmação que substitui window.confirm().
 * @returns {Promise<boolean>}
 */
/**
 * Com `input` (texto de exemplo do campo), resolve com o texto digitado
 * (pode ser '') ou null se cancelar; sem `input`, resolve true/false.
 */
function confirmDialog({ title = 'Confirmar ação', message = '', confirmText = 'Confirmar', cancelText = 'Cancelar', tone = 'danger', input = null } = {}) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    if (!modal) { resolve(window.confirm(message)); return; }

    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-msg');
    const okBtn = document.getElementById('confirm-modal-ok');
    const cancelBtn = document.getElementById('confirm-modal-cancel');
    const inputEl = document.getElementById('confirm-modal-input');
    const withInput = typeof input === 'string' && inputEl;
    if (inputEl) {
      inputEl.value = '';
      inputEl.placeholder = withInput ? input : '';
      inputEl.classList.toggle('hidden', !withInput);
    }

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = confirmText;
    cancelBtn.textContent = cancelText;
    okBtn.className = tone === 'danger' ? 'danger-btn' : 'primary-btn';

    const cleanup = (result) => {
      modal.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      if (withInput) resolve(result ? inputEl.value.trim() : null);
      else resolve(result);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => { if (e.target === modal) cleanup(false); };
    const onKey = (e) => {
      if (e.key === 'Escape') cleanup(false);
      else if (e.key === 'Enter' && withInput && e.target === inputEl) cleanup(true);
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);

    modal.classList.remove('hidden');
    requestAnimationFrame(() => (withInput ? inputEl : okBtn).focus());
  });
}

// ── Export PDF ────────────────────────────────────────────────
async function toggleExportPanel() {
  const isHidden = els.exportPanel.classList.contains('hidden');
  if (isHidden) {
    populateExportGroups();
    await loadReportConfigIntoForm();
    els.exportPanel.classList.remove('hidden');
    els.exportPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    closeExportPanel();
  }
}

async function loadReportConfigIntoForm() {
  const result = await chrome.storage.local.get('reportConfig');
  const cfg = result.reportConfig || {};
  const titleEl   = document.querySelector('#export-title');
  const clientEl  = document.querySelector('#export-client');
  const analystEl = document.querySelector('#export-analyst');
  const deprEl    = document.querySelector('#export-depreciation');
  const sinapiEl  = document.querySelector('#export-sinapi');
  const landEl    = document.querySelector('#export-land');
  if (titleEl   && cfg.reportTitle)              titleEl.value   = cfg.reportTitle;
  if (clientEl  && cfg.clientName)               clientEl.value  = cfg.clientName;
  if (analystEl && cfg.analystName)              analystEl.value = cfg.analystName;
  if (deprEl    && cfg.depreciationRate != null) deprEl.value    = cfg.depreciationRate;
  if (sinapiEl  && cfg.sinapiSqm)                sinapiEl.value  = cfg.sinapiSqm;
  if (landEl    && cfg.landSqm)                  landEl.value    = cfg.landSqm;
}

function closeExportPanel() {
  els.exportPanel.classList.add('hidden');
}

// Trocar o conjunto clicado com o painel de PDF aberto atualiza a lista do painel
function refreshExportGroupsIfOpen() {
  if (!els.exportPanel.classList.contains('hidden')) populateExportGroups();
}

function populateExportGroups() {
  // Conjunto clicado na lista → só ele (já marcado). "Todos" → todos para escolher.
  // Os demais filtros (status, busca, preço…) não entram: o relatório usa o conjunto inteiro.
  const focusedKey = state.listFilterGroupKey;
  const source = focusedKey !== null
    ? state.items.filter((item) => normalizeGroupKey(item.groupKey) === focusedKey)
    : state.items;
  const groups = buildGroupMetrics(source);
  // Conjunto específico: não mistura imóveis sem conjunto no relatório
  els.exportUngrouped.checked = focusedKey === null;
  els.exportGroupList.innerHTML = '';

  if (!groups.length) {
    els.exportGroupList.innerHTML = '<p style="color:var(--muted);font-size:11px;padding:6px 2px">Nenhum conjunto comparável cadastrado.</p>';
    return;
  }

  for (const group of groups) {
    const label = document.createElement('label');
    label.className = 'export-group-item';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = focusedKey !== null;
    cb.value = group.key;

    const name = document.createElement('span');
    name.className = 'export-group-item__name';
    name.textContent = group.title;

    const count = document.createElement('span');
    count.className = 'export-group-item__count';
    count.textContent = `${group.count} imóve${group.count === 1 ? 'l' : 'is'}`;

    label.append(cb, name, count);
    els.exportGroupList.appendChild(label);
  }
}

async function generateReport() {
  const checkboxes   = [...els.exportGroupList.querySelectorAll('input[type="checkbox"]')];
  const selectedKeys = checkboxes.filter((cb) => cb.checked).map((cb) => cb.value);
  const hasGroups    = checkboxes.length > 0;

  if (hasGroups && selectedKeys.length === 0 && !els.exportUngrouped.checked) {
    showToast('Selecione ao menos um conjunto ou marque "Incluir imóveis sem conjunto".', 'error');
    return;
  }

  const config = {
    groupKeys:        hasGroups ? selectedKeys : 'all',
    includeUngrouped: els.exportUngrouped.checked,
    reportTitle:      document.querySelector('#export-title').value.trim() || '',
    clientName:       document.querySelector('#export-client').value.trim() || '',
    analystName:      document.querySelector('#export-analyst').value.trim() || '',
    generatedAt:        new Date().toISOString(),
    userPlan:           authState.plan || 'free',
    depreciationRate:   Math.min(30, Math.max(0, Number(document.querySelector('#export-depreciation').value) || 0)),
    sinapiSqm:          Math.max(0, Number(document.querySelector('#export-sinapi')?.value) || 0),
    landSqm:            Math.max(0, Number(document.querySelector('#export-land')?.value) || 0),
  };

  await chrome.storage.local.set({ reportConfig: config });
  // window.open() não funciona de forma confiável a partir do side panel (MV3);
  // chrome.tabs.create abre a aba do relatório corretamente.
  await chrome.tabs.create({ url: chrome.runtime.getURL('report/index.html') });
}

function daysSince(dateISO) {
  if (!dateISO) return null;
  const start = new Date(`${dateISO}T00:00:00`);
  if (Number.isNaN(start.getTime())) return null;
  const diff = Date.now() - start.getTime();
  return Math.max(0, Math.floor(diff / 86400000));
}

function closeAllPanels() {
  els.exportPanel?.classList.add('hidden');
  document.getElementById('selection-panel')?.classList.add('hidden');
  document.getElementById('appraisal-panel')?.classList.add('hidden');
  els.tutorialPanel?.classList.add('hidden');
  document.getElementById('settings-panel')?.classList.add('hidden');
  document.getElementById('admin-panel')?.classList.add('hidden');
}

// ══════════════════════════════════════════════════════════════
//  SETTINGS — Marca do relatório (Premium)
// ══════════════════════════════════════════════════════════════

function bindSettingsEvents() {
  document.getElementById('close-settings')?.addEventListener('click', closeSettingsPanel);

  document.getElementById('settings-logo-input')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 300 * 1024) { showToast('A imagem deve ter no máximo 300 KB.', 'error'); return; }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const b64 = ev.target.result;
      document.getElementById('settings-logo-img').src = b64;
      document.getElementById('settings-logo-img').classList.remove('hidden');
      document.getElementById('settings-logo-placeholder').classList.add('hidden');
      document.getElementById('settings-logo-remove').classList.remove('hidden');
    };
    reader.readAsDataURL(file);
  });

  document.getElementById('settings-logo-remove')?.addEventListener('click', () => {
    document.getElementById('settings-logo-img').src = '';
    document.getElementById('settings-logo-img').classList.add('hidden');
    document.getElementById('settings-logo-placeholder').classList.remove('hidden');
    document.getElementById('settings-logo-remove').classList.add('hidden');
    document.getElementById('settings-logo-input').value = '';
  });

  document.getElementById('settings-save')?.addEventListener('click', saveSettings);
  document.getElementById('settings-clear')?.addEventListener('click', clearSettings);
}

async function toggleSettingsPanel() {
  const panel = document.getElementById('settings-panel');
  const isOpen = !panel.classList.contains('hidden');
  closeAllPanels();
  if (!isOpen) {
    panel.classList.remove('hidden');
    await loadSettingsIntoForm();
  }
}

function closeSettingsPanel() {
  document.getElementById('settings-panel')?.classList.add('hidden');
}

async function loadSettingsIntoForm() {
  const result = await chrome.storage.local.get(BRANDING_KEY);
  const b = result[BRANDING_KEY] || {};
  const img = document.getElementById('settings-logo-img');
  const placeholder = document.getElementById('settings-logo-placeholder');
  const removeBtn = document.getElementById('settings-logo-remove');

  if (b.logoBase64) {
    img.src = b.logoBase64;
    img.classList.remove('hidden');
    placeholder.classList.add('hidden');
    removeBtn.classList.remove('hidden');
  } else {
    img.src = '';
    img.classList.add('hidden');
    placeholder.classList.remove('hidden');
    removeBtn.classList.add('hidden');
  }
  document.getElementById('settings-company-name').value = b.companyName || '';
}

async function saveSettings() {
  const logoSrc = document.getElementById('settings-logo-img').src;
  const companyName = document.getElementById('settings-company-name').value.trim();
  const branding = {
    logoBase64:  logoSrc && !logoSrc.endsWith('undefined') ? logoSrc : '',
    companyName: companyName,
  };
  await chrome.storage.local.set({ [BRANDING_KEY]: branding });
  const btn = document.getElementById('settings-save');
  const orig = btn.textContent;
  btn.textContent = 'Salvo ✓';
  setTimeout(() => { btn.textContent = orig; }, 1800);
}

async function clearSettings() {
  const confirmed = await confirmDialog({
    title: 'Remover marca',
    message: 'Remover toda a personalização de marca do relatório?',
    confirmText: 'Remover'
  });
  if (!confirmed) return;
  await chrome.storage.local.remove(BRANDING_KEY);
  await loadSettingsIntoForm();
  showToast('Personalização de marca removida.', 'success');
}

// ══════════════════════════════════════════════════════════════
//  ADMIN PANEL
// ══════════════════════════════════════════════════════════════

function bindAdminEvents() {
  document.getElementById('close-admin')?.addEventListener('click', closeAdminPanel);
  document.getElementById('admin-search')?.addEventListener('input', (e) => {
    adminState.page = 1;
    filterAndRenderAdmin(e.target.value.trim().toLowerCase());
  });
  document.getElementById('admin-prev')?.addEventListener('click', () => {
    if (adminState.page > 1) { adminState.page--; renderAdminPage(); }
  });
  document.getElementById('admin-next')?.addEventListener('click', () => {
    const totalPages = Math.ceil(adminState.filtered.length / adminState.pageSize);
    if (adminState.page < totalPages) { adminState.page++; renderAdminPage(); }
  });
  document.getElementById('admin-report-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    searchAdminReport();
  });
}

// ── Laudos: conferir, cancelar, reativar ─────────────────────
async function searchAdminReport() {
  const input = document.getElementById('admin-report-id');
  const out = document.getElementById('admin-report-result');
  const id = normalizeReportId(input.value);
  if (!id) {
    out.innerHTML = '<p class="admin-loading">Número inválido. O formato é RI-XXXX-XXXX.</p>';
    return;
  }
  input.value = id;
  out.innerHTML = '<p class="admin-loading">Buscando…</p>';
  try {
    const report = await adminGetReport(id, await freshIdToken());
    renderAdminReport(id, report);
  } catch (err) {
    out.innerHTML = `<p class="admin-loading">Erro: ${esc(err.message)}</p>`;
  }
}

function renderAdminReport(id, r) {
  const out = document.getElementById('admin-report-result');
  if (!r) {
    out.innerHTML = `<p class="admin-loading">Laudo ${esc(id)} não encontrado: este número não foi emitido.</p>`;
    return;
  }
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
  const owner = adminState.allUsers.find((u) => u.uid === r.uid);
  const place = [r.neighborhood, r.city].filter(Boolean).join(', ');
  const value = r.value ? r.value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }) : '—';
  const broker = [r.brokerName, r.brokerCreci ? `CRECI ${r.brokerCreci}` : ''].filter(Boolean).join(' · ') || '—';
  const byOwner = r.revoked && r.note?.action === 'revoked' && r.note.by && r.note.by === r.uid;
  const reason = [
    byOwner ? 'Cancelado pelo próprio emissor' : '',
    r.note?.reason ? `Motivo: ${esc(r.note.reason)}` : '',
  ].filter(Boolean).map((t) => `<div class="admin-user-card__date">${t}</div>`).join('');
  out.innerHTML = `
    <div class="admin-user-card admin-report-card${r.revoked ? ' is-revoked' : ''}">
      <div class="admin-user-card__info">
        <div class="admin-user-card__name">${esc(r.reportId)}
          <span class="admin-report-badge admin-report-badge--${r.revoked ? 'bad' : 'ok'}">${r.revoked ? 'CANCELADO' : 'VÁLIDO'}</span>
        </div>
        <div class="admin-user-card__email">${esc(r.title || '—')}${place ? ` · ${esc(place)}` : ''}${r.area ? ` · ${r.area} m²` : ''}</div>
        <div class="admin-user-card__date">Valor: ${value} · ${r.kind === 'trial' ? 'Plano gratuito' : 'Premium'}</div>
        <div class="admin-user-card__date">Profissional: ${esc(broker)}</div>
        <div class="admin-user-card__date">Conta: ${esc(owner?.email || r.uid || '—')}</div>
        <div class="admin-user-card__date">Emitido: ${fmtDate(r.issuedAt)}${r.revoked ? ` · Cancelado: ${fmtDate(r.revokedAt)}` : ''}</div>
        ${reason}
      </div>
      <div class="admin-report-actions">
        ${r.revoked ? '' : '<input type="text" id="admin-report-reason" class="admin-search" maxlength="500" placeholder="Motivo (opcional, só você vê)" />'}
        <button class="admin-plan-btn ${r.revoked ? 'admin-plan-btn--free' : 'admin-plan-btn--danger'}" id="admin-report-toggle" type="button">
          ${r.revoked ? 'Reativar laudo' : 'Cancelar laudo'}
        </button>
      </div>
    </div>`;

  document.getElementById('admin-report-toggle').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const revoke = !r.revoked;
    const reasonText = document.getElementById('admin-report-reason')?.value.trim() || '';
    const ok = await confirmDialog(revoke
      ? {
        title: 'Cancelar laudo',
        message: `Cancelar o laudo ${r.reportId}?\n\n`
          + '• Quem ler o QR verá "Laudo cancelado: não deve ser considerado".\n'
          + '• Nada é apagado e você pode reativar depois.\n'
          + (r.kind === 'trial' ? '• O crédito gratuito usado não volta para a conta.\n' : ''),
        confirmText: 'Cancelar laudo',
        cancelText: 'Voltar',
      }
      : {
        title: 'Reativar laudo',
        message: `Reativar o laudo ${r.reportId}?\n\nA verificação volta a mostrar "Laudo autêntico".`,
        confirmText: 'Reativar',
        cancelText: 'Voltar',
        tone: 'primary',
      });
    if (!ok) return;
    btn.disabled = true;
    try {
      await adminSetReportRevoked(r.reportId, revoke, { reason: reasonText, adminUid: authState.uid }, await freshIdToken());
      showToast(`Laudo ${r.reportId} ${revoke ? 'cancelado' : 'reativado'}.`, 'success');
      renderAdminReport(r.reportId, await adminGetReport(r.reportId, await freshIdToken()));
    } catch (err) {
      btn.disabled = false;
      showToast(`Erro: ${err.message}`, 'error');
    }
  });
}

async function toggleAdminPanel() {
  const panel = document.getElementById('admin-panel');
  const isOpen = !panel.classList.contains('hidden');
  closeAllPanels();
  if (!isOpen) {
    panel.classList.remove('hidden');
    await loadAdminUsers();
  }
}

function closeAdminPanel() {
  document.getElementById('admin-panel')?.classList.add('hidden');
}

async function loadAdminUsers() {
  const listEl = document.getElementById('admin-user-list');
  listEl.innerHTML = '<p class="admin-loading">Carregando usuários…</p>';
  try {
    const users = await adminListUsers(authState.idToken, 300);
    adminState.allUsers = users;
    adminState.filtered = users;
    adminState.page = 1;
    document.getElementById('admin-search').value = '';
    renderAdminPage();
  } catch (err) {
    listEl.innerHTML = `<p class="admin-loading">Erro: ${err.message}</p>`;
  }
}

function filterAndRenderAdmin(query) {
  if (!query) {
    adminState.filtered = adminState.allUsers;
  } else {
    adminState.filtered = adminState.allUsers.filter((u) =>
      u.email.toLowerCase().includes(query) || u.displayName.toLowerCase().includes(query)
    );
  }
  renderAdminPage();
}

function renderAdminPage() {
  const { filtered, page, pageSize } = adminState;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const start = (page - 1) * pageSize;
  const slice = filtered.slice(start, start + pageSize);

  document.getElementById('admin-total').textContent = `${filtered.length} usuário${filtered.length !== 1 ? 's' : ''}`;
  document.getElementById('admin-page-info').textContent = `${page} / ${totalPages}`;
  document.getElementById('admin-prev').disabled = page <= 1;
  document.getElementById('admin-next').disabled = page >= totalPages;

  const listEl = document.getElementById('admin-user-list');
  if (slice.length === 0) {
    listEl.innerHTML = '<p class="admin-loading">Nenhum usuário encontrado.</p>';
    return;
  }

  listEl.innerHTML = '';
  for (const user of slice) {
    const card = document.createElement('div');
    card.className = 'admin-user-card';

    const isPremium = user.plan === 'premium';
    const status = describePlan(user);
    const createdDate = user.createdAt ? new Date(user.createdAt).toLocaleDateString('pt-BR') : '—';
    const lastDate = user.lastSeenAt ? new Date(user.lastSeenAt).toLocaleDateString('pt-BR') : '—';

    card.innerHTML = `
      <div class="admin-user-card__info">
        <div class="admin-user-card__name">
          ${esc(user.displayName || 'Sem nome')}
          ${user.role === 'admin' ? '<span class="admin-role-badge">ADMIN</span>' : ''}
        </div>
        <div class="admin-user-card__email">${esc(user.email)}</div>
        <div class="admin-user-card__date">Criado: ${createdDate} · Último acesso: ${lastDate}</div>
        <div class="admin-user-card__date">${user.cpfLast2
          ? `CPF ${esc(maskedCpf(user.cpfLast2))} · laudos grátis ${user.trialUsed}/${user.trialLimit ?? PLAN_LIMITS.free.trialReports}`
          : 'CPF não verificado'}</div>
        <div class="admin-plan-status admin-plan-status--${status.tone}">
          <b>${isPremium ? 'PREMIUM' : 'FREE'}</b> · ${esc(status.text)}
        </div>
      </div>
      <div class="admin-plan-toggle">
        ${user.cpfLast2 && !isPremium ? `<button class="admin-plan-btn admin-plan-btn--free admin-trial-btn" data-uid="${esc(user.uid)}" title="Dar mais 1 laudo gratuito (cortesia)">+1 laudo</button>` : ''}
        <div class="admin-mode" role="group" aria-label="Controle do plano">
          ${[['auto', 'Auto', 'Segue o Mercado Pago: pagou entra, parou sai'],
              ['premium', 'Premium', 'Fixar Premium (ignora o pagamento)'],
              ['free', 'Free', 'Fixar Free (ignora o pagamento)']].map(([mode, label, title]) => `
            <button class="admin-mode__btn${status.mode === mode ? ' is-active' : ''}" data-uid="${esc(user.uid)}"
                    data-mode="${mode}" title="${title}" aria-pressed="${status.mode === mode}">${label}</button>`).join('')}
        </div>
        ${user.uid !== authState.uid && user.role !== 'admin'
          ? `<button class="admin-plan-btn admin-plan-btn--danger admin-delete-btn" data-uid="${esc(user.uid)}" title="Excluir o usuário e liberar o CPF dele">Excluir</button>`
          : ''}
      </div>
    `;

    card.querySelector('.admin-delete-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const u = adminState.allUsers.find((x) => x.uid === btn.dataset.uid);
      if (!u) return;
      const paying = u.mpStatus === 'authorized';
      const ok = await confirmDialog({
        title: 'Excluir usuário',
        message: `Excluir ${u.email || u.displayName || u.uid}?\n\n`
          + `• O perfil é apagado (plano, créditos e histórico de pagamento).\n`
          + `• ${u.cpfLast2 ? `O CPF ${maskedCpf(u.cpfLast2)} fica livre para outra conta.` : 'Esta conta não tem CPF vinculado.'}\n`
          + `• Os laudos já emitidos continuam verificáveis.\n`
          + (paying ? `\n⚠ Assinatura ativa no Mercado Pago: cancele lá também, senão a cobrança continua.` : ''),
        confirmText: 'Excluir',
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        const r = await adminDeleteUser(u.uid, await freshIdToken());
        adminState.allUsers = adminState.allUsers.filter((x) => x.uid !== u.uid);
        filterAndRenderAdmin(document.getElementById('admin-search').value.trim().toLowerCase());
        showToast(`${u.email || u.displayName} excluído${r.cpfReleased ? ' · CPF liberado' : ''}.`, 'success');
      } catch (err) {
        btn.disabled = false;
        showToast(`Erro: ${err.message}`, 'error');
      }
    });

    card.querySelector('.admin-trial-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const u = adminState.allUsers.find((x) => x.uid === btn.dataset.uid);
      if (!u) return;
      const next = (u.trialLimit ?? PLAN_LIMITS.free.trialReports) + 1;
      btn.disabled = true;
      try {
        await adminSetTrialLimit(u.uid, next, await freshIdToken());
        u.trialLimit = next;
        filterAndRenderAdmin(document.getElementById('admin-search').value.trim().toLowerCase());
        showToast(`${u.displayName || u.email}: agora ${next} laudos grátis.`, 'success');
      } catch (err) {
        btn.disabled = false;
        showToast(`Erro: ${err.message}`, 'error');
      }
    });

    card.querySelectorAll('.admin-mode__btn').forEach((modeBtn) => modeBtn.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const u = adminState.allUsers.find((x) => x.uid === btn.dataset.uid);
      const mode = btn.dataset.mode;
      if (!u || btn.classList.contains('is-active')) return;
      if (mode === 'free' && !confirm(`Fixar ${u.email} como FREE? Ele perde o Premium mesmo pagando.`)) return;
      card.querySelectorAll('.admin-mode__btn').forEach((b) => { b.disabled = true; });
      try {
        const r = await adminSetPlanMode(u.uid, mode, await freshIdToken());
        Object.assign(u, r);
        filterAndRenderAdmin(document.getElementById('admin-search').value.trim().toLowerCase());
        const label = mode === 'auto' ? `automático (agora ${r.plan === 'premium' ? 'Premium' : 'Free'})` : mode.toUpperCase();
        showToast(`${u.displayName || u.email}: ${label}.`, 'success');
      } catch (err) {
        card.querySelectorAll('.admin-mode__btn').forEach((b) => { b.disabled = false; });
        showToast(`Erro: ${err.message}`, 'error');
      }
    }));

    listEl.appendChild(card);
  }
}

function esc(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ══════════════════════════════════════════════════════════════
//  FILTROS DE CAPTAÇÃO
// ══════════════════════════════════════════════════════════════



function bindFilterEvents() {
  const typeSelect = document.getElementById('flt-type');
  for (const [value, label] of Object.entries(PROPERTY_TYPE_LABELS)) {
    typeSelect?.add(new Option(label, value));
  }

  document.getElementById('filters-toggle')?.addEventListener('click', () => {
    document.getElementById('filters-panel')?.classList.toggle('hidden');
    syncFiltersUi();
  });

  for (const id of Object.values(FILTER_INPUTS)) {
    const input = document.getElementById(id);
    input?.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', () => {
      state.filters = readFilters();
      resetPagination();
      render();
      syncFiltersUi();
    });
  }

  document.getElementById('filters-clear')?.addEventListener('click', () => {
    for (const id of Object.values(FILTER_INPUTS)) {
      const input = document.getElementById(id);
      if (input) input.value = input.tagName === 'SELECT' ? input.options[0].value : '';
    }
    state.filters = { ...EMPTY_FILTERS };
    resetPagination();
    render();
    syncFiltersUi();
  });
}

function readFilters() {
  const filters = { ...EMPTY_FILTERS };
  for (const [key, id] of Object.entries(FILTER_INPUTS)) {
    const raw = document.getElementById(id)?.value ?? '';
    filters[key] = TEXT_FILTERS.has(key) ? raw.trim() : Math.max(0, Number(raw) || 0);
  }
  return filters;
}

function syncFiltersUi() {
  const active = Object.keys(EMPTY_FILTERS).filter((key) => state.filters[key]).length;
  const toggle = document.getElementById('filters-toggle');
  if (toggle) {
    toggle.textContent = active ? `Filtros (${active})` : 'Filtros';
    toggle.classList.toggle('is-active', active > 0);
  }
  const summary = document.getElementById('filters-summary');
  if (summary) {
    const count = getFilteredItems().length;
    summary.textContent = active
      ? `${count} imóve${count === 1 ? 'l encontrado' : 'is encontrados'}`
      : 'Imóveis sem o dado (ex.: sem m²) saem da lista quando o filtro está ativo.';
  }
}

// ══════════════════════════════════════════════════════════════
//  IMÓVEIS VENDIDOS — cadastro, registro de venda e filtros
// ══════════════════════════════════════════════════════════════

const COMMERCIAL_SHORT = { offer: 'Em oferta', sold: 'Venda efetivada', unavailable: 'Indisponível', excluded: 'Desconsiderado', unknown: 'Desconhecida' };

function commercialLabel(item) {
  return COMMERCIAL_SHORT[commercialStatus(item)] || 'Desconhecida';
}

function fillSelect(select, labels, { placeholder = '' } = {}) {
  if (!select) return;
  select.replaceChildren();
  if (placeholder) select.add(new Option(placeholder, ''));
  for (const [value, label] of Object.entries(labels)) {
    if (value === '' && placeholder) continue;
    select.add(new Option(label, value));
  }
}

function populateSaleSelects() {
  fillSelect(els.fields.saleSource, SALE_SOURCE_LABELS, { placeholder: 'Selecione a fonte' });
  fillSelect(els.fields.saleVerification, VERIFICATION_LABELS);
  fillSelect(els.fields.salePayment, PAYMENT_LABELS);
  fillSelect(document.getElementById('sm-source'), SALE_SOURCE_LABELS, { placeholder: 'Selecione a fonte' });
  fillSelect(document.getElementById('sm-verification'), VERIFICATION_LABELS);
  fillSelect(document.getElementById('sm-payment'), PAYMENT_LABELS);
  const fltVer = document.getElementById('sale-flt-verification');
  const fltSrc = document.getElementById('sale-flt-source');
  for (const [value, label] of Object.entries(VERIFICATION_LABELS)) fltVer?.add(new Option(label, value));
  for (const [value, label] of Object.entries(SALE_SOURCE_LABELS)) fltSrc?.add(new Option(label, value));
  if (els.fields.saleVerification) els.fields.saleVerification.value = 'identified';
}

/** Mostra a seção de venda e ajusta obrigatoriedade de link/preço conforme o status. */
function syncSaleFields() {
  const sold = els.fields.status.value === 'sold';
  document.getElementById('sale-fields')?.classList.toggle('hidden', !sold);
  const urlLabel = document.getElementById('url-label');
  const priceLabel = document.getElementById('price-label');
  if (urlLabel) urlLabel.textContent = sold ? 'Link do anúncio (opcional)' : 'Link do anúncio*';
  if (priceLabel) priceLabel.textContent = sold ? 'Último preço anunciado (opcional)' : 'Preço anunciado*';
  els.formPanel.classList.toggle('is-sold-form', sold);
}

function fillSaleFields(sale, item = null) {
  const f = els.fields;
  const s = sale || {};
  if (!f.salePrice) return;
  f.salePrice.value = s.price > 0 ? s.price : '';
  f.saleDate.value = s.date || '';
  f.saleSource.value = s.source || '';
  f.saleVerification.value = s.verification || 'identified';
  f.saleOriginalAsking.value = s.originalAskingPrice > 0 ? s.originalAskingPrice : (item?.priceInitial > 0 && sale ? item.priceInitial : '');
  f.saleLastAsking.value = s.lastAskingPrice > 0 ? s.lastAskingPrice : '';
  f.salePayment.value = s.paymentCondition || '';
  f.saleGoods.value = s.separateGoods || '';
  f.saleFurnished.checked = Boolean(s.furnished);
  f.saleSwap.checked = Boolean(s.swap);
  f.saleNotes.value = s.notes || '';
}

function readSaleFields(askingPrice) {
  const f = els.fields;
  return normalizeSale({
    price: f.salePrice.value,
    date: f.saleDate.value,
    source: f.saleSource.value,
    verification: f.saleVerification.value,
    originalAskingPrice: f.saleOriginalAsking.value,
    // Sem "último anunciado" informado, usa o preço anunciado do formulário (se houver)
    lastAskingPrice: Number(f.saleLastAsking.value) || Number(askingPrice) || 0,
    paymentCondition: f.salePayment.value,
    separateGoods: f.saleGoods.value,
    furnished: f.saleFurnished.checked,
    swap: f.saleSwap.checked,
    notes: f.saleNotes.value,
  });
}

/** "+ Vendido": mesmo formulário do cadastro manual, já em modo venda efetivada. */
function openSoldForm() {
  if (!els.formPanel.classList.contains('hidden') && els.fields.status.value === 'sold' && !state.editingId) {
    closeAndResetForm();
    return;
  }
  resetForm();
  els.fields.status.value = 'sold';
  els.fields.portal.value = 'manual';
  els.fields.saleVerification.value = 'documented';
  els.fields.saleDate.value = todayISO();
  els.formTitle.textContent = 'Adicionar imóvel vendido';
  els.saveBtn.textContent = 'Salvar venda';
  syncSaleFields();
  toggleFormPanel(true);
  if (!els.formPanel.classList.contains('hidden')) els.fields.title.placeholder = 'Ex.: Apto 302 · Ed. Chapada · venda da carteira';
}

// ── Filtro rápido Todos | Anunciados | Vendidos ───────────────

function bindCommercialEvents() {
  document.getElementById('commercial-filter')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-commercial]');
    if (!btn) return;
    state.commercialFilter = btn.dataset.commercial;
    if (state.commercialFilter !== 'sold') state.saleFilters = { ...EMPTY_SALE_FILTERS };
    if (state.commercialFilter === 'sold' && state.sortOrder.startsWith('price')) state.sortOrder = 'sale-desc';
    resetPagination();
    render();
  });

  document.getElementById('sale-period')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-days]');
    if (!chip) return;
    const custom = chip.dataset.days === 'custom';
    state.saleFilters = {
      ...state.saleFilters,
      periodDays: custom ? 0 : Number(chip.dataset.days),
      from: custom ? document.getElementById('sale-from').value : '',
      to: custom ? document.getElementById('sale-to').value : '',
      customOpen: custom,
    };
    resetPagination();
    render();
  });

  const bindSaleInput = (id, key) => document.getElementById(id)?.addEventListener('change', (e) => {
    state.saleFilters = { ...state.saleFilters, [key]: e.target.value };
    resetPagination();
    render();
  });
  bindSaleInput('sale-from', 'from');
  bindSaleInput('sale-to', 'to');
  bindSaleInput('sale-flt-verification', 'verification');
  bindSaleInput('sale-flt-source', 'source');
}

function syncCommercialUi() {
  const counts = { all: state.items.length, offer: 0, sold: 0 };
  for (const item of state.items) {
    const n = commercialStatus(item);
    if (n === 'offer') counts.offer++;
    if (n === 'sold') counts.sold++;
  }
  for (const key of ['all', 'offer', 'sold']) {
    const el = document.getElementById(`cf-count-${key}`);
    if (el) el.textContent = counts[key] ? String(counts[key]) : '';
  }
  document.querySelectorAll('#commercial-filter button').forEach((btn) => {
    const active = btn.dataset.commercial === state.commercialFilter;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-checked', String(active));
  });

  const bar = document.getElementById('sale-filter-bar');
  const showSale = state.commercialFilter === 'sold' && state.items.length > 0;
  bar?.classList.toggle('hidden', !showSale);
  if (!showSale) return;
  const f = state.saleFilters;
  const activeDays = f.customOpen ? 'custom' : String(f.periodDays || 0);
  bar.querySelectorAll('[data-days]').forEach((chip) => chip.classList.toggle('is-active', chip.dataset.days === activeDays));
  document.getElementById('sale-custom-from-wrap')?.classList.toggle('hidden', !f.customOpen);
  document.getElementById('sale-custom-to-wrap')?.classList.toggle('hidden', !f.customOpen);
  const ver = document.getElementById('sale-flt-verification');
  const src = document.getElementById('sale-flt-source');
  if (ver) ver.value = f.verification || '';
  if (src) src.value = f.source || '';

  // Resumo da base de vendas filtrada (valor efetivo, nunca preço pedido)
  const sold = getFilteredItems().filter(isSold);
  const market = buildMarketComparison(sold);
  const pending = sold.filter((i) => i.sale?.verification === 'pending').length;
  const summary = document.getElementById('sale-summary');
  if (summary) {
    summary.textContent = sold.length
      ? [
        `${sold.length} venda${sold.length === 1 ? '' : 's'}`,
        market.soldSqm.count ? `mediana ${formatCurrency(market.soldSqm.median)}/m²` : '',
        market.pairCount ? `desconto observado ${formatPercentPlain(market.pairDiscountPct)} (${market.pairCount} par${market.pairCount === 1 ? '' : 'es'})` : '',
        market.unconfirmed ? `${market.unconfirmed} sem valor` : '',
        pending ? `${pending} pendente${pending === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(' · ')
      : 'Nenhuma venda com esses filtros. Use "+ Vendido" ou o botão ✓$ nos cards para registrar vendas.';
  }
}

function formatPercentPlain(value) {
  return `${(Number(value) || 0).toFixed(1).replace('.', ',')}%`;
}

function renderGroupSoldLine(el, market) {
  if (!el) return;
  if (!market || (!market.soldCount && !market.unconfirmed)) {
    el.classList.add('hidden');
    return;
  }
  const parts = [`${market.soldCount} vendido${market.soldCount === 1 ? '' : 's'}`];
  if (market.soldSqm.count) parts.push(`mediana ${formatCurrency(market.soldSqm.median)}/m²`);
  if (market.offerSqm.count && market.soldSqm.count) parts.push(`anúncios ${formatCurrency(market.offerSqm.median)}/m²`);
  if (market.pairCount) parts.push(`desconto real ${formatPercentPlain(market.pairDiscountPct)}`);
  if (market.unconfirmed) parts.push(`${market.unconfirmed} sem valor`);
  el.textContent = parts.join(' · ');
  el.title = 'Vendas efetivadas do conjunto (valor negociado). Não entram na mediana de preços pedidos acima.';
  el.classList.remove('hidden');
}

function renderSaleBox(node, item) {
  const box = node.querySelector('.sale-box');
  if (!box) return;
  if (!isSold(item)) {
    box.classList.add('hidden');
    return;
  }
  const sale = item.sale || {};
  const pair = pairedOfferFactor(item);
  const cell = (label, value) => `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
  box.querySelector('.sale-box__grid').innerHTML = [
    cell('Valor vendido', sale.price > 0 ? formatCurrency(sale.price) : 'Não confirmado'),
    cell('Data', sale.date ? formatDate(sale.date) : '—'),
    cell('Último anunciado', sale.lastAskingPrice > 0 ? formatCurrency(sale.lastAskingPrice) : '—'),
    cell('Fator oferta', pair ? pair.factor.toFixed(4).replace('.', ',') : '—'),
  ].join('');
  const ver = box.querySelector('.sale-box__ver');
  ver.textContent = VERIFICATION_LABELS[sale.verification] || VERIFICATION_LABELS.pending;
  ver.dataset.ver = sale.price > 0 ? (sale.verification || 'pending') : 'unconfirmed';
  const extras = [
    SALE_SOURCE_LABELS[sale.source] || 'Fonte não informada',
    sale.paymentCondition ? PAYMENT_LABELS[sale.paymentCondition] : '',
    sale.furnished ? 'mobília incluída' : '',
    sale.swap ? 'com permuta' : '',
    sale.separateGoods ? `à parte: ${sale.separateGoods}` : '',
  ].filter(Boolean);
  box.querySelector('.sale-box__note').textContent = [extras.join(' · '), sale.notes].filter(Boolean).join(' — ');
  box.classList.remove('hidden');
}

// ── Diálogo "Registrar venda" ─────────────────────────────────

function saleModalEls() {
  const $ = (id) => document.getElementById(id);
  return {
    modal: $('sale-modal'), title: $('sale-modal-title'), sub: $('sale-modal-sub'),
    price: $('sm-price'), date: $('sm-date'), source: $('sm-source'), verification: $('sm-verification'),
    lastAsking: $('sm-last-asking'), payment: $('sm-payment'), furnished: $('sm-furnished'), swap: $('sm-swap'),
    goods: $('sm-goods'), notes: $('sm-notes'), factor: $('sm-factor'), save: $('sm-save'), cancel: $('sm-cancel'),
  };
}

function openSaleDialog(id) {
  const item = state.items.find((entry) => entry.id === id);
  if (!item) return;
  const m = saleModalEls();
  const sale = item.sale || {};
  state.saleDialogId = id;
  const editing = isSold(item);
  m.title.textContent = editing ? 'Editar venda' : 'Registrar venda';
  m.save.textContent = editing ? 'Salvar venda' : 'Registrar venda';
  m.sub.textContent = `${item.title}${item.priceCurrent > 0 ? ` · anunciado por ${formatCurrency(item.priceCurrent)}` : ''}`;
  m.price.value = sale.price > 0 ? sale.price : '';
  m.date.value = sale.date || todayISO();
  m.source.value = sale.source || '';
  m.verification.value = sale.verification || 'identified';
  m.lastAsking.value = sale.lastAskingPrice > 0 ? sale.lastAskingPrice : (Number(item.priceCurrent) || '');
  m.payment.value = sale.paymentCondition || '';
  m.furnished.checked = Boolean(sale.furnished);
  m.swap.checked = Boolean(sale.swap);
  m.goods.value = sale.separateGoods || '';
  m.notes.value = sale.notes || '';
  saleGallery?.set(state.photos[id] || []);
  updateSaleFactorPreview();
  m.modal.classList.remove('hidden');
  m.price.focus();
}

function updateSaleFactorPreview() {
  const m = saleModalEls();
  const price = Number(m.price.value);
  const asking = Number(m.lastAsking.value);
  if (price > 0 && asking > 0) {
    const factor = price / asking;
    const discount = 100 * (asking - price) / asking;
    m.factor.textContent = discount >= 0
      ? `Desconto de negociação: ${formatPercentPlain(discount)} · fator oferta ${factor.toFixed(4).replace('.', ',')}`
      : `Vendido ${formatPercentPlain(-discount)} acima do anunciado · fator oferta ${factor.toFixed(4).replace('.', ',')}`;
  } else {
    m.factor.textContent = '';
  }
}

function closeSaleDialog() {
  saleModalEls().modal.classList.add('hidden');
  state.saleDialogId = null;
}

async function saveSaleDialog() {
  const m = saleModalEls();
  const index = state.items.findIndex((entry) => entry.id === state.saleDialogId);
  if (index < 0) return closeSaleDialog();
  const price = Number(m.price.value);
  if (!(price > 0)) {
    showToast('Informe o valor efetivamente negociado (maior que zero).', 'error');
    m.price.focus();
    return;
  }
  if (!m.date.value) {
    showToast('Informe a data da negociação.', 'error');
    return;
  }
  if (m.date.value > todayISO()) {
    showToast('A data da negociação não pode estar no futuro.', 'error');
    return;
  }
  if (!m.source.value) {
    showToast('Informe a fonte da informação.', 'error');
    m.source.focus();
    return;
  }
  const item = state.items[index];
  state.items[index] = normalizeItem(registerSale(item, {
    price,
    date: m.date.value,
    source: m.source.value,
    verification: m.verification.value,
    lastAskingPrice: Number(m.lastAsking.value) || 0,
    originalAskingPrice: item.sale?.originalAskingPrice || item.priceInitial,
    paymentCondition: m.payment.value,
    furnished: m.furnished.checked,
    swap: m.swap.checked,
    separateGoods: m.goods.value,
    notes: m.notes.value,
  }));
  await persistItems();
  if (saleGallery) await savePhotos(item.id, saleGallery.get());
  closeSaleDialog();
  render();
  showToast('Venda registrada. O histórico do anúncio foi preservado.', 'success');
}

function bindSaleModalEvents() {
  const m = saleModalEls();
  if (!m.modal) return;
  m.cancel.addEventListener('click', closeSaleDialog);
  m.save.addEventListener('click', saveSaleDialog);
  m.price.addEventListener('input', updateSaleFactorPreview);
  m.lastAsking.addEventListener('input', updateSaleFactorPreview);
  m.modal.addEventListener('click', (e) => { if (e.target === m.modal) closeSaleDialog(); });
  m.modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSaleDialog(); });
}

async function undoSaleFor(id, nextStatus = 'active') {
  const index = state.items.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  const confirmed = await confirmDialog({
    title: 'Desfazer venda',
    message: 'O imóvel volta a ser tratado como anúncio e sai da base de vendas. Os dados da venda ficam guardados no histórico.',
    confirmText: 'Desfazer venda',
  });
  if (!confirmed) return;
  state.items[index] = normalizeItem({ ...undoSale(state.items[index]), status: nextStatus });
  await persistItems();
  render();
  showToast('Venda desfeita.', 'success');
}

// ══════════════════════════════════════════════════════════════
//  FOTOS ENVIADAS PELO CORRETOR
// ══════════════════════════════════════════════════════════════


function initPhotoGalleries() {
  const opts = {
    getMax: () => photoLimit(authState.plan),
    onLimit: (max) => {
      if (authState.plan !== 'premium') {
        showUpgradeModal(`O plano gratuito permite ${max} foto por imóvel (a capa). Assine o Premium para até 5 fotos por imóvel.`);
      } else {
        showToast(`Limite de ${max} fotos por imóvel.`, 'info');
      }
    },
    onError: (message) => showToast(message, 'error'),
  };
  const formRoot = document.getElementById('form-photos');
  const saleRoot = document.getElementById('sm-photos');
  if (formRoot) formGallery = createPhotoGallery(formRoot, opts);
  if (saleRoot) saleGallery = createPhotoGallery(saleRoot, opts);
  formGallery?.set([]);
}

function renderCardPhotos(container, photos) {
  if (!container) return;
  container.replaceChildren();
  container.classList.toggle('hidden', photos.length < 2);
  for (const [index, src] of photos.entries()) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = index === 0 ? 'Foto de capa' : `Foto ${index + 1}`;
    img.loading = 'lazy';
    container.appendChild(img);
  }
}
