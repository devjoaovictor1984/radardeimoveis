/* ═══════════════════════════════════════════════════════════
   report/qr.js — QR code em SVG (sem rede, sem código remoto)
   ═══════════════════════════════════════════════════════════ */

import qrcode from './vendor/qrcode.js';

/**
 * SVG escalável do QR code de `text` (nível de correção M).
 * Retorna '' se o texto não couber (não deve acontecer com URLs curtas).
 */
export function qrSvg(text, { cellSize = 4, margin = 0, title = '' } = {}) {
  try {
    const qr = qrcode(0, 'M');
    qr.addData(String(text));
    qr.make();
    return qr.createSvgTag({ cellSize, margin, scalable: true, title: title || undefined });
  } catch (err) {
    console.warn('[Radar] QR code não gerado', err);
    return '';
  }
}
