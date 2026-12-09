import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Button, Card, EmptyState, ErrorMessage, Field, Input, PageTitle } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { businessQueryKeys } from '../lib/business-query-cache';
import { businessDayBounds, dateInputToday, money } from '../lib/format';

type SalesReport = {
  from: string;
  to: string;
  salesCount: number;
  grossRevenueMinor: number;
  returnsCount: number;
  returnsAmountMinor: number;
  grossProfitMinor?: number | null;
  grossMarginPercent?: number | null;
  knownCostMinor?: number | null;
  salesWithMissingCost?: number;
  byProduct: Array<{
    productId: string | null;
    productName: string;
    quantity: string;
    salesMinor: number;
    grossProfitMinor?: number | null;
    grossMarginPercent?: number | null;
  }>;
  byShift: Array<{
    shiftId: string | null;
    shiftNumber: number | null;
    shiftName: string;
    cashierUserId: string | null;
    salesCount: number;
    salesMinor: number;
  }>;
  byDay: Array<{ date: string; sales: number; totalMinor: number }>;
};

function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Could not load this report.';
}

function csvCell(value: string | number | null | undefined): string {
  let text = String(value ?? '');
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function downloadReport(report: SalesReport) {
  const rows = [
    ['Section', 'Date / name', 'Count / quantity', 'Sales (EGP)', 'Returns (EGP)', 'Gross profit (EGP)', 'Gross margin (%)'],
    ['Summary', 'Sales', report.salesCount, (report.grossRevenueMinor / 100).toFixed(2), (report.returnsAmountMinor / 100).toFixed(2), report.grossProfitMinor == null ? 'Unavailable' : (report.grossProfitMinor / 100).toFixed(2), report.grossMarginPercent ?? 'Unavailable'],
    ...report.byDay.map((day) => ['Daily', day.date, day.sales, (day.totalMinor / 100).toFixed(2), '', '', '']),
    ...report.byProduct.map((product) => ['Product', product.productName, product.quantity, (product.salesMinor / 100).toFixed(2), '', product.grossProfitMinor == null ? 'Unavailable' : (product.grossProfitMinor / 100).toFixed(2), product.grossMarginPercent ?? 'Unavailable']),
    ...report.byShift.map((shift) => ['Shift', shift.shiftName, shift.salesCount, (shift.salesMinor / 100).toFixed(2), '', '', '']),
  ];
  const content = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `christo-cafe-sales-${report.from.slice(0, 10)}-to-${report.to.slice(0, 10)}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function ReportsPage() {
  const today = dateInputToday();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [range, setRange] = useState({ from: today, to: today });
  const report = useQuery({
    queryKey: [...businessQueryKeys.salesReport, range.from, range.to],
    queryFn: () => {
      const bounds = { from: businessDayBounds(range.from).from, to: businessDayBounds(range.to).to };
      return api<SalesReport>(`/reports/sales?from=${encodeURIComponent(bounds.from)}&to=${encodeURIComponent(bounds.to)}`);
    },
  });
  const runReport = () => {
    if (from > to) return;
    setRange({ from, to });
  };

  return (
    <div>
      <PageTitle eyebrow="Business reporting" title="Sales & profitability" description="View recorded sales and separate returns. Gross profit is shown only when cost data is complete." />
      <Card className="p-5">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From (Cairo business date)"><Input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} /></Field>
          <Field label="To (Cairo business date)"><Input type="date" value={to} min={from} max={today} onChange={(event) => setTo(event.target.value)} /></Field>
          <Button type="button" onClick={runReport}>Run report</Button>
          {report.data && <Button type="button" variant="secondary" onClick={() => downloadReport(report.data!)}><Download size={16} /> Export CSV</Button>}
          {report.data && <Button type="button" variant="secondary" onClick={() => window.print()}><Printer size={16} /> Print</Button>}
        </div>
        {from > to && <p className="mt-3 text-sm text-red-700">The start date must be on or before the end date.</p>}
      </Card>
      {report.isLoading && <p className="py-8 text-sm text-cafe-muted">Loading report…</p>}
      {report.isError && <div className="mt-5"><ErrorMessage>{errorText(report.error)}</ErrorMessage></div>}
      {report.data && (
        <div id="report-print">
          <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Recorded sales" value={String(report.data.salesCount)} detail="Completed orders" />
            <Metric label="Gross revenue" value={money(report.data.grossRevenueMinor)} detail="Before separately recorded returns" />
            <Metric label="Returns" value={money(report.data.returnsAmountMinor)} detail={`${report.data.returnsCount} return records`} />
            <Metric label="Gross profit" value={report.data.grossProfitMinor == null ? 'Unavailable' : money(report.data.grossProfitMinor)} detail={report.data.grossMarginPercent == null ? 'Margin unavailable' : `${report.data.grossMarginPercent.toFixed(2)}% gross margin`} />
          </div>
          <div className="mt-5 grid gap-5 xl:grid-cols-[1.4fr_1fr]">
            <Card className="p-5">
              <h2 className="font-semibold">Revenue by Cairo business date</h2>
              {report.data.byDay.length ? <div className="mt-3 h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={report.data.byDay} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                    <defs><linearGradient id="reportSalesFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#527564" stopOpacity={0.28} /><stop offset="95%" stopColor="#527564" stopOpacity={0.02} /></linearGradient></defs>
                    <CartesianGrid stroke="#ece8df" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                    <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} tickFormatter={(value: number) => `${Math.round(value / 100)}`} />
                    <Tooltip formatter={(value) => money(Number(value))} />
                    <Area type="monotone" dataKey="totalMinor" name="Sales" stroke="#527564" fill="url(#reportSalesFill)" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div> : <EmptyState title="No sales in this period" detail="Recorded sales will appear here when available." />}
            </Card>
            <Card className="overflow-x-auto p-5">
              <h2 className="font-semibold">Sales by shift</h2>
              {report.data.byShift.length ? <table className="mt-3 w-full min-w-[380px] text-left text-sm">
                <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Shift</th><th>Orders</th><th>Sales</th></tr></thead>
                <tbody className="divide-y divide-cafe-sand/70">{report.data.byShift.map((shift, index) => <tr key={shift.shiftId ?? index}><td className="py-3">{shift.shiftName} {shift.shiftNumber ? `#${shift.shiftNumber}` : ''}</td><td>{shift.salesCount}</td><td className="font-semibold">{money(shift.salesMinor)}</td></tr>)}</tbody>
              </table> : <p className="mt-3 text-sm text-cafe-muted">No shift sales in this period.</p>}
            </Card>
          </div>
          <Card className="mt-5 overflow-x-auto p-5">
            <h2 className="font-semibold">Product performance</h2>
            {report.data.byProduct.length ? <table className="mt-3 w-full min-w-[600px] text-left text-sm">
              <thead className="text-xs uppercase text-cafe-muted"><tr><th className="py-2">Product</th><th>Quantity sold</th><th>Sales</th><th>Gross profit</th><th>Gross margin</th></tr></thead>
              <tbody className="divide-y divide-cafe-sand/70">{report.data.byProduct.map((product, index) => <tr key={product.productId ?? `${product.productName}-${index}`}><td className="py-3 font-medium">{product.productName}</td><td>{product.quantity}</td><td>{money(product.salesMinor)}</td><td>{product.grossProfitMinor == null ? 'Unavailable' : money(product.grossProfitMinor)}</td><td>{product.grossMarginPercent == null ? 'Unavailable' : `${product.grossMarginPercent.toFixed(2)}%`}</td></tr>)}</tbody>
            </table> : <p className="mt-3 text-sm text-cafe-muted">No product sales in this period.</p>}
          </Card>
        </div>
      )}
      <style>{`@media print { body * { visibility: hidden !important; } #report-print, #report-print * { visibility: visible !important; } #report-print { position: absolute; inset: 0; width: 100%; } }`}</style>
    </div>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <Card className="p-5"><p className="text-xs font-semibold uppercase tracking-wide text-cafe-muted">{label}</p><p className="mt-2 text-2xl font-semibold tracking-tight text-cafe-ink">{value}</p><p className="mt-1 text-xs text-cafe-muted">{detail}</p></Card>;
}
