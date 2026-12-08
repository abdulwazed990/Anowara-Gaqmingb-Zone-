import type {
  AdminSettings,
  AvailabilitySlot,
  Booking,
  BusinessDay,
  CashMovement,
  Customer,
  DailyReportSnapshot,
  Game,
  Invoice,
  MediaAsset,
  PaymentMethod,
  Product,
  PublicSettings,
  StaffMember,
  StaffRole,
  Station,
} from '../types';

let activeSessionToken: string | null = null;
let onDataMutatedCallback: (() => Promise<void> | void) | null = null;
let onSessionRecoveryCallback: (() => Promise<{ token: string | null; definitiveAuthFailure: boolean }>) | null = null;
let onSessionInvalidatedCallback: ((message: string) => void) | null = null;

export function setApiSessionToken(token: string | null): void {
  activeSessionToken = token;
}

export function setOnDataMutated(cb: (() => Promise<void> | void) | null): void {
  onDataMutatedCallback = cb;
}

export function setOnSessionRecovery(
  cb: (() => Promise<{ token: string | null; definitiveAuthFailure: boolean }>) | null
): void {
  onSessionRecoveryCallback = cb;
}

export function setOnSessionInvalidated(cb: ((message: string) => void) | null): void {
  onSessionInvalidatedCallback = cb;
}

