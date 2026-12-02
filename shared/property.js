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

const STREET_PREFIX = /^(rua|r\.|avenida|av\.?|rodovia|rod\.|travessa|tv\.|alameda|estrada|pra[cç]a)\s/i;

/** "Bairro, Cidade": tem vírgula, não começa com logradouro e a 2ª parte não tem número. */
function isPlaceSegment(segment) {
  const parts = segment.split(',').map(cleanPlace).filter(Boolean);
  return parts.length >= 2 && !STREET_PREFIX.test(parts[0]) && !/\d/.test(parts[1]);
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

  // Rua com número também tem vírgula ("Avenida X, 3300 BL 4 APT 201"): não é "bairro, cidade"
  const places = segments.filter(isPlaceSegment);
  const segment = portal === 'imovelweb'
    ? (places.at(-1) || segments.at(-1))
    : (places[0] || segments.find((s) => s.includes(',')) || segments[0]);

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
  // Versões antigas salvaram a rua como bairro e o número como cidade: refaz a partir da localização
  const storedIsStreet = STREET_PREFIX.test(String(item.neighborhood || '').trim()) || /\d/.test(String(item.city || ''));
  out.neighborhood = (!storedIsStreet && String(item.neighborhood || '').trim()) || parsed.neighborhood;
  out.city = (!storedIsStreet && String(item.city || '').trim()) || parsed.city;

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
    ...normalizeCommercialFields(item),
  };
}

/**
 * Migração retrocompatível (idempotente, roda em toda leitura):
 *  - imóvel com status "sold" de versões antigas ganha `sale` VAZIO (sem valor
 *    confirmado, pendente) — o último preço anunciado não é presumido como vendido;
 *  - `areaType` desconhecido fica '' (terreno assume área de terreno).
 * Nenhum campo existente é apagado.
 */
function normalizeCommercialFields(item) {
  const out = {};
  const type = PROPERTY_TYPE_LABELS[item.propertyType] ? item.propertyType : inferPropertyType(item.typology, item.title, item.url, item.notes);
  out.areaType = AREA_TYPE_LABELS[item.areaType] !== undefined && item.areaType
    ? item.areaType
    : (type === 'terreno' ? 'land' : '');
  if (item.status === 'sold') out.sale = normalizeSale(item.sale || {});
  else if (item.sale) out.sale = normalizeSale(item.sale); // venda desfeita/arquivada continua legível
  return out;
}

export const STRUCTURED_FIELDS = Object.freeze([
  'bedrooms', 'bathrooms', 'parking', 'propertyType', 'neighborhood', 'city',
  'condoName', 'imageUrl', 'advertiserName', 'condoFee', 'areaType',
]);

/**
 * Mescla uma recaptura sobre o registro salvo. Campos estruturados vazios na
 * recaptura (ex.: card sem foto carregada) não apagam o que já estava salvo.
 *
 * Imóvel com venda registrada: a recaptura NUNCA sobrescreve a natureza comercial
 * nem o registro da venda. O anúncio pode continuar no ar depois do fechamento;
 * o preço novo vira só histórico (priceCurrent), o valor vendido fica intacto.
 */
export function mergeRecapture(current, incoming) {
  const merged = { ...current, ...incoming };
  // A recaptura chega com id novo (gerado na normalização): o registro mantém o id
  // original, senão avaliações, seleções e fotos perdem a referência ao imóvel.
  if (current.id) merged.id = current.id;
  for (const key of STRUCTURED_FIELDS) {
    if (!incoming[key] && current[key]) merged[key] = current[key];
  }
  if (isSaleLocked(current)) {
    merged.status = current.status;
    merged.sale = current.sale;
  }
  return merged;
}

// ══════════════════════════════════════════════════════════════
//  NATUREZA COMERCIAL E TRANSAÇÕES EFETIVADAS
//  A natureza comercial é derivada de `status` (campo que já existia),
//  e é independente da origem do cadastro (manual ou captura).
//  Os dados da negociação ficam em `item.sale` — nunca em priceCurrent,
//  que continua sendo o último preço ANUNCIADO.
// ══════════════════════════════════════════════════════════════

export const COMMERCIAL_LABELS = Object.freeze({
  offer: 'Em oferta',
  sold: 'Venda efetivada',
  unavailable: 'Indisponível / retirado',
  excluded: 'Desconsiderado',
  unknown: 'Situação desconhecida',
});

const STATUS_TO_COMMERCIAL = {
  active: 'offer',
  price_changed: 'offer',
  sold: 'sold',
  removed: 'unavailable',  // anúncio removido NÃO significa venda
  paused: 'unavailable',
  excluded: 'excluded',
  unknown: 'unknown',
};

