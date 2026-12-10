import React, { useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  KeyRound,
  Play,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  User,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { useApp, useNowMs } from '../../context/AppContext';
import {
  adminAcceptMemberPlayRequest,
  adminAdjustMemberHours,
  adminCancelMemberPin,
  adminCreateMemberPin,
  adminRejectMemberPlayRequest,
  adminStartMemberWalkInSession,
  adminToggleMemberActive,
  normalizePhoneForMatch,
} from '../../lib/firestoreService';
import {
  formatBDT,
  formatDateTime,
  formatDurationText,
  getStationTimerState,
  isSafeImageUrl,
} from '../../lib/utils';
import type { Member, MemberPlayRequest } from '../../types';

interface MembersManagementViewProps {
  onGoToPos: () => void;
}

const PIN_PRESET_HOURS = [1, 2, 3, 5, 10, 20, 30] as const;

export const MembersManagementView: React.FC<MembersManagementViewProps> = ({ onGoToPos }) => {
  const {
    membersList,
    memberPins,
    allMemberPlayRequests,
    allMemberHourTxs,
    stations,
    games,
    publicSettings,
  } = useApp();
  const nowMs = useNowMs();

  const [searchQuery, setSearchQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [statusError, setStatusError] = useState('');

  // Generate Hour PIN form state
  const [pinHours, setPinHours] = useState(2);
  const [pinMinutes, setPinMinutes] = useState(0);
  const [pinAssignedPhone, setPinAssignedPhone] = useState('');
  const [pinCustomCode, setPinCustomCode] = useState('19720');
  const [pinNote, setPinNote] = useState('');
  const [lastCreatedPin, setLastCreatedPin] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState('');

  // Per-request Station/Game/Duration selections
  const [requestSelections, setRequestSelections] = useState<
    Record<string, { stationId: string; gameId: string; minutes: number }>
  >({});

  // Expanded Member panel: either 'ADJUST' or 'PLAY'
  const [expandedMemberAction, setExpandedMemberAction] = useState<{
    memberId: string;
    mode: 'ADJUST' | 'PLAY';
  } | null>(null);

  // Adjust Hours form state
  const [adjustDirection, setAdjustDirection] = useState<'ADD' | 'DEDUCT'>('ADD');
  const [adjustHours, setAdjustHours] = useState(1);
  const [adjustMinutes, setAdjustMinutes] = useState(0);
  const [adjustAmountPaid, setAdjustAmountPaid] = useState('');
  const [adjustMethod, setAdjustMethod] = useState<'CASH' | 'MOBILE'>('CASH');
  const [adjustNote, setAdjustNote] = useState('');

  // Walk-in Member Play form state
  const [playStationId, setPlayStationId] = useState('');
  const [playGameId, setPlayGameId] = useState('');
  const [playMinutes, setPlayMinutes] = useState(60);

  const availableGames = useMemo(() => games.filter((g) => g.isAvailable), [games]);

  const freeStations = useMemo(
    () =>
      stations.filter((st) => {
        if (st.status === 'AVAILABLE') return true;
        if (st.status === 'RUNNING' && !st.isUnlimited) {
          return getStationTimerState(st, nowMs).isTimeCompleted;
        }
        return false;
      }),
    [stations, nowMs]
  );

  const pendingRequests = useMemo(
    () => allMemberPlayRequests.filter((r) => r.status === 'PENDING'),
    [allMemberPlayRequests]
  );

  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const qCompact = q.replace(/[^a-z0-9]/g, '');
    const normQ = normalizePhoneForMatch(searchQuery);
    if (!q) return membersList;
    return membersList.filter((m) => {
      if (m.name.toLowerCase().includes(q)) return true;
      const codeLower = (m.memberCode || '').toLowerCase();
      if (codeLower.includes(q)) return true;
      if (qCompact.length >= 2 && codeLower.replace(/[^a-z0-9]/g, '').includes(qCompact)) return true;
      if (m.email.toLowerCase().includes(q)) return true;
      if (normQ.length >= 3 && normalizePhoneForMatch(m.phone).includes(normQ)) return true;
      return m.phone.toLowerCase().includes(q);
    });
  }, [membersList, searchQuery]);

  const activePinsCount = useMemo(
    () => memberPins.filter((p) => p.status === 'ACTIVE').length,
    [memberPins]
  );
  const totalBalanceMinutes = useMemo(
    () => membersList.reduce((sum, m) => sum + (Number(m.remainingMinutes) || 0), 0),
    [membersList]
  );

  const copyPinToClipboard = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(''), 2000);
    } catch {
      // Fallback: user can still copy directly from select-all display
    }
  };

  const getRequestSelection = (req: MemberPlayRequest) => {
    const existing = requestSelections[req.id];
    const preferredValid =
      req.preferredStationId && freeStations.some((s) => s.id === req.preferredStationId)
        ? req.preferredStationId
        : '';
    const defaultStationId = preferredValid || freeStations[0]?.id || '';
    const defaultGameId =
      req.gameId && availableGames.some((g) => g.id === req.gameId)
        ? req.gameId
        : availableGames[0]?.id || '';
    return {
      stationId:
        existing?.stationId && freeStations.some((s) => s.id === existing.stationId)
          ? existing.stationId
          : defaultStationId,
      gameId: existing?.gameId || defaultGameId,
      minutes: existing?.minutes || req.requestedMinutes || 60,
    };
  };

  const updateRequestSelection = (
    req: MemberPlayRequest,
    patch: Partial<{ stationId: string; gameId: string; minutes: number }>
  ) => {
    const cur = getRequestSelection(req);
    setRequestSelections((prev) => ({
      ...prev,
      [req.id]: { ...cur, ...patch },
    }));
  };

  const handleAcceptRequest = async (req: MemberPlayRequest) => {
    const sel = getRequestSelection(req);
    if (!sel.stationId) {
      setStatusError('No FREE station available right now.');
      return;
    }
    if (!sel.gameId) {
      setStatusError('Please select a game first.');
      return;
    }
    setStatusError('');
    setStatusMessage('');
    setBusy(true);
    try {
      const { booking, newRemainingMinutes } = await adminAcceptMemberPlayRequest({
        requestId: req.id,
        stationId: sel.stationId,
        gameId: sel.gameId,
        approvedMinutes: sel.minutes,
      });
      setStatusMessage(
        `Accepted ${req.memberName} on Stn 0${booking.stationNumber} (${formatDurationText(
          booking.durationMinutes,
          false
        )} cut · ${formatDurationText(newRemainingMinutes, false)} remaining).`
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not accept play request.');
    } finally {
      setBusy(false);
    }
  };

  const handleRejectRequest = async (req: MemberPlayRequest) => {
    setStatusError('');
    setStatusMessage('');
    setBusy(true);
    try {
      await adminRejectMemberPlayRequest(req.id, 'Counter declined');
      setStatusMessage(`Declined play request from ${req.memberName}.`);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not decline play request.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusError('');
    setStatusMessage('');
    setBusy(true);
    try {
      const created = await adminCreateMemberPin({
        hours: pinHours,
        minutes: pinMinutes,
        assignedPhone: pinAssignedPhone,
        customCode: pinCustomCode,
        note: pinNote,
      });
      setLastCreatedPin(created.code);
      setPinCustomCode('19720');
      setPinNote('');
      setStatusMessage(
        `Created Hour PIN ${created.code} (${formatDurationText(created.minutesValue, false)}${
          created.assignedPhone ? ` · locked to ${created.assignedPhone}` : ''
        }).`
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not create Hour PIN.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelPin = async (pinId: string) => {
    setStatusError('');
    setStatusMessage('');
    setBusy(true);
    try {
      await adminCancelMemberPin(pinId);
      setStatusMessage(`Cancelled PIN ${pinId}.`);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not cancel PIN.');
    } finally {
      setBusy(false);
    }
  };

  const openAdjustForMember = (member: Member) => {
    if (
      expandedMemberAction?.memberId === member.id &&
      expandedMemberAction.mode === 'ADJUST'
    ) {
      setExpandedMemberAction(null);
      return;
    }
    setAdjustDirection('ADD');
    setAdjustHours(1);
    setAdjustMinutes(0);
    setAdjustAmountPaid(String(publicSettings.hourlyRate || 100));
    setAdjustMethod('CASH');
    setAdjustNote('');
    setExpandedMemberAction({ memberId: member.id, mode: 'ADJUST' });
  };

  const openPlayForMember = (member: Member) => {
    if (expandedMemberAction?.memberId === member.id && expandedMemberAction.mode === 'PLAY') {
      setExpandedMemberAction(null);
      return;
    }
    setPlayStationId(freeStations[0]?.id || '');
    setPlayGameId(availableGames[0]?.id || '');
    setPlayMinutes(Math.min(60, Math.max(30, member.remainingMinutes >= 60 ? 60 : 30)));
    setExpandedMemberAction({ memberId: member.id, mode: 'PLAY' });
  };

  const handleConfirmAdjustHours = async (member: Member) => {
    const totalMins = Math.round(
      Math.max(0, Number(adjustHours) || 0) * 60 + Math.max(0, Number(adjustMinutes) || 0)
    );
    if (totalMins <= 0) {
      setStatusError('Enter at least 1 minute or 1 hour.');
      return;
    }
    const delta = adjustDirection === 'ADD' ? totalMins : -totalMins;
    const paid = adjustDirection === 'ADD' ? Math.max(0, Number(adjustAmountPaid) || 0) : 0;

    setStatusError('');
    setStatusMessage('');
    setBusy(true);
    try {
      const res = await adminAdjustMemberHours({
        memberId: member.id,
        minutesDelta: delta,
        amountPaid: paid,
        paymentMethod: adjustMethod,
        note: adjustNote,
      });
      setExpandedMemberAction(null);
      setStatusMessage(
        `${member.name}: ${delta > 0 ? '+' : ''}${delta} min applied. New Balance: ${formatDurationText(
          res.newRemainingMinutes,
          false
        )}.`
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not update member balance.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmStartPlay = async (member: Member) => {
    if (!playStationId || !playGameId) {
      setStatusError('Select both a FREE station and a game.');
      return;
    }
    setStatusError('');
    setStatusMessage('');
    setBusy(true);
    try {
      const { booking, newRemainingMinutes } = await adminStartMemberWalkInSession({
        memberId: member.id,
        stationId: playStationId,
        gameId: playGameId,
        durationMinutes: playMinutes,
      });
      setExpandedMemberAction(null);
      setStatusMessage(
        `Started Stn 0${booking.stationNumber} for ${member.name} (${formatDurationText(
          playMinutes,
          false
        )} cut · ${formatDurationText(newRemainingMinutes, false)} remaining).`
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not start member session.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Summary KPIs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-900">
            Membership &amp; Hour PINs
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Accept live member play requests, generate single-use Hour PINs, and manage member hour banks.
          </p>
        </div>

        <button
          type="button"
          onClick={onGoToPos}
          className="px-4 py-2 rounded-lg theme-accent-bg text-xs font-bold shadow-sm"
        >
          Open POS Counter
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="theme-surface border theme-border rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Registered Members
          </div>
          <div className="font-mono text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">
            {membersList.length}
          </div>
        </div>
        <div className="theme-surface border theme-border rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Pending Play Requests
          </div>
          <div
            className={`font-mono text-2xl font-extrabold mt-1 tabular-nums ${
              pendingRequests.length > 0 ? 'text-emerald-700' : 'text-slate-900'
            }`}
          >
            {pendingRequests.length}
          </div>
        </div>
        <div className="theme-surface border theme-border rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Active Hour PINs
          </div>
          <div className="font-mono text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">
            {activePinsCount}
          </div>
        </div>
        <div className="theme-surface border theme-border rounded-xl p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Total Stored Member Hours
          </div>
          <div className="font-mono text-2xl font-extrabold theme-accent-text mt-1 tabular-nums">
            {formatDurationText(totalBalanceMinutes, false)}
          </div>
        </div>
      </div>

      {statusMessage && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5 text-xs font-medium text-emerald-800">
          {statusMessage}
        </div>
      )}
      {statusError && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-xs font-medium text-red-700">
          {statusError}
        </div>
      )}

      {/* Pending Member Play Requests */}
      <div className="theme-surface border theme-border rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b theme-border pb-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            Incoming Play Requests ({pendingRequests.length})
          </div>
          <span className="text-xs text-slate-500">
            Pick a FREE Station + Game &rarr; Accept &amp; Start to auto-cut hours
          </span>
        </div>

        {pendingRequests.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
            No pending play requests right now. Walk-in members can also be started directly below or in POS by typing their phone number.
          </div>
        ) : (
          <div className="space-y-2.5">
            {pendingRequests.map((req) => {
              const member = membersList.find((m) => m.uid === req.memberUid);
              const sel = getRequestSelection(req);
              const photoSrc = member?.photoUrl || req.memberPhotoUrl;
              const bal = member?.remainingMinutes ?? 0;

              return (
                <div
                  key={req.id}
                  className="theme-surface-alt border border-emerald-300 rounded-xl p-3.5 flex flex-col xl:flex-row xl:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded-full border border-slate-200 bg-white overflow-hidden flex items-center justify-center shrink-0">
                      {isSafeImageUrl(photoSrc) ? (
                        <img
                          src={photoSrc}
                          alt={req.memberName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <User className="w-5 h-5 text-slate-400" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{req.memberName}</span>
                        <span className="text-xs font-mono font-semibold text-slate-600">
                          {req.memberPhone}
                        </span>
                        {member && (
                          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-bold">
                            {member.memberCode}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-600 font-mono tabular-nums mt-0.5">
                        Balance:{' '}
                        <strong className={bal < sel.minutes ? 'text-red-600' : 'text-emerald-700'}>
                          {formatDurationText(bal, false)}
                        </strong>{' '}
                        · Requested: <strong>{formatDurationText(req.requestedMinutes, false)}</strong>{' '}
                        ({req.gameName})
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select
                      value={sel.stationId}
                      onChange={(e) => updateRequestSelection(req, { stationId: e.target.value })}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-900"
                    >
                      {freeStations.length === 0 ? (
                        <option value="">No Free Station</option>
                      ) : (
                        freeStations.map((st) => (
                          <option key={st.id} value={st.id}>
                            Stn 0{st.stationNumber} (FREE)
                          </option>
                        ))
                      )}
                    </select>

                    <select
                      value={sel.gameId}
                      onChange={(e) => updateRequestSelection(req, { gameId: e.target.value })}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-900 max-w-[160px]"
                    >
                      {availableGames.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>

                    <select
                      value={sel.minutes}
                      onChange={(e) =>
                        updateRequestSelection(req, { minutes: Number(e.target.value) })
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-mono font-bold text-slate-900"
                    >
                      {[30, 60, 90, 120, 180, 240, 300].map((m) => (
                        <option key={m} value={m}>
                          {formatDurationText(m, false)}
                        </option>
                      ))}
                      {![30, 60, 90, 120, 180, 240, 300].includes(req.requestedMinutes) && (
                        <option value={req.requestedMinutes}>
                          {formatDurationText(req.requestedMinutes, false)}
                        </option>
                      )}
                    </select>

                    <button
                      type="button"
                      disabled={busy || !sel.stationId || bal < sel.minutes}
                      onClick={() => handleAcceptRequest(req)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-extrabold whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Accept &amp; Start (Done)
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRejectRequest(req)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-bold"
                    >
                      <X className="w-3.5 h-3.5" />
                      Decline
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Generate Hour PIN + Active PINs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <form
          onSubmit={handleCreatePin}
          className="lg:col-span-5 theme-surface border theme-border rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900 border-b theme-border pb-3">
            <KeyRound className="w-4 h-4 theme-accent-text" />
            Generate Counter Hour PIN
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Quick Hour Presets
            </label>
            <div className="flex flex-wrap gap-1.5">
              {PIN_PRESET_HOURS.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => {
                    setPinHours(h);
                    setPinMinutes(0);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg border text-xs font-mono font-bold ${
                    pinHours === h && pinMinutes === 0
                      ? 'theme-accent-bg border-transparent'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {h}h
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Hours</label>
              <input
                type="number"
                min={0}
                max={999}
                value={pinHours}
                onChange={(e) => setPinHours(Math.max(0, Number(e.target.value)))}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono font-bold text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Extra Minutes</label>
              <input
                type="number"
                min={0}
                max={59}
                value={pinMinutes}
                onChange={(e) => setPinMinutes(Math.max(0, Math.min(59, Number(e.target.value))))}
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono font-bold text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Assign to Member Phone (Optional — leave empty for any member)
            </label>
            <input
              type="tel"
              list="admin-pin-member-phones"
              value={pinAssignedPhone}
              onChange={(e) => setPinAssignedPhone(e.target.value)}
              placeholder="e.g. 01XXXXXXXXX"
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-sm font-mono text-slate-900"
            />
            <datalist id="admin-pin-member-phones">
              {membersList.map((m) => (
                <option key={m.id} value={m.phone}>
                  {m.name} ({m.memberCode})
                </option>
              ))}
            </datalist>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Counter PIN (Default: 19720)
                </label>
                <button
                  type="button"
                  onClick={() => setPinCustomCode(pinCustomCode === '19720' ? '' : '19720')}
                  className="text-[11px] font-mono font-bold theme-accent-text hover:underline"
                >
                  {pinCustomCode === '19720' ? 'Auto Random' : 'Use 19720'}
                </button>
              </div>
              <input
                type="text"
                value={pinCustomCode}
                onChange={(e) => setPinCustomCode(e.target.value.toUpperCase())}
                placeholder="19720 or Auto AGZ..."
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-mono font-bold uppercase text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Note</label>
              <input
                type="text"
                value={pinNote}
                onChange={(e) => setPinNote(e.target.value)}
                placeholder="e.g. 5h Pack Paid"
                className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy || pinHours * 60 + pinMinutes <= 0}
            className="w-full py-2.5 px-4 rounded-lg theme-accent-bg text-xs font-extrabold disabled:opacity-50"
          >
            Generate PIN ({formatDurationText(pinHours * 60 + pinMinutes, false)})
          </button>

          {lastCreatedPin && (
            <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-3 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold text-emerald-800">
                  Latest Generated PIN (Give to Player):
                </div>
                <div className="font-mono text-xl font-extrabold text-emerald-900 select-all">
                  {lastCreatedPin}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void copyPinToClipboard(lastCreatedPin)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-100"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedCode === lastCreatedPin ? 'Copied!' : 'Copy'}
              </button>
            </div>
          )}
        </form>

        {/* PIN History & Status List */}
        <div className="lg:col-span-7 theme-surface border theme-border rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between border-b theme-border pb-3">
            <div className="text-sm font-bold text-slate-900">
              Issued Hour PINs ({memberPins.length})
            </div>
            <span className="text-xs text-slate-500">Single-use · Auto adds hours when player redeems</span>
          </div>

          <div className="overflow-x-auto max-h-[360px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b theme-border text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-3">PIN Code</th>
                  <th className="py-2 pr-3">Hours</th>
                  <th className="py-2 pr-3">Target / Redeemed By</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {memberPins.map((pin) => (
                  <tr key={pin.id}>
                    <td className="py-2.5 pr-3 font-mono font-extrabold text-slate-900">
                      {pin.code}
                    </td>
                    <td className="py-2.5 pr-3 font-mono font-bold theme-accent-text">
                      {formatDurationText(pin.minutesValue, false)}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-600">
                      {pin.status === 'REDEEMED' ? (
                        <div>
                          <div className="font-semibold text-slate-800">
                            {pin.redeemedByName || 'Member'}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {membersList.find((m) => m.uid === pin.redeemedByUid)?.phone ||
                              pin.redeemedByEmail ||
                              ''}
                          </div>
                        </div>
                      ) : pin.assignedPhone ? (
                        <span className="font-mono text-slate-700">Lock: {pin.assignedPhone}</span>
                      ) : (
                        <span className="text-slate-400">Any Member</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 font-bold">
                      <span
                        className={
                          pin.status === 'ACTIVE'
                            ? 'text-emerald-700'
                            : pin.status === 'REDEEMED'
                            ? 'text-blue-700'
                            : 'text-slate-400'
                        }
                      >
                        {pin.status}
                      </span>
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                      {pin.status === 'ACTIVE' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void copyPinToClipboard(pin.code)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold"
                          >
                            <Copy className="w-3 h-3" />
                            {copiedCode === pin.code ? 'Copied' : 'Copy'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleCancelPin(pin.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 bg-white hover:bg-red-50 text-red-600 font-semibold"
                          >
                            <Trash2 className="w-3 h-3" />
                            Cancel
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {memberPins.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      No Hour PINs generated yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Member Directory */}
      <div className="theme-surface border theme-border rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b theme-border pb-3">
          <div className="text-sm font-bold text-slate-900">
            Member Profiles ({filteredMembers.length})
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Member ID, phone, or name..."
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-900"
            />
          </div>
        </div>

        {filteredMembers.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No member profiles match your search yet. Players register once via Google Sign-In on the Membership section of the public website.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredMembers.map((member) => {
              const isAdjustOpen =
                expandedMemberAction?.memberId === member.id &&
                expandedMemberAction.mode === 'ADJUST';
              const isPlayOpen =
                expandedMemberAction?.memberId === member.id &&
                expandedMemberAction.mode === 'PLAY';

              return (
                <div
                  key={member.id}
                  className="theme-surface-alt border theme-border rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-12 h-12 rounded-full border border-slate-300 bg-white overflow-hidden flex items-center justify-center shrink-0">
                        {isSafeImageUrl(member.photoUrl) ? (
                          <img
                            src={member.photoUrl}
                            alt={member.name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <User className="w-5 h-5 text-slate-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900">{member.name}</span>
                          <span className="text-xs font-mono font-bold text-slate-700">
                            {member.phone}
                          </span>
                          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-bold">
                            {member.memberCode}
                          </span>
                          {!member.isActive && (
                            <span className="text-[11px] font-bold text-red-600">SUSPENDED</span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate mt-0.5">
                          {member.email}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <div className="grid grid-cols-3 gap-3 text-right font-mono tabular-nums pr-2">
                        <div>
                          <div className="text-[10px] font-sans text-slate-500">Available</div>
                          <div className="text-sm font-extrabold text-emerald-700">
                            {formatDurationText(member.remainingMinutes, false)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] font-sans text-slate-500">Loaded</div>
                          <div className="text-xs font-bold text-slate-700">
                            {formatDurationText(member.totalPurchasedMinutes, false)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] font-sans text-slate-500">Played</div>
                          <div className="text-xs font-bold text-slate-700">
                            {formatDurationText(member.totalUsedMinutes, false)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openAdjustForMember(member)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-bold text-slate-800"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add / Cut Hours
                        </button>

                        <button
                          type="button"
                          disabled={!member.isActive || freeStations.length === 0}
                          onClick={() => openPlayForMember(member)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Start Play
                        </button>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void adminToggleMemberActive(member.id, !member.isActive)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${
                            member.isActive
                              ? 'border-red-200 bg-white text-red-600 hover:bg-red-50'
                              : 'border-emerald-300 bg-white text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          {member.isActive ? (
                            <>
                              <UserX className="w-3.5 h-3.5" />
                              Suspend
                            </>
                          ) : (
                            <>
                              <UserCheck className="w-3.5 h-3.5" />
                              Activate
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {isAdjustOpen && (
                    <div className="bg-white border border-slate-200 rounded-lg p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Action
                        </label>
                        <select
                          value={adjustDirection}
                          onChange={(e) =>
                            setAdjustDirection(e.target.value as 'ADD' | 'DEDUCT')
                          }
                          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-bold text-slate-900"
                        >
                          <option value="ADD">+ Add Hours</option>
                          <option value="DEDUCT">- Deduct Hours</option>
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Hours
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={adjustHours}
                          onChange={(e) => setAdjustHours(Math.max(0, Number(e.target.value)))}
                          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-mono font-bold text-slate-900"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Minutes
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={59}
                          value={adjustMinutes}
                          onChange={(e) =>
                            setAdjustMinutes(Math.max(0, Math.min(59, Number(e.target.value))))
                          }
                          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-mono font-bold text-slate-900"
                        />
                      </div>
                      {adjustDirection === 'ADD' && (
                        <>
                          <div className="md:col-span-2">
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Cash/Pay (৳)
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={adjustAmountPaid}
                              onChange={(e) => setAdjustAmountPaid(e.target.value)}
                              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-mono font-bold text-slate-900"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Method
                            </label>
                            <select
                              value={adjustMethod}
                              onChange={(e) =>
                                setAdjustMethod(e.target.value as 'CASH' | 'MOBILE')
                              }
                              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-bold text-slate-900"
                            >
                              <option value="CASH">CASH</option>
                              <option value="MOBILE">MOBILE</option>
                            </select>
                          </div>
                        </>
                      )}
                      <div
                        className={`${
                          adjustDirection === 'ADD' ? 'md:col-span-2' : 'md:col-span-6'
                        } flex items-center gap-2`}
                      >
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleConfirmAdjustHours(member)}
                          className="flex-1 py-2 px-3 rounded-lg theme-accent-bg text-xs font-bold"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedMemberAction(null)}
                          className="py-2 px-2.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {isPlayOpen && (
                    <div className="bg-white border border-emerald-200 rounded-lg p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Free Station
                        </label>
                        <select
                          value={playStationId}
                          onChange={(e) => setPlayStationId(e.target.value)}
                          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-bold text-slate-900"
                        >
                          {freeStations.map((st) => (
                            <option key={st.id} value={st.id}>
                              Stn 0{st.stationNumber} (FREE)
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-4">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Game
                        </label>
                        <select
                          value={playGameId}
                          onChange={(e) => setPlayGameId(e.target.value)}
                          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-900"
                        >
                          {availableGames.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Duration
                        </label>
                        <select
                          value={playMinutes}
                          onChange={(e) => setPlayMinutes(Number(e.target.value))}
                          className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-mono font-bold text-slate-900"
                        >
                          {[30, 60, 90, 120, 180, 240, 300].map((m) => (
                            <option key={m} value={m}>
                              {formatDurationText(m, false)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || member.remainingMinutes < playMinutes}
                          onClick={() => handleConfirmStartPlay(member)}
                          className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold"
                        >
                          Start &amp; Cut {formatDurationText(playMinutes, false)}
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedMemberAction(null)}
                          className="py-2 px-2.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-600"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Recent Hour Transactions Ledger */}
      <div className="theme-surface border theme-border rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between border-b theme-border pb-3">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Clock className="w-4 h-4 theme-accent-text" />
            Member Hour Activity Ledger ({allMemberHourTxs.length})
          </div>
          <span className="text-xs text-slate-500">Every PIN redeem, counter top-up &amp; time deduction</span>
        </div>

        <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b theme-border text-[11px] uppercase text-slate-500">
              <tr>
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Member</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Change</th>
                <th className="py-2 pr-3">New Balance</th>
                <th className="py-2">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {allMemberHourTxs.slice(0, 60).map((tx) => (
                <tr key={tx.id}>
                  <td className="py-2 pr-3 text-slate-500 whitespace-nowrap font-mono">
                    {typeof tx.createdAt === 'number' ? formatDateTime(tx.createdAt) : '—'}
                  </td>
                  <td className="py-2 pr-3 font-semibold text-slate-900">
                    {tx.memberName}{' '}
                    <span className="font-mono text-[11px] text-slate-500">({tx.memberPhone})</span>
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px] font-bold text-slate-700">
                    {tx.type}
                  </td>
                  <td
                    className={`py-2 pr-3 font-mono font-extrabold ${
                      tx.minutesDelta >= 0 ? 'text-emerald-700' : 'text-red-600'
                    }`}
                  >
                    {tx.minutesDelta >= 0 ? `+${tx.minutesDelta}m` : `${tx.minutesDelta}m`}
                  </td>
                  <td className="py-2 pr-3 font-mono font-bold text-slate-800">
                    {formatDurationText(tx.newMinutes, false)}
                  </td>
                  <td className="py-2 text-slate-600">{tx.note}</td>
                </tr>
              ))}
              {allMemberHourTxs.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    No member hour transactions recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
