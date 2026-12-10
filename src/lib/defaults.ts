import type {
  AdminSettings,
  AppThemeId,
  Game,
  MediaAsset,
  PermissionKey,
  Product,
  PublicSettings,
  Station,
} from '../types/index.ts';

export const ADMIN_OWNER_USERNAME = 'admingaming';
export const CRASH_BUFFER_MINUTES = 5;

export function calculateEarlyCancelSettlement(params: {
  elapsedActiveMs: number;
  bookedDurationMinutes: number;
  isUnlimited: boolean;
  paidGamingAmount: number;
  halfHourRate: number;
  hourlyRate: number;
}): {
  playedMinutes: number;
  remainingMinutes: number;
  usedGamingCharge: number;
  refundAmount: number;
} {
  const playedMinutes = Math.max(1, Math.ceil(Math.max(0, params.elapsedActiveMs) / 60000));
  if (!params.isUnlimited && params.bookedDurationMinutes > 0) {
    const remainingMinutes = Math.max(0, params.bookedDurationMinutes - playedMinutes);
    const effectivePlayed = Math.min(params.bookedDurationMinutes, playedMinutes);
    const baseTotal =
      params.paidGamingAmount > 0
        ? params.paidGamingAmount
        : params.bookedDurationMinutes === 30
        ? Math.round(params.halfHourRate)
        : params.bookedDurationMinutes < 60
        ? Math.round((params.bookedDurationMinutes / 30) * params.halfHourRate)
        : Math.round((params.bookedDurationMinutes / 60) * params.hourlyRate);
    const usedGamingCharge = Math.min(
      baseTotal,
      Math.max(0, Math.round((effectivePlayed / params.bookedDurationMinutes) * baseTotal))
    );
    const refundAmount =
      params.paidGamingAmount > 0 ? Math.max(0, params.paidGamingAmount - usedGamingCharge) : 0;
    return {
      playedMinutes,
      remainingMinutes,
      usedGamingCharge,
      refundAmount,
    };
  }
  const rawUnlimited = Math.max(
    Math.round((playedMinutes / 60) * params.hourlyRate),
    Math.round(params.halfHourRate * 0.2)
  );
  const usedGamingCharge =
    params.paidGamingAmount > 0 ? Math.min(params.paidGamingAmount, rawUnlimited) : rawUnlimited;
  const refundAmount =
    params.paidGamingAmount > 0 ? Math.max(0, params.paidGamingAmount - usedGamingCharge) : 0;
  return {
    playedMinutes,
    remainingMinutes: 0,
    usedGamingCharge,
    refundAmount,
  };
}

export function extractDisplayUsername(usernameOrEmail: string): string {
  const clean = (usernameOrEmail || '').trim().toLowerCase();
  if (clean.endsWith('@staff.anowaragaming.local')) {
    return clean.replace('@staff.anowaragaming.local', '');
  }
  return clean;
}

export interface OwnerProfileConfig {
  id: string;
  name: string;
  roleLabel: string;
  sharePercent: number;
}

export const OWNER_PROFILES: OwnerProfileConfig[] = [
  {
    id: 'owner_wazed',
    name: 'MD Abdul Wazed',
    roleLabel: 'Our Account (40%)',
    sharePercent: 40,
  },
  {
    id: 'owner_rifat',
    name: 'Rifat Primex',
    roleLabel: 'Partner Account (30%)',
    sharePercent: 30,
  },
  {
    id: 'owner_sojib',
    name: 'Sojib primex',
    roleLabel: 'Partner Account (30%)',
    sharePercent: 30,
  },
];

export function calculateOwnerShares(totalAmount: number): {
  owner: OwnerProfileConfig;
  amount: number;
}[] {
  const safeTotal = Math.max(0, Math.round(Number(totalAmount) || 0));
  const wazedShare = Math.round(safeTotal * 0.4);
  const rifatShare = Math.round(safeTotal * 0.3);
  const sojibShare = Math.max(0, safeTotal - wazedShare - rifatShare);
  const amounts = [wazedShare, rifatShare, sojibShare];
  return OWNER_PROFILES.map((owner, idx) => ({
    owner,
    amount: amounts[idx] || 0,
  }));
}

export const ALL_PERMISSIONS: PermissionKey[] = [
  'dashboard',
  'pos',
  'stations',
  'bookings',
  'prebookings',
  'games',
  'products',
  'inventory',
  'customers',
  'members',
  'invoices',
  'reports',
  'owners',
  'cash',
  'media',
  'website_settings',
  'staff',
  'logs',
  'admin_settings',
];

