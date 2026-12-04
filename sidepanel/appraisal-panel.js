/* ═══════════════════════════════════════════════════════════
   sidepanel/appraisal-panel.js — Avaliação mercadológica
   O corretor cadastra o imóvel avaliando (com foto), escolhe os
   comparáveis (vendidos e/ou anunciados), a modalidade de cálculo
   e emite o laudo do proprietário.

   O resumo do painel usa buildAppraisalModel — exatamente a mesma
   função do PDF — para que interface e laudo nunca divirjam.
   ═══════════════════════════════════════════════════════════ */

import {
  APPRAISAL_STORAGE_KEY,
  APPRAISAL_FREE_LIMIT,
  buildAppraisalModel,
  dedupeComparableIds,
  emptyStrategy,
  emptySubject,
  normalizeAppraisalSettings,
  normalizeSubject,
} from '../report/appraisal-lib.js';
import { buildClientTitle, selectionCode } from '../report/selection-lib.js';
import { buildAppraisalDocument } from '../report/appraisal-pdf.js';
import { DEFAULT_CRITERIA, ENGINE_VERSION, VALUATION_MODES, fmtFactor, fmtPct } from '../report/valuation-engine.js';
import { commercialStatus, normalizeText } from '../shared/property.js';
import { resizePhoto } from './photo-utils.js';
import { issuedMatches, newReportId, subjectFingerprint } from '../shared/trial.js';
import { VERIFY_BASE_URL } from '../firebase/config.js';

const BRANDING_KEY = 'brandingConfig';


// Atalhos de apontamentos comuns na vistoria
const QUICK_FINDINGS = ['Pintar', 'Trocar todo o piso', 'Elétrica não vistoriada', 'Hidráulica não vistoriada'];

const MODE_HELP = {
  auto: 'Vendas válidas viram a base principal quando atingem o mínimo; senão o Radar combina com ofertas tratadas ou usa as ofertas, declarando a limitação.',
  sold: 'Só imóveis efetivamente vendidos e válidos entram no valor. Ofertas aparecem apenas como referência.',
  offer: 'Só anúncios entram no valor (metodologia anterior). O fator oferta, se houver, é aplicado sobre eles.',
  combined: 'Vendas (valor efetivo) + ofertas multiplicadas pelo fator oferta. Sem fator, o laudo alerta a mistura.',
};

const SUBJECT_INPUTS = {
  label: 'apr-label',
  propertyType: 'apr-type',
  neighborhood: 'apr-neighborhood',
  city: 'apr-city',
  condoName: 'apr-condo',
  area: 'apr-area',
  areaType: 'apr-area-type',
  bedrooms: 'apr-bedrooms',
  bathrooms: 'apr-bathrooms',
  parking: 'apr-parking',
  askingPrice: 'apr-asking',
  description: 'apr-description',
  observations: 'apr-observations',
};

function emptyDraft() {
  return {
    id: '',
    engineVersion: ENGINE_VERSION,
    title: '',
    ownerName: '',
    brokerName: '',
    brokerCreci: '',
    referenceDate: '',
    message: '',
    subject: emptySubject(),
    itemIds: [],
    mode: 'auto',
    criteria: { ...DEFAULT_CRITERIA },
    offerFactor: { source: 'auto', manualDiscountPct: 0 },
    excludedIds: [],
    adjustments: {},
    strategy: emptyStrategy(),
    issued: null, // { reportId, kind, issuedAt, fingerprint } do último laudo emitido
    createdAt: '',
    updatedAt: '',
  };
}

/**
 * Converte uma avaliação salva para o formato v2 sem mudar o resultado:
 * as antigas viram "só anunciados" com a depreciação como fator manual.
 */
function upgradeDraft(found) {
  const base = { ...emptyDraft(), ...structuredClone(found) };
  const settings = normalizeAppraisalSettings(found);
  return {
    ...base,
    engineVersion: ENGINE_VERSION,
    mode: settings.mode,
    criteria: settings.criteria,
    offerFactor: settings.offerFactor,
    excludedIds: settings.excludedIds,
    adjustments: settings.adjustments,
    strategy: settings.strategy,
    _wasLegacy: settings.legacy,
  };
}


function numOrNull(value) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * @param {{
 *   getItems: () => object[],
 *   getFilteredItems: () => object[],
 *   getBulkSelectionIds: () => string[],
 *   getPlan: () => string,
 *   onOpen: () => void,
 *   onUpgrade: () => void,
 *   saveArea: (id: string, area: number) => Promise<void>,
 *   showToast: (msg: string, tone?: string) => void,
 *   confirmDialog: (opts: object) => Promise<boolean>,
 *   formatCurrency: (value: number) => string,
 * }} deps
 */
