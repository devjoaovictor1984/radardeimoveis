/* ═══════════════════════════════════════════════════════════
   shared/property.js — modelo único do imóvel
   Fonte da verdade da normalização, usada pelo service worker,
   side panel e relatórios. SEM dependências de DOM ou chrome.*.

   Antes existiam 4 cópias de normalizeItem com listas fixas de
   campos: qualquer campo novo era descartado silenciosamente por
   uma delas. Aqui os campos desconhecidos são preservados.
   ═══════════════════════════════════════════════════════════ */

export const PROPERTY_TYPE_LABELS = {
  apartamento: 'Apartamento',
  casa: 'Casa',
  sobrado: 'Sobrado',
  cobertura: 'Cobertura',
  kitnet: 'Kitnet / Studio',
  terreno: 'Terreno',
  comercial: 'Comercial',
  rural: 'Rural',
};

const BR_STATES = new Set([
  'acre', 'alagoas', 'amapa', 'amazonas', 'bahia', 'ceara', 'distrito federal', 'espirito santo',
  'goias', 'maranhao', 'mato grosso', 'mato grosso do sul', 'minas gerais', 'para', 'paraiba',
  'parana', 'pernambuco', 'piaui', 'rio de janeiro', 'rio grande do norte', 'rio grande do sul',
  'rondonia', 'roraima', 'santa catarina', 'sao paulo', 'sergipe', 'tocantins',
]);

export function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeStoredUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    url.hash = '';
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    url.hostname = url.hostname.toLowerCase();
    return url.toString();
  } catch {
    return raw;
  }
}

export function sameComparableUrl(left, right) {
  return Boolean(normalizeStoredUrl(left)) && normalizeStoredUrl(left) === normalizeStoredUrl(right);
}

function toCount(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  const match = String(value).match(/\d+/);
  return match ? Number(match[0]) : 0;
}

function parseCount(normalized, pattern) {
  const match = normalized.match(pattern);
  return match ? Number(match[1]) : 0;
}

function parseMoneyBR(value) {
  const digits = String(value || '').replace(/[^\d,]/g, '').replace(/,\d{1,2}$/, '').replace(/,/g, '');
  const n = Number(digits);
  return Number.isFinite(n) ? n : 0;
}

/** Tipo do imóvel a partir de um texto livre (título, descrição do card, tipologia). */
export function inferPropertyType(...sources) {
  for (const source of sources) {
    const t = normalizeText(source);
    if (!t) continue;
    if (/\bcobertura/.test(t)) return 'cobertura';
    if (/\b(kitnet|kitinete|quitinete|studio|estudio|loft)\b/.test(t)) return 'kitnet';
    if (/\bsobrado/.test(t)) return 'sobrado';
    if (/\b(apartamento|apto|flat)\b/.test(t)) return 'apartamento';
    if (/\b(casa|casas|residencia)\b/.test(t)) return 'casa';
    if (/\b(terreno|lote|loteamento)\b/.test(t)) return 'terreno';
    if (/\b(sala|loja|galpao|barracao|ponto comercial|predio|comercial|consultorio)\b/.test(t)) return 'comercial';
    if (/\b(fazenda|sitio|chacara|rural|haras)\b/.test(t)) return 'rural';
  }
  return '';
}

