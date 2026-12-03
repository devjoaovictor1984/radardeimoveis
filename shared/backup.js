/**
 * Backup JSON: seleções para cliente, avaliações salvas e marca.
 *
 * Ao importar, um imóvel do backup pode casar com um imóvel que já está
 * na base com outro id (mesmo link). Seleções e avaliações guardam ids de
 * imóveis, então os ids são traduzidos pelo mapa "id do backup → id na
 * base" antes de mesclar. A mescla segue a regra dos imóveis: nada da
 * base atual é apagado; o mesmo documento (mesmo id) fica com a versão de
 * updatedAt mais recente.
 */

const mapId = (id, idMap) => (idMap && idMap.has(id) ? idMap.get(id) : id);

function remapIds(list, idMap) {
  if (!Array.isArray(list)) return list;
  return [...new Set(list.map((id) => mapId(id, idMap)))];
}

function remapKeys(obj, idMap) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = {};
  for (const [key, value] of Object.entries(obj)) out[mapId(key, idMap)] = value;
  return out;
}

/** Troca, num documento salvo, os ids de imóveis do backup pelos ids da base. */
export function remapSavedDoc(doc, idMap) {
  if (!doc || typeof doc !== 'object') return doc;
  const out = { ...doc };
  if ('itemIds' in out) out.itemIds = remapIds(out.itemIds, idMap);
  if ('excludedIds' in out) out.excludedIds = remapIds(out.excludedIds, idMap);
  if ('notes' in out) out.notes = remapKeys(out.notes, idMap);
  if ('adjustments' in out) out.adjustments = remapKeys(out.adjustments, idMap);
  return out;
}

/**
 * Mescla seleções ou avaliações do backup com as da base.
 * @returns {{ docs: object[], added: number, updated: number }}
 */
export function mergeSavedDocs(current, incoming, idMap) {
  const docs = Array.isArray(current) ? [...current] : [];
  let added = 0;
  let updated = 0;
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    if (!raw || typeof raw !== 'object' || !raw.id) continue;
    const doc = remapSavedDoc(raw, idMap);
    const idx = docs.findIndex((d) => d?.id === doc.id);
    if (idx < 0) {
      docs.push(doc);
      added += 1;
    } else if (String(doc.updatedAt || '') > String(docs[idx].updatedAt || '')) {
      docs[idx] = doc;
      updated += 1;
    }
  }
  return { docs, added, updated };
}

const hasBranding = (b) => Boolean(b && (b.logoBase64 || b.companyName));

/** A marca do backup só entra se a base ainda não tem marca configurada. */
export function mergeBranding(current, incoming) {
  if (hasBranding(current) || !hasBranding(incoming)) return null;
  return { logoBase64: incoming.logoBase64 || '', companyName: incoming.companyName || '' };
}