export function createAppraisalPanel(deps) {
  const $ = (id) => document.getElementById(id);
  let appraisals = [];
  let draft = emptyDraft();
  const openAdjust = new Set(); // comparáveis com o editor de ajuste aberto

  async function load() {
    const stored = await chrome.storage.local.get([APPRAISAL_STORAGE_KEY]);
    appraisals = Array.isArray(stored[APPRAISAL_STORAGE_KEY]) ? stored[APPRAISAL_STORAGE_KEY] : [];
  }

  async function persist() {
    await chrome.storage.local.set({ [APPRAISAL_STORAGE_KEY]: appraisals });
  }

  function isOpen() {
    return !$('appraisal-panel').classList.contains('hidden');
  }

  /**
   * O que este usuário pode fazer com ESTE rascunho:
   * - premium: tudo
   * - reissue: free que já gastou 1 crédito neste mesmo imóvel → reemite sem custo
   * - trial:   free verificado com crédito → prévia agora, laudo completo ao emitir
   * - needs-cpf / exhausted / needs-login: só prévia
   */
  function access() {
    const t = deps.getTrial();
    if (t.status === 'premium') return { plan: 'premium', mode: 'premium', trial: t };
    if (draft.issued?.kind === 'trial' && issuedMatches(draft.issued, draft.subject)) {
      return { plan: 'premium', mode: 'reissue', trial: t };
    }
    return { plan: 'free', mode: t.status, trial: t };
  }

  function limit() {
    return access().plan === 'premium' ? Infinity : APPRAISAL_FREE_LIMIT;
  }

  // ── Formulário ↔ rascunho ───────────────────────────────────

  function readForm() {
    draft.title = $('apr-title').value.trim();
    draft.ownerName = $('apr-owner').value.trim();
    draft.brokerName = $('apr-broker').value.trim();
    draft.brokerCreci = $('apr-creci').value.trim();
    draft.referenceDate = $('apr-refdate').value;
    draft.message = $('apr-message').value.trim();
    const subject = { photo: draft.subject.photo, findings: draft.subject.findings };
    for (const [key, id] of Object.entries(SUBJECT_INPUTS)) subject[key] = $(id).value;
    draft.subject = normalizeSubject(subject);
    draft.criteria = {
      ...draft.criteria,
      minSold: Number($('apr-min-sold').value) || DEFAULT_CRITERIA.minSold,
      saleWindowDays: Number($('apr-window').value),
      maxDispersion: (Number($('apr-dispersion').value) || DEFAULT_CRITERIA.maxDispersion * 100) / 100,
      minPairs: Number($('apr-min-pairs').value) || DEFAULT_CRITERIA.minPairs,
      includePending: $('apr-include-pending').checked,
    };
    // Depreciação informada → fator manual; vazio → regra escolhida em "Critérios"
    const depr = Math.min(30, Math.max(0, Number($('apr-factor-manual').value) || 0));
    draft.offerFactor = depr > 0
      ? { source: 'manual', manualDiscountPct: depr }
      : { source: $('apr-factor-source').value === 'manual' ? 'auto' : $('apr-factor-source').value, manualDiscountPct: 0 };
    draft.strategy = {
      targetClose: Number($('apr-target').value) || 0,
      expectedDiscountPct: numOrNull($('apr-discount').value),
      listingPrice: Number($('apr-listing').value) || 0,
    };
  }

  function fillForm() {
    $('apr-title').value = draft.title || '';
    $('apr-owner').value = draft.ownerName || '';
    $('apr-broker').value = draft.brokerName || '';
    $('apr-creci').value = draft.brokerCreci || '';
    $('apr-refdate').value = draft.referenceDate || '';
    $('apr-message').value = draft.message || '';
    const subject = normalizeSubject(draft.subject);
    for (const [key, id] of Object.entries(SUBJECT_INPUTS)) {
      const value = subject[key];
      $(id).value = typeof value === 'number' ? (value > 0 ? value : '') : value;
    }
    const c = { ...DEFAULT_CRITERIA, ...(draft.criteria || {}) };
    $('apr-min-sold').value = c.minSold;
    $('apr-window').value = String(c.saleWindowDays);
    if (!$('apr-window').value) $('apr-window').value = '365';
    $('apr-dispersion').value = Math.round(c.maxDispersion * 100);
    $('apr-min-pairs').value = c.minPairs;
    $('apr-include-pending').checked = Boolean(c.includePending);
    const factorSource = draft.offerFactor?.source || 'auto';
    $('apr-factor-source').value = factorSource === 'manual' ? 'auto' : factorSource;
    $('apr-factor-manual').value = factorSource === 'manual' && draft.offerFactor?.manualDiscountPct > 0 ? draft.offerFactor.manualDiscountPct : '';
    const st = { ...emptyStrategy(), ...(draft.strategy || {}) };
    $('apr-target').value = st.targetClose > 0 ? st.targetClose : '';
    $('apr-discount').value = st.expectedDiscountPct === null || st.expectedDiscountPct === undefined ? '' : st.expectedDiscountPct;
    $('apr-listing').value = st.listingPrice > 0 ? st.listingPrice : '';
    $('apr-delete').classList.toggle('hidden', !draft.id);
    $('apr-legacy-note').classList.toggle('hidden', !draft._wasLegacy);
    renderMode();
    renderPhoto();
    renderFindings();
  }

  function renderMode() {
    for (const btn of $('apr-mode').querySelectorAll('button[data-mode]')) {
      const active = btn.dataset.mode === draft.mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    }
    $('apr-mode-help').textContent = MODE_HELP[draft.mode] || '';
  }

  function renderPhoto() {
    const img = $('apr-photo-img');
    const has = Boolean(draft.subject.photo);
    img.src = has ? draft.subject.photo : '';
    img.classList.toggle('hidden', !has);
    $('apr-photo-placeholder').classList.toggle('hidden', has);
    $('apr-photo-remove').classList.toggle('hidden', !has);
  }

  function findingsList() {
    if (!Array.isArray(draft.subject.findings)) draft.subject.findings = [];
    return draft.subject.findings;
  }

  function renderFindings() {
    const list = $('apr-findings');
    list.replaceChildren();
    findingsList().forEach((finding, index) => {
      const row = document.createElement('div');
      row.className = 'apr-finding';
      const text = document.createElement('input');
      text.type = 'text';
      text.maxLength = 200;
      text.placeholder = 'Ex.: trocar todo o piso';
      text.value = finding.text || '';
      text.addEventListener('input', () => { finding.text = text.value; scheduleSummary(); });
      const cost = document.createElement('input');
      cost.type = 'number';
      cost.min = '0';
      cost.step = '500';
      cost.placeholder = 'Custo R$';
      cost.title = 'Custo estimado: é descontado do valor estimado. Deixe vazio para ressalva (ex.: não vistoriado).';
      cost.value = finding.cost > 0 ? finding.cost : '';
      cost.addEventListener('input', () => {
        finding.cost = Number(cost.value) || 0;
        scheduleSummary();
      });
      row.append(text, cost, iconButton('✕', 'Remover apontamento', false, () => {
        findingsList().splice(index, 1);
        renderFindings();
      }));
      list.appendChild(row);
    });
    scheduleSummary();
  }

  function addFinding(text = '') {
    findingsList().push({ text, cost: 0 });
    renderFindings();
    if (!text) $('apr-findings').lastElementChild?.querySelector('input')?.focus();
  }

  function renderSaved() {
    const select = $('apr-saved');
    select.replaceChildren(new Option('+ Nova avaliação', ''));
    for (const a of appraisals) {
      const name = a.subject?.label || a.ownerName || a.title || 'Sem nome';
      const n = Array.isArray(a.itemIds) ? a.itemIds.length : 0;
      select.add(new Option(`${name} · ${n} comparáve${n === 1 ? 'l' : 'is'}`, a.id));
    }
    select.value = draft.id;
  }

  // ── Modelo (mesma conta do laudo) ───────────────────────────

  function currentModel() {
    readForm();
    return buildAppraisalModel({ appraisal: draft, items: deps.getItems(), plan: access().plan });
  }

  let summaryTimer = 0;
  function scheduleSummary() {
    clearTimeout(summaryTimer);
    summaryTimer = setTimeout(() => renderItems(), 120);
  }

  function renderSummary(model) {
    const box = $('apr-summary');
    const v = model.valuation;
    const hasItems = model.cards.length > 0;
    box.classList.toggle('hidden', !hasItems);
    if (!hasItems) return;
    const fc = deps.formatCurrency;
    const unit = v.method === 'sqm' ? '/m²' : '';
    $('apr-sum-value').textContent = v.ok ? fc(v.marketValue) : 'Sem base';
    $('apr-sum-mode').textContent = v.ok
      ? `${v.modeLabel}${v.requestedMode === 'auto' && v.mode !== 'auto' ? ' · auto' : ''}`
      : VALUATION_MODES[v.requestedMode];
    $('apr-sum-mode').dataset.mode = v.mode;
    const depreciated = v.offerFactor && v.offerFactor.factor !== 1;
    $('apr-sum-sold-label').textContent = `Vendidos (${v.soldStats.count})`;
    $('apr-sum-sold-n').textContent = v.soldStats.count ? `${fc(v.soldStats.median)}${unit}` : '—';
    $('apr-sum-sold-sqm').textContent = 'mediana do valor efetivo';
    $('apr-sum-offer-label').textContent = `Anunciados (${v.offerStats.count})`;
    $('apr-sum-offer-n').textContent = v.offerStats.count
      ? `${fc(depreciated ? v.offerTreatedStats.median : v.offerStats.median)}${unit}` : '—';
    $('apr-sum-offer-dep').textContent = depreciated && v.offerStats.count ? `depreciada −${fmtPct(v.offerFactor.discountPct)}` : '';
    $('apr-sum-offer-sqm').textContent = v.offerStats.count
      ? (depreciated ? `mediana normal ${fc(v.offerStats.median)}${unit}` : 'mediana anunciada') : '—';
    $('apr-sum-diff').textContent = v.groupDifferencePct == null ? '—' : `${v.groupDifferencePct > 0 ? '+' : ''}${fmtPct(v.groupDifferencePct)}`;
    $('apr-sum-range').textContent = v.ok ? `${fc(v.rangeLow)} – ${fc(v.rangeHigh)}` : '—';
    const asking = model.subject.askingPrice;
    $('apr-sum-asking').textContent = asking ? fc(asking) : '—';
    $('apr-sum-asking-pos').textContent = model.askingPosition
      ? `${model.askingPosition.label} (${model.askingPosition.deviation > 0 ? '+' : ''}${Math.round(model.askingPosition.deviation)}%)`
      : '';
    $('apr-sum-asking-pos').dataset.tone = model.askingPosition?.tone || '';
    $('apr-sum-listing').textContent = v.ok ? fc(v.strategy.listingPrice) : '—';
    $('apr-sum-listing-note').textContent = v.ok
      ? (v.strategy.listingSource === 'manual' ? 'definido por você' : `margem ${fmtPct(v.strategy.discountPct)}${v.strategy.discountSource === 'paired' ? ' (pareada)' : v.strategy.discountSource === 'offer_depr' ? ' (= depreciação)' : ''}`)
      : '';

    const warnings = $('apr-sum-warnings');
    warnings.replaceChildren();
    const notes = [...(v.ok && v.modeReason ? [{ text: v.modeReason, tone: 'info' }] : []),
      ...v.warnings.map((text) => ({ text, tone: 'warn' })),
      ...(v.limitations || []).filter((t) => !/correção monetária|homogeneização só/.test(t)).map((text) => ({ text, tone: 'info' }))];
    for (const note of notes) {
      const li = document.createElement('li');
      li.textContent = note.text;
      li.dataset.tone = note.tone;
      warnings.appendChild(li);
    }
    const steps = $('apr-sum-steps');
    steps.replaceChildren(...(v.steps || []).map((s) => {
      const li = document.createElement('li');
      li.textContent = s;
      return li;
    }));

    const p = v.paired;
    $('apr-depr-paired').textContent = p.count
      ? `Desconto real medido nas suas vendas pareadas: ${fmtPct(p.discountPct)} (${p.count} par${p.count === 1 ? '' : 'es'}).`
      : '';
    $('apr-paired-info').textContent = p.count
      ? `Vendas pareadas na base: ${p.count} (${p.segment}) · fator mediano ${fmtFactor(p.factor)} · desconto ${fmtPct(p.discountPct)}${p.sufficient ? '' : ' — abaixo do mínimo de pares'}.`
      : 'Nenhuma venda pareada (anúncio → venda do mesmo imóvel) na base ainda. Registre vendas a partir dos anúncios capturados para medir o desconto real.';
  }

  function renderItems() {
    const model = currentModel();
    const byId = new Map(deps.getItems().map((item) => [item.id, item]));
    const cardById = new Map(model.cards.map((c) => [c.id, c]));
    const list = $('apr-items');
    const max = limit();
    const ids = draft.itemIds.filter((id) => byId.has(id));
    const missing = draft.itemIds.length - ids.length;
    const excluded = new Set(draft.excludedIds || []);

    list.replaceChildren();
    $('apr-empty').classList.toggle('hidden', ids.length > 0);

    ids.forEach((id, index) => {
      const item = byId.get(id);
      const card = cardById.get(id);
      const nature = commercialStatus(item);
      const kind = nature === 'sold' ? 'sold' : nature === 'offer' ? 'offer' : 'other';
      const row = document.createElement('div');
      row.className = `sel-item apr-item apr-item--${kind}${index >= max ? ' is-locked' : ''}${card && !card.eligible ? ' is-out' : ''}`;
      if (kind === 'sold' && item.sale?.verification === 'pending') row.classList.add('apr-item--pending');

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
      const head = document.createElement('div');
      head.className = 'apr-item__head';
      const tag = document.createElement('span');
      tag.className = `nature-tag nature-tag--${kind === 'sold' && item.sale?.verification === 'pending' ? 'pending' : kind}`;
      tag.textContent = kind === 'sold' ? (item.sale?.verification === 'pending' ? 'Vendido · pendente' : 'Vendido') : kind === 'offer' ? 'Anunciado' : 'Indisponível';
      const title = document.createElement('strong');
      title.textContent = buildClientTitle(item);
      head.append(tag, title);

      const meta = document.createElement('span');
      const area = Number(item.area) || 0;
      const price = kind === 'sold' ? Number(item.sale?.price) || 0 : Number(item.priceCurrent) || 0;
      meta.textContent = [
        price ? deps.formatCurrency(price) : (kind === 'sold' ? 'valor não confirmado' : 'sem preço'),
        price && area ? `${deps.formatCurrency(price / area)}/m²` : 'sem área',
        kind === 'sold' && item.sale?.date ? `venda ${item.sale.date.split('-').reverse().join('/')}` : '',
        item.neighborhood || item.city,
      ].filter(Boolean).join(' · ');
      const original = document.createElement('small');
      original.textContent = item.title;
      original.title = 'Título original (não aparece no laudo)';
      if (kind === 'offer' && card?.depreciationPct > 0 && price > 0) {
        const dep = document.createElement('div');
        dep.className = 'apr-item__dep';
        const depValue = document.createElement('strong');
        depValue.textContent = `${deps.formatCurrency(card.treatedPrice)}${card.treatedSqm ? ` · ${deps.formatCurrency(card.treatedSqm)}/m²` : ''}`;
        const depTag = document.createElement('span');
        depTag.textContent = `depreciado −${fmtPct(card.depreciationPct)}`;
        dep.append(depValue, depTag);
        meta.classList.add('apr-item__asked');
        meta.textContent = `Anunciado ${meta.textContent}`;
        info.append(head, dep, meta, original);
      } else {
        info.append(head, meta, original);
      }

      if (card && !card.eligible) {
        const out = document.createElement('small');
        out.className = 'apr-item__out';
        out.textContent = `Fora do cálculo: ${card.issues.join('; ')}`;
        info.appendChild(out);
      } else if (card?.warnings.length) {
        const warn = document.createElement('small');
        warn.className = 'apr-item__warn';
        warn.textContent = card.warnings.join('; ');
        info.appendChild(warn);
      }

      // Sem área o comparável fica fora da mediana do m²: permite completar aqui
      if (price > 0 && !(area > 0)) {
        const areaInput = document.createElement('input');
        areaInput.type = 'number';
        areaInput.min = '0';
        areaInput.step = '0.5';
        areaInput.className = 'sel-item__condo';
        areaInput.placeholder = 'Sem área: informe o m² para entrar no cálculo';
        areaInput.title = 'Área do imóvel (fica salva no imóvel)';
        areaInput.addEventListener('change', async () => {
          const value = Number(areaInput.value);
          if (!(value > 0)) return;
          await deps.saveArea(id, value);
          deps.showToast('Área salva no imóvel.', 'success');
          renderItems();
        });
        info.appendChild(areaInput);
      }

      if (openAdjust.has(id)) info.appendChild(adjustEditor(id));

      if (index >= max) {
        const lock = document.createElement('span');
        lock.className = 'sel-item__lock';
        lock.textContent = 'Premium';
        info.appendChild(lock);
      }

      const actions = document.createElement('div');
      actions.className = 'sel-item__actions';
      const isExcluded = excluded.has(id);
      const toggle = iconButton(isExcluded ? '↺' : '⊘', isExcluded ? 'Reincluir no cálculo' : 'Desconsiderar no cálculo (continua listado)', false, () => toggleExcluded(id));
      toggle.classList.toggle('is-active', isExcluded);
      const adjBtn = iconButton('±', 'Ajuste de homogeneização (com justificativa)', false, () => {
        if (openAdjust.has(id)) openAdjust.delete(id); else openAdjust.add(id);
        renderItems();
      });
      adjBtn.classList.toggle('is-active', Boolean(draft.adjustments?.[id]));
      actions.append(
        iconButton('↑', 'Subir', index === 0, () => move(index, -1)),
        iconButton('↓', 'Descer', index === ids.length - 1, () => move(index, 1)),
        toggle,
        adjBtn,
        iconButton('✕', 'Remover da avaliação', false, () => remove(id)),
      );

      row.append(code, thumb, info, actions);
      list.appendChild(row);
    });

    const soldN = ids.filter((id) => commercialStatus(byId.get(id)) === 'sold').length;
    const parts = [`${ids.length} comparáve${ids.length === 1 ? 'l' : 'is'}`, `${soldN} vendido${soldN === 1 ? '' : 's'}`, `${ids.length - soldN} outro${ids.length - soldN === 1 ? '' : 's'}`];
    if (model.excludedCount) parts.push(`${model.excludedCount} fora do cálculo`);
    if (missing) parts.push(`${missing} excluído(s) da base`);
    $('apr-count').textContent = parts.join(' · ');

    renderPlanNotice();

    const bulkCount = deps.getBulkSelectionIds().length;
    $('apr-add-bulk').textContent = `+ Selecionados (${bulkCount})`;
    $('apr-add-bulk').disabled = bulkCount === 0;
    $('apr-add-filtered').textContent = `+ Da lista filtrada (${deps.getFilteredItems().length})`;
    $('apr-add-sold').textContent = `+ Vendidos semelhantes (${similarSoldIds().length})`;
    renderSummary(model);
  }

  function renderPlanNotice() {
    const a = access();
    const text = $('apr-plan-notice-text');
    const n = APPRAISAL_FREE_LIMIT;
    const laudos = (k) => `${k} ${k === 1 ? 'laudo completo grátis' : 'laudos completos grátis'}`;
    $('apr-plan-notice').classList.toggle('hidden', a.mode === 'premium');
    $('apr-verify-cpf').classList.toggle('hidden', a.mode !== 'needs-cpf');
    $('apr-upgrade').classList.toggle('hidden', a.mode === 'reissue');
    if (!generating) $('apr-generate').textContent = a.mode === 'trial' ? 'Emitir laudo (usa 1 crédito)' : 'Gerar laudo';
    renderIssuedBar();
    switch (a.mode) {
      case 'reissue':
        text.textContent = `Laudo ${draft.issued.reportId} já emitido para este imóvel: reemitir não gasta crédito.`;
        break;
      case 'trial':
        text.textContent = `Você tem ${laudos(a.trial.remaining)}. A prévia usa até ${n} comparáveis; ao emitir, o laudo usa todos (com marca d'água).`;
        break;
      case 'needs-cpf':
        text.textContent = `Prévia com até ${n} comparáveis. Verifique seu CPF e ganhe ${laudos(a.trial.limit)}.`;
        break;
      case 'exhausted':
        text.textContent = `Você já usou os ${a.trial.limit} laudos grátis. Prévia com até ${n} comparáveis; assine o Premium para emitir sem limite.`;
        break;
      default:
        text.textContent = `Plano gratuito: prévia com até ${n} comparáveis. Entre com o Google e verifique seu CPF para ganhar laudos completos.`;
    }
  }

  /** Laudo já emitido para este imóvel: mostra o número e o botão de cancelar. */
  function renderIssuedBar() {
    const issued = issuedMatches(draft.issued, draft.subject) ? draft.issued : null;
    $('apr-issued').classList.toggle('hidden', !issued?.reportId || !deps.cancelReport);
    if (!issued?.reportId) return;
    const when = issued.issuedAt ? new Date(issued.issuedAt).toLocaleDateString('pt-BR') : '';
    $('apr-issued-text').textContent = `Laudo ${issued.reportId} emitido${when ? ` em ${when}` : ''}.`;
  }

  async function cancelIssued() {
    const issued = issuedMatches(draft.issued, draft.subject) ? draft.issued : null;
    if (!issued?.reportId) return;
    const reason = await deps.confirmDialog({
      title: 'Cancelar laudo',
      message: `Cancelar o laudo ${issued.reportId}?\n\n`
        + '• Quem ler o QR verá "Laudo cancelado: não deve ser considerado".\n'
        + '• Não é possível desfazer.\n'
        + (issued.kind === 'trial' ? '• O crédito gratuito usado não volta: emitir de novo usa outro crédito.\n' : '• Se gerar o laudo de novo, sai um número novo.\n'),
      confirmText: 'Cancelar laudo',
      cancelText: 'Voltar',
      input: 'Motivo (opcional)',
    });
    if (reason === null || reason === false) return;
    const btn = $('apr-cancel-report');
    btn.disabled = true;
    try {
      await deps.cancelReport(issued.reportId, reason);
      draft.issued = null;
      await save({ silent: true });
      deps.showToast(`Laudo ${issued.reportId} cancelado.`, 'success');
    } catch (error) {
      deps.showToast(error?.message || 'Não foi possível cancelar o laudo.', 'error');
    } finally {
      btn.disabled = false;
      renderPlanNotice();
    }
  }

  /** Só o que já está impresso no laudo vai para a página pública de verificação. */
  function publicReportData(model) {
    const v = model.valuation;
    const cut = (value, max) => String(value || '').trim().slice(0, max);
    return {
      title: cut(model.subject.title, 120),
      propertyType: cut(model.subject.propertyType, 40),
      neighborhood: cut(model.subject.neighborhood, 120),
      city: cut(model.subject.city, 120),
      area: model.subject.area > 0 ? Number(model.subject.area) : null,
      value: v.ok && v.marketValue > 0 ? Math.round(v.marketValue) : null,
      brokerName: cut(model.brokerName, 120),
      brokerCreci: cut(model.brokerCreci, 40),
      fingerprint: subjectFingerprint(draft.subject),
    };
  }

  function editionFor(issued) {
    if (!issued?.reportId) return null;
    return {
      kind: issued.kind,
      reportId: issued.reportId,
      issuedAt: issued.issuedAt,
      verifyUrl: VERIFY_BASE_URL + issued.reportId,
    };
  }

  async function registerIssue(model) {
    const result = await deps.issueReport({ reportId: newReportId(), pub: publicReportData(model) });
    draft.issued = {
      reportId: result.reportId,
      kind: result.kind,
      issuedAt: result.issuedAt,
      fingerprint: subjectFingerprint(draft.subject),
    };
    await save({ silent: true });
    return draft.issued;
  }

  function adjustEditor(id) {
    const wrap = document.createElement('div');
    wrap.className = 'apr-adjust';
    const current = draft.adjustments?.[id] || {};
    const factor = document.createElement('input');
    factor.type = 'number';
    factor.step = '0.01';
    factor.min = '0.5';
    factor.max = '1.5';
    factor.placeholder = 'Fator (ex.: 1,05)';
    factor.value = current.factor || '';
    const reason = document.createElement('input');
    reason.type = 'text';
    reason.maxLength = 200;
    reason.placeholder = 'Justificativa (obrigatória): ex.: andar alto, vista livre';
    reason.value = current.reason || '';
    const apply = () => {
      const f = Number(factor.value);
      if (!(f > 0) || f === 1) delete draft.adjustments[id];
      else draft.adjustments = { ...draft.adjustments, [id]: { factor: f, reason: reason.value.trim() } };
      scheduleSummary();
    };
    factor.addEventListener('change', apply);
    reason.addEventListener('change', apply);
    const help = document.createElement('small');
    help.textContent = 'Multiplica o valor unitário deste comparável. Sem justificativa, o ajuste é ignorado e o comparável sai do cálculo.';
    wrap.append(factor, reason, help);
    return wrap;
  }

  function iconButton(label, title, disabled, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'icon-btn';
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.disabled = disabled;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function toggleExcluded(id) {
    const set = new Set(draft.excludedIds || []);
    if (set.has(id)) set.delete(id); else set.add(id);
    draft.excludedIds = [...set];
    renderItems();
  }

  function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= draft.itemIds.length) return;
    [draft.itemIds[index], draft.itemIds[target]] = [draft.itemIds[target], draft.itemIds[index]];
    renderItems();
  }

  function remove(id) {
    draft.itemIds = draft.itemIds.filter((entry) => entry !== id);
    draft.excludedIds = (draft.excludedIds || []).filter((entry) => entry !== id);
    if (draft.adjustments) delete draft.adjustments[id];
    renderItems();
  }

  /** Vendas da base com mesmo tipo (e cidade, se informada) do avaliando. */
  function similarSoldIds() {
    const type = $('apr-type').value;
    const city = normalizeText($('apr-city').value);
    return deps.getItems()
      .filter((item) => commercialStatus(item) === 'sold')
      .filter((item) => !type || item.propertyType === type)
      .filter((item) => !city || normalizeText(item.city) === city)
      .map((item) => item.id);
  }

  function addIds(ids) {
    const known = new Set(draft.itemIds);
    const before = draft.itemIds.length;
    for (const id of ids) {
      if (known.has(id)) continue;
      known.add(id);
      draft.itemIds.push(id);
    }
    const { ids: unique, removed } = dedupeComparableIds(draft.itemIds, deps.getItems());
    draft.itemIds = unique;
    renderItems();
    if (removed) {
      deps.showToast(`${removed} anúncio${removed === 1 ? ' duplicado consolidado' : 's duplicados consolidados'} (mesmo imóvel; a venda registrada tem prioridade).`, 'info');
    }
    return draft.itemIds.length - before;
  }

  function loadDraft(id) {
    const found = appraisals.find((a) => a.id === id);
    draft = found ? upgradeDraft(found) : emptyDraft();
    draft.itemIds = dedupeComparableIds(draft.itemIds || [], deps.getItems()).ids;
    openAdjust.clear();
    fillForm();
    renderSaved();
    renderItems();
  }

  async function save({ silent = false } = {}) {
    readForm();
    const validIds = new Set(deps.getItems().map((item) => item.id));
    draft.itemIds = draft.itemIds.filter((id) => validIds.has(id));
    if (!draft.itemIds.length) {
      deps.showToast('Adicione ao menos um comparável à avaliação.', 'error');
      return false;
    }
    const now = new Date().toISOString();
    if (!draft.id) {
      draft.id = crypto.randomUUID();
      draft.createdAt = now;
    }
    draft.updatedAt = now;
    draft.engineVersion = ENGINE_VERSION;
    const { _wasLegacy, ...clean } = draft;
    const copy = structuredClone(clean);
    const index = appraisals.findIndex((a) => a.id === draft.id);
    if (index >= 0) appraisals[index] = copy;
    else appraisals.unshift(copy);
    try {
      await persist();
    } catch (error) {
      console.error(error);
      deps.showToast('Não foi possível salvar: espaço local cheio. Remova fotos de avaliações antigas.', 'error');
      return false;
    }
    draft._wasLegacy = false;
    fillForm();
    renderSaved();
    if (!silent) deps.showToast('Avaliação salva.', 'success');
    return true;
  }

  let generating = false;

  async function generate() {
    if (generating) return;
    generating = true;
    const btn = $('apr-generate');
    try {
      await generateInner(btn);
    } finally {
      generating = false;
      btn.disabled = false;
      renderPlanNotice();
    }
  }

  async function generateInner(btn) {
    if (!(await save({ silent: true }))) return;
    // Número já emitido mas cancelado pelo admin: não reaproveita (sairia
    // um PDF que a verificação mostra como cancelado). Emite um novo.
    if (draft.issued?.reportId && issuedMatches(draft.issued, draft.subject)
        && deps.isReportRevoked && await deps.isReportRevoked(draft.issued.reportId)) {
      deps.showToast(`O laudo ${draft.issued.reportId} foi cancelado. Será emitido um novo número.`, 'info');
      draft.issued = null;
      await save({ silent: true });
    }
    let a = access();
    let issued = issuedMatches(draft.issued, draft.subject) ? draft.issued : null;

    // Free verificado com crédito: confirma antes de gastar
    if (a.mode === 'trial') {
      const left = a.trial.remaining;
      const ok = await deps.confirmDialog({
        title: 'Emitir laudo completo',
        message: `Isto usa 1 dos seus ${left} laudo${left === 1 ? '' : 's'} grátis (restarão ${left - 1}). O laudo sai com todos os comparáveis, número de verificação e marca d'água do plano gratuito. Reemitir este mesmo imóvel depois não gasta outro crédito.`,
        confirmText: 'Usar 1 crédito',
      });
      if (!ok) return;
    }

    // Registra o laudo (gera o número) quando ainda não existe para este imóvel
    const needsIssue = a.mode === 'trial' || (a.mode === 'premium' && issued?.kind !== 'premium');
    if (needsIssue) {
      btn.disabled = true;
      btn.textContent = 'Emitindo…';
      try {
        const full = buildAppraisalModel({ appraisal: draft, items: deps.getItems(), plan: 'premium' });
        issued = await registerIssue(full);
      } catch (error) {
        console.error('[Radar] emissão do laudo', error);
        if (a.mode === 'trial') {
          deps.showToast(error?.message || 'Não foi possível usar o crédito agora. Tente de novo.', 'error');
          renderItems();
          return;
        }
        // Premium sem rede: o laudo sai normalmente, só sem número de verificação.
        issued = null;
        deps.showToast('Sem conexão: o laudo foi gerado sem número de verificação.', 'info');
      }
      a = access();
    }

    const full = a.mode === 'premium' || a.mode === 'reissue';
    const model = buildAppraisalModel({ appraisal: draft, items: deps.getItems(), plan: full ? 'premium' : 'free' });
    const stored = await chrome.storage.local.get(BRANDING_KEY);
    const branding = a.mode === 'premium' ? stored[BRANDING_KEY] || {} : {};
    const edition = model.canPrint ? editionFor(issued) : null;
    const html = buildAppraisalDocument({ model, branding, edition });
    await chrome.storage.local.set({ _clientPdfHtml: html });
    await chrome.tabs.create({ url: chrome.runtime.getURL('report/client.html') });
    renderItems();

    if (!model.canPrint) {
      deps.showToast(a.mode === 'needs-cpf'
        ? 'Prévia aberta. Verifique seu CPF para ganhar laudos completos grátis.'
        : 'Prévia do plano gratuito aberta. Para salvar o laudo, assine o Premium.', 'info');
    } else if (edition?.kind === 'trial' && needsIssue) {
      const left = deps.getTrial().remaining;
      deps.showToast(`Laudo ${edition.reportId} emitido. Resta${left === 1 ? '' : 'm'} ${left} laudo${left === 1 ? '' : 's'} grátis.`, 'success');
    } else if (!model.subject.area) {
      deps.showToast('Sem a área do imóvel avaliando, o valor usa a mediana dos valores totais. Informe a área para usar o m².', 'info');
    }
  }

  async function deleteCurrent() {
    if (!draft.id) return;
    const name = draft.subject?.label || draft.ownerName || draft.title || 'sem nome';
    const confirmed = await deps.confirmDialog({
      title: 'Excluir avaliação',
      message: `Excluir a avaliação "${name}"? Os comparáveis continuam na base.`,
      confirmText: 'Excluir',
    });
    if (!confirmed) return;
    appraisals = appraisals.filter((a) => a.id !== draft.id);
    await persist();
    loadDraft('');
    deps.showToast('Avaliação excluída.', 'success');
  }

  async function onPhotoSelected(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      deps.showToast('Use uma imagem JPG, PNG ou WEBP.', 'error');
      return;
    }
    try {
      draft.subject = { ...draft.subject, photo: await resizePhoto(file) };
      renderPhoto();
    } catch (error) {
      console.error(error);
      deps.showToast('Não foi possível ler a imagem.', 'error');
    }
  }

  function bind() {
    $('close-appraisal').addEventListener('click', close);
    $('apr-saved').addEventListener('change', (e) => loadDraft(e.target.value));
    $('apr-delete').addEventListener('click', deleteCurrent);
    $('apr-photo-input').addEventListener('change', onPhotoSelected);
    $('apr-photo-remove').addEventListener('click', () => {
      draft.subject = { ...draft.subject, photo: '' };
      renderPhoto();
    });
    $('apr-finding-add').addEventListener('click', () => addFinding());
    const quick = $('apr-findings-quick');
    for (const text of QUICK_FINDINGS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ghost-btn';
      chip.textContent = `+ ${text}`;
      chip.addEventListener('click', () => addFinding(text));
      quick.appendChild(chip);
    }
    $('apr-mode').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn) return;
      draft.mode = btn.dataset.mode;
      renderMode();
      renderItems();
    });
    $('apr-add-bulk').addEventListener('click', () => {
      const added = addIds(deps.getBulkSelectionIds());
      deps.showToast(`${added} comparáve${added === 1 ? 'l adicionado' : 'is adicionados'}.`, 'success');
    });
    $('apr-add-filtered').addEventListener('click', () => {
      const added = addIds(deps.getFilteredItems().map((item) => item.id));
      deps.showToast(`${added} comparáve${added === 1 ? 'l adicionado' : 'is adicionados'}.`, 'success');
    });
    $('apr-add-sold').addEventListener('click', () => {
      const ids = similarSoldIds();
      if (!ids.length) {
        deps.showToast('Nenhuma venda da base com o mesmo tipo/cidade. Registre vendas pelos cards ou em "+ Vendido".', 'info');
        return;
      }
      const added = addIds(ids);
      deps.showToast(`${added} venda${added === 1 ? ' adicionada' : 's adicionadas'}. Revise a semelhança de cada uma.`, 'success');
    });
    $('apr-factor-source').addEventListener('change', scheduleSummary);
    // Qualquer campo que mexe no cálculo atualiza o resumo
    for (const id of ['apr-area', 'apr-area-type', 'apr-type', 'apr-city', 'apr-asking', 'apr-min-sold', 'apr-window', 'apr-dispersion',
      'apr-min-pairs', 'apr-include-pending', 'apr-factor-manual', 'apr-target', 'apr-discount', 'apr-listing']) {
      $(id).addEventListener('input', scheduleSummary);
      $(id).addEventListener('change', scheduleSummary);
    }
    $('apr-save').addEventListener('click', () => save());
    $('apr-upgrade').addEventListener('click', () => deps.onUpgrade());
    $('apr-verify-cpf').addEventListener('click', () => deps.onVerifyCpf());
    $('apr-cancel-report').addEventListener('click', () => cancelIssued());
    $('apr-generate').addEventListener('click', generate);
  }

  function open(prefillIds = []) {
    deps.onOpen();
    $('appraisal-panel').classList.remove('hidden');
    if (prefillIds.length) {
      const added = addIds(prefillIds);
      if (added) deps.showToast(`${added} comparáve${added === 1 ? 'l adicionado' : 'is adicionados'}.`, 'success');
    } else {
      renderItems();
    }
    $('appraisal-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function close() {
    $('appraisal-panel').classList.add('hidden');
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

