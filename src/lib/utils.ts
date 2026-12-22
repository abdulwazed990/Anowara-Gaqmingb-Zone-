import { jsPDF } from 'jspdf';
import type {
  BillingRoundingPolicy,
  DailyReportSnapshot,
  PublicSettings,
  Station,
} from '../types';
import { CRASH_BUFFER_MINUTES } from './defaults';

export const DURATION_PRESETS = [
  { label: '30 Minutes', shortLabel: '30m', minutes: 30, isUnlimited: false },
  { label: '1 Hour', shortLabel: '1h', minutes: 60, isUnlimited: false },
  { label: '2 Hours', shortLabel: '2h', minutes: 120, isUnlimited: false },
  { label: '3 Hours', shortLabel: '3h', minutes: 180, isUnlimited: false },
  { label: '5 Hours', shortLabel: '5h', minutes: 300, isUnlimited: false },
  { label: '10 Hours', shortLabel: '10h', minutes: 600, isUnlimited: false },
  { label: '30 Hours', shortLabel: '30h', minutes: 1800, isUnlimited: false },
  { label: 'Unlimited (Manual Checkout)', shortLabel: 'Unlimited', minutes: 0, isUnlimited: true },
] as const;

export const TIME_SLOTS_LIST = [
  '10:00', '10:30', '11:00', '11:30', '12:00', '12:30',
  '13:00', '13:30', '14:00', '14:30', '15:00', '15:30',
  '16:00', '16:30', '17:00', '17:30', '18:00', '18:30',
  '19:00', '19:30', '20:00', '20:30', '21:00', '21:30',
  '22:00', '22:30', '23:00', '23:30',
];

export function formatBDT(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `৳${safe.toLocaleString('en-US')}`;
}

