import { describe, it, expect, beforeEach } from 'vitest';
import { webcrypto } from 'node:crypto';
import { signJwt, verifyIdToken, b64urlEncode, resetCaches } from '../worker/src/google.js';
import { buildPatch, decodeFields, encodeFields } from '../worker/src/firestore.js';
import { applyEventToUser, applyAdminModeToUser, findUser, consumePending, savePending } from '../worker/src/store.js';

const PROJECT = 'radar-de-imoveis';

async function rsaPair() {
  const kp = await webcrypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  );
  const pkcs8 = new Uint8Array(await webcrypto.subtle.exportKey('pkcs8', kp.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(pkcs8).toString('base64')}\n-----END PRIVATE KEY-----\n`;
  const jwk = { ...(await webcrypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  return { pem, jwk };
}

// signJwt sempre usa { alg, typ }; para testar o kid, monta o token à mão.
async function firebaseToken(pem, payload) {
  const enc = new TextEncoder();
  const h = b64urlEncode(enc.encode(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })));
  const p = b64urlEncode(enc.encode(JSON.stringify(payload)));
  const der = Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
  const key = await webcrypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64urlEncode(new Uint8Array(sig))}`;
}

describe('verifyIdToken (Firebase Auth no Worker)', () => {
  let keys;
  const now = Date.parse('2026-12-02T12:00:00Z');
  const sec = Math.floor(now / 1000);
  const good = { aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, sub: 'uid1', email: 'a@b.com', iat: sec - 10, exp: sec + 3600 };

  beforeEach(async () => { resetCaches(); keys = await rsaPair(); });

  it('aceita um token válido', async () => {
    const t = await firebaseToken(keys.pem, good);
    expect(await verifyIdToken(t, PROJECT, { jwks: [keys.jwk], now })).toEqual({ uid: 'uid1', email: 'a@b.com' });
  });

  it('recusa token de outro projeto, expirado ou com assinatura trocada', async () => {
    await expect(verifyIdToken(await firebaseToken(keys.pem, { ...good, aud: 'outro' }), PROJECT, { jwks: [keys.jwk], now })).rejects.toThrow(/aud/);
    await expect(verifyIdToken(await firebaseToken(keys.pem, { ...good, exp: sec - 1 }), PROJECT, { jwks: [keys.jwk], now })).rejects.toThrow(/expirado/);
    const other = await rsaPair();
    await expect(verifyIdToken(await firebaseToken(other.pem, good), PROJECT, { jwks: [keys.jwk], now })).rejects.toThrow(/assinatura/);
  });

  it('signJwt gera JWT RS256 verificável', async () => {
    const t = await signJwt({ hello: 'x' }, keys.pem);
    expect(t.split('.')).toHaveLength(3);
  });
});

describe('Firestore REST', () => {
  it('null no patch vira "apagar campo" (só na máscara)', () => {
    expect(buildPatch({ plan: 'premium', planOverride: null })).toEqual({
      fields: { plan: { stringValue: 'premium' } },
      mask: ['plan', 'planOverride'],
    });
  });

  it('recusa nome de campo perigoso', () => {
    expect(() => buildPatch({ 'a.b': 1 })).toThrow();
  });

  it('codifica e decodifica ida e volta', () => {
    const data = { s: 'x', n: 3, d: 1.5, b: true, z: null, m: { k: 'v' }, a: [1, 'y'] };
    expect(decodeFields(encodeFields(data))).toEqual(data);
  });
});

