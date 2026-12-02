/**
 * Autenticação Google sem SDK (Cloudflare Workers / WebCrypto).
 *
 *  - serviceAccountToken(): access token OAuth da conta de serviço do
 *    Firebase, para o Worker ler/gravar o Firestore. Esse token IGNORA as
 *    regras do Firestore (como o Admin SDK) — por isso o JSON da conta de
 *    serviço só existe como segredo do Worker.
 *  - verifyIdToken(): valida o idToken do Firebase Auth que a extensão e o
 *    painel admin mandam no header Authorization.
 */

const enc = new TextEncoder();

export function b64urlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const jsonB64 = (obj) => b64urlEncode(enc.encode(JSON.stringify(obj)));
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

function pemToDer(pem) {
  const body = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return b64urlDecode(body.replace(/\+/g, '-').replace(/\//g, '_'));
}

/** Assina um JWT RS256 com uma chave PKCS#8 em PEM. */
export async function signJwt(payload, privateKeyPem) {
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(privateKeyPem), RS256, false, ['sign']);
  const unsigned = `${jsonB64({ alg: 'RS256', typ: 'JWT' })}.${jsonB64(payload)}`;
  const sig = await crypto.subtle.sign(RS256, key, enc.encode(unsigned));
  return `${unsigned}.${b64urlEncode(sig)}`;
}

let cachedToken = null; // { token, exp }

export async function serviceAccountToken(serviceAccountJson, fetchImpl = fetch) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.token;

  const sa = typeof serviceAccountJson === 'string' ? JSON.parse(serviceAccountJson) : serviceAccountJson;
  if (!sa?.client_email || !sa?.private_key) throw new Error('FIREBASE_SERVICE_ACCOUNT inválido');

  const assertion = await signJwt({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }, sa.private_key);

  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${assertion}`,
  });
  if (!res.ok) throw new Error(`token Google HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  cachedToken = { token: data.access_token, exp: now + (data.expires_in || 3600) };
  return cachedToken.token;
}

// ── idToken do Firebase Auth ────────────────────────────────────

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let cachedJwks = null; // { keys, exp }

async function firebaseJwks(fetchImpl) {
  if (cachedJwks && cachedJwks.exp > Date.now()) return cachedJwks.keys;
  const res = await fetchImpl(JWKS_URL);
  if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`);
  const maxAge = Number((res.headers.get('cache-control') || '').match(/max-age=(\d+)/)?.[1] || 3600);
  const { keys } = await res.json();
  cachedJwks = { keys, exp: Date.now() + maxAge * 1000 };
  return keys;
}

export function resetCaches() {
  cachedToken = null;
  cachedJwks = null;
}

/**
 * Valida um idToken do Firebase. Retorna { uid, email } ou lança erro.
 * Opções de teste: { fetchImpl, jwks, now }.
 */
export async function verifyIdToken(idToken, projectId, opts = {}) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('token malformado');
  const [h, p, s] = parts;
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));

  if (header.alg !== 'RS256') throw new Error('alg inválido');
  const keys = opts.jwks || await firebaseJwks(opts.fetchImpl || fetch);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('kid desconhecido');

  const key = await crypto.subtle.importKey('jwk', jwk, RS256, false, ['verify']);
  const ok = await crypto.subtle.verify(RS256, key, b64urlDecode(s), enc.encode(`${h}.${p}`));
  if (!ok) throw new Error('assinatura inválida');

  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (payload.aud !== projectId) throw new Error('aud inválido');
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('iss inválido');
  if (!payload.sub) throw new Error('sub vazio');
  if (!(payload.exp > now)) throw new Error('token expirado');
  if (payload.iat > now + 300) throw new Error('iat no futuro');

  return { uid: payload.sub, email: payload.email || '' };
}
