/* ═══════════════════════════════════════════════════════════
   sidepanel/selection-panel.js — Seleção para Cliente
   Monta, salva e emite seleções de imóveis para o cliente final
   (PDF sem links) e a versão interna do corretor (com links).
   As seleções ficam salvas para que os códigos (01, 02…) sejam os
   mesmos nas duas versões e nas reemissões.
   ═══════════════════════════════════════════════════════════ */

import {
  SELECTION_STORAGE_KEY,
  SELECTION_FREE_LIMIT,
  DEFAULT_SELECTION_OPTIONS,
  buildSelectionModel,
  buildClientTitle,
  selectionCode,
  dedupeSelectionIds,
  clampDepreciation,
  isAvailableForClient,
} from '../report/selection-lib.js';
import { buildSelectionDocument } from '../report/selection-pdf.js';

const BRANDING_KEY = 'brandingConfig';

const OPTION_INPUTS = {
  includePhotos: 'sel-opt-photos',
  showNeighborhood: 'sel-opt-neighborhood',
  showCondoName: 'sel-opt-condo',
  showCondoFee: 'sel-opt-condofee',
  showListingAge: 'sel-opt-listingage',
};

function emptyDraft() {
  return {
    id: '',
    clientName: '',
    title: '',
    brokerName: '',
    message: '',
    itemIds: [],
    notes: {},
    // null = ainda não definida: herda a taxa configurada no relatório
    options: { ...DEFAULT_SELECTION_OPTIONS, depreciationRate: null },
    createdAt: '',
    updatedAt: '',
  };
}

/**
 * @param {{
 *   getItems: () => object[],
 *   getFilteredItems: () => object[],
 *   getBulkSelectionIds: () => string[],
 *   getPlan: () => string,
 *   onOpen: () => void,
 *   onUpgrade: () => void,
 *   saveCondoName: (id: string, condoName: string) => Promise<void>,
 *   showToast: (msg: string, tone?: string) => void,
 *   confirmDialog: (opts: object) => Promise<boolean>,
 *   formatCurrency: (value: number) => string,
 * }} deps
 */
