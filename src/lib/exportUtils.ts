import { loadPdfRuntime } from './pdfRuntime';
import { formatDate, formatCurrency, roundPrice } from './utils';
import type { SalesReportData, ReportKpis } from '../types';

export interface ExcelColumn<T> {
  header: string;
  /** Extract a raw value; if omitted, we just return the field. */
  value: (row: T) => string | number | null | undefined;
  width?: number;
}

interface ExportToExcelOptions {
  /** Optional summary block rendered ABOVE the table on the same sheet. */
  summary?: Array<{ label: string; value: string }>;
  /** Explicit money headers; avoids relying on labels when reports vary. */
  moneyHeaders?: string[];
  /** Currency symbol displayed by Excel while keeping values numeric. */
  currencySymbol?: string;
}

/**
 * Export an array of rows to a single-sheet .xlsx file.
 * Columns are declared explicitly so we control headers + formatting.
 * Currency cells receive a proper number format using the provided symbol
 * so Excel displays them as money (not as a string).
 */
export async function exportToExcel<T>(
  rows: T[],
  columns: ExcelColumn<T>[],
  fileName: string,
  sheetName = 'Reporte',
  options: ExportToExcelOptions = {},
): Promise<void> {
  const XLSX = await import('xlsx');
  const headerRow = columns.map(c => c.header);

  const dataMatrix: (string | number | null)[][] = rows.map(row =>
    columns.map(c => {
      const v = c.value(row);
      if (v === null || v === undefined) return '';
      return v as string | number;
    })
  );

  const ws = XLSX.utils.aoa_to_sheet([headerRow, ...dataMatrix]);

  // Column widths (characters). Excel uses ~7px per char; default 14.
  ws['!cols'] = columns.map(c => ({ wch: c.width ?? 18 }));

  // Pretty number format for currency columns — `formatCurrency` shows
  // values like "$ 1.234"; we keep the underlying number and let Excel
  // format it, so users can still SUM/AVG in the spreadsheet.
  // We only apply this when the header looks like a money column to avoid
  // touching the wrong cells.
  const moneyHeaders = new Set(options.moneyHeaders ?? ['Precio Unitario', 'Total', 'Ingresos', 'Monto']);
  const currencyFormat = options.currencySymbol
    ? `"${options.currencySymbol.replace(/"/g, '""')}" #,##0.00`
    : '#,##0.00';
  for (let r = 1; r <= dataMatrix.length; r++) {
    for (let c = 0; c < columns.length; c++) {
      if (!moneyHeaders.has(columns[c].header)) continue;
      const cellRef = XLSX.utils.encode_cell({ r, c });
      const cell = ws[cellRef];
      if (cell && typeof cell.v === 'number') {
        cell.z = currencyFormat;
      }
    }
  }

  // Optional summary block: shift the table down and add KPI rows on top.
  if (options.summary && options.summary.length > 0) {
    const summaryMatrix: string[][] = options.summary.map(s => [s.label, s.value]);
    const summarySheet = XLSX.utils.aoa_to_sheet([
      ...summaryMatrix,
      [], // spacer
      headerRow,
      ...dataMatrix,
    ]);
    summarySheet['!cols'] = ws['!cols'];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, summarySheet, sheetName.slice(0, 31));
    XLSX.writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
    return;
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
}

export interface WorkbookSheet {
  name: string;
  rows: Array<Array<string | number | Date | null>>;
  widths?: number[];
  headerRows?: number;
  moneyColumns?: number[];
  moneyCells?: Array<[number, number]>;
  dateColumns?: number[];
  dateTimeColumns?: number[];
}

