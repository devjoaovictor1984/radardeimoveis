const STORAGE_KEY = 'properties';
const GROUP_STORAGE_KEY = 'propertyGroups';
const GROUP_NEW_VALUE = '__new__';
const PENDING_CAPTURE_KEY = 'pendingCapture';
const CAPTURE_DRAFT_KEY = 'captureDraft';
const DEFAULT_PAGE_SIZE = 20;

const STATUS_LABELS = {
  active: 'Ativo',
  price_changed: 'Preço alterado',
  removed: 'Removido',
  sold: 'Vendido',
  excluded: 'Excluído',
  paused: 'Pausado'
};

const PORTAL_LABELS = {
  manual: 'Manual',
  olx: 'OLX',
  vivareal: 'Viva Real',
  chavesnamao: 'Chaves na Mão',
  zapimoveis: 'ZAP Imóveis',
  outro: 'Outro'
};

const ACTIVE_FOR_ANALYSIS = new Set(['active', 'price_changed', 'sold']);

const state = {
  items: [],
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  editingId: null,
  groupCatalog: [],
  selectedGroupKey: ''
};

const els = {
  formPanel: document.querySelector('#form-panel'),
  formTitle: document.querySelector('#form-title'),
  form: document.querySelector('#property-form'),
  list: document.querySelector('#list'),
  emptyState: document.querySelector('#empty-state'),
  insightsPanel: document.querySelector('#insights-panel'),
  groupList: document.querySelector('#group-list'),
  groupDetail: document.querySelector('#group-detail'),
  groupDetailTitle: document.querySelector('#group-detail-title'),
  groupDetailMeta: document.querySelector('#group-detail-meta'),
  groupDetailCount: document.querySelector('#group-detail-count'),
  groupDetailMedian: document.querySelector('#group-detail-median'),
  groupDetailP25: document.querySelector('#group-detail-p25'),
  groupDetailP75: document.querySelector('#group-detail-p75'),
  groupDetailMin: document.querySelector('#group-detail-min'),
  groupDetailMax: document.querySelector('#group-detail-max'),
  groupDetailSpread: document.querySelector('#group-detail-spread'),
  groupDetailNote: document.querySelector('#group-detail-note'),
  groupDetailItems: document.querySelector('#group-detail-items'),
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
    notes: document.querySelector('#notes')
  }
};

init().catch((error) => {
  console.error(error);
  alert('Falha ao inicializar o Radar de Imóveis.');
});

async function init() {
  bindEvents();
  await loadItems();
  fillToday();
  populateGroupOptions();
  bindCaptureListeners();
  await hydratePendingCapture();
  render();
}

function bindEvents() {
  els.toggleForm.addEventListener('click', () => toggleFormPanel());
  els.toggleTutorial.addEventListener('click', () => toggleTutorialPanel());
  els.closeTutorial.addEventListener('click', () => closeTutorialPanel());
  els.cancelEdit.addEventListener('click', () => closeAndResetForm());
  els.resetForm.addEventListener('click', () => resetForm());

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
}

async function loadItems() {
  const result = await chrome.storage.local.get([STORAGE_KEY, GROUP_STORAGE_KEY]);
  const items = Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
  const storedCatalog = Array.isArray(result[GROUP_STORAGE_KEY]) ? result[GROUP_STORAGE_KEY] : [];
  state.items = items.map(normalizeItem);
  state.groupCatalog = mergeGroupCatalog(storedCatalog, state.items.map((item) => item.groupKey));
}