// Firestore em memória com updateTime, para testar a concorrência otimista.
function fakeFs(initial = {}) {
  const docs = new Map(Object.entries(initial).map(([k, v]) => [k, { data: { ...v }, t: 1 }]));
  let clock = 1;
  const fs = {
    docs,
    beforePatch: null,
    async get(path) {
      const d = docs.get(path);
      return d ? { exists: true, data: { ...d.data }, updateTime: String(d.t) } : { exists: false, data: {}, updateTime: null };
    },
    async patch(path, data, pre) {
      if (fs.beforePatch) { const f = fs.beforePatch; fs.beforePatch = null; await f(); }
      const d = docs.get(path);
      if (pre?.exists === false && d) throw Object.assign(new Error('exists'), { conflict: true });
      if (pre?.updateTime && (!d || String(d.t) !== pre.updateTime)) throw Object.assign(new Error('precondition'), { conflict: true });
      const next = { ...(d?.data || {}) };
      for (const [k, v] of Object.entries(data)) { if (v === null) delete next[k]; else next[k] = v; }
      clock += 1;
      docs.set(path, { data: next, t: clock });
    },
    async query(collection, field, op, value) {
      return [...docs.entries()]
        .filter(([k, d]) => k.startsWith(`${collection}/`) && (op === 'EQUAL' ? d.data[field] === value : d.data[field] > value))
        .map(([k, d]) => ({ id: k.split('/')[1], data: { ...d.data } }));
    },
    async delete(path) { docs.delete(path); },
  };
  return fs;
}

describe('store (Worker)', () => {
  const now = Date.parse('2026-12-02T12:00:00Z');
  const next = new Date(now + 20 * 86400000).toISOString();

  it('pagou → premium; parou → free', async () => {
    const fs = fakeFs({ 'users/u1': { email: 'a@b.com', plan: 'free' } });
    await applyEventToUser(fs, 'u1', { status: 'authorized', preapprovalId: 'P1', nextPaymentAt: next }, now);
    expect(fs.docs.get('users/u1').data).toMatchObject({ plan: 'premium', mpStatus: 'authorized', mpPreapprovalId: 'P1' });
    await applyEventToUser(fs, 'u1', { status: 'cancelled', preapprovalId: 'P1', nextPaymentAt: null }, now);
    expect(fs.docs.get('users/u1').data.plan).toBe('free');
  });

  it('repete a gravação quando outro processo grava no meio', async () => {
    const fs = fakeFs({ 'users/u1': { plan: 'free' } });
    fs.beforePatch = async () => { await fs.patch('users/u1', { lastSeenAt: 'agora' }); };
    await applyEventToUser(fs, 'u1', { status: 'authorized', preapprovalId: 'P1', nextPaymentAt: next }, now);
    expect(fs.docs.get('users/u1').data).toMatchObject({ plan: 'premium', lastSeenAt: 'agora' });
  });

  it('admin fixa free e depois volta para auto', async () => {
    const fs = fakeFs({ 'users/u1': { plan: 'premium', mpStatus: 'authorized', mpNextPaymentAt: next, mpPreapprovalId: 'P1' } });
    await applyAdminModeToUser(fs, 'u1', 'free', 'admin@x.com', now);
    expect(fs.docs.get('users/u1').data).toMatchObject({ plan: 'free', planOverride: 'free', planOverrideBy: 'admin@x.com' });
    await applyAdminModeToUser(fs, 'u1', 'auto', 'admin@x.com', now);
    const d = fs.docs.get('users/u1').data;
    expect(d.plan).toBe('premium');
    expect(d).not.toHaveProperty('planOverride');
    expect(d).not.toHaveProperty('planOverrideBy');
  });

  it('acha a conta pelo e-mail do pagador já vinculado', async () => {
    const fs = fakeFs({ 'users/u1': { email: 'google@x.com', mpPayerEmail: 'mp@x.com' } });
    expect((await findUser(fs, { email: 'MP@x.com' })).uid).toBe('u1');
  });

  it('pagamento órfão vai para mp_pending e é consumido uma vez', async () => {
    const fs = fakeFs();
    await savePending(fs, 'Orfao@x.com', { status: 'authorized', preapprovalId: 'P9' }, { type: 'subscription_preapproval', id: 'P9' });
    expect(fs.docs.get('mp_pending/orfao@x.com').data).toMatchObject({ status: 'authorized', preapprovalId: 'P9' });
    expect((await consumePending(fs, 'orfao@x.com')).status).toBe('authorized');
    expect(await consumePending(fs, 'orfao@x.com')).toBeNull();
  });
});