export function createSelectionPanel(deps) {
  const $ = (id) => document.getElementById(id);
  let selections = [];
  let draft = emptyDraft();
  let reportDeprRate = 0;

  async function load() {
    const stored = await chrome.storage.local.get([SELECTION_STORAGE_KEY, 'reportConfig']);
    selections = Array.isArray(stored[SELECTION_STORAGE_KEY]) ? stored[SELECTION_STORAGE_KEY] : [];
    reportDeprRate = clampDepreciation(stored.reportConfig?.depreciationRate);
  }

  /** Taxa da seleção; sem valor próprio, usa a do relatório. */
  function draftDeprRate() {
    const own = draft.options?.depreciationRate;
    return own == null ? reportDeprRate : clampDepreciation(own);
  }

  async function persist() {
    await chrome.storage.local.set({ [SELECTION_STORAGE_KEY]: selections });
  }

  function isOpen() {
    return !$('selection-panel').classList.contains('hidden');
  }

  function readForm() {
    draft.clientName = $('sel-client').value.trim();
    draft.title = $('sel-title').value.trim();
    draft.brokerName = $('sel-broker').value.trim();
    draft.message = $('sel-message').value.trim();
    for (const [key, id] of Object.entries(OPTION_INPUTS)) draft.options[key] = $(id).checked;
    draft.options.depreciationRate = clampDepreciation($('sel-depreciation').value);
  }

  function fillForm() {
    $('sel-client').value = draft.clientName;
    $('sel-title').value = draft.title;
    $('sel-broker').value = draft.brokerName;
    $('sel-message').value = draft.message;
    const options = { ...DEFAULT_SELECTION_OPTIONS, ...draft.options };
    for (const [key, id] of Object.entries(OPTION_INPUTS)) $(id).checked = Boolean(options[key]);
    const rate = draftDeprRate();
    $('sel-depreciation').value = rate > 0 ? rate : '';
    $('sel-delete').classList.toggle('hidden', !draft.id);
  }

  function renderSaved() {
    const select = $('sel-saved');
    select.replaceChildren(new Option('+ Nova seleção', ''));
    for (const s of selections) {
      const label = `${s.clientName || s.title || 'Sem nome'} · ${s.itemIds.length} imóve${s.itemIds.length === 1 ? 'l' : 'is'}`;
      select.add(new Option(label, s.id));
    }
    select.value = draft.id;
  }

  function renderItems() {
    const byId = new Map(deps.getItems().map((item) => [item.id, item]));
    const list = $('sel-items');
    const limit = deps.getPlan() === 'premium' ? Infinity : SELECTION_FREE_LIMIT;
    const ids = draft.itemIds.filter((id) => byId.has(id));
    const missing = draft.itemIds.length - ids.length;

    list.replaceChildren();
    $('sel-empty').classList.toggle('hidden', ids.length > 0);

    ids.forEach((id, index) => {
      const item = byId.get(id);
      const row = document.createElement('div');
      row.className = `sel-item${index >= limit ? ' is-locked' : ''}`;

      const code = document.createElement('span');
      code.className = 'sel-item__code';
      code.textContent = selectionCode(index);

      const thumb = document.createElement('div');
      thumb.className = 'sel-item__thumb';
      if (item.imageUrl) {
        const img = document.createElement('img');
        img.src = item.imageUrl;
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        thumb.appendChild(img);
      } else {
        thumb.textContent = 'sem foto';
      }

      const info = document.createElement('div');
      info.className = 'sel-item__info';
      const title = document.createElement('strong');
      title.textContent = buildClientTitle(item);
      const meta = document.createElement('span');
      const deprRate = clampDepreciation($('sel-depreciation').value);
      const suggested = deprRate > 0 && Number(item.priceCurrent) > 0
        ? `sugerido ${deps.formatCurrency(Number(item.priceCurrent) * (1 - deprRate / 100))}`
        : '';
      meta.textContent = [deps.formatCurrency(item.priceCurrent), suggested, item.neighborhood || item.city].filter(Boolean).join(' · ');
      const original = document.createElement('small');
      original.textContent = item.title;
      original.title = 'Título original do anúncio (não aparece no PDF do cliente)';
      const note = document.createElement('input');
      note.type = 'text';
      note.maxLength = 280;
      note.className = 'sel-item__note';
      note.placeholder = 'Comentário para o cliente (opcional)';
      note.value = draft.notes[id] || '';
      note.addEventListener('input', () => {
        if (note.value.trim()) draft.notes[id] = note.value;
        else delete draft.notes[id];
      });
      info.append(title, meta, original);
      // Com "Nome do condomínio" marcado, mostra o que vai para o PDF e permite corrigir aqui
      if ($(OPTION_INPUTS.showCondoName).checked) {
        const condo = document.createElement('input');
        condo.type = 'text';
        condo.maxLength = 80;
        condo.className = 'sel-item__condo';
        condo.placeholder = 'Condomínio não identificado no anúncio. Digite para incluir';
        condo.title = 'Nome do condomínio (fica salvo no imóvel)';
        condo.value = item.condoName || '';
        condo.addEventListener('change', async () => {
          await deps.saveCondoName(id, condo.value.trim());
          deps.showToast('Condomínio salvo no imóvel.', 'success');
        });
        info.appendChild(condo);
      }
      info.appendChild(note);
      if (index >= limit) {
        const lock = document.createElement('span');
        lock.className = 'sel-item__lock';
        lock.textContent = 'Premium';
        info.appendChild(lock);
      }

      const actions = document.createElement('div');
      actions.className = 'sel-item__actions';
      actions.append(
        iconButton('↑', 'Subir', index === 0, () => move(index, -1)),
        iconButton('↓', 'Descer', index === ids.length - 1, () => move(index, 1)),
        iconButton('✕', 'Remover da seleção', false, () => remove(id)),
      );

      row.append(code, thumb, info, actions);
      list.appendChild(row);
    });

    const parts = [`${ids.length} imóve${ids.length === 1 ? 'l' : 'is'}`];
    if (missing) parts.push(`${missing} excluído(s) da base`);
    const unavailable = ids.filter((id) => !isAvailableForClient(byId.get(id))).length;
    if (unavailable) parts.push(`${unavailable} vendido(s)/indisponível(is) fora do PDF`);
    $('sel-count').textContent = parts.join(' · ');

    // Plano gratuito: prévia com até N imóveis e sem salvar/imprimir (igual ao relatório)
    const isFree = limit !== Infinity;
    $('sel-plan-notice').classList.toggle('hidden', !isFree);
    if (isFree) {
      $('sel-plan-notice-text').textContent =
        `Plano gratuito: prévia com até ${SELECTION_FREE_LIMIT} imóveis. Salvar o PDF é exclusivo do Premium.`;
    }

    const bulkCount = deps.getBulkSelectionIds().length;
    $('sel-add-bulk').textContent = `+ Selecionados (${bulkCount})`;
    $('sel-add-bulk').disabled = bulkCount === 0;
    $('sel-add-filtered').textContent = `+ Da lista filtrada (${deps.getFilteredItems().length})`;
  }

  function iconButton(label, title, disabled, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'icon-btn';
    btn.textContent = label;
    btn.title = title;
    btn.disabled = disabled;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= draft.itemIds.length) return;
    [draft.itemIds[index], draft.itemIds[target]] = [draft.itemIds[target], draft.itemIds[index]];
    renderItems();
  }

  function remove(id) {
    draft.itemIds = draft.itemIds.filter((entry) => entry !== id);
    delete draft.notes[id];
    renderItems();
  }

  /** Tira anúncios duplicados do rascunho (mesmo critério do relatório). Retorna quantos saíram. */
  function dropDuplicates() {
    const { ids, removed } = dedupeSelectionIds(draft.itemIds, deps.getItems());
    if (removed) {
      const keep = new Set(ids);
      for (const id of Object.keys(draft.notes)) if (!keep.has(id)) delete draft.notes[id];
      draft.itemIds = ids;
    }
    return removed;
  }

  function addIds(ids) {
    const known = new Set(draft.itemIds);
    const before = draft.itemIds.length;
    // Seleção para cliente: só oportunidades disponíveis (vendidos não entram)
    const byId = new Map(deps.getItems().map((item) => [item.id, item]));
    const skipped = ids.filter((id) => byId.has(id) && !isAvailableForClient(byId.get(id))).length;
    ids = ids.filter((id) => !byId.has(id) || isAvailableForClient(byId.get(id)));
    if (skipped) deps.showToast(`${skipped} imóve${skipped === 1 ? 'l vendido/indisponível ignorado' : 'is vendidos/indisponíveis ignorados'}: a seleção mostra só oportunidades disponíveis.`, 'info');
    for (const id of ids) {
      if (known.has(id)) continue;
      known.add(id);
      draft.itemIds.push(id);
    }
    const duplicates = dropDuplicates();
    renderItems();
    if (duplicates) {
      deps.showToast(`${duplicates} anúncio${duplicates === 1 ? ' duplicado consolidado' : 's duplicados consolidados'} (mesmo imóvel em outra imobiliária).`, 'info');
    }
    return draft.itemIds.length - before;
  }

  function loadDraft(id) {
    const found = selections.find((s) => s.id === id);
    draft = found ? { ...emptyDraft(), ...structuredClone(found) } : emptyDraft();
    dropDuplicates();
    fillForm();
    renderSaved();
    renderItems();
  }

  async function save({ silent = false } = {}) {
    readForm();
    const validIds = new Set(deps.getItems().map((item) => item.id));
    draft.itemIds = draft.itemIds.filter((id) => validIds.has(id));
    if (!draft.itemIds.length) {
      deps.showToast('Adicione ao menos um imóvel à seleção.', 'error');
      return false;
    }
    const now = new Date().toISOString();
    if (!draft.id) {
      draft.id = crypto.randomUUID();
      draft.createdAt = now;
    }
    draft.updatedAt = now;
    const copy = structuredClone(draft);
    const index = selections.findIndex((s) => s.id === draft.id);
    if (index >= 0) selections[index] = copy;
    else selections.unshift(copy);
    await persist();
    fillForm();
    renderSaved();
    if (!silent) deps.showToast('Seleção salva.', 'success');
    return true;
  }

  async function generate(mode) {
    if (!(await save({ silent: true }))) return;
    const model = buildSelectionModel({ selection: draft, items: deps.getItems(), mode, plan: deps.getPlan() });
    const stored = await chrome.storage.local.get(BRANDING_KEY);
    const html = buildSelectionDocument({ model, branding: stored[BRANDING_KEY] || {}, variant: $('sel-variant').value });
    await chrome.storage.local.set({ _clientPdfHtml: html });
    await chrome.tabs.create({ url: chrome.runtime.getURL('report/client.html') });

    if (!model.canPrint) {
      deps.showToast('Prévia do plano gratuito aberta. Para salvar o PDF, assine o Premium.', 'info');
    } else if (draft.options.includePhotos) {
      const withoutPhoto = model.cards.filter((card) => !card.imageUrl).length;
      if (withoutPhoto) {
        deps.showToast(`${withoutPhoto} imóve${withoutPhoto === 1 ? 'l está' : 'is estão'} sem foto salva. Recapture o anúncio no portal para trazer a foto.`, 'info');
      }
    }
  }

  async function deleteCurrent() {
    if (!draft.id) return;
    const confirmed = await deps.confirmDialog({
      title: 'Excluir seleção',
      message: `Excluir a seleção "${draft.clientName || draft.title || 'sem nome'}"? Os imóveis continuam na base.`,
      confirmText: 'Excluir',
    });
    if (!confirmed) return;
    selections = selections.filter((s) => s.id !== draft.id);
    await persist();
    loadDraft('');
    deps.showToast('Seleção excluída.', 'success');
  }

  function bind() {
    $('close-selection').addEventListener('click', close);
    $('sel-saved').addEventListener('change', (e) => loadDraft(e.target.value));
    $('sel-delete').addEventListener('click', deleteCurrent);
    $('sel-add-bulk').addEventListener('click', () => {
      const added = addIds(deps.getBulkSelectionIds());
      deps.showToast(`${added} imóve${added === 1 ? 'l adicionado' : 'is adicionados'} à seleção.`, 'success');
    });
    $('sel-add-filtered').addEventListener('click', () => {
      const added = addIds(deps.getFilteredItems().map((item) => item.id));
      deps.showToast(`${added} imóve${added === 1 ? 'l adicionado' : 'is adicionados'} à seleção.`, 'success');
    });
    $('sel-save').addEventListener('click', () => save());
    $('sel-upgrade').addEventListener('click', () => deps.onUpgrade());
    // Opções mudam o que cada imóvel mostra na lista (ex.: campo de condomínio)
    for (const id of Object.values(OPTION_INPUTS)) $(id).addEventListener('change', renderItems);
    $('sel-depreciation').addEventListener('input', renderItems);
    $('sel-generate-client').addEventListener('click', () => generate('client'));
    $('sel-generate-internal').addEventListener('click', () => generate('internal'));
  }

  async function syncReportDepreciation() {
    const stored = await chrome.storage.local.get('reportConfig');
    reportDeprRate = clampDepreciation(stored.reportConfig?.depreciationRate);
    // Só preenche se a seleção ainda não tem taxa própria e o campo está vazio
    if (draft.options?.depreciationRate == null && !$('sel-depreciation').value && reportDeprRate > 0) {
      $('sel-depreciation').value = reportDeprRate;
      renderItems();
    }
  }

  function open(prefillIds = []) {
    deps.onOpen();
    $('selection-panel').classList.remove('hidden');
    syncReportDepreciation();
    if (prefillIds.length) {
      const added = addIds(prefillIds);
      if (added) deps.showToast(`${added} imóve${added === 1 ? 'l adicionado' : 'is adicionados'} à seleção.`, 'success');
    } else {
      renderItems();
    }
    $('selection-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function close() {
    $('selection-panel').classList.add('hidden');
  }

  return {
    async init() {
      await load();
      bind();
      fillForm();
      renderSaved();
    },
    open,
    close,
    toggle() {
      if (isOpen()) close();
      else open();
    },
    refreshIfOpen() {
      if (isOpen()) renderItems();
    },
    /** Relê do storage (ex.: depois de importar um backup). Mantém o rascunho aberto. */
    async reload() {
      await load();
      renderSaved();
    },
  };
}