/** 'offer' | 'sold' | 'unavailable' | 'excluded' | 'unknown' */
export function commercialStatus(item = {}) {
  // Sem status = registro antigo/recém-criado: normalizeProperty o trata como 'active'
  return STATUS_TO_COMMERCIAL[item.status || 'active'] || 'unknown';
}

export const isOffer = (item) => commercialStatus(item) === 'offer';
export const isSold = (item) => commercialStatus(item) === 'sold';

/** Venda registrada (com ou sem valor): protegida contra recaptura e verificação automática. */
export function isSaleLocked(item = {}) {
  return item.status === 'sold';
}

export const SALE_SOURCE_LABELS = Object.freeze({
  own_broker: 'Venda intermediada pelo próprio corretor',
  own_agency: 'Venda realizada pela própria imobiliária',
  contract: 'Contrato de compra e venda',
  deed: 'Escritura pública',
  financing: 'Instrumento de financiamento',
  partner: 'Informação de corretor parceiro',
  party: 'Informação do proprietário ou comprador',
  public_base: 'Informação de base pública',
  other: 'Outra fonte identificada',
});

/**
 * Situação da informação. "Documentada" é o que o PRÓPRIO USUÁRIO declarou ter
 * verificado em documento — não uma certificação automática da ferramenta.
 */
export const VERIFICATION_LABELS = Object.freeze({
  documented: 'Documentada',
  identified: 'Informada por fonte identificada',
  pending: 'Pendente de verificação',
});

export const PAYMENT_LABELS = Object.freeze({
  '': 'Não informada',
  cash: 'À vista',
  financing: 'Financiamento bancário',
  direct: 'Parcelamento direto',
  mixed: 'Mista',
  swap: 'Com permuta',
  other: 'Outra',
});

/** Equivalência de áreas: o motor nunca mistura tipos diferentes. '' = não informado. */
export const AREA_TYPE_LABELS = Object.freeze({
  '': 'Não informada',
  private: 'Área privativa',
  built: 'Área construída',
  total: 'Área total',
  land: 'Área de terreno',
});

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function isoDate(value) {
  const text = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(new Date(`${text}T00:00:00`).getTime()) ? text : '';
}

/**
 * Normaliza os dados da negociação. Valor inválido, negativo ou ausente vira 0
 * ("venda sem valor confirmado") — nunca é preenchido com o preço anunciado.
 */
export function normalizeSale(sale) {
  if (!sale || typeof sale !== 'object') return null;
  return {
    price: positiveNumber(sale.price),
    date: isoDate(sale.date),
    source: SALE_SOURCE_LABELS[sale.source] ? sale.source : '',
    verification: VERIFICATION_LABELS[sale.verification] ? sale.verification : 'pending',
    originalAskingPrice: positiveNumber(sale.originalAskingPrice),
    lastAskingPrice: positiveNumber(sale.lastAskingPrice),
    paymentCondition: PAYMENT_LABELS[sale.paymentCondition] !== undefined ? String(sale.paymentCondition || '') : '',
    furnished: Boolean(sale.furnished),
    separateGoods: String(sale.separateGoods || '').trim().slice(0, 200),
    swap: Boolean(sale.swap),
    notes: String(sale.notes || '').trim().slice(0, 800),
    registeredAt: String(sale.registeredAt || ''),
  };
}

/** Valor por m² da venda (0 quando não calculável). */
export function saleUnitPrice(item) {
  const sale = item?.sale;
  const area = Number(item?.area) || 0;
  return sale && sale.price > 0 && area > 0 ? sale.price / area : 0;
}

/**
 * Fator oferta observado no próprio imóvel: valor vendido / último valor anunciado.
 * Desconto (%) = 100 × (anunciado − vendido) / anunciado. Pode ser negativo
 * (venda acima do anunciado). Null quando não há par válido.
 */
export function pairedOfferFactor(item) {
  const sale = item?.sale;
  if (!sale || !(sale.price > 0) || !(sale.lastAskingPrice > 0)) return null;
  const factor = sale.price / sale.lastAskingPrice;
  return { factor, discountPct: 100 * (sale.lastAskingPrice - sale.price) / sale.lastAskingPrice };
}

/**
 * Converte um imóvel (anunciado ou não) em venda efetivada, preservando
 * todo o histórico: preço inicial, histórico de preços, último anunciado,
 * data de captura, fotos, características e link.
 */
