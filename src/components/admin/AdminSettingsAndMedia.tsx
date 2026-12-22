import React, { useEffect, useState } from 'react';
import { Download, ImagePlus, Plus, Save, Trash2, Upload, Volume2 } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  assignMediaTarget,
  deleteMediaAsset,
  deleteStaffMember,
  restoreBackupPayload,
  saveAdminSettingsRecord,
  saveMediaAsset,
  savePublicSettingsRecord,
  saveStaffMember,
} from '../../lib/firestoreService';
import { extractDisplayUsername, toStaffAuthEmail } from '../../lib/firebase';
import {
  ALL_PERMISSIONS,
  IMAGE_ASSETS,
  ROLE_DEFAULT_PERMISSIONS,
  THEME_DEFINITIONS,
  THEME_ORDER,
} from '../../lib/seedData';
import { alarmAudio, compressImageFileToDataUrl, isSafeImageUrl } from '../../lib/utils';
import type {
  AdminSettings,
  AppThemeId,
  BillingRoundingPolicy,
  MediaAsset,
  PermissionKey,
  PublicSettings,
  StaffMember,
  StaffRole,
} from '../../types';
import { SafeImage } from '../SafeImage';
import { PhoneAlertsCard } from './PhoneAlertsSetup';

export const AdminSettingsAndMedia: React.FC<{
  section: 'MEDIA' | 'WEBSITE_SETTINGS' | 'STAFF' | 'LOGS' | 'ADMIN_SETTINGS';
}> = ({ section }) => {
  const {
    publicSettings,
    adminSettings,
    mediaGallery,
    staffList,
    activityLogs,
    stations,
    games,
    products,
    bookings,
    customers,
    invoices,
    businessDays,
    staffProfile,
    setActiveTheme,
  } = useApp();

  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const [webForm, setWebForm] = useState<PublicSettings>(publicSettings);
  const [admForm, setAdmForm] = useState<AdminSettings>(adminSettings);

  useEffect(() => {
    setWebForm(publicSettings);
  }, [publicSettings]);

  useEffect(() => {
    setAdmForm(adminSettings);
  }, [adminSettings]);

  const [mediaTitle, setMediaTitle] = useState('');
  const [mediaCat, setMediaCat] = useState<MediaAsset['category']>('LOGO');

  const [staffForm, setStaffForm] = useState<StaffMember>({
    email: '',
    username: '',
    name: '',
    role: 'CASHIER',
    permissions: ROLE_DEFAULT_PERMISSIONS.CASHIER,
    isActive: true,
  });
  const [staffEmailInput, setStaffEmailInput] = useState('');
  const [staffPasswordInput, setStaffPasswordInput] = useState('');
  const [editingStaffEmail, setEditingStaffEmail] = useState<string | null>(null);
  const [savingStaff, setSavingStaff] = useState(false);

  const resetStaffForm = () => {
    setStaffForm({
      email: '',
      username: '',
      name: '',
      role: 'CASHIER',
      permissions: ROLE_DEFAULT_PERMISSIONS.CASHIER,
      isActive: true,
    });
    setStaffEmailInput('');
    setStaffPasswordInput('');
    setEditingStaffEmail(null);
  };

  const handleUploadMedia = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !staffProfile) return;
    setErr('');
    try {
      const url = await compressImageFileToDataUrl(file, 960, 0.8);
      await saveMediaAsset({
        title: mediaTitle.trim() || file.name,
        category: mediaCat,
        url,
      });
      setMediaTitle('');
      setMsg(`Uploaded and saved ${mediaCat} image permanently.`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to upload image.');
    }
  };

  const handleSetAsLogoOrBanner = async (asset: MediaAsset, target: 'LOGO' | 'BANNER') => {
    if (!staffProfile) return;
    setErr('');
    try {
      await assignMediaTarget({ target, url: asset.url, title: asset.title });
      setMsg(`Updated business ${target === 'LOGO' ? 'logo' : 'hero banner'} on public website.`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to update website image.');
    }
  };

  const handleDeleteMedia = async (asset: MediaAsset) => {
    if (!staffProfile) return;
    setErr('');
    try {
      await deleteMediaAsset(asset.id);
      setMsg(`Removed "${asset.title}" from media gallery.`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to remove asset.');
    }
  };

  const handleSaveWebsiteSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffProfile) return;
    setErr('');
    setMsg('');
    try {
      const nextTheme: AppThemeId = webForm.defaultTheme || 'light';
      await savePublicSettingsRecord({
        ...webForm,
        defaultTheme: nextTheme,
        halfHourRate: Math.max(0, Number(webForm.halfHourRate) || 50),
        hourlyRate: Math.max(0, Number(webForm.hourlyRate) || 100),
      });
      setActiveTheme(nextTheme, false);
      setMsg('Website settings, default light theme, and gaming rates saved.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save website settings.');
    }
  };

  const handleSaveAdminSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffProfile) return;
    setErr('');
    setMsg('');
    try {
      await saveAdminSettingsRecord({
        ...admForm,
        maxCashierDiscountPercent: Math.min(
          100,
          Math.max(0, Number(admForm.maxCashierDiscountPercent) || 0)
        ),
        openingCashDefault: Math.max(0, Number(admForm.openingCashDefault) || 0),
      });
      setMsg('Admin policies saved.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save admin policies.');
    }
  };

  const handleExportBackup = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      publicSettings,
      adminSettings,
      stations,
      games,
      products,
      customers,
      bookings,
      invoices,
      businessDays,
      mediaGallery,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anowara-gaming-zone-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg('Downloaded full database JSON backup.');
  };

  const handleRestoreBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !staffProfile) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await restoreBackupPayload(parsed, file.name);
      setMsg('Backup data restored successfully.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Invalid backup file.');
    }
  };

  const handleSaveStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffProfile) return;
    setErr('');
    setMsg('');

    const rawUsername = staffEmailInput.trim();
    if (
      rawUsername.includes('@') &&
      !rawUsername.toLowerCase().endsWith('@staff.anowaragaming.local')
    ) {
      setErr('Enter a plain Staff Username (e.g., rifat), NOT a Gmail address.');
      return;
    }
    const staffEmail = toStaffAuthEmail(rawUsername);
    if (!staffEmail) {
      setErr('Enter a valid Staff Username (min 2 characters, letters/numbers only).');
      return;
    }
    const cleanPassword = staffPasswordInput.trim();
    if (!editingStaffEmail && cleanPassword.length < 6) {
      setErr('Please enter a password (at least 6 characters) for the new staff member.');
      return;
    }

    setSavingStaff(true);
    try {
      const displayUsername = extractDisplayUsername(staffEmail);
      await saveStaffMember(
        {
          ...staffForm,
          email: staffEmail,
          username: displayUsername,
          ...(cleanPassword ? { password: cleanPassword } : {}),
        },
        staffProfile.email,
        staffProfile.role
      );

      setMsg(
        `Saved staff access for username "${displayUsername}" (${staffForm.role}). They can sign in with their Username & Password.`
      );
      resetStaffForm();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Unable to save staff account.');
    } finally {
      setSavingStaff(false);
    }
  };

  const handleDeleteStaff = async (st: StaffMember) => {
    if (!staffProfile) return;
    setErr('');
    setMsg('');
    try {
      await deleteStaffMember(st.email, staffProfile.email, staffProfile.role);
      setMsg(`Removed staff access for "@${extractDisplayUsername(st.email)}".`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not remove staff account.');
    }
  };

  return (
    <div className="space-y-6">
      {msg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs font-medium text-emerald-800">
          {msg}
        </div>
      )}
      {err && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-xs font-medium text-red-700">
          {err}
        </div>
      )}

      {section === 'MEDIA' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display font-bold text-2xl text-slate-900">
              Media Gallery & Business Logo
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload permanent logos, promotional banners, game covers, and product images.
            </p>
          </div>

          <div className="theme-surface border theme-border rounded-xl p-5 flex flex-wrap items-end gap-4 shadow-sm">
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs font-medium text-slate-700 mb-1">Asset Title</label>
              <input
                type="text"
                value={mediaTitle}
                onChange={(e) => setMediaTitle(e.target.value)}
                placeholder="e.g., Official Gaming Zone Logo"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
              <select
                value={mediaCat}
                onChange={(e) => setMediaCat(e.target.value as MediaAsset['category'])}
                className="px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              >
                <option value="LOGO">Business Logo</option>
                <option value="BANNER">Hero / Promo Banner</option>
                <option value="GAME">Game Cover</option>
                <option value="PRODUCT">Food / Drink Photo</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg theme-accent-bg text-xs font-semibold cursor-pointer whitespace-nowrap">
              <ImagePlus className="w-4 h-4" />
              Upload & Save Permanently
              <input type="file" accept="image/*" className="hidden" onChange={handleUploadMedia} />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {mediaGallery.map((m) => (
              <div
                key={m.id}
                className="theme-surface border theme-border rounded-xl overflow-hidden flex flex-col justify-between shadow-sm"
              >
                <div>
                  <div className="aspect-[4/3] bg-slate-100">
                    <SafeImage
                      src={isSafeImageUrl(m.url) ? m.url : IMAGE_ASSETS.heroLounge}
                      fallbackSrc={IMAGE_ASSETS.heroLounge}
                      alt={m.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-3.5">
                    <div className="text-[11px] theme-accent-text font-semibold">{m.category}</div>
                    <div className="text-sm font-semibold text-slate-900 truncate">{m.title}</div>
                  </div>
                </div>
                <div className="px-3.5 py-2.5 border-t theme-border flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleSetAsLogoOrBanner(m, 'LOGO')}
                      className="text-slate-700 hover:text-slate-900 font-medium underline"
                    >
                      Set Logo
                    </button>
                    <button
                      onClick={() => handleSetAsLogoOrBanner(m, 'BANNER')}
                      className="text-slate-700 hover:text-slate-900 font-medium underline"
                    >
                      Set Banner
                    </button>
                  </div>
                  <button
                    onClick={() => handleDeleteMedia(m)}
                    className="text-red-600 hover:text-red-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {section === 'WEBSITE_SETTINGS' && (
        <form
          onSubmit={handleSaveWebsiteSettings}
          className="theme-surface border theme-border rounded-xl p-6 max-w-3xl space-y-5 shadow-sm"
        >
          <div>
            <h1 className="font-display font-bold text-2xl text-slate-900">
              Website & Gaming Rate Settings
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Changes immediately update the public customer website, default light theme, and counter pricing.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Business Name</label>
              <input
                type="text"
                required
                value={webForm.businessName}
                onChange={(e) => setWebForm({ ...webForm, businessName: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Tagline</label>
              <input
                type="text"
                value={webForm.tagline}
                onChange={(e) => setWebForm({ ...webForm, tagline: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Location Address
              </label>
              <input
                type="text"
                value={webForm.locationAddress}
                onChange={(e) => setWebForm({ ...webForm, locationAddress: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Contact Phone Number
              </label>
              <input
                type="text"
                value={webForm.phone}
                onChange={(e) => setWebForm({ ...webForm, phone: e.target.value })}
                placeholder="Enter official phone number"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                WhatsApp Number
              </label>
              <input
                type="text"
                value={webForm.whatsapp}
                onChange={(e) => setWebForm({ ...webForm, whatsapp: e.target.value })}
                placeholder="e.g., 8801XXXXXXXXX"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Opening Hours
              </label>
              <input
                type="text"
                value={webForm.openingHours}
                onChange={(e) => setWebForm({ ...webForm, openingHours: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Default Public Light Theme
              </label>
              <select
                value={webForm.defaultTheme || 'light'}
                onChange={(e) =>
                  setWebForm({ ...webForm, defaultTheme: e.target.value as AppThemeId })
                }
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900"
              >
                {THEME_ORDER.map((id) => (
                  <option key={id} value={id}>
                    {THEME_DEFINITIONS[id].label} — {THEME_DEFINITIONS[id].subtitle}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                30 Minutes Rate (৳)
              </label>
              <input
                type="number"
                min={0}
                required
                value={webForm.halfHourRate}
                onChange={(e) => setWebForm({ ...webForm, halfHourRate: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                1 Hour Rate (৳)
              </label>
              <input
                type="number"
                min={0}
                required
                value={webForm.hourlyRate}
                onChange={(e) => setWebForm({ ...webForm, hourlyRate: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono text-slate-900"
              />
            </div>
          </div>

          <button
            type="submit"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg theme-accent-bg text-xs font-semibold"
          >
            <Save className="w-4 h-4" />
            Save Website Settings
          </button>
        </form>
      )}

      {section === 'STAFF' && (
        <div className="space-y-6">
          <div>
            <h1 className="font-display font-bold text-2xl text-slate-900">
              Staff & Role-Based Permissions
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Create dedicated Staff Username & Password logins for Managers and Cashiers. Customer Google/Gmail accounts cannot access Admin or POS.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form
              onSubmit={handleSaveStaff}
              className="lg:col-span-5 theme-surface border theme-border rounded-xl p-5 space-y-4 shadow-sm"
            >
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold text-slate-900">
                  {editingStaffEmail ? 'Update Staff Account' : 'Create Staff Login'}
                </div>
                {editingStaffEmail && (
                  <button
                    type="button"
                    onClick={resetStaffForm}
                    className="text-xs font-medium theme-accent-text hover:underline"
                  >
                    + New Account
                  </button>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Staff Username * (No Gmail)
                </label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editingStaffEmail)}
                  value={staffEmailInput}
                  onChange={(e) => setStaffEmailInput(e.target.value)}
                  placeholder="e.g., rifat or cashier1"
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 disabled:bg-slate-100 text-xs text-slate-900 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {editingStaffEmail
                    ? 'Password (leave blank to keep existing)'
                    : 'Staff Password * (min 6 chars)'}
                </label>
                <input
                  type="password"
                  required={!editingStaffEmail}
                  minLength={6}
                  autoComplete="new-password"
                  value={staffPasswordInput}
                  onChange={(e) => setStaffPasswordInput(e.target.value)}
                  placeholder={editingStaffEmail ? 'Keep existing password' : 'Set login password'}
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={staffForm.name}
                    onChange={(e) => setStaffForm({ ...staffForm, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
                  <select
                    value={staffForm.role}
                    onChange={(e) => {
                      const role = e.target.value as StaffRole;
                      setStaffForm({
                        ...staffForm,
                        role,
                        permissions: ROLE_DEFAULT_PERMISSIONS[role],
                      });
                    }}
                    className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                  >
                    <option value="CASHIER">CASHIER</option>
                    <option value="MANAGER">MANAGER</option>
                    <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={staffForm.isActive}
                  onChange={(e) => setStaffForm({ ...staffForm, isActive: e.target.checked })}
                  className="accent-blue-600"
                />
                Account Active (Uncheck to suspend access)
              </label>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Assigned Permissions
                </label>
                <div className="grid grid-cols-2 gap-1.5 max-h-44 overflow-y-auto theme-surface-alt p-3 rounded-lg border theme-border">
                  {ALL_PERMISSIONS.map((perm) => (
                    <label
                      key={perm}
                      className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={staffForm.permissions.includes(perm)}
                        onChange={(e) => {
                          const next: PermissionKey[] = e.target.checked
                            ? [...staffForm.permissions, perm]
                            : staffForm.permissions.filter((p) => p !== perm);
                          setStaffForm({ ...staffForm, permissions: next });
                        }}
                        className="accent-blue-600"
                      />
                      {perm}
                    </label>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                disabled={savingStaff}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg theme-accent-bg disabled:opacity-50 text-xs font-semibold"
              >
                <Plus className="w-4 h-4" />
                {savingStaff ? 'Saving...' : 'Save Staff Account'}
              </button>
            </form>

            <div className="lg:col-span-7 theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
              <table className="w-full text-left text-xs">
                <thead className="theme-surface-alt border-b theme-border text-slate-600">
                  <tr>
                    <th className="py-3 px-4">Staff Member</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Permissions</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {staffList.map((st) => {
                    const isCurrentUser =
                      (staffProfile?.email || '').toLowerCase() === st.email.toLowerCase() ||
                      st.role === 'SUPER_ADMIN';
                    return (
                      <tr key={st.email} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{st.name}</div>
                          <div className="text-slate-600 font-mono">
                            @{extractDisplayUsername(st.email)}
                          </div>
                          {!st.isActive && (
                            <span className="text-[11px] font-semibold text-red-600">
                              Suspended
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-semibold theme-accent-text">{st.role}</td>
                        <td className="py-3 px-4 text-slate-600">
                          {st.permissions.length} modules
                        </td>
                        <td className="py-3 px-4 text-right space-x-2">
                          <button
                            onClick={() => {
                              setStaffForm(st);
                              setEditingStaffEmail(st.email);
                              setStaffEmailInput(extractDisplayUsername(st.email));
                              setStaffPasswordInput('');
                            }}
                            className="text-slate-700 hover:text-slate-900 font-medium underline"
                          >
                            Edit
                          </button>
                          {!isCurrentUser && staffProfile && (
                            <button
                              onClick={() => void handleDeleteStaff(st)}
                              className="text-red-600 hover:text-red-700 font-medium"
                            >
                              Remove
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {section === 'LOGS' && (
        <div className="space-y-4">
          <div>
            <h1 className="font-display font-bold text-2xl text-slate-900">Staff Activity Logs</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Immutable audit trail of counter actions, pricing updates, and administrative overrides.
            </p>
          </div>
          <div className="theme-surface border theme-border rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="theme-surface-alt border-b theme-border text-slate-600 sticky top-0">
                  <tr>
                    <th className="py-3 px-4">Staff / Role</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Target</th>
                    <th className="py-3 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {activityLogs.slice(0, 100).map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <div className="text-slate-900 font-medium">{log.actorEmail}</div>
                        <div className="text-[11px] theme-accent-text font-semibold">
                          {log.actorRole}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-800">{log.action}</td>
                      <td className="py-2.5 px-4 text-slate-500">
                        {log.targetType} / {log.targetId}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">{log.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {section === 'ADMIN_SETTINGS' && (
        <div className="space-y-6 max-w-3xl">
          <form
            onSubmit={handleSaveAdminSettings}
            className="theme-surface border theme-border rounded-xl p-6 space-y-5 shadow-sm"
          >
            <div>
              <h1 className="font-display font-bold text-2xl text-slate-900">
                Admin Policies & System Settings
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure billing rounding, cashier discount ceilings, and loud alarm alerts.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Billable Time Rounding Policy
                </label>
                <select
                  value={admForm.billingRoundingPolicy}
                  onChange={(e) =>
                    setAdmForm({
                      ...admForm,
                      billingRoundingPolicy: e.target.value as BillingRoundingPolicy,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
                >
                  <option value="EXACT_MINUTE">Exact Minute Proportional</option>
                  <option value="PER_15_MIN">15-Minute Increments</option>
                  <option value="PER_30_MIN">30-Minute Blocks</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Max Cashier Discount (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={admForm.maxCashierDiscountPercent}
                  onChange={(e) =>
                    setAdmForm({ ...admForm, maxCashierDiscountPercent: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Default Opening Register Cash (৳)
                </label>
                <input
                  type="number"
                  min={0}
                  value={admForm.openingCashDefault}
                  onChange={(e) =>
                    setAdmForm({ ...admForm, openingCashDefault: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-slate-900"
                />
              </div>
            </div>

            <div className="rounded-xl border border-red-200 bg-red-50/60 p-4 space-y-3">
              <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={admForm.alarmSoundEnabled}
                  onChange={(e) => setAdmForm({ ...admForm, alarmSoundEnabled: e.target.checked })}
                  className="accent-red-600 w-4 h-4"
                />
                Enable Extra-Loud End-of-Session Alarm &amp; Phone Vibration
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => alarmAudio.test()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 active:scale-95 text-white text-xs font-bold shadow-sm transition-transform"
                >
                  <Volume2 className="w-4 h-4" />
                  Test Loud Alarm + Vibration
                </button>
                <span className="text-[11px] text-slate-600 leading-relaxed">
                  Keep iPhone Ring/Silent switch ON for loud siren. Android phones vibrate automatically with the alarm.
                </span>
              </div>
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg theme-accent-bg text-xs font-semibold"
            >
              <Save className="w-4 h-4" />
              Save Admin Policies
            </button>
          </form>

          <div className="theme-surface border theme-border rounded-xl p-6 space-y-4 shadow-sm">
            <div>
              <h2 className="font-display font-bold text-lg text-slate-900">
                iPhone 15 Plus Vibration &amp; Background Notifications
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Chrome bondho ba screen lock thakleo station timer sesh hole phone vibrate &amp; ring hobe.
              </p>
            </div>
            <PhoneAlertsCard />
          </div>

          <div className="theme-surface border theme-border rounded-xl p-6 space-y-4 shadow-sm">
            <div>
              <h2 className="font-display font-bold text-lg text-slate-900">
                Database Backup & Recovery
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Export all operational records (settings, stations, games, products, bookings, invoices, reports) or restore from a saved JSON snapshot.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleExportBackup}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg theme-accent-bg text-xs font-semibold"
              >
                <Download className="w-4 h-4" />
                Export JSON Backup
              </button>
              <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer">
                <Upload className="w-4 h-4" />
                Restore from Backup JSON
                <input
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={handleRestoreBackup}
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