async function performFetch<T>(
  url: string,
  method: string,
  body: unknown,
  requireAuth: boolean,
  tokenOverride?: string | null
): Promise<{ res: Response; data: { error?: string } & T }> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const tokenToUse = tokenOverride !== undefined ? tokenOverride : activeSessionToken;
  if (requireAuth && tokenToUse) {
    headers['Authorization'] = `Bearer ${tokenToUse}`;
  }

  const res = await fetch(url, {
    method,
    headers,
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  return { res, data };
}

async function apiRequest<T>(
  url: string,
  options: { method?: string; body?: unknown; requireAuth?: boolean } = {}
): Promise<T> {
  const { method = 'GET', body, requireAuth = true } = options;
  let { res, data } = await performFetch<T>(url, method, body, requireAuth);

  if (requireAuth && res.status === 401 && onSessionRecoveryCallback) {
    const recovery = await onSessionRecoveryCallback();
    if (recovery.token) {
      activeSessionToken = recovery.token;
      const retried = await performFetch<T>(url, method, body, requireAuth, recovery.token);
      res = retried.res;
      data = retried.data;
    } else if (recovery.definitiveAuthFailure && onSessionInvalidatedCallback) {
      const msg = data.error || 'Staff session expired. Please sign in again.';
      onSessionInvalidatedCallback(msg);
      throw new Error(msg);
    }
  }

  if (!res.ok) {
    if (requireAuth && res.status === 401 && onSessionInvalidatedCallback && !onSessionRecoveryCallback) {
      onSessionInvalidatedCallback(data.error || 'Staff session expired. Please sign in again.');
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  if (method !== 'GET' && onDataMutatedCallback) {
    await onDataMutatedCallback();
  }
  return data;
}

export async function logActivity(
  _actorEmail: string,
  _actorRole: string,
  action: string,
  targetType: string,
  targetId: string,
  details: string
): Promise<void> {
  if (!activeSessionToken) return;
  try {
    await apiRequest('/api/admin/logs', {
      method: 'POST',
      body: { action, targetType, targetId, details },
    });
  } catch {
    // Audit logging should not crash primary staff workflows
  }
}

export async function submitPublicPreBooking(params: {
  customerName: string;
  customerPhone: string;
  game: Game;
  requestedStationId: string;
  bookingDate: string;
  startTimeSlot: string;
  durationMinutes: number;
  isUnlimited: boolean;
  specialRequest: string;
  existingSlots: AvailabilitySlot[];
  stations: Station[];
  publicSettings: PublicSettings;
}): Promise<{ bookingCode: string; tokenNumber: string; assignedStationName: string }> {
  return apiRequest('/api/public/prebookings', {
    method: 'POST',
    requireAuth: false,
    body: {
      customerName: params.customerName,
      customerPhone: params.customerPhone,
      gameId: params.game.id,
      requestedStationId: params.requestedStationId,
      bookingDate: params.bookingDate,
      startTimeSlot: params.startTimeSlot,
      durationMinutes: params.durationMinutes,
      isUnlimited: params.isUnlimited,
      specialRequest: params.specialRequest,
    },
  });
}

export async function startStationSession(params: {
  station: Station;
  customerName: string;
  customerPhone: string;
  game: Game;
  durationMinutes: number;
  isUnlimited: boolean;
  depositAmount?: number;
  existingBooking?: Booking;
  publicSettings: PublicSettings;
  staffEmail: string;
  actorRole: StaffRole;
}): Promise<Booking> {
  const res = await apiRequest<{ booking: Booking }>(
    `/api/admin/stations/${encodeURIComponent(params.station.id)}/start`,
    {
      method: 'POST',
      body: {
        customerName: params.customerName,
        customerPhone: params.customerPhone,
        gameId: params.game.id,
        durationMinutes: params.durationMinutes,
        isUnlimited: params.isUnlimited,
        depositAmount: params.depositAmount || 0,
        existingBookingId: params.existingBooking?.id || '',
      },
    }
  );
  return res.booking;
}

export async function pauseStationSession(
  station: Station,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  if (station.status !== 'RUNNING') return;
  await apiRequest(`/api/admin/stations/${encodeURIComponent(station.id)}/pause`, {
    method: 'POST',
  });
}

export async function resumeStationSession(
  station: Station,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  if (station.status !== 'PAUSED') return;
  await apiRequest(`/api/admin/stations/${encodeURIComponent(station.id)}/resume`, {
    method: 'POST',
  });
}

export async function extendStationSession(
  station: Station,
  _booking: Booking | undefined,
  extraMinutes: number,
  _publicSettings: PublicSettings,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/stations/${encodeURIComponent(station.id)}/extend`, {
    method: 'POST',
    body: { extraMinutes },
  });
}

export async function acknowledgeStationAlarm(
  station: Station,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/stations/${encodeURIComponent(station.id)}/acknowledge`, {
    method: 'POST',
  });
}

export async function stopStationForCheckout(
  station: Station,
  _publicSettings: PublicSettings,
  _adminSettings: AdminSettings,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<number> {
  const res = await apiRequest<{ finalCharge: number }>(
    `/api/admin/stations/${encodeURIComponent(station.id)}/stop`,
    { method: 'POST' }
  );
  return res.finalCharge;
}

export async function toggleStationMaintenance(
  station: Station,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/stations/${encodeURIComponent(station.id)}/maintenance`, {
    method: 'POST',
  });
}

export async function moveActiveStation(
  stationId: string,
  targetStationId: string
): Promise<{ targetStationId: string }> {
  return apiRequest<{ targetStationId: string }>(
    `/api/admin/stations/${encodeURIComponent(stationId)}/move`,
    {
      method: 'POST',
      body: { targetStationId },
    }
  );
}

export async function completeAndFreeStationNoRefund(
  stationId: string
): Promise<{ fullCharge: number }> {
  return apiRequest<{ fullCharge: number }>(
    `/api/admin/stations/${encodeURIComponent(stationId)}/complete-free`,
    {
      method: 'POST',
    }
  );
}

export async function processPosCheckout(params: {
  customerName: string;
  customerPhone: string;
  station?: Station;
  booking?: Booking;
  keepActiveStationRunning?: boolean;
  startGameSession?: {
    gameId: string;
    durationMinutes: number;
    isUnlimited: boolean;
  };
  gamingCharge: number;
  cartItems: { product: Product; quantity: number }[];
  discountAmount: number;
  amountReceived: number;
  mobileAmount?: number;
  paymentMethod: PaymentMethod;
  staffEmail: string;
  actorRole: StaffRole;
}): Promise<{ invoice: Invoice; checkoutMeta: import('../types').PosCheckoutMeta }> {
  const res = await apiRequest<{
    invoice: Invoice;
    checkoutMeta: import('../types').PosCheckoutMeta;
  }>('/api/admin/pos/checkout', {
    method: 'POST',
    body: {
      customerName: params.customerName,
      customerPhone: params.customerPhone,
      stationId: params.station?.id || '',
      bookingId: params.booking?.id || '',
      keepActiveStationRunning: Boolean(params.keepActiveStationRunning),
      ...(params.startGameSession ? { startGameSession: params.startGameSession } : {}),
      gamingCharge: params.gamingCharge,
      cartItems: params.cartItems.map((c) => ({
        productId: c.product.id,
        quantity: c.quantity,
      })),
      discountAmount: params.discountAmount,
      amountReceived: params.amountReceived,
      mobileAmount: params.mobileAmount || 0,
      paymentMethod: params.paymentMethod,
    },
  });
  return res;
}

export async function acceptPreBooking(
  booking: Booking,
  _existingSlots: AvailabilitySlot[],
  depositAmount: number,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/bookings/${encodeURIComponent(booking.id)}/accept`, {
    method: 'POST',
    body: { depositAmount },
  });
}

export async function updatePreBookingStatus(
  booking: Booking,
  newStatus: 'REJECTED' | 'CANCELLED',
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/bookings/${encodeURIComponent(booking.id)}/status`, {
    method: 'POST',
    body: { status: newStatus },
  });
}

export async function reschedulePreBooking(
  booking: Booking,
  stationId: string,
  stationNumber: number,
  bookingDate: string,
  startTimeSlot: string,
  _existingSlots: AvailabilitySlot[],
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/bookings/${encodeURIComponent(booking.id)}/reschedule`, {
    method: 'POST',
    body: { stationId, stationNumber, bookingDate, startTimeSlot },
  });
}

export async function restockOrAdjustProduct(
  product: Product,
  newStock: number,
  txType: 'RESTOCK' | 'ADJUSTMENT',
  note: string,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/products/${encodeURIComponent(product.id)}/restock`, {
    method: 'POST',
    body: { newStock, txType, note },
  });
}

export async function issueRefundOnInvoice(
  invoice: Invoice,
  refundAmount: number,
  reason: string,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/invoices/${encodeURIComponent(invoice.id)}/refund`, {
    method: 'POST',
    body: { refundAmount, reason },
  });
}