function normalizeItem(item) {
  const price = Number(item.priceCurrent ?? item.price ?? 0);
  return {
    id: item.id || crypto.randomUUID(),
    title: item.title || 'Sem título',
    portal: item.portal || 'manual',
    url: item.url || '',
    price: price,
    priceInitial: Number(item.priceInitial ?? price),
    priceCurrent: price,
    recordDate: item.recordDate || todayISO(),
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

async function persistItems() {
  await chrome.storage.local.set({
    [STORAGE_KEY]: state.items,
    [GROUP_STORAGE_KEY]: state.groupCatalog
  });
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
  els.formTitle.textContent = 'Novo imóvel manual';
  els.saveBtn.textContent = 'Salvar imóvel';
  els.cancelEdit.classList.add('hidden');
  fillToday();
  populateGroupOptions();
}

function resetPagination() {
  state.page = 1;
}

async function saveFromForm() {
  const formData = readForm();

  if (!formData.title || !formData.url || Number.isNaN(formData.price) || formData.price <= 0) {
    alert('Preencha título, link e preço corretamente.');
    return;
  }

  if (els.fields.groupSelect.value === GROUP_NEW_VALUE && !formData.groupKey) {
    alert('Digite o nome do novo conjunto para cadastrá-lo.');
    els.fields.groupKey.focus();
    return;
  }

  const duplicate = state.items.find((item) => item.id !== formData.id && sameComparableUrl(item.url, formData.url));
  if (duplicate) {
    alert('Já existe um imóvel salvo com esse link. Edite o registro existente em vez de criar duplicado.');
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

    state.items[existingIndex] = normalizeItem({
      ...current,
      ...formData,
      price: formData.price,
      priceCurrent: formData.price,
      priceInitial: current.priceInitial,
      updatedAt: now,
      history
    });
  } else {
    state.items.unshift(normalizeItem({
      ...formData,
      id: crypto.randomUUID(),
      price: formData.price,
      priceInitial: formData.price,
      priceCurrent: formData.price,
      createdAt: now,
      updatedAt: now,
      history: [{
        type: 'created',
        label: `Registro criado com preço ${formatCurrency(formData.price)}`,
        at: now
      }]
    }));
  }

  ensureGroupCatalogValue(formData.groupKey);
  await persistItems();
  await chrome.storage.local.remove([PENDING_CAPTURE_KEY, CAPTURE_DRAFT_KEY]);
  populateGroupOptions();
  closeAndResetForm();
  resetPagination();
  render();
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
    isManual: state.editingId
      ? (state.items.find((item) => item.id === state.editingId)?.isManual ?? true)
      : true
  };
}

function render() {
  const filtered = getFilteredItems();
  const groups = buildGroupMetrics(filtered);
  renderStats(filtered, groups);
  renderGroupInsights(groups);
  renderList(filtered, groups);
}

function renderStats(filtered, groups) {
  const comparablePrices = getComparableItems(state.items).map((item) => Number(item.priceCurrent)).filter(Boolean);
  els.statTotal.textContent = String(state.items.length);
  els.statActive.textContent = String(state.items.filter((item) => item.status === 'active' || item.status === 'price_changed').length);
  els.statGroups.textContent = String(groups.length);
  els.statMedian.textContent = comparablePrices.length ? formatCurrency(percentile(comparablePrices, 0.5)) : 'R$ 0,00';

  els.resultsSummary.textContent = `${filtered.length} resultado${filtered.length === 1 ? '' : 's'} · ${groups.length} conjunto${groups.length === 1 ? '' : 's'} comparável${groups.length === 1 ? '' : 'is'}`;
}

function getFilteredItems() {
  return [...state.items].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

function buildGroupMetrics(items) {
  const bucket = new Map();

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
      const values = groupedItems.map((item) => Number(item.priceCurrent)).filter(Boolean);
      return {
        key,
        title: groupedItems[0]?.groupKey || key,
        items: groupedItems,
        count: groupedItems.length,
        median: percentile(values, 0.5),
        p25: percentile(values, 0.25),
        p75: percentile(values, 0.75),
        min: Math.min(...values),
        max: Math.max(...values)
      };
    })
    .sort((a, b) => b.count - a.count || a.median - b.median);
}

function renderGroupInsights(groups) {
  els.groupList.innerHTML = '';

  const visibleGroups = groups.filter((group) => group.count >= 1);
  const hasGroups = state.items.length > 0 && visibleGroups.length > 0;
  els.insightsPanel.classList.toggle('hidden', !hasGroups);

  if (!hasGroups) {
    state.selectedGroupKey = '';
    renderSelectedGroupDetail(null);
    return;
  }

  const selectedExists = visibleGroups.some((group) => group.key === state.selectedGroupKey);
  if (!selectedExists) {
    state.selectedGroupKey = visibleGroups[0].key;
  }

  for (const group of visibleGroups) {
    const node = els.groupTemplate.content.firstElementChild.cloneNode(true);
    node.querySelector('.group-card__title').textContent = group.title;
    node.querySelector('.group-card__sub').textContent = `${group.count} imóvel${group.count === 1 ? '' : 'is'} no grupo · faixa ${formatCurrency(group.min)} a ${formatCurrency(group.max)}`;
    node.querySelector('.group-card__count').textContent = `${group.count} item${group.count === 1 ? '' : 's'}`;
    node.querySelector('.group-median').textContent = formatCurrency(group.median);
    node.querySelector('.group-p25').textContent = formatCurrency(group.p25);
    node.querySelector('.group-p75').textContent = formatCurrency(group.p75);
    node.classList.toggle('is-selected', group.key === state.selectedGroupKey);
    node.addEventListener('click', () => {
      state.selectedGroupKey = group.key;
      renderGroupInsights(groups);
    });
    els.groupList.appendChild(node);
  }

  renderSelectedGroupDetail(visibleGroups.find((group) => group.key === state.selectedGroupKey) || null);
}

