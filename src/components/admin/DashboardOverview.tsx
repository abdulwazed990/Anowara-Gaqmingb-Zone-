import React, { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useApp } from '../../context/AppContext';
import { calculateOwnerShares } from '../../lib/defaults';
import { buildDailyReportSnapshot, buildMonthlyOwnerSummary } from '../../lib/firestoreService';
import { formatBDT, getTodayDateStr } from '../../lib/utils';

export const DashboardOverview: React.FC<{ onNavigate: (tab: string) => void }> = ({
  onNavigate,
}) => {
  const { invoices, bookings, stations, cashMovements, businessDays, products } = useApp();
  const today = getTodayDateStr();
  const monthKey = today.slice(0, 7);

  const kpis = useMemo(() => {
    const todayBDay = businessDays.find((d) => d.businessDate === today);
    const todaySnap = buildDailyReportSnapshot({
      businessDate: today,
      businessDay: todayBDay,
      bookings,
      invoices,
      cashMovements,
      products,
      stations,
      actualClosingCash: todayBDay?.actualClosingCash || 0,
    });
    const todayInvoices = invoices.filter((i) => i.businessDate === today);
    const gamingRev = todayInvoices.reduce((s, i) => s + (i.gamingCharge || 0), 0);
    const foodRev = todayInvoices.reduce((s, i) => s + (i.foodCharge || 0), 0);
    const totalSales = todaySnap.netSales;
    const todayExpenses = cashMovements
      .filter((m) => m.businessDate === today && m.type === 'EXPENSE')
      .reduce((s, m) => s + m.amount, 0);

    const activeSessions = stations.filter(
      (s) => s.status === 'RUNNING' || s.status === 'PAUSED'
    ).length;
    const availableStations = stations.filter((s) => s.status === 'AVAILABLE').length;
    const reservedStations = stations.filter((s) => s.status === 'RESERVED').length;
    const pendingBookings = bookings.filter((b) => b.status === 'PENDING').length;

    return {
      totalSales,
      gamingRev,
      foodRev,
      activeSessions,
      availableStations,
      reservedStations,
      pendingBookings,
      todayExpenses,
    };
  }, [invoices, bookings, stations, cashMovements, businessDays, products, today]);

  const ownerSummary = useMemo(() => {
    const todayBDay = businessDays.find((d) => d.businessDate === today);
    const todayManualTotal =
      typeof todayBDay?.manualDailyTotal === 'number'
        ? Math.max(0, Math.round(todayBDay.manualDailyTotal))
        : 0;
    const monthly = buildMonthlyOwnerSummary({
      monthKey,
      businessDays,
      bookings,
      invoices,
      cashMovements,
      products,
      stations,
    });
    return {
      dailyShares: calculateOwnerShares(todayManualTotal),
      monthlyShares: calculateOwnerShares(monthly.monthlyTotalNet),
      monthlyTotalNet: monthly.monthlyTotalNet,
    };
  }, [today, monthKey, businessDays, bookings, invoices, cashMovements, products, stations]);

  const weeklyChartData = useMemo(() => {
    const days: { date: string; label: string; gaming: number; food: number; total: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${day}`;
      const dayInvs = invoices.filter((inv) => inv.businessDate === dateStr);
      const gaming = dayInvs.reduce((s, inv) => s + (inv.gamingCharge || 0), 0);
      const food = dayInvs.reduce((s, inv) => s + (inv.foodCharge || 0), 0);
      days.push({
        date: dateStr,
        label: d.toLocaleDateString('en-US', { weekday: 'short' }),
        gaming,
        food,
        total: gaming + food,
      });
    }
    return days;
  }, [invoices]);

  const monthlyChartData = useMemo(() => {
    const months: { monthKey: string; label: string; revenue: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const rev = invoices
        .filter((inv) => inv.businessDate.startsWith(key))
        .reduce((s, inv) => s + (inv.grandTotal || 0), 0);
      months.push({
        monthKey: key,
        label: d.toLocaleDateString('en-US', { month: 'short' }),
        revenue: rev,
      });
    }
    return months;
  }, [invoices]);

  const stationPerfData = useMemo(() => {
    return stations.map((st) => {
      const stInvs = invoices.filter((i) => i.stationNumber === st.stationNumber);
      return {
        name: `Stn 0${st.stationNumber}`,
        revenue: stInvs.reduce((s, i) => s + (i.gamingCharge || 0), 0),
        sessions: stInvs.filter((i) => i.gamingCharge > 0).length,
      };
    });
  }, [stations, invoices]);

  const productSalesData = useMemo(() => {
    const map = new Map<string, number>();
    invoices.forEach((inv) => {
      inv.items.forEach((item) => {
        if (item.type === 'PRODUCT') {
          map.set(item.name, (map.get(item.name) || 0) + item.total);
        }
      });
    });
    const list = Array.from(map.entries())
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);
    if (list.length === 0) {
      return [{ name: 'No product sales yet', value: 1 }];
    }
    return list;
  }, [invoices]);

  const lowStockCount = products.filter((p) => p.stockQuantity <= p.lowStockThreshold).length;
  const PIE_COLORS = ['#2563eb', '#0284c7', '#16a34a', '#d97706', '#e11d48', '#4f46e5'];

  const cards = [
    { label: "Today's Total Sales", value: formatBDT(kpis.totalSales), action: 'invoices' },
    { label: "Today's Gaming Revenue", value: formatBDT(kpis.gamingRev), action: 'stations' },
    { label: "Today's Food Revenue", value: formatBDT(kpis.foodRev), action: 'pos' },
    { label: 'Active Gaming Sessions', value: String(kpis.activeSessions), action: 'stations' },
    { label: 'Available Stations', value: `${kpis.availableStations} / 6`, action: 'pos' },
    { label: 'Reserved Stations', value: String(kpis.reservedStations), action: 'prebookings' },
    { label: 'Pending Bookings', value: String(kpis.pendingBookings), action: 'prebookings' },
    { label: "Today's Expenses", value: formatBDT(kpis.todayExpenses), action: 'cash' },
  ];

  const lightTooltipStyle = {
    backgroundColor: '#ffffff',
    borderColor: '#e2e8f0',
    color: '#0f172a',
    fontSize: '12px',
    borderRadius: '8px',
    boxShadow: '0 4px 12px rgba(15, 23, 42, 0.08)',
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">Operations Dashboard</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Live floor telemetry, revenue summary, and quick counter shortcuts for {today}.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {lowStockCount > 0 && (
            <button
              onClick={() => onNavigate('inventory')}
              className="px-3.5 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-800 text-xs font-semibold hover:bg-amber-100 transition-colors whitespace-nowrap"
            >
              {lowStockCount} Low Stock Alert{lowStockCount > 1 ? 's' : ''}
            </button>
          )}
          <button
            onClick={() => onNavigate('pos')}
            className="px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold transition-colors whitespace-nowrap shadow-sm"
          >
            Open POS Counter
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((card) => (
          <button
            key={card.label}
            onClick={() => onNavigate(card.action)}
            className="text-left theme-surface border theme-border hover:border-slate-400 rounded-xl p-4 shadow-sm transition-colors"
          >
            <div className="text-xs text-slate-500 font-medium">{card.label}</div>
            <div className="mt-2 font-mono text-2xl font-bold text-slate-900 tabular-nums">
              {card.value}
            </div>
          </button>
        ))}
      </div>

      {/* 3-Owner Profit Split Summary (Today & This Month) */}
      <div className="theme-surface border theme-border rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider theme-accent-text">
              3-Owner Account Profit Division (40% / 30% / 30%)
            </div>
            <div className="text-xs text-slate-500">
              Today: <strong className="font-mono text-slate-800">{formatBDT(kpis.totalSales)}</strong> · Month ({monthKey}):{' '}
              <strong className="font-mono text-slate-800">{formatBDT(ownerSummary.monthlyTotalNet)}</strong>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('owners')}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800"
          >
            Manage Owners &amp; Edit Daily Total
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 tabular-nums">
          {ownerSummary.dailyShares.map((dShare, idx) => {
            const mShare = ownerSummary.monthlyShares[idx];
            return (
              <div
                key={dShare.owner.id}
                className="theme-surface-alt border theme-border rounded-lg p-3 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="font-bold text-sm text-slate-900">{dShare.owner.name}</div>
                  <div className="text-[11px] text-slate-500">{dShare.owner.sharePercent}% Share</div>
                </div>
                <div className="text-right font-mono">
                  <div className="text-xs text-slate-600">
                    Day: <strong className="text-slate-900">{formatBDT(dShare.amount)}</strong>
                  </div>
                  <div className="text-xs font-bold theme-accent-text">
                    Month: {formatBDT(mShare?.amount || 0)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="theme-surface border theme-border rounded-xl p-5 shadow-sm">
          <div className="text-sm font-semibold text-slate-900 mb-4">
            Daily & Weekly Sales (Last 7 Days)
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={weeklyChartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="label" stroke="#64748b" fontSize={12} />
                <YAxis stroke="#64748b" fontSize={12} />
                <Tooltip contentStyle={lightTooltipStyle} />
                <Legend wrapperStyle={{ fontSize: '12px', color: '#334155' }} />
                <Bar dataKey="gaming" name="Gaming (৳)" fill="#2563eb" radius={[4, 4, 0, 0]} />
                <Bar dataKey="food" name="Food & Drinks (৳)" fill="#0284c7" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="theme-surface border theme-border rounded-xl p-5 shadow-sm">
          <div className="text-sm font-semibold text-slate-900 mb-4">Monthly Revenue Trend</div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={monthlyChartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="label" stroke="#64748b" fontSize={12} />
                <YAxis stroke="#64748b" fontSize={12} />
                <Tooltip contentStyle={lightTooltipStyle} />
                <Line
                  type="monotone"
                  dataKey="revenue"
                  name="Revenue (৳)"
                  stroke="#1d4ed8"
                  strokeWidth={2.5}
                  dot={{ r: 4, fill: '#1d4ed8' }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="theme-surface border theme-border rounded-xl p-5 shadow-sm">
          <div className="text-sm font-semibold text-slate-900 mb-4">Station-Wise Revenue</div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stationPerfData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" stroke="#64748b" fontSize={12} />
                <YAxis stroke="#64748b" fontSize={12} />
                <Tooltip contentStyle={lightTooltipStyle} />
                <Bar dataKey="revenue" name="Revenue (৳)" fill="#16a34a" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="theme-surface border theme-border rounded-xl p-5 shadow-sm">
          <div className="text-sm font-semibold text-slate-900 mb-4">Top Food & Drink Sales</div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={productSalesData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  outerRadius={85}
                  label={(entry) => entry.name}
                >
                  {productSalesData.map((_, idx) => (
                    <Cell key={idx} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip contentStyle={lightTooltipStyle} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
};