export const ROLE_DEFAULT_PERMISSIONS: Record<'SUPER_ADMIN' | 'MANAGER' | 'CASHIER', PermissionKey[]> = {
  SUPER_ADMIN: ALL_PERMISSIONS,
  MANAGER: [
    'dashboard',
    'pos',
    'stations',
    'bookings',
    'prebookings',
    'games',
    'products',
    'inventory',
    'customers',
    'members',
    'invoices',
    'reports',
    'owners',
    'cash',
    'media',
    'website_settings',
    'logs',
  ],
  CASHIER: [
    'dashboard',
    'pos',
    'stations',
    'bookings',
    'prebookings',
    'customers',
    'members',
    'invoices',
    'cash',
  ],
};

export const IMAGE_ASSETS = {
  heroLounge: '/src/assets/images/hero_gaming_lounge_1795703821401.jpg',
  stationShowcase: '/src/assets/images/station_setup_showcase_1795703821889.jpg',
  actionAdventure: '/src/assets/images/game_action_adventure_1795703821872.jpg',
  football: '/src/assets/images/game_football_stadium_1795703822917.jpg',
  fighting: '/src/assets/images/game_fighting_arena_1795703822400.jpg',
  kidsRacing: '/src/assets/images/game_kids_racing_1795703823771.jpg',
  foodDrinks: '/src/assets/images/food_drinks_refreshments_1795703823894.jpg',
};

export const GAME_THEME_IMAGES = {
  gta: {
    url: 'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcRuFu1FTKux2VV5GYziwaJbVdciT99rRPK4W1XUtE2a6g&s=10',
    fallback: IMAGE_ASSETS.actionAdventure,
  },
  fifa26: {
    url: 'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcTyqOg1qCB76YZStd28KvJgkFSZ7RBz9_cfunWKGnyM8w&s=10',
    fallback: IMAGE_ASSETS.football,
  },
  tekken6: {
    url: 'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcS_5tUsZ-imC5XbCKpsTgjqsjX5G3QGQ2kShn5-FuZxVA&s=10',
    fallback: IMAGE_ASSETS.fighting,
  },
} as const;

export interface ThemeMeta {
  id: AppThemeId;
  label: string;
  shortLabel: string;
  subtitle: string;
  tag: string;
  imageUrl: string;
  fallbackUrl: string;
  accentHex: string;
  secondaryHex: string;
}

export const THEME_DEFINITIONS: Record<AppThemeId, ThemeMeta> = {
  light: {
    id: 'light',
    label: 'Light Classic',
    shortLabel: 'Light',
    subtitle: 'Crisp Daylight Arena',
    tag: 'Default Lounge',
    imageUrl: IMAGE_ASSETS.heroLounge,
    fallbackUrl: IMAGE_ASSETS.stationShowcase,
    accentHex: '#2563eb',
    secondaryHex: '#0284c7',
  },
  gta: {
    id: 'gta',
    label: 'GTA V Light',
    shortLabel: 'GTA V',
    subtitle: 'Los Santos Sunset Ivory',
    tag: 'Action Theme',
    imageUrl: GAME_THEME_IMAGES.gta.url,
    fallbackUrl: GAME_THEME_IMAGES.gta.fallback,
    accentHex: '#e11d48',
    secondaryHex: '#0891b2',
  },
  fifa26: {
    id: 'fifa26',
    label: 'FIFA 26 Light',
    shortLabel: 'FIFA 26',
    subtitle: 'Matchday Pitch Daylight',
    tag: 'EA SPORTS FC 26',
    imageUrl: GAME_THEME_IMAGES.fifa26.url,
    fallbackUrl: GAME_THEME_IMAGES.fifa26.fallback,
    accentHex: '#15803d',
    secondaryHex: '#b45309',
  },
  tekken6: {
    id: 'tekken6',
    label: 'Tekken 6 Light',
    shortLabel: 'Tekken 6',
    subtitle: 'Iron Fist Championship White',
    tag: 'Tournament Theme',
    imageUrl: GAME_THEME_IMAGES.tekken6.url,
    fallbackUrl: GAME_THEME_IMAGES.tekken6.fallback,
    accentHex: '#dc2626',
    secondaryHex: '#b45309',
  },
};

export const THEME_ORDER: AppThemeId[] = ['light', 'gta', 'fifa26', 'tekken6'];