export async function exportWorkbookToExcel(
  sheets: WorkbookSheet[],
  fileName: string,
  currencySymbol: string,
): Promise<void> {
  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();
  const currencyFormat = `"${currencySymbol.replace(/"/g, '""')}" #,##0.00`;
  for (const sheet of sheets) {
    const worksheet = XLSX.utils.aoa_to_sheet(sheet.rows, { cellDates: true });
    const headerRows = sheet.headerRows ?? 1;
    const maxColumns = Math.max(0, ...sheet.rows.map(row => row.length));
    worksheet['!cols'] = Array.from({ length: maxColumns }, (_, index) => ({ wch: sheet.widths?.[index] ?? 18 }));
    if (headerRows > 0 && sheet.rows.length > headerRows) {
      worksheet['!autofilter'] = { ref: `A${headerRows}:${XLSX.utils.encode_col(maxColumns - 1)}${sheet.rows.length}` };
      worksheet['!freeze'] = { xSplit: 0, ySplit: headerRows, topLeftCell: `A${headerRows + 1}`, activePane: 'bottomLeft', state: 'frozen' };
    }
    for (let rowIndex = 0; rowIndex < sheet.rows.length; rowIndex++) {
      for (const columnIndex of sheet.moneyColumns ?? []) {
        const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
        if (cell && typeof cell.v === 'number') cell.z = currencyFormat;
      }
      for (const [moneyRow, columnIndex] of sheet.moneyCells ?? []) {
        if (moneyRow !== rowIndex) continue;
        const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
        if (cell && typeof cell.v === 'number') cell.z = currencyFormat;
      }
      for (const columnIndex of sheet.dateColumns ?? []) {
        const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
        if (cell && sheet.rows[rowIndex]?.[columnIndex] instanceof Date) cell.z = 'dd/mm/yyyy';
      }
      for (const columnIndex of sheet.dateTimeColumns ?? []) {
        const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
        if (cell && sheet.rows[rowIndex]?.[columnIndex] instanceof Date) cell.z = 'dd/mm/yyyy hh:mm';
      }
    }
    XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name.slice(0, 31));
  }
  const { strFromU8, strToU8, unzipSync, zipSync } = await import('fflate');
  const archive = unzipSync(new Uint8Array(XLSX.write(workbook, { bookType: 'xlsx', type: 'array' })));
  for (const [index, sheet] of sheets.entries()) {
    const headerRows = sheet.headerRows ?? 1;
    if (headerRows <= 0) continue;
    const path = `xl/worksheets/sheet${index + 1}.xml`;
    const sheetBytes = archive[path];
    if (!sheetBytes) continue;
    const xml = strFromU8(sheetBytes);
    const frozenView = `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRows}" topLeftCell="A${headerRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;
    const updatedXml = /<sheetViews>[\s\S]*?<\/sheetViews>/.test(xml)
      ? xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, frozenView)
      : xml.replace(/(<dimension[^>]*\/>)/, `$1${frozenView}`);
    archive[path] = strToU8(updatedXml);
  }
  const output = zipSync(archive);
  const blob = new Blob([output], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ─── PDF ────────────────────────────────────────────────────────────────────

export interface PdfReportContext {
  businessName: string;
  catalogSlug?: string;
  /** Public URL of the logo (catalog_config.logoUrl). Optional. */
  logoUrl?: string;
  /** Range displayed in the header, already formatted. */
  rangeLabel: string;
  currencySymbol: string;
  /** Optional KPI block rendered after the header. */
  kpis?: ReportKpis;
}

const INDIGO_RGB: [number, number, number] = [99, 102, 241];
const ZEBRA_RGB: [number, number, number] = [248, 250, 252];

/**
 * Fetch an image URL and return a dataURL + detected format.
 * Returns null on any failure (CORS, 404, timeout) so the caller can fall
 * back to text-only header without throwing.
 */
async function fetchLogoAsDataUrl(
  url: string,
  timeoutMs = 4000,
): Promise<{ dataUrl: string; format: 'PNG' | 'JPEG' } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, mode: 'cors' });
    if (!res.ok) return null;
    const blob = await res.blob();
    const format: 'PNG' | 'JPEG' =
      blob.type.includes('jpeg') || blob.type.includes('jpg') ? 'JPEG' : 'PNG';

    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve({ dataUrl: reader.result, format });
        } else {
          resolve(null);
        }
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface ExportToPdfOptions {
  /** Title displayed in the header. Defaults to "Reporte de Ventas". */
  title?: string;
  /** Column definitions for jspdf-autotable. */
  columns: Array<{ header: string; dataKey: string }>;
  /** Map row → cell values (one entry per column dataKey). */
  rows: Array<Record<string, string | number>>;
  fileName: string;
  summaryOnly?: boolean;
  filtersLabel?: string;
  summaryRows?: Array<[string, string]>;
  summaryChart?: Array<{ label: string; value: number }>;
  summaryHighlights?: Array<{ label: string; value: string }>;
  orientation?: 'portrait' | 'landscape';
}

/**
 * Export a tabular PDF report with a branded header.
 *
 * Layout:
 *  - Header: businessName (bold) + catalogSlug (small) + range
 *  - Optional logo on the right (loaded best-effort; text-only fallback)
 *  - KPIs summary (4 cells) when provided
 *  - Main data table
 *  - Footer with generated-at + page numbers (via autoTable didDrawPage)
 */
export async function exportToPDF(
  ctx: PdfReportContext,
  options: ExportToPdfOptions,
): Promise<void> {
  const { jsPDF, autoTable } = await loadPdfRuntime();
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: options.orientation ?? 'portrait' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  const title = options.title ?? 'Reporte de Ventas';

  // Try to embed the logo (best-effort, non-blocking failure)
  const logoData = ctx.logoUrl ? await fetchLogoAsDataUrl(ctx.logoUrl) : null;
  const headerHeight = 30;

  // Header band
  doc.setFillColor(...INDIGO_RGB);
  doc.rect(0, 0, pageWidth, 8, 'F');

  // Logo (top-right) if available
  if (logoData) {
    try {
      const logoSize = 18;
      doc.addImage(
        logoData.dataUrl,
        logoData.format,
        pageWidth - margin - logoSize,
        12,
        logoSize,
        logoSize,
      );
    } catch {
      // ignore — text header still renders
    }
  }

  // Business name
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text(ctx.businessName || 'Mi Negocio', margin, 16);

  // Slug + title
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  if (ctx.catalogSlug) {
    doc.text(`@${ctx.catalogSlug}`, margin, 21);
  }
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(title, margin, 27);

  // Range (right side)
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  const rangeText = `Período: ${ctx.rangeLabel}`;
  const rangeWidth = doc.getTextWidth(rangeText);
  doc.text(rangeText, pageWidth - margin - rangeWidth - (logoData ? 22 : 0), 27);

  let cursorY = headerHeight + 4;

  // KPIs summary
  if (ctx.kpis) {
    const k = ctx.kpis;
    const cells: Array<[string, string]> = [
      ['Ventas Totales',   formatCurrency(roundPrice(k.totalSales))],
      ['Transacciones',    String(k.transactionCount)],
      ['Ticket Promedio',  formatCurrency(roundPrice(k.averageTicket))],
      ['Pendiente de cobro', formatCurrency(roundPrice(k.pendingAmount))],
    ];
    const colW = (pageWidth - margin * 2) / cells.length;
    cells.forEach(([label, value], i) => {
      const x = margin + i * colW;
      doc.setDrawColor(226, 232, 240);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(x + 1, cursorY, colW - 2, 16, 1.5, 1.5, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(label.toUpperCase(), x + 4, cursorY + 5);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(15, 23, 42);
      doc.text(value, x + 4, cursorY + 12);
    });
    cursorY += 22;
  }

  if (options.filtersLabel) {
    const filterText = doc.splitTextToSize(`Filtros: ${options.filtersLabel}`, pageWidth - margin * 2);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(filterText, margin, cursorY + 2);
    cursorY += filterText.length * 4 + 4;
  }

  if (options.summaryRows?.length) {
    const columns = 2;
    const cellWidth = (pageWidth - margin * 2) / columns;
    options.summaryRows.forEach(([label, value], index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const x = margin + column * cellWidth;
      const y = cursorY + row * 15;
      doc.setDrawColor(226, 232, 240);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(x + 1, y, cellWidth - 2, 12, 1.5, 1.5, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text(label.toUpperCase(), x + 4, y + 4);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(15, 23, 42);
      doc.text(doc.splitTextToSize(value, cellWidth - 8), x + 4, y + 9);
    });
    cursorY += Math.ceil(options.summaryRows.length / columns) * 15 + 4;
  }

  if (options.summaryOnly && options.summaryChart?.length) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text('Evolución de cobros por fecha de pago', margin, cursorY + 3);
    const chartTop = cursorY + 8;
    const chartHeight = 26;
    const baseline = chartTop + chartHeight;
    const chartWidth = pageWidth - margin * 2;
    const step = chartWidth / options.summaryChart.length;
    const barWidth = Math.max(1.5, Math.min(8, step * 0.58));
    const maxValue = Math.max(1, ...options.summaryChart.map(point => point.value));
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, baseline, pageWidth - margin, baseline);
    options.summaryChart.forEach((point, index) => {
      const height = Math.max(0.8, (Math.max(0, point.value) / maxValue) * (chartHeight - 3));
      const x = margin + index * step + (step - barWidth) / 2;
      doc.setFillColor(...INDIGO_RGB);
      doc.rect(x, baseline - height, barWidth, height, 'F');
      if (options.summaryChart!.length <= 14) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.5);
        doc.setTextColor(100, 116, 139);
        doc.text(point.label, x + barWidth / 2, baseline + 4, { align: 'center' });
      }
    });
    cursorY = baseline + 10;
  }

  if (options.summaryOnly && options.summaryHighlights?.length) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text('Productos con mayor ganancia bruta', margin, cursorY + 2);
    cursorY += 7;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(51, 65, 85);
    options.summaryHighlights.slice(0, 3).forEach((item, index) => {
      doc.text((index + 1) + '. ' + (doc.splitTextToSize(item.label, pageWidth - margin * 2 - 25)[0] ?? item.label), margin, cursorY + index * 4);
      const valueWidth = doc.getTextWidth(item.value);
      doc.text(item.value, pageWidth - margin - valueWidth, cursorY + index * 4);
    });
    cursorY += Math.min(options.summaryHighlights.length, 3) * 4 + 4;
  }

  // Main table
  if (!options.summaryOnly) autoTable(doc, {
    startY: cursorY,
    head: [options.columns.map(c => c.header)],
    body: options.rows.map(r => options.columns.map(c => r[c.dataKey] ?? '')),
    styles: {
      fontSize: 8.5,
      cellPadding: 2.5,
      lineColor: [226, 232, 240],
      lineWidth: 0.1,
      textColor: [30, 41, 59],
    },
    headStyles: {
      fillColor: INDIGO_RGB,
      textColor:  [255, 255, 255],
      fontStyle:  'bold',
      halign:     'left',
    },
    alternateRowStyles: { fillColor: ZEBRA_RGB },
    columnStyles: {
      // Numbers right-aligned by dataKey convention
      Total:          { halign: 'right', cellWidth: 22 },
      Cantidad:       { halign: 'right', cellWidth: 16 },
      'Precio Unit.': { halign: 'right', cellWidth: 22 },
    },
    didDrawPage: (data) => {
      const pageH = doc.internal.pageSize.getHeight();
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `Generado el ${new Date().toLocaleString('es-AR')}`,
        margin,
        pageH - 6,
      );
      const pageStr = `Página ${doc.getNumberOfPages()}`;
      const w = doc.getTextWidth(pageStr);
      doc.text(pageStr, pageWidth - margin - w, pageH - 6);
    },
    margin: { left: margin, right: margin, top: cursorY },
  });

  if (options.summaryOnly) {
    const pageH = doc.internal.pageSize.getHeight();
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(`Generado el ${new Date().toLocaleString('es-AR')}`, margin, pageH - 6);
    const pageStr = 'Página 1';
    doc.text(pageStr, pageWidth - margin - doc.getTextWidth(pageStr), pageH - 6);
  }

  doc.save(options.fileName.endsWith('.pdf') ? options.fileName : `${options.fileName}.pdf`);
}

// ─── Sales-specific helpers ─────────────────────────────────────────────────

/**
 * Excel export tailored for the Sales report.
 * Keeps numbers as numbers (so Excel can aggregate) but uses currency
 * formatting for money columns. The currency symbol is derived from the
 * user-supplied prefix; we do NOT bake the symbol into the cell text.
 */
export async function exportSalesReportToExcel(
  report: SalesReportData,
  fileName: string,
  currencySymbol: string,
  rangeLabel: string,
  businessName: string,
  filtersLabel = 'Sin filtros adicionales',
  comparison?: { rangeLabel: string; kpis: ReportKpis },
): Promise<void> {
  const excelDate = (value: string) => {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, (month || 1) - 1, day || 1);
  };
  const k = report.kpis;
  const summaryRows: Array<Array<string | number | Date | null>> = [
    ['REPORTE DE VENTAS', ''],
    ['Negocio', businessName],
    ['Período', rangeLabel],
    ['Filtros', filtersLabel],
    ['Comparado con', comparison?.rangeLabel ?? 'No disponible'],
    ['Vendido', roundPrice(k.totalSales)],
    ['Cobrado por fecha de pago', roundPrice(k.collectedAmount)],
    ['Por cobrar en ventas del período', roundPrice(k.pendingAmount)],
    ['Costo de lo vendido (costo completo)', k.costAvailableCount ? roundPrice(k.costOfGoodsSold) : 'Sin datos'],
    [`Ganancia bruta${k.costMissingCount ? ' (parcial: faltan costos)' : ''}`, k.costAvailableCount ? roundPrice(k.grossProfit) : 'Sin datos'],
    ['Gastos pagados registrados', roundPrice(k.expenseTotal)],
    [`Resultado después de gastos${k.costMissingCount ? ' (parcial)' : ''}`, k.costAvailableCount ? roundPrice(k.netProfit) : 'Sin datos'],
    ['Tickets', k.transactionCount],
    ['Unidades', k.unitsSold],
    ['Costo histórico completo', `${k.costAvailableCount} de ${k.transactionCount} tickets`],
    ['Cobros con fecha estimada', report.receipts.filter(receipt => receipt.legacyFallback).length],
    ['Vendido (período anterior)', comparison ? roundPrice(comparison.kpis.totalSales) : ''],
    ['Cobrado (período anterior)', comparison ? roundPrice(comparison.kpis.collectedAmount) : ''],
    [`Ganancia bruta (período anterior)${comparison?.kpis.costMissingCount ? ' parcial' : ''}`, comparison ? comparison.kpis.costAvailableCount ? roundPrice(comparison.kpis.grossProfit) : 'Sin datos' : ''],
    [`Resultado (período anterior)${comparison?.kpis.costMissingCount ? ' parcial' : ''}`, comparison ? comparison.kpis.costAvailableCount ? roundPrice(comparison.kpis.netProfit) : 'Sin datos' : ''],
  ];
  const ticketRows = report.sales.map(row => [
    row.ticketNumber, excelDate(row.date), row.client, row.productName, row.quantity,
    roundPrice(row.subtotal), roundPrice(row.discount), roundPrice(row.adjustment),
    roundPrice(row.shipping), roundPrice(row.total), roundPrice(row.collected),
    roundPrice(row.pending), row.status, row.paymentMethod,
  ]);
  const productRows = report.products.map(row => [
    row.ticketNumber, excelDate(row.date), row.productName, row.categoryName,
    row.holders.map(holder => holder.name).join(', ') || 'Sin titular',
    row.quantity, roundPrice(row.unitPrice), roundPrice(row.subtotal), roundPrice(row.discount),
    roundPrice(row.adjustment), roundPrice(row.total),
    row.cost === null ? '' : roundPrice(row.cost),
    row.grossProfit === null ? '' : roundPrice(row.grossProfit),
    row.costAvailable ? 'Sí' : 'Sin costo histórico',
  ]);
  const receiptRows = report.receipts.map(row => [
    excelDate(row.date), row.ticketNumber ?? 'Sin ticket asociado', row.paymentMethod,
    roundPrice(row.amount), row.description, row.legacyFallback ? 'Fecha estimada' : 'Registrado',
  ]);

  await exportWorkbookToExcel([
    {
      name: 'Resumen',
      rows: summaryRows,
      widths: [38, 42],
      headerRows: 0,
      moneyCells: [[5, 1], [6, 1], [7, 1], [8, 1], [9, 1], [10, 1], [11, 1], [16, 1], [17, 1], [18, 1], [19, 1]],
    },
    {
      name: 'Tickets',
      rows: [
        ['Ticket', 'Fecha de venta', 'Cliente', 'Productos', 'Unidades', 'Subtotal', 'Descuentos', 'Ajustes', 'Envío', 'Total final', 'Cobrado a hoy', 'Saldo pendiente', 'Estado', 'Medio registrado'],
        ...ticketRows,
      ],
      widths: [14, 16, 24, 42, 12, 16, 16, 16, 14, 16, 16, 18, 16, 20],
      moneyColumns: [5, 6, 7, 8, 9, 10, 11],
      dateColumns: [1],
    },
    {
      name: 'Productos vendidos',
      rows: [
        ['Ticket', 'Fecha', 'Producto', 'Categoría', 'Titular(es)', 'Cantidad', 'Precio unitario', 'Subtotal', 'Descuento', 'Ajuste aplicado', 'Importe neto producto', 'Costo histórico', 'Ganancia bruta', 'Costo disponible'],
        ...productRows,
      ],
      widths: [14, 16, 36, 22, 24, 12, 18, 16, 16, 18, 22, 18, 18, 20],
      moneyColumns: [6, 7, 8, 9, 10, 11, 12],
      dateColumns: [1],
    },
    {
      name: 'Cobros',
      rows: [
        ['Fecha de pago', 'Ticket', 'Medio de pago', 'Importe cobrado', 'Detalle', 'Origen de fecha'],
        ...receiptRows,
      ],
      widths: [16, 18, 20, 18, 48, 18],
      moneyColumns: [3],
      dateColumns: [0],
    },
  ], fileName, currencySymbol);
}

/**
 * Export either a one-page summary or a ticket-level detail report.
 */
export async function exportSalesReportToPDF(
  report: SalesReportData,
  ctx: PdfReportContext,
  mode: 'summary' | 'detail',
  filtersLabel = 'Sin filtros adicionales',
  comparison?: { rangeLabel: string; kpis: ReportKpis },
): Promise<void> {
  const k = report.kpis;
  const summaryRows: Array<[string, string]> = [
    ['Vendido', formatCurrency(roundPrice(k.totalSales))],
    ['Cobrado por fecha de pago', formatCurrency(roundPrice(k.collectedAmount))],
    ['Por cobrar en ventas del período', formatCurrency(roundPrice(k.pendingAmount))],
    ['Costo de lo vendido', k.costAvailableCount ? formatCurrency(roundPrice(k.costOfGoodsSold)) : 'Sin datos'],
    [`Ganancia bruta${k.costMissingCount ? ' (parcial: faltan costos)' : ''}`, k.costAvailableCount ? formatCurrency(roundPrice(k.grossProfit)) : 'Sin datos'],
    ['Gastos pagados registrados', formatCurrency(roundPrice(k.expenseTotal))],
    [`Resultado después de gastos${k.costMissingCount ? ' (parcial)' : ''}`, k.costAvailableCount ? formatCurrency(roundPrice(k.netProfit)) : 'Sin datos'],
    ['Tickets y unidades', `${k.transactionCount} tickets · ${k.unitsSold} unidades`],
    ['Costo histórico completo', `${k.costAvailableCount} de ${k.transactionCount} tickets; ${k.costMissingCount} incompletos`],
    ...(comparison ? [
      ['Período anterior', comparison.rangeLabel] as [string, string],
      ['Vendido anterior', formatCurrency(roundPrice(comparison.kpis.totalSales))] as [string, string],
      ['Cobrado anterior', formatCurrency(roundPrice(comparison.kpis.collectedAmount))] as [string, string],
      [`Ganancia bruta anterior${comparison.kpis.costMissingCount ? ' parcial' : ''}`, comparison.kpis.costAvailableCount ? formatCurrency(roundPrice(comparison.kpis.grossProfit)) : 'Sin datos'] as [string, string],
      [`Resultado anterior${comparison.kpis.costMissingCount ? ' parcial' : ''}`, comparison.kpis.costAvailableCount ? formatCurrency(roundPrice(comparison.kpis.netProfit)) : 'Sin datos'] as [string, string],
    ] : []),
  ];
  await exportToPDF(ctx, {
    title: mode === 'summary' ? 'Resumen de ventas' : 'Detalle de ventas',
    summaryOnly: mode === 'summary',
    // Keep the detailed ticket table near the top of each page.
    summaryRows: mode === 'summary' ? summaryRows : [...summaryRows.slice(0, 3), ...summaryRows.slice(7, 9)],
    summaryChart: report.daily.slice(-14).map(point => ({
      label: formatDate(point.date).slice(0, 5),
      value: point.total,
    })),
    summaryHighlights: report.topProducts
      .filter(product => product.grossProfit !== null)
      .sort((a, b) => (b.grossProfit ?? 0) - (a.grossProfit ?? 0))
      .slice(0, 3)
      .map(product => ({ label: product.productName, value: formatCurrency(roundPrice(product.grossProfit ?? 0)) })),
    orientation: mode === 'detail' ? 'landscape' : 'portrait',
    columns: [
      { header: 'Ticket', dataKey: 'ticket' },
      { header: 'Fecha', dataKey: 'fecha' },
      { header: 'Cliente', dataKey: 'cliente' },
      { header: 'Productos', dataKey: 'productos' },
      { header: 'Subtotal', dataKey: 'subtotal' },
      { header: 'Descuentos', dataKey: 'descuentos' },
      { header: 'Ajustes', dataKey: 'ajustes' },
      { header: 'Envío', dataKey: 'envio' },
      { header: 'Total final', dataKey: 'total' },
      { header: 'Cobrado a hoy', dataKey: 'cobrado' },
      { header: 'Saldo', dataKey: 'saldo' },
    ],
    rows: report.sales.map(row => ({
      ticket: row.ticketNumber,
      fecha: formatDate(row.date),
      cliente: row.client ?? 'Sin cliente',
      productos: row.productName,
      subtotal: formatCurrency(roundPrice(row.subtotal)),
      descuentos: formatCurrency(roundPrice(row.discount)),
      ajustes: formatCurrency(roundPrice(row.adjustment)),
      envio: formatCurrency(roundPrice(row.shipping)),
      total: formatCurrency(roundPrice(row.total)),
      cobrado: formatCurrency(roundPrice(row.collected)),
      saldo: formatCurrency(roundPrice(row.pending)),
    })),
    filtersLabel,
    fileName: `reporte-ventas-${mode}-${new Date().toISOString().slice(0, 10)}.pdf`,
  });
}
