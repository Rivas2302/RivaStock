import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { useAuth } from '../AuthContext';
import { usePermission } from '../hooks/usePermission';
import {
  getCatalogAnalytics,
  type CatalogAnalyticsChannelFilter,
  type CatalogAnalyticsData,
  type CatalogAnalyticsDaily,
  type CatalogAnalyticsRange,
  type CatalogAnalyticsSummary,
} from '../lib/catalogAnalytics';
import { showToast } from '../lib/toast';
import '../styles/catalog-analytics.css';

const RANGE_OPTIONS: Array<{ value: CatalogAnalyticsRange; label: string }> = [
  { value: 7, label: '7 d�as' },
  { value: 30, label: '30 d�as' },
  { value: 90, label: '90 d�as' },
  { value: 365, label: '12 meses' },
];

const CHANNEL_OPTIONS: Array<{ value: CatalogAnalyticsChannelFilter; label: string }> = [
  { value: 'all', label: 'Todos' },
  { value: 'retail', label: 'Minorista' },
  { value: 'reseller', label: 'Revendedores' },
];

const EMPTY_SUMMARY: CatalogAnalyticsSummary = {
  visits: 0,
  visitors: 0,
  productViews: 0,
  productOpens: 0,
  searches: 0,
  categoryFilters: 0,
  addToCart: 0,
  whatsappClicks: 0,
  shares: 0,
  botQuestions: 0,
  checkoutStarts: 0,
  orders: 0,
  convertedVisitors: 0,
  orderValue: 0,
};

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function dateRange(days: CatalogAnalyticsRange): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  from.setDate(from.getDate() - days + 1);
  return { from: dateKey(from), to: dateKey(to) };
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 }).format(value || 0);
}

function formatChartNumber(value: number): string {
  return new Intl.NumberFormat('es-AR', { notation: 'compact', maximumFractionDigits: 1 }).format(value || 0);
}

function formatPercent(value: number): string {
  return `${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 }).format(value || 0)}%`;
}

function formatMoney(value: number): string {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(value || 0);
}

function formatDateLabel(value: string, options: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short' }): string {
  const date = new Date(`${value}T12:00:00`);
  return new Intl.DateTimeFormat('es-AR', options).format(date).replace('.', '');
}

function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}

function buildTrendPoints(rows: CatalogAnalyticsDaily[], range: CatalogAnalyticsRange) {
  if (range <= 30) {
    return rows.map((row) => ({
      label: formatDateLabel(row.date),
      visits: row.visits,
      products: row.productViews,
    }));
  }

  if (range === 365) {
    const buckets = new Map<string, { label: string; visits: number; products: number }>();
    rows.forEach((row) => {
      const key = row.date.slice(0, 7);
      const current = buckets.get(key) ?? {
        label: formatDateLabel(`${key}-01`, { month: 'short' }).replace(/^./, (letter) => letter.toUpperCase()),
        visits: 0,
        products: 0,
      };
      current.visits += row.visits;
      current.products += row.productViews;
      buckets.set(key, current);
    });
    return [...buckets.values()];
  }

  const points: Array<{ label: string; visits: number; products: number }> = [];
  for (let start = 0; start < rows.length; start += 7) {
    const bucket = rows.slice(start, start + 7);
    if (!bucket.length) continue;
    points.push({
      label: `${formatDateLabel(bucket[0].date)}-${formatDateLabel(bucket[bucket.length - 1].date)}`,
      visits: bucket.reduce((sum, row) => sum + row.visits, 0),
      products: bucket.reduce((sum, row) => sum + row.productViews, 0),
    });
  }
  return points;
}

function Metric({
  label,
  value,
  current,
  previous,
  detail,
}: {
  label: string;
  value: string;
  current: number;
  previous: number;
  detail?: string;
}) {
  const delta = percentChange(current, previous);
  const trend = delta === null ? 'Nuevo' : delta === 0 ? 'Sin cambios' : `${delta > 0 ? '+' : ''}${formatPercent(delta)}`;
  const isPositive = delta !== null && delta > 0;
  const isNegative = delta !== null && delta < 0;
  return (
    <div className="ca-metric">
      <p className="ca-metric-label">{label}</p>
      <p className="ca-metric-value">{value}</p>
      <p className="ca-metric-meta">
        {isPositive && <ArrowUpRight size={14} aria-hidden="true" />}
        {isNegative && <ArrowDownRight size={14} aria-hidden="true" />}
        <span>{trend} vs. per�odo anterior</span>
      </p>
      {detail && <p className="ca-metric-detail">{detail}</p>}
    </div>
  );
}