export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  businessName: 'ANOWARA GAMING ZONE',
  tagline: 'PLAY • COMPETE • EXPERIENCE',
  locationAddress: 'Anowara City Center, Anowara, Chittagong, Bangladesh',
  phone: '',
  whatsapp: '',
  openingHours: 'Daily: 10:00 AM – 11:30 PM',
  logoUrl: '',
  heroBannerUrl: IMAGE_ASSETS.heroLounge,
  halfHourRate: 50,
  hourlyRate: 100,
  defaultTheme: 'light',
};

export const DEFAULT_ADMIN_SETTINGS: AdminSettings = {
  billingRoundingPolicy: 'EXACT_MINUTE',
  maxCashierDiscountPercent: 20,
  alarmSoundEnabled: true,
  defaultPaperSize: '80mm',
  openingCashDefault: 2000,
};

export const DEFAULT_STATIONS: Station[] = [
  {
    id: 'station_01',
    stationNumber: 1,
    name: 'Station 01',
    consoleModel: 'PlayStation 5',
    displaySpec: '55" 4K HDR 120Hz Display',
    status: 'AVAILABLE',
    currentBookingId: '',
    selectedGameId: '',
    selectedGameName: '',
    startedAtMs: 0,
    pausedAtMs: 0,
    accumulatedPausedMs: 0,
    bookedDurationMinutes: 0,
    isUnlimited: false,
    hourlyRate: 100,
    alarmAcknowledged: true,
  },
  {
    id: 'station_02',
    stationNumber: 2,
    name: 'Station 02',
    consoleModel: 'PlayStation 5',
    displaySpec: '55" 4K HDR 120Hz Display',
    status: 'AVAILABLE',
    currentBookingId: '',
    selectedGameId: '',
    selectedGameName: '',
    startedAtMs: 0,
    pausedAtMs: 0,
    accumulatedPausedMs: 0,
    bookedDurationMinutes: 0,
    isUnlimited: false,
    hourlyRate: 100,
    alarmAcknowledged: true,
  },
  {
    id: 'station_03',
    stationNumber: 3,
    name: 'Station 03',
    consoleModel: 'PlayStation 5',
    displaySpec: '50" 4K HDR Display',
    status: 'AVAILABLE',
    currentBookingId: '',
    selectedGameId: '',
    selectedGameName: '',
    startedAtMs: 0,
    pausedAtMs: 0,
    accumulatedPausedMs: 0,
    bookedDurationMinutes: 0,
    isUnlimited: false,
    hourlyRate: 100,
    alarmAcknowledged: true,
  },
  {
    id: 'station_04',
    stationNumber: 4,
    name: 'Station 04',
    consoleModel: 'PlayStation 4 Pro',
    displaySpec: '50" 4K HDR Display',
    status: 'AVAILABLE',
    currentBookingId: '',
    selectedGameId: '',
    selectedGameName: '',
    startedAtMs: 0,
    pausedAtMs: 0,
    accumulatedPausedMs: 0,
    bookedDurationMinutes: 0,
    isUnlimited: false,
    hourlyRate: 100,
    alarmAcknowledged: true,
  },
  {
    id: 'station_05',
    stationNumber: 5,
    name: 'Station 05',
    consoleModel: 'PlayStation 4 Pro',
    displaySpec: '43" Full HD IPS Display',
    status: 'AVAILABLE',
    currentBookingId: '',
    selectedGameId: '',
    selectedGameName: '',
    startedAtMs: 0,
    pausedAtMs: 0,
    accumulatedPausedMs: 0,
    bookedDurationMinutes: 0,
    isUnlimited: false,
    hourlyRate: 100,
    alarmAcknowledged: true,
  },
  {
    id: 'station_06',
    stationNumber: 6,
    name: 'Station 06',
    consoleModel: 'PlayStation 4',
    displaySpec: '43" Full HD IPS Display',
    status: 'AVAILABLE',
    currentBookingId: '',
    selectedGameId: '',
    selectedGameName: '',
    startedAtMs: 0,
    pausedAtMs: 0,
    accumulatedPausedMs: 0,
    bookedDurationMinutes: 0,
    isUnlimited: false,
    hourlyRate: 100,
    alarmAcknowledged: true,
  },
];

