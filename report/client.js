/* ═══════════════════════════════════════════════════════════
   report/client.js — visualizador do PDF (Seleção / PDF Cliente)
   Lê o HTML gerado no side panel e mostra num iframe srcdoc, onde
   window.print() imprime só o documento.
   Script externo: a CSP do Manifest V3 bloqueia <script> inline.
   ═══════════════════════════════════════════════════════════ */

import { MERCADO_PAGO_FALLBACK_URL } from '../firebase/config.js';

const STORAGE_KEY = '_clientPdfHtml';

function showError(title, detail) {
  const box = document.createElement('div');
  box.className = 'error';
  const strong = document.createElement('strong');
  strong.textContent = title;
  box.append(strong, document.createTextNode(detail));
  document.body.replaceChildren(box);
}

async function closeTab() {
  // window.close() não fecha abas abertas por chrome.tabs.create
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id) { await chrome.tabs.remove(tab.id); return; }
  } catch { /* segue para o fallback */ }
  window.close();
}

async function init() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const html = stored[STORAGE_KEY] || null;
  await chrome.storage.local.remove(STORAGE_KEY);

  if (!html) {
    showError('Relatório não encontrado.', 'Feche esta aba e gere o relatório novamente no Radar de Imóveis.');
    return;
  }

  const iframe = document.createElement('iframe');
  iframe.addEventListener('load', () => {
    const doc = iframe.contentDocument;
    if (doc?.title) document.title = doc.title;
    // Botões do documento (onclick inline também é bloqueado dentro do srcdoc)
    doc?.querySelectorAll('[data-radar-action="print"], [onclick*="print"]').forEach((btn) => {
      btn.addEventListener('click', () => iframe.contentWindow.print());
    });
    doc?.querySelectorAll('[data-radar-action="close"], [onclick*="close"]').forEach((btn) => {
      btn.addEventListener('click', closeTab);
    });
    // Plano gratuito: "Salvar PDF" e o bloco bloqueado levam à assinatura
    doc?.querySelectorAll('[data-radar-action="upgrade"]').forEach((btn) => {
      btn.addEventListener('click', () => chrome.tabs.create({ url: MERCADO_PAGO_FALLBACK_URL }));
    });
  });
  iframe.srcdoc = html;
  document.body.replaceChildren(iframe);
}

init().catch((err) => showError('Erro ao carregar relatório.', err?.message || String(err)));
