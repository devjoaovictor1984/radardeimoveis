const PREMIUM_URL = 'https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=43f4ef735ea34f9bb52ca6ecbe5424ab';

// Faixa estatística de ofertas: vendas efetivadas não entram (valor pedido ≠ valor pago)
const MARKET_ANALYSIS_STATUSES = new Set(['active', 'price_changed']);
const OPEN_MARKET_STATUSES = new Set(['active', 'price_changed']);

const STATUS_LABELS = {
  active: 'Ativo',
  price_changed: 'Preço alterado',
  removed: 'Removido',
  sold: 'Vendido',
  excluded: 'Excluído',
  paused: 'Pausado',
};

const STATUS_TONES = {
  active: 'active',
  price_changed: 'price',
  removed: 'danger',
  sold: 'sold',
  excluded: 'danger',
  paused: 'neutral',
};

const PORTAL_LABELS = {
  manual: 'Manual',
  olx: 'OLX',
  vivareal: 'Viva Real',
  chavesnamao: 'Chaves na Mão',
  zapimoveis: 'ZAP Imóveis',
  outro: 'Outro',
};

const STATUS_ORDER = {
  active: 0,
  price_changed: 1,
  sold: 2,
  paused: 3,
  removed: 4,
  excluded: 5,
};

export function buildClientPdfDocument({ items, config, branding, groups, variant }) {
  const context = buildReportContext({ items, config, branding, groups, variant });
  const css = buildDocumentCss(variant);
  const variantLabel = variant === 'mobile' ? 'PDF Mobile' : 'PDF A4';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(context.title)} - ${esc(context.company)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <style>${css}</style>
</head>
<body class="variant-${variant}">
  <div class="screen-toolbar no-print">
    <div class="screen-toolbar__brand">${esc(context.company)} <span>${variantLabel}</span></div>
    <div class="screen-toolbar__meta">Cabeçalho, conteúdo principal e rodapé organizados para leitura ${variant === 'mobile' ? 'no celular' : 'em impressão A4'}.</div>
    <div class="screen-toolbar__actions">
      <button class="screen-toolbar__button screen-toolbar__button--primary" onclick="window.print()">Salvar PDF</button>
      <button class="screen-toolbar__button" onclick="window.top.close()">Fechar</button>
    </div>
  </div>

  <div class="document-shell">
    <article class="document-card">
      ${renderDocumentHeader(context)}
      <main class="document-main">
        ${context.items.length ? `
        ${renderExecutiveSection(context)}
        ${renderGlobalMetricsSection(context)}
        ${renderLegendSection()}
        ${context.groupSections.map((section) => renderGroupSection(section, context)).join('')}
        ${context.lockedCount ? renderLockedSection(context) : ''}
        ${context.ungroupedItems.length ? renderUngroupedSection(context) : ''}
        ${renderMethodologySection(context)}
        ${renderConclusionSection(context)}` : renderEmptyState()}
      </main>
      ${renderDocumentFooter(context)}
    </article>
  </div>
</body>
</html>`;
}

function buildReportContext({ items = [], config = {}, branding = {}, groups = [], variant }) {
  const generatedAt = config.generatedAt ? new Date(config.generatedAt) : new Date();
  const title = String(config.reportTitle || '').trim() || 'Laudo de Amostragem de Mercado';
  const company = String(branding.companyName || '').trim() || 'Radar de Imóveis';
  const logo = branding.logoBase64 || '';
  const userPlan = config.userPlan || 'free';
  const deprRate = clamp(Number(config.depreciationRate || 0), 0, 30);
  const visibleGroups = userPlan === 'premium' ? groups : groups.slice(0, 1);
  const rawUngrouped = config.includeUngrouped !== false
    ? items.filter((item) => !normalizeGroupKey(item.groupKey))
    : [];

  const stats = calcStats(items);
  const period = getPeriod(items);
  const groupSections = visibleGroups.map((group) =>
    buildGroupSection(group, items.filter((item) => normalizeGroupKey(item.groupKey) === group.key), deprRate)
  );
  const ungroupedItems = rawUngrouped
    .slice()
    .sort(compareItems)
    .map((item) => decorateItem(item, null, deprRate));

  const opportunities = groupSections
    .flatMap((section) => section.items.filter((item) => item.classification.tone === 'below'))
    .sort((a, b) => (a.classification.deviation ?? 0) - (b.classification.deviation ?? 0))
    .slice(0, 3);

  const summaryText = buildSummaryText({
    stats,
    groupsCount: groups.length,
    period,
    opportunities,
  });

  return {
    variant,
    items,
    config,
    company,
    logo,
    title,
    clientName: String(config.clientName || '').trim(),
    analystName: String(config.analystName || '').trim(),
    generatedAt,
    generatedShort: generatedAt.toLocaleDateString('pt-BR'),
    generatedLong: generatedAt.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }),
    userPlan,
    deprRate,
    stats,
    period,
    groupSections,
    lockedCount: Math.max(0, groups.length - visibleGroups.length),
    ungroupedItems,
    summaryText,
    opportunities,
  };
}

function buildGroupSection(group, items, deprRate) {
  const sortedItems = items.slice().sort(compareItems).map((item) => decorateItem(item, group, deprRate));
  const marketItems = sortedItems.filter((item) => item.marketComparable);
  const openItems = sortedItems.filter((item) => OPEN_MARKET_STATUSES.has(item.status));
  const sqmValues = marketItems.filter((item) => item.sqmValue > 0).map((item) => item.sqmValue);
  const staleItems = openItems
    .filter((item) => item.daysOnRadar !== null && item.daysOnRadar >= 90)
    .sort((a, b) => (b.daysOnRadar || 0) - (a.daysOnRadar || 0))
    .slice(0, 3);
  const opportunities = sortedItems
    .filter((item) => item.classification.tone === 'below')
    .sort((a, b) => (a.classification.deviation ?? 0) - (b.classification.deviation ?? 0))
    .slice(0, 3);

  return {
    ...group,
    items: sortedItems,
    sqmStats: sqmValues.length >= 2 ? buildDistributionStats(sqmValues) : null,
    staleItems,
    opportunities,
    groupSummary: buildGroupSummary(group, opportunities, staleItems),
  };
}

function decorateItem(item, group, deprRate) {
  const price = Number(item.priceCurrent || item.price || 0);
  const initialPrice = Number(item.priceInitial || price || 0);
  const area = Number(item.area || 0);
  const sqmValue = area > 0 && price > 0 ? price / area : 0;
  const daysOnRadar = daysSince(item.recordDate);
  const marketComparable = MARKET_ANALYSIS_STATUSES.has(item.status) && price > 0;
  const classification = classifyItem(price, item.status, group, marketComparable);
  const deltaFromInitial = initialPrice > 0 && initialPrice !== price
    ? ((price - initialPrice) / initialPrice) * 100
    : null;

  return {
    ...item,
    price,
    initialPrice,
    area,
    sqmValue,
    daysOnRadar,
    marketComparable,
    classification,
    deltaFromInitial,
    deltaText: buildDeltaText(initialPrice, price, deltaFromInitial),
    suggestedPrice: deprRate > 0 && marketComparable ? price * (1 - deprRate / 100) : 0,
    statusLabel: STATUS_LABELS[item.status] || item.status || 'Sem status',
    statusTone: STATUS_TONES[item.status] || 'neutral',
    portalLabel: PORTAL_LABELS[item.portal] || item.portal || 'Outro',
    metaLine: [item.typology, item.location, PORTAL_LABELS[item.portal] || item.portal].filter(Boolean).join(' • '),
  };
}

function classifyItem(price, status, group, marketComparable) {
  if (!marketComparable) {
    return {
      tone: 'inactive',
      label: 'Fora da base',
      shortLabel: 'Fora da base',
      detail: `${STATUS_LABELS[status] || 'Sem status'}: não entra na faixa estatística do conjunto.`,
      deviation: null,
      deviationText: '—',
    };
  }

  if (!group || group.count < 2 || !group.median) {
    return {
      tone: 'weak',
      label: 'Base insuficiente',
      shortLabel: 'Base insuficiente',
      detail: 'O conjunto ainda não possui comparáveis suficientes para classificar com segurança.',
      deviation: null,
      deviationText: '—',
    };
  }

  const deviation = ((price - group.median) / group.median) * 100;
  const deviationText = formatPercent(deviation);

  if (deviation <= -8) {
    return {
      tone: 'below',
      label: 'Abaixo da faixa',
      shortLabel: 'Abaixo',
      detail: `${deviationText} frente à mediana do conjunto. Indica preço competitivo ou oportunidade.`,
      deviation,
      deviationText,
    };
  }

  if (deviation >= 8) {
    return {
      tone: 'above',
      label: 'Acima da faixa',
      shortLabel: 'Acima',
      detail: `${deviationText} frente à mediana do conjunto. Exige justificativa de padrão, localização ou acabamento.`,
      deviation,
      deviationText,
    };
  }

  return {
    tone: 'range',
    label: 'Dentro da faixa',
    shortLabel: 'Na faixa',
    detail: `${deviationText} frente à mediana do conjunto. Preço compatível com a faixa observada.`,
    deviation,
    deviationText,
  };
}

function calcStats(items) {
  const marketItems = items.filter((item) => MARKET_ANALYSIS_STATUSES.has(item.status) && Number(item.priceCurrent || item.price) > 0);
  const openItems = items.filter((item) => OPEN_MARKET_STATUSES.has(item.status));
  const soldItems = items.filter((item) => item.status === 'sold');
  const inactiveItems = items.filter((item) => ['removed', 'excluded', 'paused'].includes(item.status));
  const prices = marketItems.map((item) => Number(item.priceCurrent || item.price)).filter(Boolean);
  const sqmValues = marketItems
    .filter((item) => Number(item.area) > 0)
    .map((item) => Number(item.priceCurrent || item.price) / Number(item.area))
    .filter((value) => value > 0);
  const staleCount = openItems.filter((item) => {
    const days = daysSince(item.recordDate);
    return days !== null && days >= 90;
  }).length;

  const averageDays = items
    .map((item) => daysSince(item.recordDate))
    .filter((value) => value !== null && value >= 0);

  return {
    total: items.length,
    open: openItems.length,
    sold: soldItems.length,
    inactive: inactiveItems.length,
    staleCount,
    prices,
    ...buildDistributionStats(prices),
    sqmValues,
    sqmDistribution: sqmValues.length ? buildDistributionStats(sqmValues) : null,
    withArea: sqmValues.length,
    averageDays: averageDays.length
      ? Math.round(averageDays.reduce((sum, value) => sum + value, 0) / averageDays.length)
      : 0,
  };
}

function buildDistributionStats(values) {
  if (!values.length) {
    return { median: 0, p25: 0, p75: 0, min: 0, max: 0, amplitude: 0 };
  }

  const min = Math.min(...values);
  const max = Math.max(...values);

  return {
    median: percentile(values, 0.5),
    p25: percentile(values, 0.25),
    p75: percentile(values, 0.75),
    min,
    max,
    amplitude: max - min,
  };
}

function buildGroupSummary(group, opportunities, staleItems) {
  const points = [];

  if (group.p25 && group.p75) {
    points.push(`Faixa principal entre ${formatCurrency(group.p25)} e ${formatCurrency(group.p75)}.`);
  }

  if (opportunities.length) {
    points.push(`${opportunities.length} imóve${opportunities.length === 1 ? 'l' : 'is'} abaixo da faixa de mercado.`);
  }

  if (staleItems.length) {
    points.push(`${staleItems.length} anúncio${staleItems.length === 1 ? '' : 's'} com mais de 90 dias no radar.`);
  }

  if (!points.length) {
    points.push('Sem alertas críticos dentro deste conjunto.');
  }

  return points.join(' ');
}

function buildSummaryText({ stats, groupsCount, period, opportunities }) {
  const fragments = [
    `${stats.total} imóve${stats.total === 1 ? 'l' : 'is'} na amostra, com ${stats.open} ativo${stats.open === 1 ? '' : 's'} e ${stats.sold} vendido${stats.sold === 1 ? '' : 's'}.`,
    `${groupsCount} conjunto${groupsCount === 1 ? '' : 's'} comparáve${groupsCount === 1 ? 'l' : 'is'} utilizado${groupsCount === 1 ? '' : 's'} para leitura de mercado.`,
  ];

  if (stats.median) {
    fragments.push(`Mediana global em ${formatCurrency(stats.median)}, com faixa central entre ${formatCurrency(stats.p25)} e ${formatCurrency(stats.p75)}.`);
  }

  if (period.first && period.last) {
    fragments.push(`Coleta entre ${formatDate(period.first)} e ${formatDate(period.last)}.`);
  }

  if (stats.staleCount) {
    fragments.push(`${stats.staleCount} anúncio${stats.staleCount === 1 ? '' : 's'} sem atualização há mais de 90 dias.`);
  }

  if (opportunities.length) {
    fragments.push(`Há ${opportunities.length} destaque${opportunities.length === 1 ? '' : 's'} imediato${opportunities.length === 1 ? '' : 's'} para negociação abaixo da faixa.`);
  }

  return fragments.join(' ');
}

function getPeriod(items) {
  const dates = items
    .filter((item) => item.recordDate)
    .map((item) => item.recordDate)
    .sort();

  return {
    first: dates[0] || '',
    last: dates[dates.length - 1] || '',
  };
}

function renderDocumentHeader(context) {
  const chips = [
    context.period.first && context.period.last ? `Período ${formatDate(context.period.first)} a ${formatDate(context.period.last)}` : '',
    `${context.stats.total} registros`,
    `${context.groupSections.length + context.lockedCount} conjuntos`,
    context.deprRate > 0 ? `Depreciação ${context.deprRate}%` : '',
  ].filter(Boolean);

  return `
<header class="document-header">
  <div class="document-header__top">
    <div class="brand-block">
      ${context.logo ? `<img src="${context.logo}" alt="${esc(context.company)}" class="brand-block__logo">` : ''}
      <div class="brand-block__text">
        <span class="brand-block__eyebrow">Radar de Mercado Imobiliário</span>
        <span class="brand-block__name">${esc(context.company)}</span>
      </div>
    </div>
    <div class="header-meta">
      <span><strong>Emissão:</strong> ${context.generatedLong}</span>
      ${context.clientName ? `<span><strong>Cliente / finalidade:</strong> ${esc(context.clientName)}</span>` : ''}
      ${context.analystName ? `<span><strong>Responsável:</strong> ${esc(context.analystName)}</span>` : ''}
    </div>
  </div>

  <div class="hero">
    <div class="hero__eyebrow">${context.variant === 'mobile' ? 'Leitura otimizada para celular' : 'Versão para impressão A4'}</div>
    <h1 class="hero__title">${esc(context.title)}</h1>
    <p class="hero__summary">${esc(context.summaryText)}</p>
    <div class="chip-row">
      ${chips.map((chip) => `<span class="chip">${esc(chip)}</span>`).join('')}
    </div>
  </div>
</header>`;
}

function renderExecutiveSection(context) {
  return `
<section class="section">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Conteúdo principal</div>
      <h2 class="section__title">Resumo executivo</h2>
    </div>
    <div class="section__meta">Leitura direta dos números centrais da amostra</div>
  </div>
  <div class="summary-card">
    <p>${esc(context.summaryText)}</p>
  </div>
  ${context.opportunities.length ? `
  <div class="highlight-strip">
    ${context.opportunities.map((item) => `
      <div class="highlight-strip__item">
        <div class="highlight-strip__label">Oportunidade</div>
        <div class="highlight-strip__title">${item.url ? `<a href="${esc(item.url)}" target="_blank">${esc(item.title || 'Imóvel sem título')}</a>` : esc(item.title || 'Imóvel sem título')}</div>
        <div class="highlight-strip__text">${formatCurrency(item.price)} • ${item.classification.deviationText} vs mediana</div>
      </div>
    `).join('')}
  </div>` : ''}
</section>`;
}

function renderEmptyState() {
  return `
<section class="section empty-state">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Sem dados</div>
      <h2 class="section__title">Nenhum imóvel disponível para emissão</h2>
    </div>
  </div>
  <p class="group-section__summary">Cadastre ou capture imóveis na extensão antes de gerar o PDF. Quando a base existir, o relatório monta automaticamente o cabeçalho, o conteúdo analítico e o rodapé final.</p>
</section>`;
}

function renderGlobalMetricsSection(context) {
  const globalSqm = context.stats.sqmDistribution;
  const cards = [
    metricCard('Amostra total', `${context.stats.total}`, 'Todos os imóveis selecionados para o relatório', 'default'),
    metricCard('Ativos monitorados', `${context.stats.open}`, 'Anúncios ativos ou com alteração de preço', 'default'),
    metricCard('Vendidos', `${context.stats.sold}`, 'Registros encerrados e mantidos como evidência', 'default'),
    ...(context.deprRate > 0 && context.stats.median
      ? [metricCard(`Mediana c/ depreciação ${context.deprRate}%`, formatCurrency(context.stats.median * (1 - context.deprRate / 100)), 'Mediana global após a taxa de depreciação configurada', 'highlight')]
      : []),
    metricCard('Mediana global', context.stats.median ? formatCurrency(context.stats.median) : '—', 'Referência central da base comparativa', 'highlight'),
    metricCard('Faixa justa', context.stats.p25 && context.stats.p75 ? `${formatCurrency(context.stats.p25)} a ${formatCurrency(context.stats.p75)}` : '—', 'Intervalo entre P25 e P75', 'default'),
    metricCard('Tempo médio', context.stats.averageDays ? `${context.stats.averageDays} dias` : '—', 'Permanência média dos registros no radar', 'default'),
    metricCard('Com preço por m²', `${context.stats.withArea}`, 'Imóveis com área informada para equalização', 'default'),
    metricCard('Alertas > 90 dias', `${context.stats.staleCount}`, 'Anúncios que pedem revisão de atualização', context.stats.staleCount ? 'warning' : 'default'),
  ];

  return `
<section class="section">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Panorama geral</div>
      <h2 class="section__title">Indicadores consolidados</h2>
    </div>
    <div class="section__meta">Base estatística calculada sobre preços comparáveis</div>
  </div>
  <div class="metric-grid metric-grid--global">
    ${cards.join('')}
  </div>
  ${globalSqm ? `
  <div class="insight-panel">
    <div class="insight-panel__header">
      <h3>Leitura de preço por m²</h3>
      <span>${context.stats.withArea} imóve${context.stats.withArea === 1 ? 'l' : 'is'} com área informada</span>
    </div>
    <div class="metric-grid metric-grid--compact">
      ${metricCard('Mediana / m²', `${formatCurrency(globalSqm.median)}/m²`, 'Valor central equalizado por área', 'info')}
      ${metricCard('P25 / m²', `${formatCurrency(globalSqm.p25)}/m²`, 'Piso do intervalo central', 'default')}
      ${metricCard('P75 / m²', `${formatCurrency(globalSqm.p75)}/m²`, 'Teto do intervalo central', 'default')}
      ${metricCard('Amplitude / m²', `${formatCurrency(globalSqm.amplitude)}/m²`, 'Dispersão observada entre mínimo e máximo', 'default')}
    </div>
  </div>` : ''}
</section>`;
}

function renderLegendSection() {
  return `
<section class="section section--compact">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Legenda</div>
      <h2 class="section__title">Como ler a classificação</h2>
    </div>
  </div>
  <div class="legend">
    ${legendItem('below', 'Abaixo da faixa', 'Preço inferior à mediana além da tolerância de 8%.')}
    ${legendItem('range', 'Dentro da faixa', 'Preço compatível com o miolo estatístico do conjunto.')}
    ${legendItem('above', 'Acima da faixa', 'Preço superior à mediana além da tolerância de 8%.')}
    ${legendItem('weak', 'Base insuficiente', 'Conjunto ainda sem comparáveis suficientes para classificar.')}
    ${legendItem('inactive', 'Fora da base', 'Status que não participa da leitura estatística atual.')}
  </div>
</section>`;
}

function renderGroupSection(section, context) {
  const headerMeta = `${section.count} na base • ${section.total} no conjunto`;
  const sqmStats = section.sqmStats;

  return `
<section class="section group-section">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Conjunto comparável</div>
      <h2 class="section__title">${esc(section.title)}</h2>
    </div>
    <div class="section__meta">${headerMeta}</div>
  </div>

  <p class="group-section__summary">${esc(section.groupSummary)}</p>

  <div class="metric-grid metric-grid--group">
    ${metricCard('Mediana', section.median ? formatCurrency(section.median) : '—', 'Valor central do conjunto', 'highlight')}
    ${metricCard('Faixa P25-P75', section.p25 && section.p75 ? `${formatCurrency(section.p25)} a ${formatCurrency(section.p75)}` : '—', 'Intervalo central de mercado', 'default')}
    ${metricCard('Mínimo', section.min ? formatCurrency(section.min) : '—', 'Menor preço captado', 'default')}
    ${metricCard('Máximo', section.max ? formatCurrency(section.max) : '—', 'Maior preço captado', 'default')}
    ${metricCard('Amplitude', section.amplitude ? formatCurrency(section.amplitude) : '—', 'Diferença entre maior e menor preço', 'default')}
    ${metricCard('Preço por m²', sqmStats ? `${formatCurrency(sqmStats.median)}/m²` : '—', sqmStats ? 'Mediana equalizada do conjunto' : 'Sem área suficiente para cálculo', 'info')}
  </div>

  ${section.opportunities.length || section.staleItems.length ? `
  <div class="detail-band">
    ${section.opportunities.length ? `
    <div class="detail-band__block detail-band__block--good">
      <h3>Oportunidades</h3>
      <ul class="inline-list">
        ${section.opportunities.map((item) => `<li>${esc(item.title)} • ${formatCurrency(item.price)} • ${item.classification.deviationText}</li>`).join('')}
      </ul>
    </div>` : ''}
    ${section.staleItems.length ? `
    <div class="detail-band__block detail-band__block--warn">
      <h3>Anúncios que pedem revisão</h3>
      <ul class="inline-list">
        ${section.staleItems.map((item) => `<li>${esc(item.title)} • ${item.daysOnRadar} dias no radar</li>`).join('')}
      </ul>
    </div>` : ''}
  </div>` : ''}

  ${context.variant === 'mobile'
    ? `<div class="property-stack">${section.items.map((item) => renderPropertyCard(item, section)).join('')}</div>`
    : renderPropertyTable(section, context.deprRate)}
</section>`;
}

function renderPropertyCard(item, section) {
  const groupReference = section && section.count >= 2 && section.median
    ? `
    <div class="detail-grid">
      ${detailTile('Mediana do conjunto', formatCurrency(section.median))}
      ${detailTile('Faixa P25-P75', `${formatCurrency(section.p25)} a ${formatCurrency(section.p75)}`)}
      ${detailTile('Desvio', item.classification.deviationText)}
      ${detailTile('Preço por m²', item.sqmValue ? `${formatCurrency(item.sqmValue)}/m²` : 'Não informado')}
      ${detailTile('Área', item.area ? `${formatArea(item.area)} m²` : 'Não informada')}
      ${detailTile('No radar', item.daysOnRadar !== null ? `${item.daysOnRadar} dias` : 'Sem data')}
      ${item.suggestedPrice ? detailTile('Sugerido c/ depreciação', formatCurrency(item.suggestedPrice)) : ''}
      ${detailTile('Registro', item.recordDate ? formatDate(item.recordDate) : 'Sem data')}
    </div>`
    : `
    <div class="detail-grid">
      ${detailTile('Preço por m²', item.sqmValue ? `${formatCurrency(item.sqmValue)}/m²` : 'Não informado')}
      ${detailTile('Área', item.area ? `${formatArea(item.area)} m²` : 'Não informada')}
      ${detailTile('No radar', item.daysOnRadar !== null ? `${item.daysOnRadar} dias` : 'Sem data')}
      ${item.suggestedPrice ? detailTile('Sugerido c/ depreciação', formatCurrency(item.suggestedPrice)) : ''}
      ${detailTile('Registro', item.recordDate ? formatDate(item.recordDate) : 'Sem data')}
    </div>`;

  return `
<article class="property-card property-card--${item.classification.tone}">
  <div class="property-card__head">
    <div class="property-card__identity">
      <h3 class="property-card__title">${item.url ? `<a href="${esc(item.url)}" target="_blank">${esc(item.title || 'Imóvel sem título')}</a>` : esc(item.title || 'Imóvel sem título')}</h3>
      ${item.metaLine ? `<p class="property-card__meta">${esc(item.metaLine)}</p>` : ''}
    </div>
    <span class="status-pill status-pill--${item.statusTone}">${esc(item.statusLabel)}</span>
  </div>

  <div class="property-card__pricing">
    <div class="property-card__price">${item.price ? formatCurrency(item.price) : 'Preço não informado'}</div>
    ${item.deltaText ? `<div class="property-card__delta">${esc(item.deltaText)}</div>` : ''}
  </div>

  <div class="verdict verdict--${item.classification.tone}">
    <div class="verdict__label">${esc(item.classification.label)}</div>
    <div class="verdict__text">${esc(item.classification.detail)}</div>
  </div>

  ${groupReference}
</article>`;
}

function renderPropertyTable(section, deprRate) {
  const showSuggested = deprRate > 0;

  return `
<div class="table-wrap">
  <table class="property-table">
    <thead>
      <tr>
        <th>Imóvel</th>
        <th>Status</th>
        <th>Preço</th>
        <th>Referência</th>
        <th>Desvio</th>
        <th>Classificação</th>
        <th>Observações</th>
        ${showSuggested ? '<th>Sugerido</th>' : ''}
      </tr>
    </thead>
    <tbody>
      ${section.items.map((item) => renderPropertyRow(item, section, showSuggested)).join('')}
    </tbody>
  </table>
</div>`;
}

function renderPropertyRow(item, section, showSuggested) {
  return `
<tr class="property-row property-row--${item.classification.tone}">
  <td class="property-row__property">
    <div class="property-row__title">${item.url ? `<a href="${esc(item.url)}" target="_blank">${esc(item.title || 'Imóvel sem título')}</a>` : esc(item.title || 'Imóvel sem título')}</div>
    ${item.metaLine ? `<div class="property-row__meta">${esc(item.metaLine)}</div>` : ''}
    <div class="property-row__meta">${item.area ? `${formatArea(item.area)} m²` : 'Área não informada'}${item.recordDate ? ` • captado em ${formatDate(item.recordDate)}` : ''}</div>
  </td>
  <td><span class="status-pill status-pill--${item.statusTone}">${esc(item.statusLabel)}</span></td>
  <td>
    <div class="property-row__strong">${item.price ? formatCurrency(item.price) : '—'}</div>
    ${item.sqmValue ? `<div class="property-row__sub">${formatCurrency(item.sqmValue)}/m²</div>` : ''}
    ${item.deltaText ? `<div class="property-row__sub">${esc(item.deltaText)}</div>` : ''}
  </td>
  <td>
    ${section.median ? `<div class="property-row__strong">${formatCurrency(section.median)}</div>` : '<div class="property-row__strong">—</div>'}
    ${section.p25 && section.p75 ? `<div class="property-row__sub">${formatCurrency(section.p25)} a ${formatCurrency(section.p75)}</div>` : ''}
  </td>
  <td><span class="deviation deviation--${item.classification.tone}">${item.classification.deviationText}</span></td>
  <td><span class="tone-pill tone-pill--${item.classification.tone}">${esc(item.classification.shortLabel)}</span></td>
  <td>
    <div class="property-row__sub">${item.daysOnRadar !== null ? `${item.daysOnRadar} dias no radar` : 'Sem data de captura'}</div>
    <div class="property-row__sub">${item.marketComparable ? 'Entrou na leitura de mercado' : 'Somente registro informativo'}</div>
  </td>
  ${showSuggested ? `<td><div class="property-row__strong">${item.suggestedPrice ? formatCurrency(item.suggestedPrice) : '—'}</div></td>` : ''}
</tr>`;
}

function renderLockedSection(context) {
  return `
<section class="section locked-section">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Acesso parcial</div>
      <h2 class="section__title">${context.lockedCount} conjunto${context.lockedCount === 1 ? '' : 's'} bloqueado${context.lockedCount === 1 ? '' : 's'}</h2>
    </div>
  </div>
  <p class="locked-section__text">O plano atual permite visualizar apenas parte dos conjuntos comparáveis. Para emitir o relatório completo com todos os grupos, libere o plano Premium.</p>
  <a class="locked-section__action" href="${PREMIUM_URL}" target="_blank">Liberar relatório completo</a>
</section>`;
}

function renderUngroupedSection(context) {
  return `
<section class="section">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Sem referência estatística</div>
      <h2 class="section__title">Imóveis sem conjunto comparável</h2>
    </div>
    <div class="section__meta">${context.ungroupedItems.length} registro${context.ungroupedItems.length === 1 ? '' : 's'}</div>
  </div>
  <p class="group-section__summary">Esses imóveis aparecem no relatório por fazerem parte da coleta, mas não entram em classificação por falta de agrupamento comparável.</p>
  ${context.variant === 'mobile'
    ? `<div class="property-stack">${context.ungroupedItems.map((item) => renderPropertyCard(item, null)).join('')}</div>`
    : `
    <div class="table-wrap">
      <table class="property-table">
        <thead>
          <tr>
            <th>Imóvel</th>
            <th>Status</th>
            <th>Preço</th>
            <th>Classificação</th>
            <th>Observações</th>
            ${context.deprRate > 0 ? '<th>Sugerido</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${context.ungroupedItems.map((item) => `
          <tr class="property-row property-row--${item.classification.tone}">
            <td class="property-row__property">
              <div class="property-row__title">${item.url ? `<a href="${esc(item.url)}" target="_blank">${esc(item.title || 'Imóvel sem título')}</a>` : esc(item.title || 'Imóvel sem título')}</div>
              ${item.metaLine ? `<div class="property-row__meta">${esc(item.metaLine)}</div>` : ''}
            </td>
            <td><span class="status-pill status-pill--${item.statusTone}">${esc(item.statusLabel)}</span></td>
            <td>
              <div class="property-row__strong">${item.price ? formatCurrency(item.price) : '—'}</div>
              ${item.sqmValue ? `<div class="property-row__sub">${formatCurrency(item.sqmValue)}/m²</div>` : ''}
            </td>
            <td><span class="tone-pill tone-pill--${item.classification.tone}">${esc(item.classification.shortLabel)}</span></td>
            <td><div class="property-row__sub">${esc(item.classification.detail)}</div></td>
            ${context.deprRate > 0 ? `<td><div class="property-row__strong">${item.suggestedPrice ? formatCurrency(item.suggestedPrice) : '—'}</div></td>` : ''}
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`}
</section>`;
}

function renderMethodologySection(context) {
  const analysisBase = 'As métricas centrais utilizam imóveis ativos, com preço alterado e vendidos, desde que possuam preço válido.';

  return `
<section class="section">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Critérios</div>
      <h2 class="section__title">Metodologia do relatório</h2>
    </div>
  </div>
  <div class="method-grid">
    <div class="method-card">
      <h3>Base comparativa</h3>
      <p>${analysisBase}</p>
    </div>
    <div class="method-card">
      <h3>Faixa justa</h3>
      <p>A leitura de mercado considera mediana, P25 e P75. Imóveis abaixo de 8% da mediana entram como oportunidade; acima de 8%, como preço elevado.</p>
    </div>
    <div class="method-card">
      <h3>Precisão</h3>
      <p>Conjuntos com menos de 2 registros na base analítica são marcados como “base insuficiente”. Isso evita conclusões forçadas.</p>
    </div>
    <div class="method-card">
      <h3>Limitação técnica</h3>
      <p>Documento com finalidade comparativa e mercadológica. Não substitui PTAM, laudo pericial ou avaliação técnica formal segundo a ABNT NBR 14653.</p>
    </div>
    ${context.deprRate > 0 ? `
    <div class="method-card">
      <h3>Depreciação aplicada</h3>
      <p>Quando habilitada, a coluna “sugerido” exibe ${context.deprRate}% de redução sobre o preço captado para apoiar uma conversa de negociação.</p>
    </div>` : ''}
  </div>
</section>`;
}

function renderConclusionSection(context) {
  const messages = [];

  if (context.stats.median) {
    messages.push(`A mediana global observada foi ${formatCurrency(context.stats.median)}.`);
  }

  if (context.stats.p25 && context.stats.p75) {
    messages.push(`A faixa de maior aderência ficou entre ${formatCurrency(context.stats.p25)} e ${formatCurrency(context.stats.p75)}.`);
  }

  if (context.opportunities.length) {
    messages.push(`Há ${context.opportunities.length} oportunidade${context.opportunities.length === 1 ? '' : 's'} imediata${context.opportunities.length === 1 ? '' : 's'} destacada${context.opportunities.length === 1 ? '' : 's'} abaixo da mediana dos respectivos conjuntos.`);
  }

  if (context.stats.staleCount) {
    messages.push(`${context.stats.staleCount} anúncio${context.stats.staleCount === 1 ? '' : 's'} exige${context.stats.staleCount === 1 ? '' : 'm'} revisão por estar${context.stats.staleCount === 1 ? '' : 'em'} acima de 90 dias sem atualização.`);
  }

  if (!messages.length) {
    messages.push('A base disponível não trouxe volume suficiente para uma conclusão estatística mais forte.');
  }

  return `
<section class="section conclusion">
  <div class="section__head">
    <div>
      <div class="section__eyebrow">Fechamento</div>
      <h2 class="section__title">Conclusão executiva</h2>
    </div>
  </div>
  <p class="conclusion__text">${esc(messages.join(' '))}</p>
</section>`;
}

function renderDocumentFooter(context) {
  return `
<footer class="document-footer">
  <div class="document-footer__brand">
    ${context.logo ? `<img src="${context.logo}" alt="" class="document-footer__logo">` : ''}
    <span>${esc(context.company)}</span>
  </div>
  <div class="document-footer__copy">
    Relatório emitido automaticamente com base nos dados selecionados na extensão. Uso comparativo e informativo; não substitui avaliação técnica formal.
  </div>
  <div class="document-footer__meta">Emitido em ${context.generatedShort}</div>
</footer>`;
}

function metricCard(label, value, description, tone) {
  return `
<div class="metric-card metric-card--${tone}">
  <div class="metric-card__label">${esc(label)}</div>
  <div class="metric-card__value">${esc(value)}</div>
  <div class="metric-card__desc">${esc(description)}</div>
</div>`;
}

function detailTile(label, value) {
  return `
<div class="detail-tile">
  <div class="detail-tile__label">${esc(label)}</div>
  <div class="detail-tile__value">${esc(value)}</div>
</div>`;
}

function legendItem(tone, title, text) {
  return `
<div class="legend__item legend__item--${tone}">
  <div class="legend__title">${esc(title)}</div>
  <div class="legend__text">${esc(text)}</div>
</div>`;
}

function buildDocumentCss(variant) {
  const pageRule = variant === 'mobile'
    ? '@page{size:110mm 180mm;margin:8mm 7mm 10mm}'
    : '@page{size:A4 portrait;margin:14mm 12mm 16mm}';

  return `
:root{
  --navy:#102a43;
  --navy-strong:#0b1f32;
  --navy-soft:#17406b;
  --gold:#c58b2b;
  --paper:#edf2f7;
  --surface:#ffffff;
  --surface-soft:#f8fafc;
  --border:#d9e2ec;
  --muted:#52606d;
  --text:#102a43;
  --good:#137752;
  --good-bg:#e7f8ef;
  --warn:#b7791f;
  --warn-bg:#fff3da;
  --danger:#b33a3a;
  --danger-bg:#fde8e8;
  --weak:#6b7280;
  --weak-bg:#f3f4f6;
  --sold:#2563eb;
  --sold-bg:#e6f0ff;
  color-scheme:light;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{
  font-family:'Manrope',system-ui,sans-serif;
  color:var(--text);
  background:
    radial-gradient(circle at top left, rgba(197,139,43,.18), transparent 22rem),
    linear-gradient(180deg, #dfe7ef 0%, #eef3f8 18rem, #f4f7fb 100%);
  -webkit-font-smoothing:antialiased;
}
a{color:inherit}
.screen-toolbar{
  position:sticky;
  top:0;
  z-index:20;
  display:flex;
  align-items:center;
  gap:12px;
  justify-content:space-between;
  padding:12px 18px;
  background:rgba(11,31,50,.96);
  color:#fff;
  box-shadow:0 10px 28px rgba(11,31,50,.25);
  backdrop-filter:blur(10px);
}
.screen-toolbar__brand{
  font-size:.92rem;
  font-weight:800;
  display:flex;
  gap:8px;
  align-items:center;
}
.screen-toolbar__brand span{
  font-weight:600;
  color:rgba(255,255,255,.58);
}
.screen-toolbar__meta{
  flex:1;
  min-width:0;
  font-size:.78rem;
  color:rgba(255,255,255,.72);
}
.screen-toolbar__actions{
  display:flex;
  gap:8px;
  flex-wrap:wrap;
}
.screen-toolbar__button{
  appearance:none;
  border:1px solid rgba(255,255,255,.16);
  background:rgba(255,255,255,.08);
  color:#fff;
  border-radius:999px;
  padding:9px 16px;
  font:inherit;
  font-size:.82rem;
  font-weight:700;
  cursor:pointer;
}
.screen-toolbar__button--primary{
  background:linear-gradient(135deg, var(--gold), #d89e40);
  border-color:transparent;
  color:#fff;
}
.document-shell{
  width:100%;
  max-width:${variant === 'mobile' ? '460px' : '1040px'};
  margin:0 auto;
  padding:24px 14px 44px;
}
.document-card{
  background:var(--surface);
  border:1px solid rgba(16,42,67,.08);
  border-radius:28px;
  overflow:hidden;
  box-shadow:0 28px 80px rgba(16,42,67,.12);
}
.document-header{
  padding:28px 28px 24px;
  background:
    linear-gradient(145deg, rgba(255,255,255,.07), transparent),
    linear-gradient(135deg, var(--navy-strong), var(--navy-soft));
  color:#fff;
}
.document-header__top{
  display:flex;
  justify-content:space-between;
  align-items:flex-start;
  gap:18px;
  margin-bottom:26px;
}
.brand-block{
  display:flex;
  align-items:center;
  gap:14px;
  min-width:0;
}
.brand-block__logo{
  width:58px;
  height:58px;
  object-fit:contain;
  border-radius:16px;
  background:rgba(255,255,255,.08);
  padding:8px;
  flex-shrink:0;
}
.brand-block__text{
  display:flex;
  flex-direction:column;
  gap:4px;
}
.brand-block__eyebrow{
  font-size:.72rem;
  font-weight:800;
  text-transform:uppercase;
  letter-spacing:.14em;
  color:#d9e2ec;
}
.brand-block__name{
  font-size:1.3rem;
  font-weight:800;
  line-height:1.1;
}
.header-meta{
  display:flex;
  flex-direction:column;
  gap:7px;
  font-size:.8rem;
  color:rgba(255,255,255,.84);
  text-align:right;
}
.hero{
  display:flex;
  flex-direction:column;
  gap:14px;
}
.hero__eyebrow{
  font-size:.72rem;
  font-weight:800;
  text-transform:uppercase;
  letter-spacing:.16em;
  color:#f0b85a;
}
.hero__title{
  margin:0;
  font-size:${variant === 'mobile' ? '1.7rem' : '2.05rem'};
  line-height:1.05;
  font-weight:800;
}
.hero__summary{
  margin:0;
  max-width:48rem;
  font-size:${variant === 'mobile' ? '.96rem' : '1rem'};
  line-height:1.65;
  color:rgba(255,255,255,.82);
}
.chip-row{
  display:flex;
  flex-wrap:wrap;
  gap:8px;
}
.chip{
  display:inline-flex;
  align-items:center;
  padding:8px 12px;
  border-radius:999px;
  font-size:.76rem;
  font-weight:700;
  color:#fff;
  background:rgba(255,255,255,.1);
  border:1px solid rgba(255,255,255,.14);
}
.document-main{
  padding:${variant === 'mobile' ? '18px 18px 24px' : '22px 24px 28px'};
  display:flex;
  flex-direction:column;
  gap:18px;
}
.section{
  display:flex;
  flex-direction:column;
  gap:14px;
  padding:${variant === 'mobile' ? '18px' : '20px'};
  border:1px solid var(--border);
  border-radius:22px;
  background:var(--surface);
}
.section--compact{
  gap:12px;
}
.section__head{
  display:flex;
  justify-content:space-between;
  align-items:flex-start;
  gap:12px;
}
.section__eyebrow{
  font-size:.7rem;
  font-weight:800;
  text-transform:uppercase;
  letter-spacing:.16em;
  color:var(--gold);
  margin-bottom:4px;
}
.section__title{
  margin:0;
  font-size:${variant === 'mobile' ? '1.08rem' : '1.16rem'};
  line-height:1.15;
}
.section__meta{
  font-size:.76rem;
  font-weight:700;
  color:var(--muted);
  white-space:nowrap;
}
.summary-card{
  border-left:4px solid var(--gold);
  background:var(--surface-soft);
  padding:14px 16px;
  border-radius:0 16px 16px 0;
  color:var(--text);
  line-height:1.7;
}
.summary-card p{
  margin:0;
}
.highlight-strip{
  display:grid;
  grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));
  gap:12px;
}
.highlight-strip__item{
  padding:14px;
  border-radius:18px;
  background:var(--good-bg);
  border:1px solid rgba(19,119,82,.18);
}
.highlight-strip__label{
  font-size:.68rem;
  font-weight:800;
  letter-spacing:.12em;
  text-transform:uppercase;
  color:var(--good);
  margin-bottom:6px;
}
.highlight-strip__title{
  font-size:.92rem;
  font-weight:800;
  line-height:1.35;
  margin-bottom:4px;
}
.highlight-strip__text{
  font-size:.78rem;
  color:var(--muted);
}
.metric-grid{
  display:grid;
  gap:12px;
}
.metric-grid--global{
  grid-template-columns:repeat(${variant === 'mobile' ? '2' : '4'}, minmax(0, 1fr));
}
.metric-grid--group{
  grid-template-columns:repeat(${variant === 'mobile' ? '2' : '3'}, minmax(0, 1fr));
}
.metric-grid--compact{
  grid-template-columns:repeat(${variant === 'mobile' ? '2' : '4'}, minmax(0, 1fr));
}
.metric-card{
  min-width:0;
  padding:14px 14px 13px;
  border-radius:18px;
  border:1px solid var(--border);
  background:var(--surface-soft);
}
.metric-card--highlight{
  background:linear-gradient(135deg, var(--navy), #193f67);
  border-color:transparent;
}
.metric-card--warning{
  background:var(--warn-bg);
  border-color:rgba(183,121,31,.2);
}
.metric-card--info{
  background:#eaf3fb;
  border-color:#c3d8ea;
}
.metric-card__label{
  font-size:.68rem;
  font-weight:800;
  text-transform:uppercase;
  letter-spacing:.14em;
  color:var(--muted);
  margin-bottom:8px;
}
.metric-card--highlight .metric-card__label{
  color:rgba(255,255,255,.6);
}
.metric-card__value{
  font-size:${variant === 'mobile' ? '1rem' : '1.1rem'};
  font-weight:800;
  line-height:1.25;
  color:var(--text);
}
.metric-card--highlight .metric-card__value{
  color:#fff;
}
.metric-card__desc{
  margin-top:7px;
  font-size:.77rem;
  line-height:1.5;
  color:var(--muted);
}
.metric-card--highlight .metric-card__desc{
  color:rgba(255,255,255,.7);
}
.insight-panel{
  padding:16px;
  border-radius:20px;
  background:#f4f8fb;
  border:1px solid #d7e5ef;
}
.insight-panel__header{
  display:flex;
  justify-content:space-between;
  gap:12px;
  margin-bottom:12px;
}
.insight-panel__header h3{
  margin:0;
  font-size:.95rem;
}
.insight-panel__header span{
  font-size:.75rem;
  color:var(--muted);
  font-weight:700;
}
.legend{
  display:grid;
  grid-template-columns:repeat(${variant === 'mobile' ? '1' : '5'}, minmax(0, 1fr));
  gap:10px;
}
.legend__item{
  padding:12px 13px;
  border-radius:16px;
  border:1px solid var(--border);
  background:var(--surface-soft);
}
.legend__item--below{background:var(--good-bg);border-color:rgba(19,119,82,.18)}
.legend__item--range{background:var(--warn-bg);border-color:rgba(183,121,31,.18)}
.legend__item--above{background:var(--danger-bg);border-color:rgba(179,58,58,.18)}
.legend__item--weak{background:var(--weak-bg);border-color:#d1d5db}
.legend__item--inactive{background:#f8fafc;border-color:#d9e2ec}
.legend__title{
  font-size:.77rem;
  font-weight:800;
  margin-bottom:4px;
}
.legend__text{
  font-size:.74rem;
  color:var(--muted);
  line-height:1.5;
}
.group-section__summary{
  margin:0;
  color:var(--muted);
  line-height:1.65;
}
.detail-band{
  display:grid;
  grid-template-columns:repeat(${variant === 'mobile' ? '1' : '2'}, minmax(0, 1fr));
  gap:12px;
}
.detail-band__block{
  padding:14px 15px;
  border-radius:18px;
}
.detail-band__block--good{
  background:var(--good-bg);
  border:1px solid rgba(19,119,82,.18);
}
.detail-band__block--warn{
  background:var(--warn-bg);
  border:1px solid rgba(183,121,31,.18);
}
.detail-band__block h3{
  margin:0 0 8px;
  font-size:.88rem;
}
.inline-list{
  margin:0;
  padding-left:18px;
  display:flex;
  flex-direction:column;
  gap:6px;
  font-size:.8rem;
  line-height:1.55;
}
.property-stack{
  display:flex;
  flex-direction:column;
  gap:12px;
}
.property-card{
  border:1px solid var(--border);
  border-radius:20px;
  padding:16px;
  background:var(--surface-soft);
}
.property-card--below{border-color:rgba(19,119,82,.24);background:var(--good-bg)}
.property-card--range{border-color:rgba(183,121,31,.22);background:var(--warn-bg)}
.property-card--above{border-color:rgba(179,58,58,.22);background:var(--danger-bg)}
.property-card--weak{border-color:#d1d5db;background:var(--weak-bg)}
.property-card--inactive{border-color:#d9e2ec;background:#f8fafc}
.property-card__head{
  display:flex;
  justify-content:space-between;
  align-items:flex-start;
  gap:12px;
  margin-bottom:10px;
}
.property-card__identity{
  min-width:0;
}
.property-card__title{
  margin:0;
  font-size:.98rem;
  line-height:1.35;
}
.property-card__title a{
  text-decoration:none;
}
.property-card__meta{
  margin:6px 0 0;
  font-size:.78rem;
  color:var(--muted);
  line-height:1.55;
}
.property-card__pricing{
  margin-bottom:12px;
}
.property-card__price{
  font-size:1.2rem;
  font-weight:800;
  line-height:1.2;
}
.property-card__delta{
  margin-top:5px;
  font-size:.78rem;
  color:var(--muted);
}
.verdict{
  margin-bottom:12px;
  padding:12px 13px;
  border-radius:16px;
  border-left:4px solid transparent;
  background:rgba(255,255,255,.54);
}
.verdict--below{border-left-color:var(--good)}
.verdict--range{border-left-color:var(--warn)}
.verdict--above{border-left-color:var(--danger)}
.verdict--weak{border-left-color:var(--weak)}
.verdict--inactive{border-left-color:#94a3b8}
.verdict__label{
  font-size:.76rem;
  font-weight:800;
  text-transform:uppercase;
  letter-spacing:.14em;
  margin-bottom:4px;
}
.verdict__text{
  font-size:.82rem;
  line-height:1.6;
}
.detail-grid{
  display:grid;
  grid-template-columns:repeat(2, minmax(0, 1fr));
  gap:10px;
}
.detail-tile{
  padding:11px 12px;
  border-radius:16px;
  background:#fff;
  border:1px solid rgba(16,42,67,.08);
}
.detail-tile__label{
  font-size:.66rem;
  font-weight:800;
  letter-spacing:.14em;
  text-transform:uppercase;
  color:var(--muted);
  margin-bottom:6px;
}
.detail-tile__value{
  font-size:.82rem;
  line-height:1.45;
  font-weight:700;
}
.table-wrap{
  overflow:auto;
  border:1px solid var(--border);
  border-radius:20px;
}
.property-table{
  width:100%;
  border-collapse:collapse;
  table-layout:fixed;
  min-width:860px;
}
.property-table thead th{
  padding:12px 10px;
  text-align:left;
  font-size:.68rem;
  font-weight:800;
  text-transform:uppercase;
  letter-spacing:.12em;
  color:rgba(255,255,255,.78);
  background:var(--navy);
}
.property-table tbody td{
  padding:12px 10px;
  vertical-align:top;
  border-bottom:1px solid var(--border);
  font-size:.82rem;
  line-height:1.55;
}
.property-row--below td:first-child{box-shadow:inset 4px 0 0 var(--good)}
.property-row--range td:first-child{box-shadow:inset 4px 0 0 var(--warn)}
.property-row--above td:first-child{box-shadow:inset 4px 0 0 var(--danger)}
.property-row--weak td:first-child{box-shadow:inset 4px 0 0 var(--weak)}
.property-row--inactive td:first-child{box-shadow:inset 4px 0 0 #94a3b8}
.property-row__property{
  width:30%;
}
.property-row__title{
  font-weight:800;
  color:var(--text);
  margin-bottom:4px;
}
.property-row__title a{
  text-decoration:none;
}
.property-row__meta,
.property-row__sub{
  font-size:.74rem;
  color:var(--muted);
}
.property-row__strong{
  font-weight:800;
  color:var(--text);
}
.status-pill,
.tone-pill{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  padding:6px 10px;
  border-radius:999px;
  font-size:.7rem;
  font-weight:800;
  white-space:nowrap;
}
.status-pill--active{background:var(--good-bg);color:var(--good)}
.status-pill--price{background:var(--warn-bg);color:var(--warn)}
.status-pill--danger{background:var(--danger-bg);color:var(--danger)}
.status-pill--sold{background:var(--sold-bg);color:var(--sold)}
.status-pill--neutral{background:var(--weak-bg);color:var(--weak)}
.tone-pill--below{background:var(--good-bg);color:var(--good)}
.tone-pill--range{background:var(--warn-bg);color:var(--warn)}
.tone-pill--above{background:var(--danger-bg);color:var(--danger)}
.tone-pill--weak{background:var(--weak-bg);color:var(--weak)}
.tone-pill--inactive{background:#f8fafc;color:#94a3b8}
.deviation{
  font-weight:800;
}
.deviation--below{color:var(--good)}
.deviation--range{color:var(--warn)}
.deviation--above{color:var(--danger)}
.deviation--weak,
.deviation--inactive{color:var(--weak)}
.locked-section{
  background:linear-gradient(135deg, var(--navy-strong), var(--navy-soft));
  color:#fff;
}
.locked-section__text{
  margin:0;
  line-height:1.65;
  color:rgba(255,255,255,.82);
}
.locked-section__action{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  align-self:flex-start;
  padding:12px 16px;
  border-radius:999px;
  background:linear-gradient(135deg, var(--gold), #d89e40);
  color:#fff;
  font-weight:800;
  text-decoration:none;
}
.method-grid{
  display:grid;
  grid-template-columns:repeat(${variant === 'mobile' ? '1' : '2'}, minmax(0, 1fr));
  gap:12px;
}
.method-card{
  padding:14px 15px;
  border-radius:18px;
  background:var(--surface-soft);
  border:1px solid var(--border);
}
.method-card h3{
  margin:0 0 6px;
  font-size:.9rem;
}
.method-card p{
  margin:0;
  color:var(--muted);
  font-size:.82rem;
  line-height:1.65;
}
.conclusion{
  background:linear-gradient(135deg, rgba(16,42,67,.98), rgba(23,64,107,.96));
  color:#fff;
}
.conclusion .section__eyebrow{
  color:#f0b85a;
}
.conclusion .section__meta{
  color:rgba(255,255,255,.68);
}
.conclusion__text{
  margin:0;
  max-width:52rem;
  color:rgba(255,255,255,.84);
  line-height:1.75;
}
.document-footer{
  display:grid;
  gap:8px;
  padding:18px 24px 22px;
  border-top:1px solid var(--border);
  background:#f7fafc;
}
.document-footer__brand{
  display:flex;
  align-items:center;
  gap:10px;
  font-weight:800;
}
.document-footer__logo{
  width:24px;
  height:24px;
  object-fit:contain;
  border-radius:6px;
}
.document-footer__copy{
  font-size:.78rem;
  line-height:1.6;
  color:var(--muted);
}
.document-footer__meta{
  font-size:.74rem;
  color:var(--muted);
  font-weight:700;
}
@media (max-width: 760px){
  .screen-toolbar{
    flex-direction:column;
    align-items:flex-start;
  }
  .section__head,
  .document-header__top,
  .insight-panel__header{
    flex-direction:column;
    align-items:flex-start;
  }
  .header-meta{
    text-align:left;
  }
  .metric-grid--global,
  .metric-grid--group,
  .metric-grid--compact,
  .highlight-strip,
  .method-grid,
  .legend{
    grid-template-columns:1fr;
  }
  .detail-grid{
    grid-template-columns:1fr;
  }
  .screen-toolbar__meta{
    width:100%;
  }
}
@media print{
  ${pageRule}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{
    background:#fff;
  }
  .no-print{
    display:none !important;
  }
  .document-shell{
    max-width:none;
    padding:0;
  }
  .document-card{
    border:none;
    border-radius:0;
    box-shadow:none;
  }
  .section,
  .metric-card,
  .highlight-strip__item,
  .detail-band__block,
  .property-card,
  .method-card{
    break-inside:avoid;
    page-break-inside:avoid;
  }
  .property-table thead{
    display:table-header-group;
  }
  .property-table tbody tr{
    break-inside:avoid;
    page-break-inside:avoid;
  }
}`;
}

function buildDeltaText(initialPrice, price, deltaFromInitial) {
  if (!initialPrice || !price || deltaFromInitial === null) return '';
  const direction = deltaFromInitial > 0 ? 'acima' : 'abaixo';
  return `Preço inicial ${formatCurrency(initialPrice)} • ${formatPercent(deltaFromInitial)} ${direction} do valor atual`;
}

function compareItems(a, b) {
  const statusDiff = (STATUS_ORDER[a.status] ?? 99) - (STATUS_ORDER[b.status] ?? 99);
  if (statusDiff !== 0) return statusDiff;
  return Number(b.priceCurrent || b.price || 0) - Number(a.priceCurrent || a.price || 0);
}

function formatCurrency(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '—';
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 0,
  }).format(number);
}

function formatPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  const sign = number > 0 ? '+' : '';
  return `${sign}${number.toFixed(1).replace('.', ',')}%`;
}

function formatArea(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return '—';
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: number % 1 === 0 ? 0 : 1,
    maximumFractionDigits: 1,
  }).format(number);
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function daysSince(dateStr) {
  if (!dateStr) return null;
  const date = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000));
}

function normalizeGroupKey(value) {
  return String(value || '').trim().toLowerCase();
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = p * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