export const DEFAULT_GAMES: Game[] = [
  {
    id: 'game_gta_v',
    name: 'GTA V',
    category: 'Action',
    platform: 'PS4 / PS5',
    description: 'Expansive open-world action across Los Santos with story missions and free-roam exploration.',
    ageRating: '18+ / M',
    isKidsFriendly: false,
    coverImageUrl: GAME_THEME_IMAGES.gta.url,
    isAvailable: true,
    assignedStationIds: ['station_01', 'station_02', 'station_03', 'station_04', 'station_05', 'station_06'],
  },
  {
    id: 'game_fc_26',
    name: 'EA SPORTS FC 26 (FIFA 26)',
    category: 'Football',
    platform: 'PS4 / PS5',
    description: 'Head-to-head club tournaments, local 2v2 kick-off matches, and Champions League finals.',
    ageRating: 'E (Everyone)',
    isKidsFriendly: true,
    coverImageUrl: GAME_THEME_IMAGES.fifa26.url,
    isAvailable: true,
    assignedStationIds: ['station_01', 'station_02', 'station_03', 'station_04', 'station_05', 'station_06'],
  },
  {
    id: 'game_tekken_6',
    name: 'Tekken 6',
    category: 'Fighting',
    platform: 'PS4 / PS5',
    description: 'Classic arcade fighting tournament with rapid combos, versus battles, and roster mastery.',
    ageRating: '12+ / T',
    isKidsFriendly: false,
    coverImageUrl: GAME_THEME_IMAGES.tekken6.url,
    isAvailable: true,
    assignedStationIds: ['station_01', 'station_02', 'station_04', 'station_05', 'station_06'],
  },
  {
    id: 'game_gran_turismo',
    name: 'Gran Turismo 7',
    category: 'Racing',
    platform: 'PS4 / PS5',
    description: 'Precision circuit racing simulator with split-screen time trials and GT championship tracks.',
    ageRating: 'E (Everyone)',
    isKidsFriendly: true,
    coverImageUrl: IMAGE_ASSETS.actionAdventure,
    isAvailable: true,
    assignedStationIds: ['station_01', 'station_02', 'station_03', 'station_04'],
  },
  {
    id: 'game_spiderman_2',
    name: 'Marvel Spider-Man',
    category: 'Adventure',
    platform: 'PS4 / PS5',
    description: 'High-speed web-swinging city adventure with cinematic boss fights and traversal challenges.',
    ageRating: '12+ / T',
    isKidsFriendly: false,
    coverImageUrl: IMAGE_ASSETS.stationShowcase,
    isAvailable: true,
    assignedStationIds: ['station_01', 'station_02', 'station_03', 'station_04'],
  },
  {
    id: 'game_crash_kart',
    name: 'Crash Team Racing Nitro-Fueled',
    category: 'Kids-Friendly',
    platform: 'PS4',
    description: 'Colorful 4-player arcade kart racing built for kids, siblings, and family friendly challenges.',
    ageRating: 'PEGI 3 / E',
    isKidsFriendly: true,
    coverImageUrl: IMAGE_ASSETS.kidsRacing,
    isAvailable: true,
    assignedStationIds: ['station_03', 'station_04', 'station_05', 'station_06'],
  },
  {
    id: 'game_sackboy',
    name: 'Sackboy: A Big Adventure',
    category: 'Kids-Friendly',
    platform: 'PS4 / PS5',
    description: 'Co-operative 3D platform adventure with gentle puzzles, bright worlds, and age-safe gameplay.',
    ageRating: 'PEGI 7 / E',
    isKidsFriendly: true,
    coverImageUrl: IMAGE_ASSETS.kidsRacing,
    isAvailable: true,
    assignedStationIds: ['station_01', 'station_02', 'station_05', 'station_06'],
  },
  {
    id: 'game_street_fighter',
    name: 'Mortal & Arcade Fighter Collection',
    category: 'Fighting',
    platform: 'PS4',
    description: 'Competitive 1v1 local versus fighting sessions across PlayStation 4 stations.',
    ageRating: '16+ / T',
    isKidsFriendly: false,
    coverImageUrl: IMAGE_ASSETS.fighting,
    isAvailable: true,
    assignedStationIds: ['station_04', 'station_05', 'station_06'],
  },
];

