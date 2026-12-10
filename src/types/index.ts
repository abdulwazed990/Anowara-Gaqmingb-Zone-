export type StationStatus =
  | 'AVAILABLE'
  | 'RESERVED'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'MAINTENANCE';

export type GameCategory =
  | 'Action'
  | 'Adventure'
  | 'Football'
  | 'Fighting'
  | 'Racing'
  | 'Kids-Friendly';

export type GamePlatform = 'PS4' | 'PS5' | 'PS4 / PS5';

export type ProductCategory = 'DRINKS' | 'SNACKS';

export type BookingSource = 'ONLINE_PREBOOKING' | 'WALKIN_POS';

export type BookingStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'REJECTED';

export type PaymentStatus = 'UNPAID' | 'PARTIAL' | 'PAID';

export type InvoicePaymentStatus = 'PAID' | 'PARTIAL' | 'UNPAID' | 'REFUNDED';

export type PaymentMethod = 'CASH' | 'MOBILE' | 'MIXED' | 'DUE';

export type StaffRole = 'SUPER_ADMIN' | 'MANAGER' | 'CASHIER';

export type PaperSize = '58mm' | '80mm' | 'A4';

export type BillingRoundingPolicy = 'EXACT_MINUTE' | 'PER_15_MIN' | 'PER_30_MIN';

export type AppThemeId = 'light' | 'gta' | 'fifa26' | 'tekken6';

export type PermissionKey =
  | 'dashboard'
  | 'pos'
  | 'stations'
  | 'bookings'
  | 'prebookings'
  | 'games'
  | 'products'
  | 'inventory'
  | 'customers'
  | 'members'
  | 'invoices'
  | 'reports'
  | 'owners'
  | 'cash'
  | 'media'
  | 'website_settings'
  | 'staff'
  | 'logs'
  | 'admin_settings';

export interface PublicSettings {
  businessName: string;
  tagline: string;
  locationAddress: string;
  phone: string;
  whatsapp: string;
  openingHours: string;
  logoUrl: string;
  heroBannerUrl: string;
  halfHourRate: number;
  hourlyRate: number;
  defaultTheme?: AppThemeId;
  updatedAt?: unknown;
}

export interface AdminSettings {
  billingRoundingPolicy: BillingRoundingPolicy;
  maxCashierDiscountPercent: number;
  alarmSoundEnabled: boolean;
  defaultPaperSize: PaperSize;
  openingCashDefault: number;
  updatedAt?: unknown;
}