export function registerSale(item, input = {}, now = new Date()) {
  const at = now.toISOString();
  const lastAsking = positiveNumber(input.lastAskingPrice) || positiveNumber(item.priceCurrent ?? item.price);
  const sale = normalizeSale({
    ...input,
    lastAskingPrice: lastAsking,
    originalAskingPrice: positiveNumber(input.originalAskingPrice) || positiveNumber(item.priceInitial) || lastAsking,
    registeredAt: item.sale?.registeredAt || at,
  });
  const history = Array.isArray(item.history) ? [...item.history] : [];
  history.unshift({
    type: 'sale_registered',
    label: sale.price > 0
      ? `Venda registrada: R$ ${Math.round(sale.price).toLocaleString('pt-BR')}${sale.date ? ` em ${sale.date.split('-').reverse().join('/')}` : ''}`
      : 'Venda registrada sem valor confirmado',
    at,
  });
  return { ...item, status: 'sold', sale, updatedAt: at, history };
}

/** Desfaz a venda (volta a ser oferta). O registro da venda vai para o histórico. */
export function undoSale(item, now = new Date()) {
  const at = now.toISOString();
  const history = Array.isArray(item.history) ? [...item.history] : [];
  history.unshift({ type: 'sale_undone', label: 'Registro de venda desfeito', at, previousSale: item.sale || null });
  const { sale, ...rest } = item;
  return { ...rest, status: 'active', updatedAt: at, history };
}

// ── Filtros de busca (captação) ───────────────────────────────

export const EMPTY_FILTERS = Object.freeze({
  priceMin: 0, priceMax: 0,
  areaMin: 0, areaMax: 0,
  sqmMin: 0, sqmMax: 0,
  bedroomsMin: 0, parkingMin: 0,
  propertyType: '',
  place: '',
  portal: '',
});

export function hasActiveFilters(filters = {}) {
  return Object.keys(EMPTY_FILTERS).some((key) => Boolean(filters[key]));
}

/**
 * Preço que representa o imóvel na lista e nos filtros:
 * vendido com valor confirmado → valor efetivo da venda; demais → último anunciado.
 */
export function effectivePrice(item) {
  if (isSold(item) && item.sale?.price > 0) return item.sale.price;
  return Number(item.priceCurrent ?? item.price ?? 0);
}

/** Aplica os filtros avançados. Campo desconhecido (0 / vazio) no imóvel não passa num filtro ativo. */
export function matchesFilters(item, filters = {}) {
  const price = effectivePrice(item);
  const area = Number(item.area || 0);
  const sqm = price > 0 && area > 0 ? price / area : 0;
  if (filters.priceMin && !(price >= filters.priceMin)) return false;
  if (filters.priceMax && !(price > 0 && price <= filters.priceMax)) return false;
  if (filters.areaMin && !(area >= filters.areaMin)) return false;
  if (filters.areaMax && !(area > 0 && area <= filters.areaMax)) return false;
  if (filters.sqmMin && !(sqm >= filters.sqmMin)) return false;
  if (filters.sqmMax && !(sqm > 0 && sqm <= filters.sqmMax)) return false;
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

// ── Filtros da base de vendas ─────────────────────────────────

export const EMPTY_SALE_FILTERS = Object.freeze({
  periodDays: 0,      // 0 = qualquer data; 30 | 90 | 180 | 365
  from: '',           // período personalizado (AAAA-MM-DD)
  to: '',
  verification: '',   // documented | identified | pending
  source: '',
});

export function hasActiveSaleFilters(filters = {}) {
  return Object.keys(EMPTY_SALE_FILTERS).some((key) => Boolean(filters[key]));
}

/** Idade da venda em dias na data de referência (null sem data). */
export function saleAgeDays(item, now = new Date()) {
  const date = item?.sale?.date;
  if (!date) return null;
  const days = Math.floor((now.getTime() - new Date(`${date}T00:00:00`).getTime()) / 86400000);
  return Number.isFinite(days) ? days : null;
}

/** Filtros específicos de vendas. Imóvel que não é venda não passa num filtro ativo. */
export function matchesSaleFilters(item, filters = {}, now = new Date()) {
  if (!hasActiveSaleFilters(filters)) return true;
  if (!isSold(item)) return false;
  const sale = item.sale || {};
  if (filters.verification && sale.verification !== filters.verification) return false;
  if (filters.source && sale.source !== filters.source) return false;
  if (filters.periodDays) {
    const age = saleAgeDays(item, now);
    if (age === null || age < 0 || age > filters.periodDays) return false;
  }
  if (filters.from && !(sale.date && sale.date >= filters.from)) return false;
  if (filters.to && !(sale.date && sale.date <= filters.to)) return false;
  return true;
}

/** Ordena vendas: mais recentes primeiro (sem data vão para o fim). */
export function compareSalesByDate(a, b) {
  return String(b?.sale?.date || '').localeCompare(String(a?.sale?.date || ''));
}