interface ChartPoint {
  label: string;
  tooltip?: string;
  [key: string]: string | number | undefined;
}

interface ChartSeries {
  key: string;
  label: string;
  color: 'primary' | 'secondary';
}

function IsometricBars({
  title,
  description,
  rows,
  series,
}: {
  title: string;
  description: string;
  rows: ChartPoint[];
  series: ChartSeries[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(280, Math.floor(entry.contentRect.width)));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const height = 276;
  const left = 42;
  const right = 10;
  const top = 18;
  const bottom = 38;
  const plotWidth = Math.max(1, width - left - right);
  const plotHeight = height - top - bottom;
  const values = rows.flatMap((row) => series.map((item) => Number(row[item.key] ?? 0)));
  const maxValue = Math.max(1, ...values);
  const labelStep = Math.max(1, Math.ceil(rows.length / 6));
  const groupWidth = rows.length ? plotWidth / rows.length : plotWidth;
  const barWidth = Math.max(2, Math.min(18, (groupWidth - 6) / Math.max(1, series.length) * 0.64));
  const seriesGap = 2;
  const groupBarsWidth = series.length * barWidth + Math.max(0, series.length - 1) * seriesGap;
  const depth = Math.min(6, Math.max(3, barWidth * 0.3));

  return (
    <section className="ca-chart-section" aria-label={title}>
      <div className="ca-section-heading">
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        {series.length > 1 && (
          <div className="ca-legend" aria-label="Referencias del gr�fico">
            {series.map((item) => <span key={item.key}><i className={`ca-legend-mark ${item.color}`} />{item.label}</span>)}
          </div>
        )}
      </div>
      <div ref={containerRef} className="ca-chart-frame">
        {rows.length === 0 ? (
          <div className="ca-chart-empty">Las visitas aparecer�n ac� cuando el seguimiento est� activo.</div>
        ) : (
          <svg
            className="ca-chart-svg"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`${title}. ${rows.length} per�odos representados.`}
          >
            <title>{title}</title>
            <desc>{description}. Cada columna muestra un valor con profundidad isom�trica.</desc>
            {[0, 1, 2, 3, 4].map((tick) => {
              const y = top + plotHeight - (plotHeight * tick / 4);
              const value = Math.round(maxValue * tick / 4);
              return (
                <g key={tick} className="ca-chart-gridline">
                  <line x1={left} y1={y} x2={width - right} y2={y} />
                  <text x={left - 8} y={y + 4} textAnchor="end">{formatChartNumber(value)}</text>
                </g>
              );
            })}
            <line className="ca-chart-axis" x1={left} y1={top + plotHeight} x2={width - right} y2={top + plotHeight} />
            {rows.map((row, index) => {
              const groupStart = left + index * groupWidth + groupWidth / 2 - groupBarsWidth / 2;
              return (
                <g key={`${row.label}-${index}`}>
                  {series.map((item, seriesIndex) => {
                    const value = Math.max(0, Number(row[item.key] ?? 0));
                    const barHeight = value > 0 ? Math.max(1, value / maxValue * plotHeight) : 0;
                    const x = groupStart + seriesIndex * (barWidth + seriesGap);
                    const y = top + plotHeight - barHeight;
                    return value > 0 ? (
                      <g key={item.key} className={`ca-bar ${item.color}`}>
                        <title>{`${row.tooltip ?? row.label}: ${item.label}, ${formatNumber(value)}`}</title>
                        <polygon className="ca-bar-side" points={`${x + barWidth},${y} ${x + barWidth + depth},${y - depth} ${x + barWidth + depth},${top + plotHeight - depth} ${x + barWidth},${top + plotHeight}`} />
                        <polygon className="ca-bar-top" points={`${x},${y} ${x + depth},${y - depth} ${x + barWidth + depth},${y - depth} ${x + barWidth},${y}`} />
                        <rect x={x} y={y} width={barWidth} height={barHeight} rx="0" />
                      </g>
                    ) : null;
                  })}
                  {(index % labelStep === 0 || index === rows.length - 1) && (
                    <text className="ca-chart-x-label" x={left + index * groupWidth + groupWidth / 2} y={height - 9} textAnchor="middle">{row.label}</text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </section>
  );
}

function makeInsight(data: CatalogAnalyticsData | null): { title: string; detail: string } {
  const summary = data?.summary ?? EMPTY_SUMMARY;
  const topProduct = data?.products[0];
  const topCategory = data?.categories[0];
  if (!summary.visitors) {
    return {
      title: 'Compart� el enlace para empezar a medir',
      detail: 'Publicalo en tus redes y envi�selo a tus clientes. El panel va a mostrar qu� canales y productos despiertan inter�s.',
    };
  }
  if (summary.visitors >= 8 && summary.orders === 0 && summary.addToCart === 0) {
    return {
      title: 'Hay visitas, pero todav�a no se convierten en pedidos',
      detail: 'Revis� que los productos m�s vistos tengan precio, fotos claras y disponibilidad actualizada.',
    };
  }
  if (topProduct && topProduct.views >= 3 && topProduct.orders === 0) {
    return {
      title: `"${topProduct.name}" concentra el inter�s`,
      detail: 'Prob� destacarlo en una publicaci�n y revis� su precio y disponibilidad para facilitar la consulta.',
    };
  }
  if (topCategory && topCategory.productViews + topCategory.productOpens >= 3 && topCategory.orders === 0) {
    return {
      title: `"${topCategory.name}" es la categor�a m�s explorada`,
      detail: 'Revis� las fotos y los precios de esos productos, y destac� el que mejor represente la categor�a en tus publicaciones.',
    };
  }
  if (summary.whatsappClicks > summary.orders && summary.whatsappClicks > 0) {
    return {
      title: 'WhatsApp genera m�s consultas que pedidos',
      detail: 'Manten� el n�mero de contacto visible y respond� r�pido las consultas que llegan desde el cat�logo.',
    };
  }
  return {
    title: 'Segu� compartiendo los productos que generan inter�s',
    detail: 'Us� el ranking para elegir qu� mostrar y compar� el resultado con el pr�ximo per�odo.',
  };
}

function downloadCsv(data: CatalogAnalyticsData): void {
  const rows: Array<Array<string | number>> = [
    ['Secci�n', 'Fecha / origen / categor�a / producto', 'Visitas o vistas', 'Aperturas / filtros', 'WhatsApp', 'Compartidos', 'Agregados al carrito', 'Pedidos', 'Monto de pedidos'],
    ...data.daily.map((row) => ['D�a', row.date, row.visits, row.productViews, '', '', row.addToCart, row.orders, '']),
    ...data.sources.map((row) => ['Origen', row.source, row.visits, '', '', '', '', row.orders, '']),
    ...data.categories.map((row) => ['Categor�a', row.name, row.productViews + row.productOpens, row.filterSelections, row.whatsappClicks, row.shares, row.cartAdds, row.orders, row.orderValue]),
    ...data.products.map((row) => ['Producto', `${row.name} (${row.category})`, row.views + row.opens, row.opens, row.whatsappClicks, row.shares, row.cartAdds, row.orders, row.orderValue]),
  ];
  const csv = `\uFEFF${rows.map((row) => row.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(';')).join('\r\n')}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `analitica-catalogo-${data.slug ?? 'negocio'}.csv`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function CatalogAnalytics({ embedded = false }: { embedded?: boolean }) {
  const { user } = useAuth();
  const canRead = usePermission('ventas', 'read');
  const [range, setRange] = useState<CatalogAnalyticsRange>(30);
  const [channel, setChannel] = useState<CatalogAnalyticsChannelFilter>('all');
  const [data, setData] = useState<CatalogAnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const dates = useMemo(() => dateRange(range), [range]);

  useEffect(() => {
    if (!user || !canRead) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getCatalogAnalytics(dates.from, dates.to, channel)
      .then((result) => { if (!cancelled) setData(result); })
      .catch((reason: unknown) => {
        if (cancelled) return;
        console.error('[catalog analytics] load failed:', reason);
        setError('No se pudieron cargar las estad�sticas. Reintent� en unos segundos.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user, canRead, dates.from, dates.to, channel, refreshKey]);

  const summary = data?.summary ?? EMPTY_SUMMARY;
  const previous = data?.previousSummary ?? EMPTY_SUMMARY;
  const trendPoints = useMemo(() => buildTrendPoints(data?.daily ?? [], range), [data, range]);
  const insight = makeInsight(data);
  const conversionRate = summary.visitors ? summary.convertedVisitors / summary.visitors * 100 : 0;
  const averageOrder = summary.orders ? summary.orderValue / summary.orders : 0;

  const handleCopyLink = async () => {
    if (!data?.slug) return;
    const url = `${window.location.origin}/catalogo/${data.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast('Enlace del cat�logo copiado.', 'success');
    } catch {
      showToast('No se pudo copiar el enlace. Abr� el cat�logo y copi� la direcci�n desde el navegador.', 'error');
    }
  };

  if (!canRead) {
    return <div className="ca-page"><p className="ca-error">No ten�s permiso para ver las estad�sticas del cat�logo.</p></div>;
  }

  return (
    <div className="ca-page">
      <header className="ca-header">
        <div>
          {!embedded && <Link to="/reportes" className="ca-back-link"><ArrowLeft size={16} aria-hidden="true" />Reportes</Link>}
          <h1>Rendimiento del cat�logo</h1>
          <p>Entend� qu� atrae visitas y qu� las convierte en consultas y pedidos.</p>
        </div>
        <div className="ca-header-actions">
          <button type="button" className="ca-button secondary" onClick={() => setRefreshKey((key) => key + 1)} disabled={loading}>
            <RefreshCw size={16} aria-hidden="true" className={loading ? 'ca-spin' : ''} />Actualizar
          </button>
          <button type="button" className="ca-button primary" onClick={() => data && downloadCsv(data)} disabled={!data || loading}>
            <Download size={16} aria-hidden="true" />Exportar CSV
          </button>
        </div>
      </header>

      <div className="ca-controls" role="group" aria-label="Filtros de estad�sticas">
        <div className="ca-segment" role="group" aria-label="Per�odo">
          {RANGE_OPTIONS.map((option) => (
            <button key={option.value} type="button" aria-pressed={range === option.value} onClick={() => setRange(option.value)}>
              {option.label}
            </button>
          ))}
        </div>
        <div className="ca-segment" role="group" aria-label="Canal del cat�logo">
          {CHANNEL_OPTIONS.map((option) => (
            <button key={option.value} type="button" aria-pressed={channel === option.value} onClick={() => setChannel(option.value)}>
              {option.label}
            </button>
          ))}
        </div>
        <span className="ca-range-label">{formatDateLabel(dates.from, { day: 'numeric', month: 'short', year: 'numeric' })} - {formatDateLabel(dates.to, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
      </div>

      {error && !data && (
        <div className="ca-error-state" role="alert">
          <p>No se pudieron cargar las estad�sticas.</p>
          <span>{error}</span>
          <button type="button" className="ca-button secondary" onClick={() => setRefreshKey((key) => key + 1)}>Reintentar</button>
        </div>
      )}

      {loading && !data ? (
        <div className="ca-loading" role="status" aria-label="Cargando estad�sticas">
          <div /><div /><div /><div />
        </div>
      ) : data ? (
        <>
          <section className="ca-metrics" aria-label="Resumen del per�odo">
            <Metric label="Visitas" value={formatNumber(summary.visits)} current={summary.visits} previous={previous.visits} detail="Aperturas del cat�logo" />
            <Metric label="Visitantes estimados" value={formatNumber(summary.visitors)} current={summary.visitors} previous={previous.visitors} detail="Sesiones an�nimas" />
            <Metric label="Vistas de producto" value={formatNumber(summary.productViews)} current={summary.productViews} previous={previous.productViews} detail={`${formatNumber(summary.productOpens)} aperturas r�pidas`} />
            <Metric label="Pedidos recibidos" value={formatNumber(summary.orders)} current={summary.orders} previous={previous.orders} detail={`${formatPercent(conversionRate)} de visitantes hicieron un pedido`} />
          </section>

          <div className="ca-supporting-metrics" aria-label="Otras interacciones">
            <span><strong>{formatNumber(summary.whatsappClicks)}</strong> clics a WhatsApp</span>
            <span><strong>{formatNumber(summary.addToCart)}</strong> productos agregados</span>
            <span><strong>{formatNumber(summary.checkoutStarts)}</strong> inicios de pedido</span>
            <span><strong>{formatNumber(summary.searches)}</strong> b�squedas</span>
            <span><strong>{formatNumber(summary.shares)}</strong> veces compartido</span>
            <span><strong>{formatNumber(summary.botQuestions)}</strong> consultas al asistente</span>
            <span><strong>{formatNumber(summary.categoryFilters)}</strong> filtros de categor�a</span>
            <span><strong>{formatMoney(summary.orderValue)}</strong> monto pedido</span>
            <span><strong>{formatMoney(averageOrder)}</strong> promedio por pedido</span>
          </div>

          <div className="ca-primary-chart">
            <IsometricBars
              title="Visitas y exploraci�n"
              description="Evoluci�n del cat�logo y de las visitas a productos"
              rows={trendPoints}
              series={[
                { key: 'visits', label: 'Visitas al cat�logo', color: 'primary' },
                { key: 'products', label: 'Vistas de producto', color: 'secondary' },
              ]}
            />
          </div>

          <section className="ca-insight" aria-label="Sugerencia">
            <div>
              <h2>{insight.title}</h2>
              <p>{insight.detail}</p>
            </div>
            <div className="ca-insight-actions">
              {data.slug && <button type="button" className="ca-button secondary" onClick={handleCopyLink}><Copy size={15} aria-hidden="true" />Copiar enlace</button>}
              {data.slug && <a className="ca-text-link" href={`/catalogo/${data.slug}`} target="_blank" rel="noreferrer">Ver cat�logo<ExternalLink size={14} aria-hidden="true" /></a>}
            </div>
          </section>

          <div className="ca-two-column">
            <section className="ca-chart-section">
              <IsometricBars
                title="De d�nde llegan"
                description="Visitas por origen del tr�fico"
                rows={data.sources.slice(0, 8).map((source) => ({
                  label: source.source.length > 14 ? `${source.source.slice(0, 12)}.` : source.source,
                  tooltip: source.source,
                  visits: source.visits,
                }))}
                series={[{ key: 'visits', label: 'Visitas', color: 'primary' }]}
              />
              {data.sources.length > 0 && <div className="ca-source-list" aria-label="Detalle de visitas por origen">
                <div className="ca-source-row heading"><span>Origen</span><span>Visitas</span><span>Visitantes</span><span>Pedidos</span></div>
                {data.sources.map((source) => <div className="ca-source-row" key={source.source} title={source.source}>
                  <span className="ca-source-name">{source.source}</span>
                  <strong>{formatNumber(source.visits)}</strong>
                  <strong>{formatNumber(source.visitors)}</strong>
                  <strong>{formatNumber(source.orders)}</strong>
                </div>)}
              </div>}
            </section>
            <section className="ca-chart-section">
              <div className="ca-section-heading">
                <div><h2>Recorrido hasta el pedido</h2><p>Sesiones que avanzan por cada etapa</p></div>
              </div>
              <div className="ca-funnel">
                {data.funnel.map((step, index) => {
                  const first = data.funnel[0]?.sessions ?? 0;
                  const previousStep = data.funnel[index - 1]?.sessions ?? first;
                  const progress = first ? step.sessions / first * 100 : 0;
                  const stepConversion = previousStep ? step.sessions / previousStep * 100 : 0;
                  return (
                    <div className="ca-funnel-step" key={step.event_key}>
                      <div className="ca-funnel-label"><span>{step.label}</span><strong>{formatNumber(step.sessions)}</strong></div>
                      <div className="ca-track" role="progressbar" aria-label={step.label} aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100}>
                        <div style={{ width: `${Math.min(100, progress)}%` }} />
                      </div>
                      {index > 0 && <p>{formatPercent(stepConversion)} de la etapa anterior</p>}
                    </div>
                  );
                })}
                {!data.funnel.some((step) => step.sessions > 0) && <p className="ca-empty-inline">El recorrido se completa a medida que las personas usan el cat�logo.</p>}
              </div>
              <p className="ca-footnote">La conversi�n cuenta sesiones, no datos personales ni clientes identificados.</p>
            </section>
          </div>

          <section className="ca-section">
            <div className="ca-section-heading">
              <div><h2>Categor�as m�s exploradas</h2><p>Aperturas de productos y filtros elegidos por categor�a</p></div>
            </div>
            {data.categories.length ? (
              <>
                <IsometricBars
                  title="Inter�s por categor�a"
                  description="Comparaci�n entre aperturas de productos y filtros elegidos"
                  rows={data.categories.slice(0, 8).map((category) => ({
                    label: category.name.length > 14 ? `${category.name.slice(0, 12)}.` : category.name,
                    tooltip: category.name,
                    explorations: category.productViews + category.productOpens,
                    filters: category.filterSelections,
                  }))}
                  series={[
                    { key: 'explorations', label: 'Productos explorados', color: 'primary' },
                    { key: 'filters', label: 'Filtros elegidos', color: 'secondary' },
                  ]}
                />
                <div className="ca-table-wrap">
                  <table className="ca-table ca-category-table">
                    <thead><tr><th>Categor�a</th><th>Productos</th><th>Vistas</th><th>Filtros</th><th>Carrito</th><th>WhatsApp</th><th>Compartidos</th><th>Pedidos</th><th>Monto</th></tr></thead>
                    <tbody>{data.categories.map((category) => (
                      <tr key={category.categoryId ?? category.name}>
                        <td>{category.name}</td>
                        <td>{formatNumber(category.products)}</td>
                        <td>
                          {formatNumber(category.productViews + category.productOpens)}
                          <small className="ca-table-detail">{formatNumber(category.productViews)} directas � {formatNumber(category.productOpens)} aperturas</small>
                        </td>
                        <td>{formatNumber(category.filterSelections)}</td>
                        <td>{formatNumber(category.cartAdds)}</td>
                        <td>{formatNumber(category.whatsappClicks)}</td>
                        <td>{formatNumber(category.shares)}</td>
                        <td>
                          {formatNumber(category.orders)}
                          <small className="ca-table-detail">{formatNumber(category.units)} unidades</small>
                        </td>
                        <td>{formatMoney(category.orderValue)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </>
            ) : <p className="ca-empty-inline">El ranking aparece cuando alguien elige una categor�a o abre alguno de sus productos.</p>}
          </section>

          <section className="ca-section">
            <div className="ca-section-heading">
              <div><h2>Productos m�s visitados</h2><p>Vistas directas, aperturas desde el cat�logo y acciones por producto</p></div>
            </div>
            {data.products.length ? (
              <div className="ca-table-wrap">
                <table className="ca-table ca-product-table">
                  <thead><tr><th>Producto</th><th>Vistas</th><th>WhatsApp</th><th>Compartidos</th><th>Carrito</th><th>Pedidos</th><th>Monto pedido</th></tr></thead>
                  <tbody>{data.products.map((product) => (
                    <tr key={product.productId}>
                      <td><span className="ca-product-name">{product.name}</span><small className="ca-product-category">{product.category}</small></td>
                      <td>{formatNumber(product.views + product.opens)}<small className="ca-table-detail">{formatNumber(product.views)} directas � {formatNumber(product.opens)} aperturas</small></td>
                      <td>{formatNumber(product.whatsappClicks)}</td>
                      <td>{formatNumber(product.shares)}</td>
                      <td>{formatNumber(product.cartAdds)}</td>
                      <td>{formatNumber(product.orders)}<small className="ca-table-detail">{formatNumber(product.units)} unidades</small></td>
                      <td>{formatMoney(product.orderValue)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="ca-empty-inline">El ranking aparece cuando alguien abre un producto, consulta por WhatsApp o lo comparte.</p>}
          </section>

          <div className="ca-two-column ca-lower-grid">
            <section className="ca-chart-section">
              <div className="ca-section-heading"><div><h2>Uso por dispositivo</h2><p>Tipo de pantalla aproximado</p></div></div>
              <div className="ca-breakdown">
                {data.devices.map((device) => {
                  const percent = summary.visits ? device.visits / summary.visits * 100 : 0;
                  const label = device.device === 'mobile' ? 'Celular' : device.device === 'tablet' ? 'Tablet' : device.device === 'desktop' ? 'Computadora' : 'Sin clasificar';
                  return <div className="ca-breakdown-row" key={device.device}>
                    <div><span>{label}</span><strong>{formatNumber(device.visits)} <small>{formatPercent(percent)}</small></strong></div>
                    <div className="ca-track"><div style={{ width: `${Math.min(100, percent)}%` }} /></div>
                  </div>;
                })}
                {!data.devices.length && <p className="ca-empty-inline">A�n no hay visitas registradas.</p>}
              </div>
            </section>

            <section className="ca-chart-section">
              <div className="ca-section-heading"><div><h2>Cu�ndo te visitan</h2><p>Distribuci�n por hora local de Argentina</p></div></div>
              <div className="ca-hours" role="img" aria-label="Visitas por hora del d�a">
                {data.hours.map((hour) => {
                  const max = Math.max(1, ...data.hours.map((item) => item.visits));
                  const height = hour.visits ? Math.max(4, hour.visits / max * 100) : 0;
                  return <div className="ca-hour" key={hour.hour} title={`${String(hour.hour).padStart(2, '0')}:00 � ${formatNumber(hour.visits)} visitas`}>
                    <span style={{ height: `${height}%` }} />
                    {hour.hour % 4 === 0 && <small>{String(hour.hour).padStart(2, '0')}</small>}
                  </div>;
                })}
              </div>
              <div className="ca-weekdays" role="img" aria-label="Visitas por d�a de la semana">
                {data.weekdays.map((day) => {
                  const max = Math.max(1, ...data.weekdays.map((item) => item.visits));
                  const height = day.visits ? Math.max(4, day.visits / max * 100) : 0;
                  const label = ['Do', 'Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'S�'][day.weekday] ?? '';
                  return <div className="ca-weekday" key={day.weekday} title={`${label} � ${formatNumber(day.visits)} visitas`}>
                    <b>{formatChartNumber(day.visits)}</b>
                    <span style={{ height: `${height}%` }} />
                    <small>{label}</small>
                  </div>;
                })}
              </div>
              <p className="ca-footnote">Los per�odos sin visitas tambi�n se muestran para comparar horarios.</p>
            </section>
          </div>

          <section className="ca-section ca-event-section">
            <div className="ca-section-heading"><div><h2>Interacciones del cat�logo</h2><p>Detalle de eventos medidos en el per�odo</p></div></div>
            <div className="ca-event-list">
              {data.eventTotals.map((event) => <div className="ca-event-row" key={event.event_key}>
                <span>{event.label}</span><strong>{formatNumber(event.events)}</strong><small>{formatNumber(event.sessions)} sesiones</small>
              </div>)}
            </div>
          </section>

          <footer className="ca-footer">
            <span>{data.trackedSince ? `Seguimiento activo desde ${formatDateLabel(data.trackedSince, { day: 'numeric', month: 'long', year: 'numeric' })}.` : 'El seguimiento empieza con la primera visita posterior a la activaci�n.'}</span>
            <span>Visitantes aproximados por sesi�n. No se guardan IP ni t�rminos buscados.</span>
          </footer>
        </>
      ) : null}

      {loading && data && <p className="ca-refreshing" role="status">Actualizando estad�sticas.</p>}
      {error && data && <p className="ca-inline-error" role="status">No se pudo actualizar el panel. Reintent� en unos segundos.</p>}
    </div>
  );
}