export interface StaffMember {
  id?: string;
  email: string;
  username?: string;
  authUid?: string;
  name: string;
  role: StaffRole;
  permissions: PermissionKey[];
  isActive: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Station {
  id: string;
  stationNumber: number;
  name: string;
  consoleModel: string;
  displaySpec: string;
  status: StationStatus;
  currentBookingId: string;
  selectedGameId: string;
  selectedGameName: string;
  startedAtMs: number;
  pausedAtMs: number;
  accumulatedPausedMs: number;
  bookedDurationMinutes: number;
  isUnlimited: boolean;
  hourlyRate: number;
  alarmAcknowledged: boolean;
  updatedAt?: unknown;
}

export interface Game {
  id: string;
  name: string;
  category: GameCategory;
  platform: GamePlatform;
  description: string;
  ageRating: string;
  isKidsFriendly: boolean;
  coverImageUrl: string;
  isAvailable: boolean;
  assignedStationIds: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Product {
  id: string;
  name: string;
  category: ProductCategory;
  subCategory: string;
  price: number;
  stockQuantity: number;
  lowStockThreshold: number;
  imageUrl: string;
  isAvailable: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  totalVisits: number;
  totalSpent: number;
  outstandingDue: number;
  notes: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Booking {
  id: string;
  bookingCode: string;
  tokenNumber: string;
  source: BookingSource;
  customerId?: string;
  memberUid?: string;
  paidByMembership?: boolean;
  customerName: string;
  customerPhone: string;
  stationId: string;
  stationNumber: number;
  gameId: string;
  gameName: string;
  bookingDate: string;
  startTimeSlot: string;
  durationMinutes: number;
  isUnlimited: boolean;
  specialRequest?: string;
  status: BookingStatus;
  depositAmount: number;
  prepaidGamingAmount?: number;
  hourlyRate: number;
  gamingCharge: number;
  paymentStatus: PaymentStatus;
  startedAtMs?: number;
  pausedAtMs?: number;
  accumulatedPausedMs?: number;
  endedAtMs?: number;
  extendedMinutes?: number;
  alarmAcknowledged?: boolean;
  staffEmail?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AvailabilitySlot {
  id: string;
  bookingId: string;
  stationId: string;
  bookingDate: string;
  startTimeSlot: string;
  durationMinutes: number;
  status: 'PENDING' | 'CONFIRMED' | 'RUNNING';
  updatedAt?: unknown;
}

export interface InvoiceItem {
  type: 'GAMING' | 'PRODUCT';
  refId: string;
  name: string;
  qty: number;
  unitPrice: number;
  total: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  businessDate: string;
  bookingId?: string;
  tokenNumber?: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  stationNumber?: number;
  gamingCharge: number;
  foodCharge: number;
  discountAmount: number;
  subtotal: number;
  grandTotal: number;
  amountReceived: number;
  changeReturned: number;
  outstandingBalance: number;
  refundedAmount?: number;
  paymentMethod: PaymentMethod;
  paymentStatus: InvoicePaymentStatus;
  items: InvoiceItem[];
  staffEmail: string;
  createdAt?: unknown;
}

export interface PosCheckoutMeta {
  isMergedSessionBill: boolean;
  previousPaidTotal: number;
  newlyAddedTotal: number;
  newlyAddedItems: InvoiceItem[];
  nowCashGiven: number;
  nowCashback: number;
}

export interface InventoryTransaction {
  id: string;
  productId: string;
  productName: string;
  type: 'SALE' | 'RESTOCK' | 'ADJUSTMENT';
  quantityDelta: number;
  previousStock: number;
  newStock: number;
  invoiceId?: string;
  note?: string;
  staffEmail: string;
  createdAt?: unknown;
}

export interface CashMovement {
  id: string;
  businessDate: string;
  type:
    | 'OPENING'
    | 'SALE_CASH'
    | 'SALE_MOBILE'
    | 'EXPENSE'
    | 'REFUND'
    | 'DUE_COLLECTION'
    | 'ADJUSTMENT';
  amount: number;
  description: string;
  referenceId?: string;
  staffEmail: string;
  createdAt?: unknown;
}

export interface DailyReportSnapshot {
  businessDate: string;
  openingTime: string;
  closingTime: string;
  totalGamingSessions: number;
  totalGamingHours: number;
  totalGamingRevenue: number;
  stationBreakdown: {
    stationNumber: number;
    stationName: string;
    bookingsCount: number;
    revenue: number;
  }[];
  totalProductsSold: number;
  drinksRevenue: number;
  snacksRevenue: number;
  productBreakdown: {
    productName: string;
    category: string;
    qty: number;
    revenue: number;
  }[];
  grossSales: number;
  discounts: number;
  refunds: number;
  calculatedNetSales?: number;
  manualDailyTotal?: number;
  netSales: number;
  cashReceived: number;
  mobileReceived: number;
  outstandingDues: number;
  changeReturned: number;
  totalExpenses: number;
  openingCash: number;
  expectedClosingCash: number;
  actualClosingCash: number;
  cashDifference: number;
}

export interface BusinessDay {
  id: string;
  businessDate: string;
  status: 'OPEN' | 'CLOSED';
  openingTime: string;
  closingTime?: string;
  openingCash: number;
  expectedClosingCash?: number;
  actualClosingCash?: number;
  cashDifference?: number;
  manualDailyTotal?: number;
  manualAdjustmentNote?: string;
  manualUpdatedAt?: number;
  manualUpdatedBy?: string;
  closedByEmail?: string;
  reportSnapshot?: DailyReportSnapshot;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MediaAsset {
  id: string;
  title: string;
  category: 'LOGO' | 'BANNER' | 'GAME' | 'PRODUCT' | 'OTHER';
  url: string;
  uploadedByEmail: string;
  createdAt?: unknown;
}

export interface ActivityLog {
  id: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  details: string;
  createdAt?: unknown;
}

export interface Member {
  id: string; // same as auth uid
  uid: string;
  email: string;
  memberCode: string;
  name: string;
  phone: string;
  photoUrl?: string;
  remainingMinutes: number;
  totalPurchasedMinutes: number;
  totalUsedMinutes: number;
  lastRedeemedPinId?: string;
  profileCompleted: boolean;
  isActive: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MemberPin {
  id: string; // same as code
  code: string;
  minutesValue: number;
  status: 'ACTIVE' | 'REDEEMED' | 'CANCELLED';
  assignedPhone?: string;
  note?: string;
  redeemedByUid?: string;
  redeemedByName?: string;
  redeemedByEmail?: string;
  createdByEmail: string;
  createdAt?: unknown;
  redeemedAt?: unknown;
}

export interface MemberPlayRequest {
  id: string;
  memberUid: string;
  memberEmail: string;
  memberName: string;
  memberPhone: string;
  memberPhotoUrl?: string;
  requestedMinutes: number;
  approvedMinutes?: number;
  gameId: string;
  gameName: string;
  preferredStationId?: string;
  assignedStationId?: string;
  assignedStationNumber?: number;
  bookingId?: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  note?: string;
  handledByEmail?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface MemberHourTx {
  id: string;
  memberUid: string;
  memberName: string;
  memberPhone: string;
  type: 'PIN_REDEEM' | 'ADMIN_TOPUP' | 'SESSION_DEDUCT' | 'REFUND_ADJUST';
  minutesDelta: number;
  previousMinutes: number;
  newMinutes: number;
  referenceId?: string;
  note: string;
  actorEmail: string;
  createdAt?: unknown;
}