export async function collectCustomerDue(
  customer: Customer,
  paidAmount: number,
  method: 'CASH' | 'MOBILE',
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/customers/${encodeURIComponent(customer.id)}/collect-due`, {
    method: 'POST',
    body: { paidAmount, method },
  });
}

export async function openBusinessDay(
  businessDate: string,
  openingCash: number,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest('/api/admin/business-days/open', {
    method: 'POST',
    body: { businessDate, openingCash },
  });
}

export function buildDailyReportSnapshot(params: {
  businessDate: string;
  businessDay?: BusinessDay;
  bookings: Booking[];
  invoices: Invoice[];
  cashMovements: CashMovement[];
  products: Product[];
  stations: Station[];
  actualClosingCash: number;
}): DailyReportSnapshot {
  const {
    businessDate,
    businessDay,
    bookings,
    invoices,
    cashMovements,
    products,
    stations,
    actualClosingCash,
  } = params;

  const dayBookings = bookings.filter(
    (b) => b.bookingDate === businessDate && b.status === 'COMPLETED'
  );
  const dayInvoices = invoices.filter((inv) => inv.businessDate === businessDate);
  const dayMovements = cashMovements.filter((m) => m.businessDate === businessDate);

  const totalGamingSessions = dayBookings.length;
  const totalGamingMinutes = dayBookings.reduce((sum, b) => {
    if (b.startedAtMs && b.endedAtMs) {
      const paused = b.accumulatedPausedMs || 0;
      return sum + Math.max(1, (b.endedAtMs - b.startedAtMs - paused) / 60000);
    }
    return sum + (b.durationMinutes || 0);
  }, 0);
  const totalGamingHours = totalGamingMinutes / 60;
  const getNetInvoiceGaming = (inv: Invoice) =>
    Math.max(0, (inv.gamingCharge || 0) - Math.min(inv.gamingCharge || 0, inv.refundedAmount || 0));

  const totalGamingRevenue = dayInvoices.reduce((s, inv) => s + getNetInvoiceGaming(inv), 0);

  const stationBreakdown = stations.map((st) => {
    const stInvoices = dayInvoices.filter((inv) => inv.stationNumber === st.stationNumber);
    const stBookings = dayBookings.filter((b) => b.stationNumber === st.stationNumber);
    return {
      stationNumber: st.stationNumber,
      stationName: st.name,
      bookingsCount: Math.max(stBookings.length, stInvoices.filter((i) => i.gamingCharge > 0).length),
      revenue: stInvoices.reduce((s, i) => s + getNetInvoiceGaming(i), 0),
    };
  });

  const productMap = new Map<
    string,
    { productName: string; category: string; qty: number; revenue: number }
  >();
  let totalProductsSold = 0;
  let drinksRevenue = 0;
  let snacksRevenue = 0;

  dayInvoices.forEach((inv) => {
    inv.items.forEach((item) => {
      if (item.type === 'PRODUCT') {
        totalProductsSold += item.qty;
        const prod = products.find((p) => p.id === item.refId);
        const cat = prod?.category || 'SNACKS';
        if (cat === 'DRINKS') drinksRevenue += item.total;
        else snacksRevenue += item.total;

        const existing = productMap.get(item.name);
        if (existing) {
          existing.qty += item.qty;
          existing.revenue += item.total;
        } else {
          productMap.set(item.name, {
            productName: item.name,
            category: cat,
            qty: item.qty,
            revenue: item.total,
          });
        }
      }
    });
  });

  const grossSales = dayInvoices.reduce((s, i) => s + (i.subtotal || 0), 0);
  const discounts = dayInvoices.reduce((s, i) => s + (i.discountAmount || 0), 0);
  const refunds = dayMovements
    .filter((m) => m.type === 'REFUND')
    .reduce((s, m) => s + m.amount, 0);
  const calculatedNetSales = Math.max(0, grossSales - discounts - refunds);
  const hasManualDailyTotal = typeof businessDay?.manualDailyTotal === 'number';
  const netSales = hasManualDailyTotal
    ? Math.max(0, Math.round(businessDay!.manualDailyTotal!))
    : calculatedNetSales;

  const cashReceived = dayMovements
    .filter((m) => m.type === 'SALE_CASH' || m.type === 'DUE_COLLECTION')
    .reduce((s, m) => s + m.amount, 0);
  const mobileReceived = dayMovements
    .filter((m) => m.type === 'SALE_MOBILE')
    .reduce((s, m) => s + m.amount, 0);
  const outstandingDues = dayInvoices.reduce((s, i) => s + (i.outstandingBalance || 0), 0);
  const changeReturned = dayInvoices.reduce((s, i) => s + (i.changeReturned || 0), 0);
  const totalExpenses = dayMovements
    .filter((m) => m.type === 'EXPENSE')
    .reduce((s, m) => s + m.amount, 0);

  const openingCash = businessDay?.openingCash || 0;
  const expectedClosingCash = openingCash + cashReceived - refunds - totalExpenses;
  const cashDifference = actualClosingCash - expectedClosingCash;

  return {
    businessDate,
    openingTime: businessDay?.openingTime || '10:00 AM',
    closingTime:
      businessDay?.closingTime ||
      new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
    totalGamingSessions,
    totalGamingHours,
    totalGamingRevenue,
    stationBreakdown,
    totalProductsSold,
    drinksRevenue,
    snacksRevenue,
    productBreakdown: Array.from(productMap.values()),
    grossSales,
    discounts,
    refunds,
    calculatedNetSales,
    ...(hasManualDailyTotal ? { manualDailyTotal: netSales } : {}),
    netSales,
    cashReceived,
    mobileReceived,
    outstandingDues,
    changeReturned,
    totalExpenses,
    openingCash,
    expectedClosingCash,
    actualClosingCash,
    cashDifference,
  };
}

export async function closeBusinessDay(
  snapshot: DailyReportSnapshot,
  _staffEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest('/api/admin/business-days/close', {
    method: 'POST',
    body: { snapshot },
  });
}

export async function updateDailyTotalOverride(params: {
  businessDate: string;
  dailyTotal?: number;
  note?: string;
  resetToAuto?: boolean;
}): Promise<void> {
  await apiRequest('/api/admin/business-days/edit-daily-total', {
    method: 'POST',
    body: params,
  });
}

export interface MonthlyDailySummaryRow {
  businessDate: string;
  calculatedNetSales: number;
  finalNetSales: number;
  isManuallyEdited: boolean;
  adjustmentNote: string;
  gamingRevenue: number;
  foodRevenue: number;
  expenses: number;
}

export function buildMonthlyOwnerSummary(params: {
  monthKey: string;
  businessDays: BusinessDay[];
  bookings: Booking[];
  invoices: Invoice[];
  cashMovements: CashMovement[];
  products: Product[];
  stations: Station[];
}): {
  monthlyTotalNet: number;
  monthlyCalculatedTotal: number;
  monthlyGamingRevenue: number;
  monthlyFoodRevenue: number;
  monthlyExpenses: number;
  dailyRows: MonthlyDailySummaryRow[];
} {
  const { monthKey, businessDays, bookings, invoices, cashMovements, products, stations } = params;
  const dateSet = new Set<string>();
  for (const d of businessDays) {
    if (d.businessDate.startsWith(monthKey)) dateSet.add(d.businessDate);
  }
  for (const inv of invoices) {
    if (inv.businessDate.startsWith(monthKey)) dateSet.add(inv.businessDate);
  }
  for (const m of cashMovements) {
    if (m.businessDate.startsWith(monthKey)) dateSet.add(m.businessDate);
  }
  for (const b of bookings) {
    if (b.bookingDate.startsWith(monthKey)) dateSet.add(b.bookingDate);
  }

  const dates = Array.from(dateSet).sort((a, b) => b.localeCompare(a));
  const dailyRows: MonthlyDailySummaryRow[] = dates.map((dateStr) => {
    const bDay = businessDays.find((d) => d.businessDate === dateStr);
    const liveSnap = buildDailyReportSnapshot({
      businessDate: dateStr,
      businessDay: bDay,
      bookings,
      invoices,
      cashMovements,
      products,
      stations,
      actualClosingCash: bDay?.actualClosingCash || 0,
    });
    const hasManual = typeof bDay?.manualDailyTotal === 'number';
    const baseSnap =
      bDay?.status === 'CLOSED' && bDay.reportSnapshot ? bDay.reportSnapshot : liveSnap;
    const calculatedNetSales =
      baseSnap.calculatedNetSales ?? liveSnap.calculatedNetSales ?? baseSnap.netSales;
    const finalNetSales = hasManual
      ? Math.max(0, Math.round(bDay!.manualDailyTotal!))
      : baseSnap.netSales;

    return {
      businessDate: dateStr,
      calculatedNetSales,
      finalNetSales,
      isManuallyEdited: hasManual,
      adjustmentNote: bDay?.manualAdjustmentNote || '',
      gamingRevenue: baseSnap.totalGamingRevenue,
      foodRevenue: baseSnap.drinksRevenue + baseSnap.snacksRevenue,
      expenses: baseSnap.totalExpenses,
    };
  });

  return {
    monthlyTotalNet: dailyRows.reduce((s, r) => s + r.finalNetSales, 0),
    monthlyCalculatedTotal: dailyRows.reduce((s, r) => s + r.calculatedNetSales, 0),
    monthlyGamingRevenue: dailyRows.reduce((s, r) => s + r.gamingRevenue, 0),
    monthlyFoodRevenue: dailyRows.reduce((s, r) => s + r.foodRevenue, 0),
    monthlyExpenses: dailyRows.reduce((s, r) => s + r.expenses, 0),
    dailyRows,
  };
}

export async function addCashMovementRecord(params: {
  businessDate: string;
  type: 'EXPENSE' | 'ADJUSTMENT';
  amount: number;
  description: string;
}): Promise<void> {
  await apiRequest('/api/admin/cash-movements', {
    method: 'POST',
    body: params,
  });
}

export async function saveGameRecord(game: Partial<Game>): Promise<void> {
  await apiRequest('/api/admin/games', {
    method: 'POST',
    body: game,
  });
}

export async function toggleGameRecord(gameId: string): Promise<void> {
  await apiRequest(`/api/admin/games/${encodeURIComponent(gameId)}/toggle`, {
    method: 'POST',
  });
}

export async function deleteGameRecord(gameId: string): Promise<void> {
  await apiRequest(`/api/admin/games/${encodeURIComponent(gameId)}`, {
    method: 'DELETE',
  });
}

export async function saveProductRecord(product: Partial<Product>): Promise<void> {
  await apiRequest('/api/admin/products', {
    method: 'POST',
    body: product,
  });
}

export async function toggleProductRecord(productId: string): Promise<void> {
  await apiRequest(`/api/admin/products/${encodeURIComponent(productId)}/toggle`, {
    method: 'POST',
  });
}

export async function deleteProductRecord(productId: string): Promise<void> {
  await apiRequest(`/api/admin/products/${encodeURIComponent(productId)}`, {
    method: 'DELETE',
  });
}

export async function saveMediaAsset(params: {
  title: string;
  category: MediaAsset['category'];
  url: string;
}): Promise<MediaAsset> {
  const res = await apiRequest<{ asset: MediaAsset }>('/api/admin/media', {
    method: 'POST',
    body: params,
  });
  return res.asset;
}

export async function assignMediaTarget(params: {
  target: 'LOGO' | 'BANNER';
  url: string;
  title: string;
}): Promise<void> {
  await apiRequest('/api/admin/media/assign', {
    method: 'POST',
    body: params,
  });
}

export async function deleteMediaAsset(assetId: string): Promise<void> {
  await apiRequest(`/api/admin/media/${encodeURIComponent(assetId)}`, {
    method: 'DELETE',
  });
}

export async function savePublicSettingsRecord(settings: Partial<PublicSettings>): Promise<void> {
  await apiRequest('/api/admin/settings/public', {
    method: 'PUT',
    body: settings,
  });
}

export async function saveAdminSettingsRecord(settings: Partial<AdminSettings>): Promise<void> {
  await apiRequest('/api/admin/settings/admin', {
    method: 'PUT',
    body: settings,
  });
}

export async function restoreBackupPayload(payload: unknown, fileName: string): Promise<void> {
  await apiRequest('/api/admin/backup/restore', {
    method: 'POST',
    body: { payload, fileName },
  });
}

export async function saveStaffMember(
  staff: StaffMember & { password?: string },
  _actorEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest('/api/admin/staff', {
    method: 'POST',
    body: {
      username: staff.username || staff.email,
      password: staff.password || undefined,
      name: staff.name,
      role: staff.role,
      permissions: staff.permissions,
      isActive: staff.isActive,
    },
  });
}

export async function deleteStaffMember(
  usernameOrEmail: string,
  _actorEmail: string,
  _actorRole: StaffRole
): Promise<void> {
  await apiRequest(`/api/admin/staff/${encodeURIComponent(usernameOrEmail)}`, {
    method: 'DELETE',
  });
}