function renderSelectedGroupDetail(group) {
  if (!group) {
    els.groupDetail.classList.add('hidden');
    els.groupDetailItems.innerHTML = '';
    return;
  }

  els.groupDetail.classList.remove('hidden');
  els.groupDetailTitle.textContent = group.title;
  els.groupDetailMeta.textContent = `${group.count} imóvel${group.count === 1 ? '' : 'is'} ativo${group.count === 1 ? '' : 's'} usado${group.count === 1 ? '' : 's'} na leitura estatística local.`;
  els.groupDetailCount.textContent = `${group.count} item${group.count === 1 ? '' : 's'}`;
  els.groupDetailMedian.textContent = formatCurrency(group.median);
  els.groupDetailP25.textContent = formatCurrency(group.p25);
  els.groupDetailP75.textContent = formatCurrency(group.p75);
  els.groupDetailMin.textContent = formatCurrency(group.min);
  els.groupDetailMax.textContent = formatCurrency(group.max);
  els.groupDetailSpread.textContent = formatCurrency(group.max - group.min);

  if (group.count === 1) {
    els.groupDetailNote.textContent = 'Só existe 1 imóvel ativo nesse conjunto. A mediana existe, mas ainda não há base boa para comparação. Continue rastreando mais anúncios desse mesmo grupo.';
  } else if (group.count < 3) {
    els.groupDetailNote.textContent = 'A análise já aparece, mas a amostra ainda é baixa. Use a mediana com cautela.';
  } else {
    els.groupDetailNote.textContent = 'Leitura local do conjunto com mediana, quartis e faixa de preço. Clique nos botões do grupo nos cards para abrir esta análise rapidamente.';
  }

  els.groupDetailItems.innerHTML = '';
  const orderedItems = [...group.items].sort((a, b) => Number(b.priceCurrent) - Number(a.priceCurrent));
  orderedItems.forEach((item) => {
    const delta = group.median ? (((Number(item.priceCurrent) - group.median) / group.median) * 100) : 0;
    const estimation = classifyEstimation(delta, group, item);

    const article = document.createElement('article');
    article.className = 'group-detail__item';
    article.innerHTML = `
      <div class="group-detail__item-top">
        <div class="group-detail__item-main">
          <strong class="group-detail__item-title"></strong>
          <span class="group-detail__item-meta"></span>
        </div>
        <div class="group-detail__item-main">
          <strong class="group-detail__item-price"></strong>
          <span class="group-detail__item-meta item-delta"></span>
        </div>
      </div>
      <div class="group-detail__item-actions">
        <span class="estimation-chip estimation-chip--inline item-estimation-chip"></span>
        <button type="button" class="ghost-btn item-edit-btn">Editar</button>
        <a class="link-btn item-open-link" target="_blank" rel="noopener noreferrer">Abrir anúncio</a>
      </div>
    `;

    article.dataset.tone = estimation.tone;
    article.querySelector('.group-detail__item-title').textContent = item.title;
    article.querySelector('.group-detail__item-meta').textContent = [item.typology || 'Tipologia não informada', item.location || 'Local não informado', statusLabel(item.status)].join(' · ');
    article.querySelector('.group-detail__item-price').textContent = formatCurrency(item.priceCurrent ?? item.price);
    article.querySelector('.item-delta').textContent = group.count > 1
      ? `${formatPercent(delta)} vs mediana · ${estimation.label}`
      : 'Sem base comparável suficiente ainda';

    const estimationChip = article.querySelector('.item-estimation-chip');
    estimationChip.textContent = estimation.label;
    estimationChip.dataset.tone = estimation.tone;

    const openLink = article.querySelector('.item-open-link');
    openLink.href = item.url;
    article.querySelector('.item-edit-btn').addEventListener('click', () => editItem(item.id));

    els.groupDetailItems.appendChild(article);
  });
}

