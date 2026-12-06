import React, { useState } from 'react';
import { Printer, X } from 'lucide-react';
import type { Booking, Invoice, PaperSize, PublicSettings } from '../types';
import {
  formatBDT,
  formatClockTime,
  formatDateTime,
  formatDurationText,
} from '../lib/utils';

interface PrintModalProps {
  mode: 'TOKEN' | 'INVOICE';
  booking?: Booking | null;
  invoice?: Invoice | null;
  publicSettings: PublicSettings;
  defaultPaperSize?: PaperSize;
  onClose: () => void;
}

export const PrintModal: React.FC<PrintModalProps> = ({
  mode,
  booking,
  invoice,
  publicSettings,
  defaultPaperSize = '80mm',
  onClose,
}) => {
  const [paperSize, setPaperSize] = useState<PaperSize>(defaultPaperSize);

  const sizeClass =
    paperSize === '58mm'
      ? 'print-58mm max-w-[240px]'
      : paperSize === '80mm'
      ? 'print-80mm max-w-[320px]'
      : 'print-a4 max-w-[680px]';

  const expectedEndMs =
    booking && booking.startedAtMs && !booking.isUnlimited && booking.durationMinutes > 0
      ? booking.startedAtMs + (booking.accumulatedPausedMs || 0) + booking.durationMinutes * 60000
      : null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="theme-surface border theme-border rounded-xl w-full max-w-3xl overflow-hidden shadow-2xl">
        {/* Controls Toolbar (Hidden on Print) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-4 px-5 py-4 border-b theme-border theme-surface-alt">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {mode === 'TOKEN' ? 'Printable Gaming Token' : 'Printable Customer Invoice'}
            </h3>
            <p className="text-xs text-slate-600">
              Select receipt width for 58mm/80mm thermal printers or A4 office format.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1">
              {(['58mm', '80mm', 'A4'] as PaperSize[]).map((size) => (
                <button
                  key={size}
                  onClick={() => setPaperSize(size)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    paperSize === size
                      ? 'theme-accent-bg'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
            <button
              type="button"
              autoFocus
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Printer className="w-4 h-4" />
              {mode === 'TOKEN' ? 'Print Token' : 'Print Bill'}
            </button>
            <button
              onClick={onClose}
              aria-label="Close print preview"
              className="p-2 rounded-lg border border-slate-300 bg-white text-slate-600 hover:text-slate-900 hover:border-slate-400"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printable Sheet Preview */}
        <div className="p-6 bg-slate-200 flex justify-center overflow-y-auto max-h-[75vh]">
          <div
            className={`print-root bg-white text-slate-950 p-5 rounded shadow-md border border-slate-200 w-full font-mono text-xs leading-relaxed ${sizeClass}`}
          >
            {/* Header */}
            <div className="text-center border-b border-dashed border-slate-400 pb-3 mb-3">
              <div className="font-bold text-sm tracking-wide uppercase">
                {publicSettings.businessName || 'ANOWARA GAMING ZONE'}
              </div>
              <div className="text-[10px] text-slate-700 mt-0.5">
                {publicSettings.locationAddress || 'Anowara City Center, Anowara, Chittagong'}
              </div>
              {publicSettings.phone && (
                <div className="text-[10px] text-slate-700">Tel: {publicSettings.phone}</div>
              )}
              <div className="mt-1.5 font-semibold text-[11px] uppercase tracking-wider border-t border-slate-300 pt-1">
                {mode === 'TOKEN' ? 'GAMING SESSION TOKEN' : 'SALES & GAMING INVOICE'}
              </div>
            </div>

            {mode === 'TOKEN' && booking && (
              <div className="space-y-1.5 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-600">Booking ID:</span>
                  <span className="font-bold">{booking.bookingCode}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Token No:</span>
                  <span className="font-bold text-sm">{booking.tokenNumber}</span>
                </div>
                <div className="border-t border-dashed border-slate-300 my-2" />
                <div className="flex justify-between">
                  <span className="text-slate-600">Customer:</span>
                  <span className="font-semibold text-right">{booking.customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Phone:</span>
                  <span>{booking.customerPhone}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Station:</span>
                  <span className="font-bold">Station 0{booking.stationNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Game:</span>
                  <span className="font-semibold text-right">{booking.gameName}</span>
                </div>
                <div className="border-t border-dashed border-slate-300 my-2" />
                <div className="flex justify-between">
                  <span className="text-slate-600">Start Time:</span>
                  <span>
                    {booking.startedAtMs
                      ? formatClockTime(booking.startedAtMs)
                      : `${booking.bookingDate} ${booking.startTimeSlot}`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Duration:</span>
                  <span className="font-semibold">
                    {formatDurationText(booking.durationMinutes, booking.isUnlimited)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Expected End:</span>
                  <span>
                    {booking.isUnlimited
                      ? 'Manual Checkout'
                      : expectedEndMs
                      ? formatClockTime(expectedEndMs)
                      : 'On Check-In'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Gaming Rate:</span>
                  <span>{formatBDT(booking.hourlyRate)} / hr</span>
                </div>
                <div className="border-t border-dashed border-slate-400 my-2 pt-2 flex justify-between font-bold text-sm">
                  <span>Total Amount:</span>
                  <span>
                    {booking.isUnlimited && booking.gamingCharge === 0
                      ? 'Metered'
                      : formatBDT(booking.gamingCharge)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Payment Status:</span>
                  <span className="font-bold">{booking.paymentStatus}</span>
                </div>
              </div>
            )}

            {mode === 'INVOICE' && invoice && (
              <div className="space-y-2 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-600">Invoice No:</span>
                  <span className="font-bold">{invoice.invoiceNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Date & Time:</span>
                  <span>{formatDateTime(new Date())}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Customer:</span>
                  <span className="font-semibold">{invoice.customerName}</span>
                </div>
                {invoice.customerPhone && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">Phone:</span>
                    <span>{invoice.customerPhone}</span>
                  </div>
                )}

                <div className="border-t border-b border-dashed border-slate-400 py-2 my-2 space-y-1.5">
                  <div className="flex justify-between font-bold text-[10px] uppercase text-slate-600">
                    <span>Item</span>
                    <span>Amount</span>
                  </div>
                  {invoice.items.map((item, idx) => (
                    <div key={idx} className="flex justify-between gap-2">
                      <span className="truncate">
                        {item.name} x{item.qty}
                      </span>
                      <span className="shrink-0 font-semibold">{formatBDT(item.total)}</span>
                    </div>
                  ))}
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Gaming Charges:</span>
                    <span>{formatBDT(invoice.gamingCharge)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Food & Drinks:</span>
                    <span>{formatBDT(invoice.foodCharge)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Subtotal:</span>
                    <span>{formatBDT(invoice.subtotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Discount:</span>
                    <span>-{formatBDT(invoice.discountAmount)}</span>
                  </div>
                  <div className="border-t border-slate-400 pt-1.5 flex justify-between font-bold text-sm">
                    <span>Grand Total:</span>
                    <span>{formatBDT(invoice.grandTotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Payment Method:</span>
                    <span>{invoice.paymentMethod}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Amount Received:</span>
                    <span>{formatBDT(invoice.amountReceived)}</span>
                  </div>
                  <div className="flex justify-between font-semibold">
                    <span className="text-slate-600">Change Returned:</span>
                    <span>{formatBDT(invoice.changeReturned)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Outstanding Due:</span>
                    <span className={invoice.outstandingBalance > 0 ? 'font-bold' : ''}>
                      {formatBDT(invoice.outstandingBalance)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">Status:</span>
                    <span className="font-bold">{invoice.paymentStatus}</span>
                  </div>
                </div>
              </div>
            )}

            <div className="border-t border-dashed border-slate-400 mt-4 pt-2.5 text-center text-[10px] text-slate-600">
              <div>{publicSettings.tagline || 'PLAY • COMPETE • EXPERIENCE'}</div>
              <div className="mt-0.5">Thank you for gaming with us!</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