export function getTodayDateStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatClockTime(ms: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDateTime(msOrDate: number | Date): string {
  const d = msOrDate instanceof Date ? msOrDate : new Date(msOrDate);
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDurationText(minutes: number, isUnlimited: boolean): string {
  if (isUnlimited) return 'Unlimited';
  if (minutes < 60) return `${minutes} Min`;
  const hrs = minutes / 60;
  if (Number.isInteger(hrs)) return `${hrs} ${hrs === 1 ? 'Hour' : 'Hours'}`;
  const whole = Math.floor(hrs);
  const rem = minutes % 60;
  return `${whole}h ${rem}m`;
}

export function formatCountdownMs(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function calculateBookedGamingCharge(
  durationMinutes: number,
  isUnlimited: boolean,
  halfHourRate: number,
  hourlyRate: number
): number {
  if (isUnlimited || durationMinutes <= 0) return 0;
  if (durationMinutes === 30) return Math.round(halfHourRate);
  if (durationMinutes < 60) {
    return Math.round((durationMinutes / 30) * halfHourRate);
  }
  return Math.round((durationMinutes / 60) * hourlyRate);
}

export function calculateBillableGamingCharge(
  elapsedActiveMs: number,
  bookedDurationMinutes: number,
  isUnlimited: boolean,
  halfHourRate: number,
  hourlyRate: number,
  policy: BillingRoundingPolicy = 'EXACT_MINUTE'
): number {
  const elapsedMinutes = Math.max(1, Math.ceil(elapsedActiveMs / 60000));

  if (!isUnlimited && bookedDurationMinutes > 0) {
    return calculateBookedGamingCharge(
      bookedDurationMinutes,
      false,
      halfHourRate,
      hourlyRate
    );
  }

  // Unlimited session: always charge real billable time (never free)
  const billableMins = applyRoundingPolicy(elapsedMinutes, policy);
  if (billableMins === 30) return Math.round(halfHourRate);
  if (billableMins < 30) {
    return Math.max(Math.round((billableMins / 60) * hourlyRate), Math.round(halfHourRate * 0.5));
  }
  return Math.round((billableMins / 60) * hourlyRate);
}

function applyRoundingPolicy(minutes: number, policy: BillingRoundingPolicy): number {
  if (policy === 'PER_15_MIN') {
    return Math.max(15, Math.ceil(minutes / 15) * 15);
  }
  if (policy === 'PER_30_MIN') {
    return Math.max(30, Math.ceil(minutes / 30) * 30);
  }
  return Math.max(1, minutes);
}

export interface StationTimerState {
  elapsedActiveMs: number;
  remainingMs: number;
  isTimeCompleted: boolean;
  expectedEndMs: number | null;
}

export function getStationTimerState(station: Station, nowMs: number): StationTimerState {
  if (
    station.status !== 'RUNNING' &&
    station.status !== 'PAUSED' &&
    station.status !== 'COMPLETED'
  ) {
    return {
      elapsedActiveMs: 0,
      remainingMs:
        station.bookedDurationMinutes > 0
          ? (station.bookedDurationMinutes + CRASH_BUFFER_MINUTES) * 60000
          : 0,
      isTimeCompleted: false,
      expectedEndMs: null,
    };
  }

  const startedAt = station.startedAtMs || nowMs;
  const pausedOffset = station.accumulatedPausedMs || 0;
  const effectiveNow =
    station.status === 'PAUSED' && station.pausedAtMs ? station.pausedAtMs : nowMs;
  const elapsedActiveMs = Math.max(0, effectiveNow - startedAt - pausedOffset);

  if (station.isUnlimited || station.bookedDurationMinutes <= 0) {
    return {
      elapsedActiveMs,
      remainingMs: 0,
      isTimeCompleted: false,
      expectedEndMs: null,
    };
  }

  const totalBookedMs = (station.bookedDurationMinutes + CRASH_BUFFER_MINUTES) * 60000;
  const remainingMs = Math.max(0, totalBookedMs - elapsedActiveMs);
  const expectedEndMs = startedAt + pausedOffset + totalBookedMs;
  const isTimeCompleted =
    (station.status === 'RUNNING' || station.status === 'COMPLETED') && remainingMs <= 0;

  return {
    elapsedActiveMs,
    remainingMs,
    isTimeCompleted,
    expectedEndMs,
  };
}

export function timeSlotToMinutes(slot: string): number {
  const [hStr, mStr] = slot.split(':');
  const h = Number(hStr) || 0;
  const m = Number(mStr) || 0;
  return h * 60 + m;
}

export function doSlotsOverlap(
  dateA: string,
  startSlotA: string,
  durationMinsA: number,
  dateB: string,
  startSlotB: string,
  durationMinsB: number
): boolean {
  if (dateA !== dateB) return false;
  const startA = timeSlotToMinutes(startSlotA);
  const durA = durationMinsA > 0 ? durationMinsA : 120;
  const endA = startA + durA;

  const startB = timeSlotToMinutes(startSlotB);
  const durB = durationMinsB > 0 ? durationMinsB : 120;
  const endB = startB + durB;

  return startA < endB && startB < endA;
}

export function generateId(prefix: string): string {
  const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `${prefix}_${Date.now()}_${rand}`;
}

export function generateCode(prefix: string): string {
  const now = new Date();
  const datePart = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${datePart}-${rand}`;
}

export function isSafeImageUrl(url?: string): boolean {
  if (!url) return false;
  if (url.startsWith('/src/assets/')) return true;
  if (url.startsWith('https://') || url.startsWith('http://')) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(url)) return true;
  return false;
}

export async function compressImageFileToDataUrl(
  file: File,
  maxDimension = 900,
  quality = 0.8
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format.'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width >= height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const isPng = file.type === 'image/png';
        const output = canvas.toDataURL(isPng ? 'image/png' : 'image/jpeg', quality);
        if (output.length > 550000) {
          resolve(canvas.toDataURL('image/jpeg', 0.65));
        } else {
          resolve(output);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

class AlarmSoundManager {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private intervalId: number | null = null;
  private unlocked = false;

  private ensureContext(): AudioContext | null {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.setValueAtTime(-18, this.ctx.currentTime);
        this.compressor.knee.setValueAtTime(12, this.ctx.currentTime);
        this.compressor.ratio.setValueAtTime(12, this.ctx.currentTime);
        this.compressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
        this.compressor.release.setValueAtTime(0.15, this.ctx.currentTime);

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(1.0, this.ctx.currentTime);

        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  public unlock(): void {
    if (this.unlocked && this.ctx?.state === 'running') return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      // Silent 1-sample buffer unlock required by iOS Safari / Chrome
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
      this.unlocked = true;
    } catch {
      // Ignore if browser rejects unlock
    }
  }

  public start(): void {
    if (this.intervalId !== null) return;
    this.playSirenAndVibrate();
    this.intervalId = window.setInterval(() => {
      this.playSirenAndVibrate();
    }, 1650);
  }

  public test(): void {
    this.unlock();
    this.playSirenAndVibrate();
  }

  public stop(): void {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(0);
      }
    } catch {
      // Ignore vibration cancel errors
    }
  }

  private playSirenAndVibrate(): void {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([450, 120, 450, 120, 650]);
      }
    } catch {
      // Vibration unsupported (e.g., iOS Safari)
    }

    const ctx = this.ensureContext();
    if (!ctx || !this.compressor) return;

    try {
      const now = ctx.currentTime;
      const tones = [980, 1480, 980, 1480];
      const step = 0.24;

      tones.forEach((freq, idx) => {
        const startAt = now + idx * step;
        const stopAt = startAt + step - 0.02;

        // Primary piercing square tone
        const oscSquare = ctx.createOscillator();
        const gainSquare = ctx.createGain();
        oscSquare.type = 'square';
        oscSquare.frequency.setValueAtTime(freq, startAt);
        gainSquare.gain.setValueAtTime(0.001, startAt);
        gainSquare.gain.exponentialRampToValueAtTime(0.85, startAt + 0.015);
        gainSquare.gain.setValueAtTime(0.8, stopAt - 0.03);
        gainSquare.gain.exponentialRampToValueAtTime(0.001, stopAt);
        oscSquare.connect(gainSquare);
        gainSquare.connect(this.compressor!);
        oscSquare.start(startAt);
        oscSquare.stop(stopAt + 0.01);

        // Secondary sawtooth harmonic for extra phone-speaker loudness
        const oscSaw = ctx.createOscillator();
        const gainSaw = ctx.createGain();
        oscSaw.type = 'sawtooth';
        oscSaw.frequency.setValueAtTime(freq * 1.5, startAt);
        gainSaw.gain.setValueAtTime(0.001, startAt);
        gainSaw.gain.exponentialRampToValueAtTime(0.45, startAt + 0.015);
        gainSaw.gain.setValueAtTime(0.4, stopAt - 0.03);
        gainSaw.gain.exponentialRampToValueAtTime(0.001, stopAt);
        oscSaw.connect(gainSaw);
        gainSaw.connect(this.compressor!);
        oscSaw.start(startAt);
        oscSaw.stop(stopAt + 0.01);
      });
    } catch {
      // Audio playback blocked before user interaction
    }
  }
}

export const alarmAudio = new AlarmSoundManager();

export function downloadDailyReportPDF(
  report: DailyReportSnapshot,
  settings: PublicSettings
): void {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  let y = 16;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(settings.businessName || 'ANOWARA GAMING ZONE', 15, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(settings.locationAddress || 'Anowara City Center, Anowara, Chittagong, Bangladesh', 15, y);
  y += 5;
  doc.text(`End-of-Day Business Closing Report | Date: ${report.businessDate}`, 15, y);
  y += 5;
  doc.text(`Opening: ${report.openingTime} | Closing: ${report.closingTime}`, 15, y);
  y += 8;

  const drawSectionHeader = (title: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(title, 15, y);
    y += 2;
    doc.line(15, y, 195, y);
    y += 5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
  };

  const drawRow = (label: string, value: string) => {
    doc.text(label, 15, y);
    doc.text(value, 195, y, { align: 'right' });
    y += 5;
  };

  drawSectionHeader('GAMING REPORT');
  drawRow('Total Gaming Sessions', String(report.totalGamingSessions));
  drawRow('Total Gaming Hours', `${report.totalGamingHours.toFixed(2)} hrs`);
  drawRow('Total Gaming Revenue', `BDT ${report.totalGamingRevenue.toLocaleString()}`);
  y += 2;
  report.stationBreakdown.forEach((st) => {
    drawRow(`  ${st.stationName} (${st.bookingsCount} sessions)`, `BDT ${st.revenue.toLocaleString()}`);
  });
  y += 4;

  drawSectionHeader('PRODUCT SALES REPORT');
  drawRow('Total Products Sold', `${report.totalProductsSold} units`);
  drawRow('Drinks Revenue', `BDT ${report.drinksRevenue.toLocaleString()}`);
  drawRow('Snacks Revenue', `BDT ${report.snacksRevenue.toLocaleString()}`);
  y += 4;

  drawSectionHeader('FINANCIAL & CASH RECONCILIATION');
  drawRow('Gross Sales', `BDT ${report.grossSales.toLocaleString()}`);
  drawRow('Discounts', `BDT ${report.discounts.toLocaleString()}`);
  drawRow('Refunds', `BDT ${report.refunds.toLocaleString()}`);
  drawRow('Net Sales', `BDT ${report.netSales.toLocaleString()}`);
  drawRow('Cash Received', `BDT ${report.cashReceived.toLocaleString()}`);
  drawRow('Mobile Financial Payments', `BDT ${report.mobileReceived.toLocaleString()}`);
  drawRow('Outstanding Dues', `BDT ${report.outstandingDues.toLocaleString()}`);
  drawRow('Change Returned (Non-Revenue)', `BDT ${report.changeReturned.toLocaleString()}`);
  drawRow('Total Expenses', `BDT ${report.totalExpenses.toLocaleString()}`);
  y += 2;
  drawRow('Opening Cash', `BDT ${report.openingCash.toLocaleString()}`);
  drawRow('Expected Closing Cash (Opening + Cash - Refunds - Expenses)', `BDT ${report.expectedClosingCash.toLocaleString()}`);
  drawRow('Actual Closing Cash', `BDT ${report.actualClosingCash.toLocaleString()}`);
  doc.setFont('helvetica', 'bold');
  drawRow('Cash Difference', `BDT ${report.cashDifference.toLocaleString()}`);

  doc.save(`ANOWARA-GAMING-ZONE-Report-${report.businessDate}.pdf`);
}