function focusGroupAnalysis(groupKey) {
  const normalized = normalizeGroupKey(groupKey);
  if (!normalized) return;

  state.selectedGroupKey = normalized;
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
    node.classList.toggle('is-editing', state.editingId === item.id);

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

    node.querySelector('.property-title').textContent = item.title;
    node.querySelector('.property-tagline').textContent = item.tagline || 'Sem observação curta.';
    node.querySelector('.property-price').textContent = formatCurrency(item.priceCurrent ?? item.price);
    node.querySelector('.property-date').textContent = `Incluído em ${formatDate(item.recordDate)}`;
    node.querySelector('.property-location').textContent = item.location || 'Não informado';
    node.querySelector('.property-updated').textContent = formatDateTime(item.updatedAt);
    node.querySelector('.property-group').textContent = item.groupKey || 'Sem conjunto';
    node.querySelector('.property-typology').textContent = item.typology || 'Não informada';
    node.querySelector('.property-notes').textContent = item.notes || 'Sem observações adicionais.';

    const openLink = node.querySelector('.open-link');
    openLink.href = item.url;

    node.querySelector('.quick-edit-btn').addEventListener('click', () => editItem(item.id));

    renderHistory(node.querySelector('.history-content'), item.history || []);
    renderComparableBox(node, item, groupsByKey.get(normalizeGroupKey(item.groupKey)));

    const details = node.querySelector('.property-card__details');
    node.querySelector('.expand-btn').addEventListener('click', () => {
      const isHidden = details.classList.contains('hidden');
      details.classList.toggle('hidden', !isHidden);
      node.querySelector('.expand-btn').textContent = isHidden ? 'Fechar' : 'Abrir';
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
  if (!group || group.count < 1) {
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
  const text = `Página ${currentPage} de ${totalPages}`;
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
  els.formTitle.textContent = 'Editar imóvel existente';
  els.saveBtn.textContent = 'Salvar alterações';
  els.cancelEdit.classList.remove('hidden');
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
  resetPagination();
  render();
}

async function deleteItem(id) {
  const confirmed = confirm('Excluir este imóvel da base local?');
  if (!confirmed) return;

  if (state.editingId === id) {
    closeAndResetForm();
  }

  state.items = state.items.filter((item) => item.id !== id);
  await persistItems();
  render();
}

async function quickUpdateStatus(id, status) {
  const index = state.items.findIndex((item) => item.id === id);
  if (index < 0) return;

  const item = state.items[index];
  if (item.status === status) return;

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

function exportJson() {
  const payload = {
    exportedAt: new Date().toISOString(),
    extension: 'Radar de Imóveis',
    version: 4,
    groupCatalog: state.groupCatalog,
    items: state.items
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `radar-imoveis-backup-${todayISO()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

async function importJson(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const importedItems = Array.isArray(parsed.items) ? parsed.items.map(normalizeItem) : [];
    const importedCatalog = Array.isArray(parsed.groupCatalog) ? parsed.groupCatalog : [];

    if (!importedItems.length) {
      alert('O JSON não contém itens válidos.');
      return;
    }

    const confirmed = confirm(`Importar ${importedItems.length} itens e substituir a base atual?`);
    if (!confirmed) return;

    state.items = importedItems;
    state.groupCatalog = mergeGroupCatalog(importedCatalog, importedItems.map((item) => item.groupKey));
    populateGroupOptions();
    closeAndResetForm();
    await persistItems();
    resetPagination();
    render();
    alert('Importação concluída.');
  } catch (error) {
    console.error(error);
    alert('Falha ao importar JSON.');
  } finally {
    event.target.value = '';
  }
}

async function clearAll() {
  if (!state.items.length) return;
  const confirmed = confirm('Apagar todos os imóveis da base local?');
  if (!confirmed) return;

  state.items = [];
  state.groupCatalog = [];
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
  els.formTitle.textContent = existing ? 'Revisar imóvel capturado' : 'Novo imóvel capturado';
  els.saveBtn.textContent = existing ? 'Salvar alterações' : 'Salvar imóvel';
  els.cancelEdit.classList.toggle('hidden', !existing);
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
    /(condom[ií]nio|cond\.?|residencial|edif[ií]cio|ed\.?|villagio|village|reserva|parque)\s+([a-z0-9áàâãéêíóôõúç'’\-]+(?:\s+[a-z0-9áàâãéêíóôõúç'’\-]+){0,5})/i,
    /(?:apartamento|apto|casa|sobrado|cobertura|terreno|im[oó]vel|sala|flat|kitnet)\s+(?:no|na|em)\s+([a-z0-9áàâãéêíóôõúç'’\-]+(?:\s+[a-z0-9áàâãéêíóôõúç'’\-]+){0,5})/i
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
    .replace(/(completo|mobiliado|pronto|novo|reformado|andar\s+alto|andar\s+baixo|sol\s+da\s+manha|sol\s+da\s+tarde)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!value || value.length < 4) return '';
  if (isGenericGroupCandidate(value, title)) return '';
  return value.replace(/\w/g, (char) => char.toUpperCase());
}

function isGenericGroupCandidate(value, context = '') {
  const pure = String(value || '').toLowerCase().trim();
  if (!pure) return true;
  if (['cuiaba', 'cuiabá', 'mt', 'mato grosso', 'apartamento', 'apto', 'casa', 'sobrado', 'terreno', 'imovel', 'imóvel'].includes(pure)) return true;
  if (/centro|bairro|regiao|região|quadra|rua|avenida|av\.?|jardim/i.test(pure)) return true;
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
    label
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
