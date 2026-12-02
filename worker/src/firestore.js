/**
 * Cliente mínimo do Firestore REST para o Worker.
 * Interface usada por store.js (e simulada nos testes):
 *   get(path)                       → { exists, data, updateTime }
 *   patch(path, data, precondition) → grava; null em data = apagar o campo
 *   query(collection, field, op, value, limit) → [{ id, data }]
 *   list(collection)                → [{ id, data }]
 *   delete(path)
 * `precondition`: { updateTime } ou { exists: false } — concorrência otimista.
 * Erro de precondição lança um Error com .conflict = true.
 */

export function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === 'object') return { mapValue: { fields: encodeFields(v) } };
  return { stringValue: String(v) };
}

export function encodeFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = encodeValue(v);
  return out;
}

export function decodeValue(v = {}) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('referenceValue' in v) return v.referenceValue;
  if ('geoPointValue' in v) return v.geoPointValue;
  return null;
}

export function decodeFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) out[k] = decodeValue(v);
  return out;
}

/** Monta o corpo de um PATCH: campos com null entram só na máscara (= apagar). */
export function buildPatch(data) {
  const fields = {};
  const mask = [];
  for (const [k, v] of Object.entries(data)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`campo inválido: ${k}`);
    mask.push(k);
    if (v !== null && v !== undefined) fields[k] = encodeValue(v);
  }
  return { fields, mask };
}

export function createFirestore({ projectId, getToken, fetchImpl = fetch }) {
  const root = `projects/${projectId}/databases/(default)/documents`;
  const base = `https://firestore.googleapis.com/v1/${root}`;

  async function call(method, url, body) {
    const token = await getToken();
    const res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const err = new Error(`Firestore ${method} HTTP ${res.status} ${text.slice(0, 300)}`);
      err.conflict = res.status === 409 || /FAILED_PRECONDITION|ALREADY_EXISTS|NOT_FOUND/.test(text);
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  const docUrl = (path) => `${base}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const idOf = (name) => name.split('/').pop();

  return {
    async get(path) {
      const doc = await call('GET', docUrl(path));
      if (!doc) return { exists: false, data: {}, updateTime: null };
      return { exists: true, data: decodeFields(doc.fields), updateTime: doc.updateTime };
    },

    async patch(path, data, precondition) {
      const { fields, mask } = buildPatch(data);
      const params = mask.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`);
      if (precondition?.updateTime) params.push(`currentDocument.updateTime=${encodeURIComponent(precondition.updateTime)}`);
      else if (precondition?.exists === false) params.push('currentDocument.exists=false');
      return call('PATCH', `${docUrl(path)}?${params.join('&')}`, { fields });
    },

    async query(collection, field, op, value, limit = 0) {
      const structuredQuery = {
        from: [{ collectionId: collection }],
        where: { fieldFilter: { field: { fieldPath: field }, op, value: encodeValue(value) } },
      };
      if (limit) structuredQuery.limit = limit;
      const rows = await call('POST', `${base}:runQuery`, { structuredQuery });
      return (rows || []).filter((r) => r.document).map((r) => ({
        id: idOf(r.document.name),
        data: decodeFields(r.document.fields),
      }));
    },

    async list(collection) {
      const rows = await call('POST', `${base}:runQuery`, { structuredQuery: { from: [{ collectionId: collection }] } });
      return (rows || []).filter((r) => r.document).map((r) => ({
        id: idOf(r.document.name),
        data: decodeFields(r.document.fields),
      }));
    },

    async delete(path) {
      await call('DELETE', docUrl(path));
    },
  };
}