// ── Nome do condomínio/edifício ───────────────────────────────
// Não confundir com groupKey (conjunto comparável), que é um rótulo do corretor.
const CONDO_PREFIX = /(?:^|[\s,·|(])(condom[ií]nio|cond\.|residencial|res\.|edif[ií]cio|ed\.|villaggio|villagio|village|spazio|reserva)\s+/gi;
const CONDO_SKIP = new Set(['fechado', 'fechados', 'horizontal', 'vertical', 'clube', 'de', 'do', 'da', 'dos', 'das', 'alto', 'padrao', 'luxo']);
const CONDO_STOP = new Set([
  'com', 'e', 'em', 'no', 'na', 'nos', 'nas', 'para', 'a', 'ao', 'as', 'os', 'o', 'venda', 'vende', 'vendo', 'aluguel',
  'apto', 'apartamento', 'apartamentos', 'casa', 'casas', 'sobrado', 'cobertura', 'quarto', 'quartos', 'suite', 'suites',
  'andar', 'codigo', 'cod', 'proximo', 'perto', 'lindo', 'linda', 'otimo', 'otima', 'oportunidade', 'r', 'mobiliado',
  'reformado', 'novo', 'nova', 'pronto', 'sol', 'frente', 'fundos', 'lazer', 'completo', 'cuiaba', 'mt',
]);
const NAME_CONNECTORS = new Set(['de', 'do', 'da', 'dos', 'das', 'e']);

function titleCaseName(words) {
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (index > 0 && NAME_CONNECTORS.has(normalizeText(lower))) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

/** Nome do condomínio/edifício citado no texto ("Condomínio Florais Itália", "Residencial Chapada Pantanal"). */
export function inferCondoName(...sources) {
  for (const source of sources) {
    const text = String(source || '');
    CONDO_PREFIX.lastIndex = 0;
    let match;
    while ((match = CONDO_PREFIX.exec(text))) {
      const prefix = match[1];
      const rest = text.slice(match.index + match[0].length).split(/[,.;:|()!?/\n–—]|\s-\s|R\$/)[0];
      const words = [];
      for (const raw of rest.split(/\s+/).filter(Boolean)) {
        const key = normalizeText(raw);
        if (!words.length && CONDO_SKIP.has(key)) continue;
        if (CONDO_STOP.has(key) || /\d+\s*m/i.test(raw) || words.length >= 5) break;
        words.push(raw);
      }
      while (words.length && NAME_CONNECTORS.has(normalizeText(words.at(-1)))) words.pop();
      if (!words.some((word) => normalizeText(word).length >= 3)) continue;
      // "Condomínio" é só o tipo; "Residencial"/"Edifício" costumam fazer parte do nome
      const keepPrefix = !/^(condom[ií]nio|cond\.)$/i.test(prefix);
      const expanded = prefix.replace(/^res\.$/i, 'Residencial').replace(/^ed\.$/i, 'Edifício');
      return titleCaseName(keepPrefix ? [expanded, ...words] : words);
    }
  }
  return '';
}

function cleanPlace(value) {
  return String(value || '')
    .replace(/\s*[/-]\s*[A-Z]{2}\s*$/, '')   // "Cuiabá/MT", "Cuiabá - MT"
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Separa bairro e cidade do texto de localização salvo por cada portal.
 *   OLX:            "Cuiabá, Despraiado"                    (cidade, bairro)
 *   Viva Real/ZAP:  "Santa Cruz, Cuiabá · Avenida Santa Cruz" (bairro, cidade · rua)
 *   Chaves na Mão:  "Areão, Cuiabá/MT"                      (bairro, cidade/UF)
 *   ImovelWeb:      "Rua X · Quilombo, Cuiabá"               (rua · bairro, cidade)
 */
export function parseLocation(location, portal = '') {
  const segments = String(location || '').split(' · ').map((s) => s.trim()).filter(Boolean);
  if (!segments.length) return { neighborhood: '', city: '' };

  const segment = portal === 'imovelweb'
    ? (segments.find((s) => s.includes(',')) || segments.at(-1))
    : (segments.find((s) => s.includes(',')) || segments[0]);

  const parts = segment.split(',').map(cleanPlace).filter(Boolean);
  if (parts.length < 2) return { neighborhood: parts[0] || '', city: '' };

  let [first, second] = parts;
  let neighborhood = portal === 'olx' ? second : first;
  let city = portal === 'olx' ? first : second;
  if (BR_STATES.has(normalizeText(city))) { city = portal === 'olx' ? city : first; neighborhood = ''; }
  if (BR_STATES.has(normalizeText(neighborhood))) neighborhood = '';
  if (normalizeText(neighborhood) === normalizeText(city)) neighborhood = '';
  return { neighborhood, city };
}

/**
 * Deriva campos estruturados a partir dos textos já salvos (título, tipologia, notas).
 * Só preenche o que estiver vazio — valores explícitos da captura sempre vencem.
 * Permite que imóveis capturados antes desta versão ganhem filtros sem recaptura.
 */
export function enrichProperty(item) {
  const text = normalizeText(`${item.typology || ''} | ${item.notes || ''} | ${item.title || ''} | ${item.tagline || ''}`);
  const notes = String(item.notes || '');
  const out = {};

  out.bedrooms = toCount(item.bedrooms) || parseCount(text, /(\d+)\s*(?:quartos?|qtos?|dormitorios?|dorms?)\b/);
  out.bathrooms = toCount(item.bathrooms) || parseCount(text, /(\d+)\s*(?:banheiros?|ban\.|wc)/);
  out.parking = toCount(item.parking) || parseCount(text, /(\d+)\s*(?:vagas?|garagens?)\b/);
  out.propertyType = PROPERTY_TYPE_LABELS[item.propertyType]
    ? item.propertyType
    // URL entra antes das notas: os portais põem o tipo no caminho (/casa-a-venda-…)
    : inferPropertyType(item.typology, item.title, item.url, item.notes);

  const parsed = parseLocation(item.location, item.portal);
  out.neighborhood = String(item.neighborhood || '').trim() || parsed.neighborhood;
  out.city = String(item.city || '').trim() || parsed.city;

  out.condoName = String(item.condoName || '').trim()
    || inferCondoName(item.title, item.location, item.typology, item.tagline, notes.replace(/Condom[ií]nio:?\s*R\$[^\n]*/gi, ''));

  out.imageUrl = String(item.imageUrl || '').trim() || (notes.match(/Imagem:\s*(https?:\/\/\S+)/)?.[1] || '');
  out.advertiserName = String(item.advertiserName || '').trim() || (notes.match(/Anunciante:\s*(.+)/)?.[1] || '').trim();

  const condoMatch = notes.match(/Condom[ií]nio:?\s*R\$\s*([\d.,]+)/i);
  out.condoFee = Number(item.condoFee) > 0 ? Number(item.condoFee) : (condoMatch ? parseMoneyBR(condoMatch[1]) : 0);

  return out;
}

/**
 * Normaliza um imóvel. Preserva campos desconhecidos (…item) para que
 * nenhuma camada descarte dados novos.
 * @param {object} item
 * @param {{ generateId?: boolean, defaultRecordDate?: string, normalizeUrl?: boolean }} options
 */
export function normalizeProperty(item = {}, options = {}) {
  const { generateId = true, defaultRecordDate, normalizeUrl = false } = options;
  const now = new Date().toISOString();
  const price = Number(item.priceCurrent ?? item.price ?? 0);
  const recordDate = item.recordDate || (defaultRecordDate !== undefined ? defaultRecordDate : now.slice(0, 10));

  return {
    ...item,
    id: item.id || (generateId ? crypto.randomUUID() : ''),
    title: item.title || 'Sem título',
    portal: item.portal || 'manual',
    url: normalizeUrl ? normalizeStoredUrl(item.url || '') : (item.url || ''),
    price,
    priceInitial: Number(item.priceInitial ?? price),
    priceCurrent: price,
    recordDate,
    status: item.status || 'active',
    groupKey: String(item.groupKey || item.group || '').trim(),
    typology: String(item.typology || '').trim(),
    location: String(item.location || '').trim(),
    tagline: String(item.tagline || '').trim(),
    notes: String(item.notes || '').trim(),
    area: Number(item.area || 0),
    isManual: item.isManual !== false,
    createdAt: item.createdAt || now,
    updatedAt: item.updatedAt || now,
    history: Array.isArray(item.history) ? item.history : [],
    ...enrichProperty(item),
  };
}

export const STRUCTURED_FIELDS = Object.freeze([
  'bedrooms', 'bathrooms', 'parking', 'propertyType', 'neighborhood', 'city',
  'condoName', 'imageUrl', 'advertiserName', 'condoFee',
]);

/**
 * Mescla uma recaptura sobre o registro salvo. Campos estruturados vazios na
 * recaptura (ex.: card sem foto carregada) não apagam o que já estava salvo.
 */
export function mergeRecapture(current, incoming) {
  const merged = { ...current, ...incoming };
  for (const key of STRUCTURED_FIELDS) {
    if (!incoming[key] && current[key]) merged[key] = current[key];
  }
  return merged;
}

// ── Filtros de busca (captação) ───────────────────────────────

export const EMPTY_FILTERS = Object.freeze({
  priceMin: 0, priceMax: 0,
  areaMin: 0, areaMax: 0,
  bedroomsMin: 0, parkingMin: 0,
  propertyType: '',
  place: '',
  portal: '',
});

export function hasActiveFilters(filters = {}) {
  return Object.keys(EMPTY_FILTERS).some((key) => Boolean(filters[key]));
}

/** Aplica os filtros avançados. Campo desconhecido (0 / vazio) no imóvel não passa num filtro ativo. */
export function matchesFilters(item, filters = {}) {
  const price = Number(item.priceCurrent ?? item.price ?? 0);
  const area = Number(item.area || 0);
  if (filters.priceMin && !(price >= filters.priceMin)) return false;
  if (filters.priceMax && !(price > 0 && price <= filters.priceMax)) return false;
  if (filters.areaMin && !(area >= filters.areaMin)) return false;
  if (filters.areaMax && !(area > 0 && area <= filters.areaMax)) return false;
  if (filters.bedroomsMin && !(Number(item.bedrooms) >= filters.bedroomsMin)) return false;
  if (filters.parkingMin && !(Number(item.parking) >= filters.parkingMin)) return false;
  if (filters.propertyType && item.propertyType !== filters.propertyType) return false;
  if (filters.portal && item.portal !== filters.portal) return false;
  if (filters.place) {
    const needle = normalizeText(filters.place);
    const haystack = normalizeText(`${item.neighborhood || ''} ${item.city || ''} ${item.location || ''} ${item.condoName || ''} ${item.groupKey || ''}`);
    if (!haystack.includes(needle)) return false;
  }
  return true;
}