export const DEFAULT_PRODUCTS: Product[] = [
  {
    id: 'prod_soft_drink_500ml',
    name: 'Soft Drink 500ml',
    category: 'DRINKS',
    subCategory: 'Soft Drinks 500ml',
    price: 30,
    stockQuantity: 48,
    lowStockThreshold: 10,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
  {
    id: 'prod_soft_drink_1l',
    name: 'Soft Drink 1 Liter',
    category: 'DRINKS',
    subCategory: 'Soft Drinks 1 Liter',
    price: 70,
    stockQuantity: 24,
    lowStockThreshold: 6,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
  {
    id: 'prod_mineral_water',
    name: 'Chilled Mineral Water 500ml',
    category: 'DRINKS',
    subCategory: 'Other Beverages',
    price: 20,
    stockQuantity: 60,
    lowStockThreshold: 12,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
  {
    id: 'prod_energy_drink',
    name: 'Sparkling Energy Beverage 250ml',
    category: 'DRINKS',
    subCategory: 'Other Beverages',
    price: 60,
    stockQuantity: 30,
    lowStockThreshold: 8,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
  {
    id: 'prod_chips_classic',
    name: 'Chips',
    category: 'SNACKS',
    subCategory: 'Chips',
    price: 20,
    stockQuantity: 50,
    lowStockThreshold: 10,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
  {
    id: 'prod_biscuits_pack',
    name: 'Crisp Cream Biscuits',
    category: 'SNACKS',
    subCategory: 'Biscuits',
    price: 25,
    stockQuantity: 40,
    lowStockThreshold: 10,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
  {
    id: 'prod_packaged_snack',
    name: 'Spiced Mix Packaged Snack',
    category: 'SNACKS',
    subCategory: 'Packaged Snacks',
    price: 20,
    stockQuantity: 36,
    lowStockThreshold: 8,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
  {
    id: 'prod_wafer_bar',
    name: 'Chocolate Wafer Crunch',
    category: 'SNACKS',
    subCategory: 'Other Snacks',
    price: 30,
    stockQuantity: 32,
    lowStockThreshold: 8,
    imageUrl: IMAGE_ASSETS.foodDrinks,
    isAvailable: true,
  },
];

export const DEFAULT_MEDIA: MediaAsset[] = [
  {
    id: 'media_hero_lounge',
    title: 'Main Arena Lounge Banner',
    category: 'BANNER',
    url: IMAGE_ASSETS.heroLounge,
    uploadedByEmail: ADMIN_OWNER_USERNAME,
  },
  {
    id: 'media_station_hardware',
    title: 'PlayStation Station Hardware',
    category: 'OTHER',
    url: IMAGE_ASSETS.stationShowcase,
    uploadedByEmail: ADMIN_OWNER_USERNAME,
  },
  {
    id: 'media_game_gta5',
    title: 'GTA V Theme Cover Art',
    category: 'GAME',
    url: GAME_THEME_IMAGES.gta.url,
    uploadedByEmail: ADMIN_OWNER_USERNAME,
  },
  {
    id: 'media_game_fifa26',
    title: 'FIFA 26 (EA FC 26) Theme Cover Art',
    category: 'GAME',
    url: GAME_THEME_IMAGES.fifa26.url,
    uploadedByEmail: ADMIN_OWNER_USERNAME,
  },
  {
    id: 'media_game_tekken6',
    title: 'Tekken 6 Theme Cover Art',
    category: 'GAME',
    url: GAME_THEME_IMAGES.tekken6.url,
    uploadedByEmail: ADMIN_OWNER_USERNAME,
  },
  {
    id: 'media_game_kids',
    title: 'Kids & Family Kart Cover Art',
    category: 'GAME',
    url: IMAGE_ASSETS.kidsRacing,
    uploadedByEmail: ADMIN_OWNER_USERNAME,
  },
  {
    id: 'media_food_drinks',
    title: 'Refreshments & Snacks Display',
    category: 'PRODUCT',
    url: IMAGE_ASSETS.foodDrinks,
    uploadedByEmail: ADMIN_OWNER_USERNAME,
  },
];

export function resolveGameFallbackImage(game: Pick<Game, 'id' | 'category' | 'isKidsFriendly'>): string {
  if (game.id === 'game_gta_v') return GAME_THEME_IMAGES.gta.fallback;
  if (game.id === 'game_fc_26') return GAME_THEME_IMAGES.fifa26.fallback;
  if (game.id === 'game_tekken_6') return GAME_THEME_IMAGES.tekken6.fallback;
  if (game.isKidsFriendly || game.category === 'Kids-Friendly') return IMAGE_ASSETS.kidsRacing;
  if (game.category === 'Football') return IMAGE_ASSETS.football;
  if (game.category === 'Fighting') return IMAGE_ASSETS.fighting;
  return IMAGE_ASSETS.actionAdventure;
}
