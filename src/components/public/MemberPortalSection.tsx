import React, { useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Gamepad2,
  KeyRound,
  LogIn,
  LogOut,
  Monitor,
  Pencil,
  Phone,
  Play,
  Send,
  User,
  XCircle,
} from 'lucide-react';
import { useApp, useNowMs } from '../../context/AppContext';
import {
  cancelMemberPlayRequest,
  redeemMemberPin,
  saveMemberProfile,
  submitMemberPlayRequest,
} from '../../lib/firestoreService';
import {
  compressImageFileToDataUrl,
  formatClockTime,
  formatCountdownMs,
  formatDurationText,
  getStationTimerState,
  isSafeImageUrl,
} from '../../lib/utils';

const MEMBER_PLAY_DURATIONS = [30, 60, 120, 180] as const;
const DEFAULT_COUNTER_PIN = '19720';

export const MemberPortalSection: React.FC = () => {
  const {
    memberAuthUser,
    memberProfile,
    memberPlayRequests,
    memberHourTxs,
    memberAuthBusy,
    memberAuthError,
    signInMemberWithGoogle,
    signOutMember,
    games,
    stations,
  } = useApp();
  const nowMs = useNowMs();

  const [editingProfile, setEditingProfile] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileMsg, setProfileMsg] = useState('');

  const [pinInput, setPinInput] = useState(DEFAULT_COUNTER_PIN);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinMsg, setPinMsg] = useState('');
  const [pinErr, setPinErr] = useState('');
  const [copiedId, setCopiedId] = useState(false);

  const [reqMinutes, setReqMinutes] = useState<number>(60);
  const [reqGameId, setReqGameId] = useState<string>('');
  const [reqStationId, setReqStationId] = useState<string>('ANY');
  const [reqNote, setReqNote] = useState('');
  const [reqBusy, setReqBusy] = useState(false);
  const [reqMsg, setReqMsg] = useState('');
  const [reqErr, setReqErr] = useState('');

  const photoFileInputRef = useRef<HTMLInputElement>(null);

  const availableGames = useMemo(() => games.filter((g) => g.isAvailable), [games]);
  const activeGameId = reqGameId || availableGames[0]?.id || '';

  const showProfileForm = Boolean(
    memberAuthUser && (!memberProfile || !memberProfile.profileCompleted || editingProfile)
  );

  const startEditingProfile = () => {
    setNameInput(memberProfile?.name || memberAuthUser?.displayName || '');
    setPhoneInput(memberProfile?.phone || '');
    setPhotoPreviewUrl(memberProfile?.photoUrl || '');
    setProfileError('');
    setProfileMsg('');
    setEditingProfile(true);
  };

  const handleGalleryPhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProfileError('');
    try {
      const compressed = await compressImageFileToDataUrl(file, 450, 0.78);
      setPhotoPreviewUrl(compressed);
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Could not load image from your phone gallery.'
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError('');
    setProfileMsg('');
    setProfileBusy(true);
    try {
      const finalName = nameInput.trim() || memberProfile?.name || memberAuthUser?.displayName || '';
      const finalPhone = phoneInput.trim() || memberProfile?.phone || '';
      const finalPhoto = photoPreviewUrl || memberProfile?.photoUrl || '';
      await saveMemberProfile({
        name: finalName,
        phone: finalPhone,
        photoUrl: finalPhoto,
      });
      setEditingProfile(false);
      setProfileMsg('Member profile saved! You are ready to add hours and play.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Unable to save member profile.');
    } finally {
      setProfileBusy(false);
    }
  };

  const handleCopyMemberId = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 2000);
    } catch {
      // Clipboard blocked in some browsers; code remains select-all
    }
  };

  const handleRedeemPin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim().toUpperCase();
    setPinErr('');
    setPinMsg('');
    setPinBusy(true);
    try {
      const res = await redeemMemberPin(cleaned);
      setPinInput(DEFAULT_COUNTER_PIN);
      setPinMsg(
        `PIN ${res.pinCode} redeemed! +${formatDurationText(
          res.minutesAdded,
          false
        )} added. New Balance: ${formatDurationText(res.newRemainingMinutes, false)}.`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid or already used Hour PIN.';
      if (
        cleaned === DEFAULT_COUNTER_PIN &&
        memberProfile &&
        (message.includes('does not exist') || message.includes('already been'))
      ) {
        setPinMsg(
          `Default Counter PIN ${DEFAULT_COUNTER_PIN} ready! Tell the counter staff your Member ID (${memberProfile.memberCode}) and pay manually — your minutes/hours will arrive in your account immediately.`
        );
      } else {
        setPinErr(message);
      }
    } finally {
      setPinBusy(false);
    }
  };

  const handleSubmitPlayRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memberProfile) return;
    setReqErr('');
    setReqMsg('');
    const game = availableGames.find((g) => g.id === activeGameId);
    if (!game) {
      setReqErr('Please select an available game.');
      return;
    }
    setReqBusy(true);
    try {
      await submitMemberPlayRequest({
        member: memberProfile,
        requestedMinutes: reqMinutes,
        game,
        preferredStationId: reqStationId,
        note: reqNote,
      });
      setReqNote('');
      setReqMsg(
        `Play request (${formatDurationText(reqMinutes, false)} · ${
          game.name
        }) sent! Counter staff will select your station and tap Accept to start.`
      );
    } catch (err) {
      setReqErr(err instanceof Error ? err.message : 'Could not send play request.');
    } finally {
      setReqBusy(false);
    }
  };

  // Detect if member currently has an active running/paused station session
  const activeMemberStationInfo = useMemo(() => {
    for (const req of memberPlayRequests) {
      if (req.status !== 'ACCEPTED' || !req.assignedStationId || !req.bookingId) continue;
      const st = stations.find(
        (s) =>
          s.id === req.assignedStationId &&
          s.currentBookingId === req.bookingId &&
          (s.status === 'RUNNING' || s.status === 'PAUSED')
      );
      if (st) {
        return { station: st, request: req };
      }
    }
    return null;
  }, [memberPlayRequests, stations]);

  const activeStationTimer = activeMemberStationInfo
    ? getStationTimerState(activeMemberStationInfo.station, nowMs)
    : null;

  const pendingRequests = memberPlayRequests.filter((r) => r.status === 'PENDING');

  const resolvedFormName =
    editingProfile || nameInput !== ''
      ? nameInput
      : memberProfile?.name || memberAuthUser?.displayName || '';
  const resolvedFormPhone =
    editingProfile || phoneInput !== '' ? phoneInput : memberProfile?.phone || '';
  const resolvedFormPhoto =
    editingProfile || photoPreviewUrl !== '' ? photoPreviewUrl : memberProfile?.photoUrl || '';

  return (
    <section id="membership" className="py-20 theme-surface border-b theme-border">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
          <div>
            <div className="text-xs font-bold tracking-wider theme-accent-text uppercase mb-2">
              Player Hour Bank &amp; Membership
            </div>
            <h2 className="font-display font-bold text-3xl text-slate-900">
              Be a Member — ANOWARA Player Club
            </h2>
            <p className="text-sm text-slate-600 mt-2 max-w-2xl">
              Sign in with Google, set your profile photo from your phone gallery once, load gaming hours with a counter PIN, and request a station straight from your phone.
            </p>
          </div>
          {memberAuthUser && (
            <div className="flex items-center gap-2 shrink-0">
              {memberProfile?.profileCompleted && !editingProfile && (
                <button
                  type="button"
                  onClick={startEditingProfile}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:border-slate-400 text-xs font-semibold text-slate-700"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit Profile
                </button>
              )}
              <button
                type="button"
                onClick={signOutMember}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          )}
        </div>

        {/* SIGNED OUT STATE */}
        {!memberAuthUser && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[
                  {
                    num: '01.',
                    title: 'Google 1-Tap Login',
                    desc: 'Access your hour balance from any phone or desktop without remembering extra passwords.',
                  },
                  {
                    num: '02.',
                    title: 'Gallery Photo & Phone',
                    desc: 'Set your name, phone number, and gallery profile photo once so staff find you by phone number.',
                  },
                  {
                    num: '03.',
                    title: 'PIN Top-Up & Play',
                    desc: 'Enter your Hour PIN from the counter, send a Play Request, and track live auto-cut time.',
                  },
                ].map((step) => (
                  <div
                    key={step.num}
                    className="theme-surface-alt border theme-border rounded-xl p-5 space-y-2"
                  >
                    <div className="text-xs font-mono font-bold theme-accent-text">{step.num}</div>
                    <div className="font-display font-bold text-base text-slate-900">
                      {step.title}
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{step.desc}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-5 theme-surface-alt border theme-border rounded-2xl p-6 sm:p-8 space-y-5 shadow-sm">
              <div className="space-y-1.5">
                <h3 className="font-display font-bold text-xl text-slate-900">
                  Be a Member
                </h3>
                <p className="text-xs text-slate-600">
                  New or returning player? Continue with your Google account to join or open your Membership Card.
                </p>
              </div>

              {memberAuthError && (
                <div className="bg-red-50 border border-red-300 rounded-lg p-3 text-xs text-red-700">
                  {memberAuthError}
                </div>
              )}

              <button
                type="button"
                disabled={memberAuthBusy}
                onClick={() => void signInMemberWithGoogle()}
                className="w-full inline-flex items-center justify-center gap-2.5 py-3.5 px-5 rounded-xl theme-accent-bg disabled:opacity-50 text-sm font-bold shadow-sm transition-colors"
              >
                <LogIn className="w-4 h-4" />
                {memberAuthBusy ? 'Connecting Google Account...' : 'Be a Member (Sign in with Google)'}
              </button>
            </div>
          </div>
        )}

        {/* FIRST-TIME PROFILE SETUP OR EDIT PROFILE */}
        {memberAuthUser && showProfileForm && (
          <form
            onSubmit={handleSaveProfile}
            className="max-w-2xl mx-auto theme-surface-alt border theme-border rounded-2xl p-6 sm:p-8 space-y-6 shadow-sm"
          >
            <div className="flex items-start justify-between gap-4 border-b theme-border pb-4">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider theme-accent-text">
                  {memberProfile?.profileCompleted ? 'Update Member Details' : '1st-Time Setup (Required Once)'}
                </div>
                <h3 className="font-display font-bold text-xl text-slate-900 mt-1">
                  Complete Your Member Profile
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Signed in as <span className="font-mono font-semibold">{memberAuthUser.email}</span>
                </p>
              </div>
              {memberProfile?.profileCompleted && (
                <button
                  type="button"
                  onClick={() => setEditingProfile(false)}
                  className="text-xs font-semibold text-slate-600 hover:text-slate-900"
                >
                  Cancel
                </button>
              )}
            </div>

            {profileError && (
              <div className="bg-red-50 border border-red-300 rounded-lg p-3 text-xs text-red-700">
                {profileError}
              </div>
            )}

            {/* Profile Photo Upload from Phone Gallery */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-5">
              <div className="w-24 h-24 rounded-2xl border-2 border-dashed border-slate-300 bg-white overflow-hidden flex items-center justify-center shrink-0">
                {isSafeImageUrl(resolvedFormPhoto) ? (
                  <img
                    src={resolvedFormPhoto}
                    alt="Member avatar preview"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <User className="w-9 h-9 text-slate-400" />
                )}
              </div>
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-800">
                  Profile Photo (Phone Gallery)
                </div>
                <p className="text-[11px] text-slate-500">
                  Choose a photo from your phone gallery so our counter staff can verify you instantly.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={photoFileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleGalleryPhotoSelect}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => photoFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:border-[var(--theme-accent)] text-xs font-semibold text-slate-800"
                  >
                    <Camera className="w-3.5 h-3.5 theme-accent-text" />
                    Choose from Phone Gallery
                  </button>
                  {resolvedFormPhoto && (
                    <button
                      type="button"
                      onClick={() => setPhotoPreviewUrl('')}
                      className="text-xs text-red-600 hover:underline font-medium px-2"
                    >
                      Remove Photo
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={resolvedFormName}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="Your full name"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Mobile Phone Number *
                </label>
                <input
                  type="tel"
                  required
                  value={resolvedFormPhone}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm font-mono text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={profileBusy}
              className="w-full py-3 px-5 rounded-xl theme-accent-bg disabled:opacity-50 text-sm font-bold shadow-sm"
            >
              {profileBusy ? 'Saving Profile...' : 'Save Member Profile'}
            </button>
          </form>
        )}

        {/* LOGGED-IN MEMBER DASHBOARD */}
        {memberAuthUser && memberProfile && memberProfile.profileCompleted && !showProfileForm && (
          <div className="space-y-6">
            {profileMsg && (
              <div className="bg-emerald-50 border border-emerald-300 rounded-xl px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{profileMsg}</span>
              </div>
            )}

            {/* Live Active Station Status (when Admin accepts & starts play) */}
            {activeMemberStationInfo && activeStationTimer && (
              <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
                <div className="flex items-center gap-3.5">
                  <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                    <Play className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                      LIVE SESSION ACTIVE ({activeMemberStationInfo.station.status})
                    </div>
                    <div className="font-display font-bold text-lg text-slate-900">
                      {activeMemberStationInfo.station.name} —{' '}
                      {activeMemberStationInfo.station.selectedGameName}
                    </div>
                    <div className="text-xs text-slate-600">
                      {formatDurationText(
                        activeMemberStationInfo.request.approvedMinutes ||
                          activeMemberStationInfo.request.requestedMinutes,
                        false
                      )}{' '}
                      auto-deducted from your Member Balance
                    </div>
                  </div>
                </div>
                <div className="text-left sm:text-right">
                  <div className="text-[11px] font-semibold text-emerald-800 uppercase">
                    Time Remaining
                  </div>
                  <div className="font-mono text-3xl font-extrabold text-emerald-700 tabular-nums">
                    {formatCountdownMs(activeStationTimer.remainingMs)}
                  </div>
                </div>
              </div>
            )}

            {/* Member Summary Card */}
            <div className="theme-surface-alt border theme-border rounded-2xl p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              <div className="lg:col-span-7 flex items-center gap-4">
                <div className="w-20 h-20 rounded-2xl border theme-border bg-white overflow-hidden flex items-center justify-center shrink-0 shadow-sm">
                  {isSafeImageUrl(memberProfile.photoUrl) ? (
                    <img
                      src={memberProfile.photoUrl}
                      alt={memberProfile.name}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <User className="w-8 h-8 text-slate-400" />
                  )}
                </div>
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border theme-border text-xs font-mono font-extrabold theme-accent-text select-all shadow-xs">
                      ID: {memberProfile.memberCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyMemberId(memberProfile.memberCode)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700"
                    >
                      {copiedId ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      {copiedId ? 'Copied' : 'Copy ID'}
                    </button>
                    {!memberProfile.isActive && (
                      <span className="text-xs font-mono font-bold text-red-600">· SUSPENDED</span>
                    )}
                  </div>
                  <h3 className="font-display font-bold text-2xl text-slate-900 truncate">
                    {memberProfile.name}
                  </h3>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1 font-mono font-semibold text-slate-800">
                      <Phone className="w-3.5 h-3.5 theme-accent-text" />
                      {memberProfile.phone}
                    </span>
                    <span className="truncate">{memberProfile.email}</span>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5 grid grid-cols-3 gap-3 tabular-nums">
                <div className="bg-white border theme-border rounded-xl p-3.5">
                  <div className="text-[11px] text-slate-500 font-medium">Available Time</div>
                  <div className="font-mono font-extrabold text-xl theme-accent-text mt-1">
                    {formatDurationText(memberProfile.remainingMinutes, false)}
                  </div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {memberProfile.remainingMinutes} min
                  </div>
                </div>
                <div className="bg-white border theme-border rounded-xl p-3.5">
                  <div className="text-[11px] text-slate-500 font-medium">Total Loaded</div>
                  <div className="font-mono font-bold text-lg text-slate-900 mt-1">
                    {formatDurationText(memberProfile.totalPurchasedMinutes, false)}
                  </div>
                </div>
                <div className="bg-white border theme-border rounded-xl p-3.5">
                  <div className="text-[11px] text-slate-500 font-medium">Hours Played</div>
                  <div className="font-mono font-bold text-lg text-slate-900 mt-1">
                    {formatDurationText(memberProfile.totalUsedMinutes, false)}
                  </div>
                </div>
              </div>
            </div>

            {/* Action Grid: Redeem Hour PIN + Request Play Session */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left 5 Cols: Enter Hour PIN */}
              <div className="lg:col-span-5 theme-surface-alt border theme-border rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="w-5 h-5 theme-accent-text" />
                    <h4 className="font-display font-bold text-lg text-slate-900">
                      Load Hours with Counter PIN
                    </h4>
                  </div>
                  <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-white border theme-border theme-accent-text">
                    Default: {DEFAULT_COUNTER_PIN}
                  </span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Default Counter PIN is <strong className="font-mono text-slate-900">{DEFAULT_COUNTER_PIN}</strong> for everyone. Tell counter staff your Member ID{' '}
                  <strong className="font-mono text-slate-900 select-all">{memberProfile.memberCode}</strong> and pay manually to load hours straight into your account, or redeem a special PIN below.
                </p>

                {pinMsg && (
                  <div className="bg-emerald-50 border border-emerald-300 rounded-lg p-3 text-xs text-emerald-800 font-medium">
                    {pinMsg}
                  </div>
                )}
                {pinErr && (
                  <div className="bg-red-50 border border-red-300 rounded-lg p-3 text-xs text-red-700">
                    {pinErr}
                  </div>
                )}

                <form onSubmit={handleRedeemPin} className="space-y-3">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-semibold text-slate-700">
                        Counter PIN Code *
                      </label>
                      {pinInput !== DEFAULT_COUNTER_PIN && (
                        <button
                          type="button"
                          onClick={() => setPinInput(DEFAULT_COUNTER_PIN)}
                          className="text-[11px] font-mono font-bold theme-accent-text hover:underline"
                        >
                          Reset to {DEFAULT_COUNTER_PIN}
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      required
                      value={pinInput}
                      onChange={(e) => setPinInput(e.target.value.toUpperCase())}
                      placeholder={DEFAULT_COUNTER_PIN}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm font-mono font-bold tracking-wider uppercase text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={pinBusy || !pinInput.trim()}
                    className="w-full py-2.5 px-4 rounded-lg theme-accent-bg disabled:opacity-50 text-xs font-bold shadow-sm"
                  >
                    {pinBusy ? 'Checking Counter PIN...' : 'Redeem Counter PIN & Add Hours'}
                  </button>
                </form>

                {/* Recent PIN / Hour Transactions */}
                <div className="pt-3 border-t theme-border space-y-2">
                  <div className="text-xs font-bold text-slate-700">Recent Hour Activity</div>
                  {memberHourTxs.length === 0 ? (
                    <p className="text-xs text-slate-500">No hour activity recorded yet.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {memberHourTxs.slice(0, 8).map((tx) => (
                        <div
                          key={tx.id}
                          className="bg-white border theme-border rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-slate-800 truncate">{tx.note}</div>
                            <div className="text-[10px] text-slate-500">
                              {formatClockTime(Number(tx.createdAt) || 0)}
                            </div>
                          </div>
                          <span
                            className={`font-mono font-bold tabular-nums shrink-0 ${
                              tx.minutesDelta >= 0 ? 'text-emerald-700' : 'text-red-600'
                            }`}
                          >
                            {tx.minutesDelta >= 0 ? `+${tx.minutesDelta}m` : `${tx.minutesDelta}m`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right 7 Cols: Request Station / Play Using Member Hours */}
              <div className="lg:col-span-7 theme-surface-alt border theme-border rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Gamepad2 className="w-5 h-5 theme-accent-text" />
                    <h4 className="font-display font-bold text-lg text-slate-900">
                      Request Play Station (Auto Cut Time)
                    </h4>
                  </div>
                  <span className="font-mono text-xs font-bold text-slate-700 tabular-nums">
                    Balance: {formatDurationText(memberProfile.remainingMinutes, false)}
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  Choose your duration and game, then send a request—or simply tell our counter staff your Member ID (
                  <span className="font-mono font-semibold text-slate-900 select-all">
                    {memberProfile.memberCode}
                  </span>
                  ) or phone number (
                  <span className="font-mono font-semibold text-slate-800">
                    {memberProfile.phone}
                  </span>
                  ). Once accepted in Admin POS, your time is cut automatically and your station starts!
                </p>

                {reqMsg && (
                  <div className="bg-emerald-50 border border-emerald-300 rounded-lg p-3 text-xs text-emerald-800 font-medium">
                    {reqMsg}
                  </div>
                )}
                {reqErr && (
                  <div className="bg-red-50 border border-red-300 rounded-lg p-3 text-xs text-red-700">
                    {reqErr}
                  </div>
                )}

                <form onSubmit={handleSubmitPlayRequest} className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Select Play Time *
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {MEMBER_PLAY_DURATIONS.map((mins) => {
                        const affordable = memberProfile.remainingMinutes >= mins;
                        const selected = reqMinutes === mins;
                        return (
                          <button
                            key={mins}
                            type="button"
                            disabled={!affordable}
                            onClick={() => setReqMinutes(mins)}
                            className={`py-2.5 px-3 rounded-lg border text-xs font-bold transition-colors tabular-nums ${
                              selected
                                ? 'theme-accent-bg border-transparent shadow-sm'
                                : affordable
                                ? 'bg-white border-slate-300 text-slate-800 hover:border-[var(--theme-accent)]'
                                : 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                            }`}
                          >
                            {formatDurationText(mins, false)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Game Title *
                      </label>
                      <select
                        value={activeGameId}
                        onChange={(e) => setReqGameId(e.target.value)}
                        className="w-full px-3 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                      >
                        {availableGames.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.platform})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                        Preferred Station
                      </label>
                      <select
                        value={reqStationId}
                        onChange={(e) => setReqStationId(e.target.value)}
                        className="w-full px-3 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                      >
                        <option value="ANY">Any Free Station</option>
                        {stations.map((s) => (
                          <option key={s.id} value={s.id} disabled={s.status === 'MAINTENANCE'}>
                            {s.name} — {s.consoleModel} ({s.status})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Note for Counter Staff (Optional)
                    </label>
                    <input
                      type="text"
                      value={reqNote}
                      onChange={(e) => setReqNote(e.target.value)}
                      placeholder="e.g. Need 2 controllers / sitting near front"
                      className="w-full px-3.5 py-2.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 focus:outline-none focus:border-[var(--theme-accent)]"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={reqBusy || memberProfile.remainingMinutes < reqMinutes}
                    className="w-full inline-flex items-center justify-center gap-2 py-3 px-5 rounded-xl theme-accent-bg disabled:opacity-50 text-sm font-bold shadow-sm"
                  >
                    <Send className="w-4 h-4" />
                    {reqBusy
                      ? 'Sending Request...'
                      : memberProfile.remainingMinutes < reqMinutes
                      ? 'Insufficient Hours — Enter PIN or Top Up at Counter'
                      : `Request Play (${formatDurationText(reqMinutes, false)})`}
                  </button>
                </form>

                {/* Member Request Status Queue */}
                <div className="pt-3 border-t theme-border space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                    <span>Your Play Requests</span>
                    {pendingRequests.length > 0 && (
                      <span className="text-amber-700 font-semibold">
                        {pendingRequests.length} waiting for counter accept
                      </span>
                    )}
                  </div>

                  {memberPlayRequests.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No play requests sent yet. Tap &ldquo;Request Play&rdquo; above when you arrive at the lounge.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                      {memberPlayRequests.slice(0, 8).map((r) => (
                        <div
                          key={r.id}
                          className="bg-white border theme-border rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <div className="font-semibold text-slate-900 flex items-center gap-2">
                              <Monitor className="w-3.5 h-3.5 theme-accent-text shrink-0" />
                              <span className="truncate">{r.gameName}</span>
                              <span className="font-mono text-slate-600 tabular-nums">
                                ({formatDurationText(r.approvedMinutes || r.requestedMinutes, false)})
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {r.status === 'ACCEPTED' && r.assignedStationNumber
                                ? `Accepted on Station 0${r.assignedStationNumber}`
                                : r.status === 'PENDING'
                                ? 'Waiting for counter staff to select station & accept'
                                : r.note || r.status}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`text-[11px] font-bold uppercase ${
                                r.status === 'ACCEPTED'
                                  ? 'text-emerald-700'
                                  : r.status === 'PENDING'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                              }`}
                            >
                              {r.status}
                            </span>
                            {r.status === 'PENDING' && (
                              <button
                                type="button"
                                onClick={() => void cancelMemberPlayRequest(r.id)}
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 hover:underline"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Cancel
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
