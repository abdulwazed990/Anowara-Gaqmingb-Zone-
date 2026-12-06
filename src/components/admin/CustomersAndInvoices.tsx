import React, { useMemo, useState } from 'react';
import { Banknote, Printer, RotateCcw, Search } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { collectCustomerDue, issueRefundOnInvoice } from '../../lib/firestoreService';
import { formatBDT } from '../../lib/utils';
import type { Booking, Customer, Invoice } from '../../types';
import { PrintModal } from '../PrintModal';

export const CustomersAndInvoices: React.FC<{
  mode: 'CUSTOMERS' | 'INVOICES';
}> = ({ mode }) => {
  const {
    customers,
    invoices,
    bookings,
    publicSettings,
    adminSettings,
    staffProfile,
  } = useApp();

  const [search, setSearch] = useState('');
  const [dueCustomer, setDueCustomer] = useState<Customer | null>(null);
  const [duePayAmount, setDuePayAmount] = useState('0');
  const [dueMethod, setDueMethod] = useState<'CASH' | 'MOBILE'>('CASH');

  const [refundTarget, setRefundTarget] = useState<Invoice | null>(null);
  const [refundAmount, setRefundAmount] = useState('0');
  const [refundReason, setRefundReason] = useState('');

  const [printInvoice, setPrintInvoice] = useState<Invoice | null>(null);
  const [printToken, setPrintToken] = useState<Booking | null>(null);
  const [message, setMessage] = useState('');

  const filteredCustomers = useMemo(() => {
    return customers.filter((c) => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q);
    });
  }, [customers, search]);

  const filteredInvoices = useMemo(() => {
    return invoices
      .filter((i) => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          i.invoiceNumber.toLowerCase().includes(q) ||
          i.customerName.toLowerCase().includes(q) ||
          (i.tokenNumber || '').toLowerCase().includes(q) ||
          i.businessDate.includes(q)
        );
      })
      .sort((a, b) => b.businessDate.localeCompare(a.businessDate));
  }, [invoices, search]);

  const handleCollectDue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dueCustomer || !staffProfile) return;
    await collectCustomerDue(
      dueCustomer,
      Number(duePayAmount) || 0,
      dueMethod,
      staffProfile.email,
      staffProfile.role
    );
    setMessage(`Collected due payment from ${dueCustomer.name}.`);
    setDueCustomer(null);
  };

  const handleIssueRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundTarget || !staffProfile) return;
    await issueRefundOnInvoice(
      refundTarget,
      Number(refundAmount) || 0,
      refundReason || 'Counter refund',
      staffProfile.email,
      staffProfile.role
    );
    setMessage(`Processed refund on ${refundTarget.invoiceNumber}.`);
    setRefundTarget(null);
    setRefundReason('');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            {mode === 'CUSTOMERS' ? 'Customer Directory & Dues' : 'Invoices & Printable Tokens'}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {mode === 'CUSTOMERS'
              ? 'View customer visit history, cumulative spending, and collect outstanding due balances.'
              : 'Permanent archive of all invoices and gaming tokens with 58mm/80mm/A4 reprinting and refunds.'}
          </p>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              mode === 'CUSTOMERS' ? 'Search customer or phone...' : 'Search invoice, token, date...'
            }
            className="pl-9 pr-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
          />
        </div>
      </div>

      {message && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs font-medium text-emerald-800">
          {message}
        </div>
      )}

      {mode === 'CUSTOMERS' ? (
        <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="theme-surface-alt border-b theme-border text-slate-600 uppercase text-[11px]">
                <tr>
                  <th className="py-3 px-4">Customer Name</th>
                  <th className="py-3 px-4">Phone</th>
                  <th className="py-3 px-4 text-right">Total Visits</th>
                  <th className="py-3 px-4 text-right">Total Spent</th>
                  <th className="py-3 px-4 text-right">Outstanding Due</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500">
                      No customer records yet.
                    </td>
                  </tr>
                ) : (
                  filteredCustomers.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-semibold text-slate-900">{c.name}</td>
                      <td className="py-3 px-4 font-mono text-slate-600">{c.phone}</td>
                      <td className="py-3 px-4 text-right font-mono text-slate-800">
                        {c.totalVisits}
                      </td>
                      <td className="py-3 px-4 text-right font-mono theme-accent-text font-semibold">
                        {formatBDT(c.totalSpent)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-bold ${
                          c.outstandingDue > 0 ? 'text-amber-700' : 'text-slate-500'
                        }`}
                      >
                        {formatBDT(c.outstandingDue)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {c.outstandingDue > 0 && (
                          <button
                            onClick={() => {
                              setDueCustomer(c);
                              setDuePayAmount(String(c.outstandingDue));
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold whitespace-nowrap"
                          >
                            <Banknote className="w-3.5 h-3.5" />
                            Collect Due
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="theme-surface-alt border-b theme-border text-slate-600 uppercase text-[11px]">
                <tr>
                  <th className="py-3 px-4">Invoice / Date</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4 text-right">Gaming</th>
                  <th className="py-3 px-4 text-right">Food</th>
                  <th className="py-3 px-4 text-right">Grand Total</th>
                  <th className="py-3 px-4 text-right">Paid / Return</th>
                  <th className="py-3 px-4">Method / Status</th>
                  <th className="py-3 px-4 text-right">Print / Refund</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      No invoices recorded yet.
                    </td>
                  </tr>
                ) : (
                  filteredInvoices.map((inv) => {
                    const linkedBooking = bookings.find((b) => b.id === inv.bookingId);
                    return (
                      <tr key={inv.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <div className="font-mono font-bold text-slate-900">
                            {inv.invoiceNumber}
                          </div>
                          <div className="text-[11px] text-slate-500">{inv.businessDate}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{inv.customerName}</div>
                          {inv.tokenNumber && (
                            <div className="text-[11px] font-mono theme-accent-text">
                              {inv.tokenNumber}
                            </div>
                          )}
                          {inv.items.length > 0 && (
                            <div className="text-[11px] text-slate-500 mt-0.5 max-w-[260px] truncate">
                              {inv.items.map((it) => `${it.name} x${it.qty}`).join(', ')}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-800">
                          {formatBDT(inv.gamingCharge)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-800">
                          {formatBDT(inv.foodCharge)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                          {formatBDT(inv.grandTotal)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono">
                          <div className="text-emerald-700 font-semibold">
                            {formatBDT(inv.amountReceived)}
                          </div>
                          {inv.changeReturned > 0 && (
                            <div className="text-[11px] text-slate-500">
                              Ret: {formatBDT(inv.changeReturned)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-800 font-medium">{inv.paymentMethod}</div>
                          <div
                            className={`text-[11px] font-semibold ${
                              inv.paymentStatus === 'PAID'
                                ? 'text-emerald-700'
                                : inv.paymentStatus === 'REFUNDED'
                                ? 'text-red-600'
                                : 'text-amber-700'
                            }`}
                          >
                            {inv.paymentStatus}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              onClick={() => setPrintInvoice(inv)}
                              title="Print Invoice"
                              className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                            {linkedBooking && (
                              <button
                                onClick={() => setPrintToken(linkedBooking)}
                                title="Print Token"
                                className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] text-slate-700 font-medium"
                              >
                                Token
                              </button>
                            )}
                            {inv.paymentStatus !== 'REFUNDED' && (
                              <button
                                onClick={() => {
                                  setRefundTarget(inv);
                                  setRefundAmount(
                                    String(inv.grandTotal - (inv.refundedAmount || 0))
                                  );
                                }}
                                title="Issue Refund"
                                className="p-1.5 rounded border border-red-200 bg-white text-red-600 hover:bg-red-50"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {dueCustomer && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCollectDue}
            className="theme-surface border theme-border rounded-xl p-6 max-w-md w-full space-y-4 shadow-xl"
          >
            <h3 className="font-display font-bold text-lg text-slate-900">
              Collect Due: {dueCustomer.name}
            </h3>
            <p className="text-xs text-slate-500">
              Outstanding Balance:{' '}
              <span className="font-mono font-bold text-amber-700">
                {formatBDT(dueCustomer.outstandingDue)}
              </span>
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Amount Paid (৳)
              </label>
              <input
                type="number"
                min={1}
                max={dueCustomer.outstandingDue}
                value={duePayAmount}
                onChange={(e) => setDuePayAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Payment Method
              </label>
              <select
                value={dueMethod}
                onChange={(e) => setDueMethod(e.target.value as 'CASH' | 'MOBILE')}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              >
                <option value="CASH">Cash</option>
                <option value="MOBILE">Mobile Payment</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDueCustomer(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                Record Payment
              </button>
            </div>
          </form>
        </div>
      )}

      {refundTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleIssueRefund}
            className="theme-surface border theme-border rounded-xl p-6 max-w-md w-full space-y-4 shadow-xl"
          >
            <h3 className="font-display font-bold text-lg text-slate-900">
              Issue Refund: {refundTarget.invoiceNumber}
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Refund Amount (৳)
              </label>
              <input
                type="number"
                min={1}
                max={refundTarget.grandTotal - (refundTarget.refundedAmount || 0)}
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reason</label>
              <input
                type="text"
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Reason for refund"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold"
              >
                Confirm Refund
              </button>
            </div>
          </form>
        </div>
      )}

      {printInvoice && (
        <PrintModal
          mode="INVOICE"
          invoice={printInvoice}
          publicSettings={publicSettings}
          defaultPaperSize={adminSettings.defaultPaperSize}
          onClose={() => setPrintInvoice(null)}
        />
      )}
      {printToken && (
        <PrintModal
          mode="TOKEN"
          booking={printToken}
          publicSettings={publicSettings}
          defaultPaperSize={adminSettings.defaultPaperSize}
          onClose={() => setPrintToken(null)}
        />
      )}
    </div>
  );
};
