/* ================================================================
   shared/verify.js — decide o resultado da verificação de um anúncio

   Os portais tratam anúncio retirado de jeitos diferentes: alguns
   mostram "não encontrado", outros redirecionam para a busca, outros
   ficam na mesma URL sem o anúncio. Errar aqui custa caro (tirar da
   análise um imóvel que está no ar), então:
   - certeza (página diz que saiu / redirecionou para outra página) → removed
   - dúvida (mesma URL, sem anúncio) → suspect; na 2ª vez seguida → removed
   - bloqueio/captcha/layout desconhecido → error (não muda nada)
================================================================ */

/** Mesma página do anúncio? Compara host (sem www) + caminho, ignora query e barra final. */
export function samePage(a, b) {
  try {
    const ua = new URL(a); const ub = new URL(b);
    const host = (u) => u.hostname.toLowerCase().replace(/^www\./, '');
    const path = (u) => decodeURIComponent(u.pathname).replace(/\/+$/, '').toLowerCase();
    return host(ua) === host(ub) && path(ua) === path(ub);
  } catch {
    return String(a || '') === String(b || '');
  }
}

const AUTH_OR_CHALLENGE = /(login|signin|sign-in|entrar|auth|captcha|challenge|cdn-cgi|verifica)/i;

/**
 * @param {{ originalUrl: string, finalUrl?: string, scan?: { price?: number,
 *   isRemoved?: boolean, isIndividual?: boolean, isBlocked?: boolean } | null,
 *   prevMisses?: number }} input
 * @returns {{ outcome: 'price'|'removed'|'suspect'|'error', reason: string, price?: number }}
 */
export function classifyVerification({ originalUrl, finalUrl = '', scan = null, prevMisses = 0 }) {
  const redirected = Boolean(finalUrl) && !samePage(originalUrl, finalUrl);
  const toAuth = redirected && AUTH_OR_CHALLENGE.test(finalUrl);

  if (scan?.isBlocked || toAuth) return { outcome: 'error', reason: 'bloqueado' };
  if (scan?.isRemoved) return { outcome: 'removed', reason: 'pagina-indisponivel' };

  const price = Number(scan?.price) || 0;
  // Página de anúncio com preço: está no ar. Vale mesmo com redirecionamento,
  // porque os portais trocam subdomínio e slug do link sem tirar o anúncio.
  if (scan?.isIndividual && price > 0) return { outcome: 'price', reason: 'ok', price };

  if (redirected && !scan?.isIndividual) return { outcome: 'removed', reason: 'redirecionado' };

  if (scan && !scan.isIndividual) {
    return prevMisses >= 1
      ? { outcome: 'removed', reason: 'nao-encontrado-2x' }
      : { outcome: 'suspect', reason: 'nao-encontrado' };
  }

  return { outcome: 'error', reason: scan ? 'sem-preco' : 'sem-resposta' };
}

export const REMOVAL_REASON_LABELS = {
  'pagina-indisponivel': 'o portal informa que o anúncio não está mais disponível',
  redirecionado: 'o link agora leva para outra página do portal',
  'nao-encontrado-2x': 'o anúncio não apareceu em duas verificações seguidas',
};
