import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Share2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { isNormalReferral } from '../../types';
import { cn } from '../../lib/utils';
import { parseSafeDate, safeFormat as format } from '../../utils/dateUtils';
import { deduplicateSlips } from '../../utils/deduplicateSlips';
import { calculateMemberGrowthScoreData, WorkspaceTask } from '../../utils/growthScore';
import { formatDateDDMMYYYY } from '../../utils/memberStatus';
import { isMeetingCancelled, isSameMeetingDate } from '../../utils/recurringMeetingUtils';
import {
  deduplicateById,
  deduplicateGuests,
  deduplicateReferrals,
  getCandidateUserIds,
} from '../../utils/referralAnalytics';
import type {
  ContributorHelpersContext,
  TopPerformerDetailItem,
} from '../../utils/reportsDrilldown';

export type TopPerformerMetricKey = 'tasks' | 'referrals' | 'one_to_ones' | 'visitors';

interface CompletedTaskRow {
  id: string;
  taskName: string;
  taskDescription: string;
  completionDate: string;
  status: string;
}

interface ReferralGivenRow {
  id: string;
  referralDate: string;
  referredBy: string;
  referralGivenTo: string;
  referralDescription: string;
  status: string;
  rawMs: number;
}

interface OneToOneMeetingRow {
  id: string;
  meetingDate: string;
  memberName: string;
  meetingDetails: string;
  rawMs: number;
}

interface VisitorRow {
  id: string;
  visitorName: string;
  meetingDate: string;
  visitorDetails: string;
  status: string;
  rawMs: number;
}

interface FetchedMemberMetrics {
  completedTasks: CompletedTaskRow[];
  referralsGiven: ReferralGivenRow[];
  oneToOneMeetings: OneToOneMeetingRow[];
  visitors: VisitorRow[];
}

interface TopPerformerDetailsModalsProps {
  performer: TopPerformerDetailItem | null;
  weekStart: Date | null;
  weekEnd: Date | null;
  dateLabel: string;
  ctx: ContributorHelpersContext;
  rankBadgeStyle: string;
  onClose: () => void;
}

const formatDisplayDate = (raw: any): { dateStr: string; rawMs: number } => {
  if (!raw) return { dateStr: 'N/A', rawMs: 0 };
  const parsed = parseSafeDate(raw);
  const dmy = formatDateDDMMYYYY(raw, '');
  if (parsed) {
    return { dateStr: dmy || format(parsed, 'dd-MM-yyyy'), rawMs: parsed.getTime() };
  }
  return { dateStr: dmy || String(raw).trim() || 'N/A', rawMs: 0 };
};

const extractGuestInviterId = (g: any): string =>
  String(
    g?.invited_by_user_id ||
      g?.invitedByUserId ||
      g?.invited_by ||
      g?.invitedBy ||
      g?.created_by ||
      g?.createdBy ||
      g?.inviter_id ||
      g?.inviterId ||
      g?.user_id ||
      g?.member_id ||
      ''
  ).trim();

const getStatusBadgeClasses = (status: string): string => {
  const s = String(status || '').trim().toUpperCase();
  if (['COMPLETED', 'CONVERTED', 'CONVERTED TO BUSINESS', 'PRESENT', 'DONE'].includes(s)) {
    return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
  }
  if (['ABSENT', 'CANCELLED', 'CANCELED', 'REJECTED', 'CLOSED - NOT CONVERTED', 'NOT CONVERTED'].includes(s)) {
    return 'bg-red-500/15 text-red-400 border-red-500/30';
  }
  if (['CONTACTED', 'IN PROGRESS', 'SCHEDULED', 'UPCOMING'].includes(s)) {
    return 'bg-blue-500/15 text-blue-400 border-blue-500/30';
  }
  return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
};

export function TopPerformerDetailsModals({
  performer,
  weekStart,
  weekEnd,
  dateLabel,
  ctx,
  rankBadgeStyle,
  onClose,
}: TopPerformerDetailsModalsProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<FetchedMemberMetrics | null>(null);
  const [activeMetric, setActiveMetric] = useState<TopPerformerMetricKey | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Reset active detail popup whenever selected member changes
  useEffect(() => {
    setActiveMetric(null);
    setMetrics(null);
    setError(null);
  }, [performer?.memberId]);

  // Body scroll lock while popup is open
  useEffect(() => {
    if (!performer) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [performer]);

  // Escape closes the topmost popup only
  useEffect(() => {
    if (!performer) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (activeMetric) {
          setActiveMetric(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [performer, activeMetric, onClose]);

  const memberUserRecord = useMemo(() => {
    if (!performer) return null;
    const key = String(performer.memberId || '').trim();
    return (
      ctx.usersByIdMap.get(key) ||
      ctx.usersByIdMap.get(key.toLowerCase()) ||
      ctx.scopedChapterMembers.find(
        (u) =>
          String(u.id || '').toLowerCase() === key.toLowerCase() ||
          String(u.uid || '').toLowerCase() === key.toLowerCase()
      ) ||
      null
    );
  }, [performer, ctx.usersByIdMap, ctx.scopedChapterMembers]);

  const fetchMemberRecords = useCallback(async () => {
    if (!performer || !weekStart || !weekEnd) return;

    setLoading(true);
    setError(null);

    try {
      const [refsRes, slipsRes, o2osRes, meetingsRes, guestsRes, testimonialsRes] =
        await Promise.all([
          supabase.from('referrals').select('*'),
          supabase.from('thank_you_slips').select('*'),
          supabase.from('one_to_one_meetings').select('*'),
          supabase.from('meetings').select('*'),
          supabase.from('guest_invitations').select('*'),
          supabase.from('testimonials').select('*'),
        ]);

      const queryError =
        refsRes.error ||
        slipsRes.error ||
        o2osRes.error ||
        meetingsRes.error ||
        guestsRes.error ||
        testimonialsRes.error;

      if (queryError) {
        throw new Error(queryError.message || 'Failed to load performance records from database.');
      }

      const rawRefs = refsRes.data || [];
      const rawSlips = slipsRes.data || [];
      const rawO2Os = o2osRes.data || [];
      const rawMeetings = meetingsRes.data || [];
      const rawGuests = guestsRes.data || [];
      const rawTestimonials = testimonialsRes.data || [];

      const dedupedRefs = deduplicateReferrals(rawRefs);
      const dedupedSlips = deduplicateSlips(rawSlips);
      const dedupedO2Os = deduplicateById(rawO2Os);
      const dedupedMeetings = deduplicateById(rawMeetings).map((m: any) => ({
        ...m,
        id: String(m.id),
        date: m.date || m.meeting_date || m.created_at || m.createdAt || '',
        isCompleted:
          m.is_completed ??
          m.isCompleted ??
          String(m.status || '').toUpperCase() === 'COMPLETED',
        isCancelled:
          m.is_cancelled ??
          m.isCancelled ??
          String(m.status || '').toUpperCase() === 'CANCELLED',
        chapter_id: m.chapter_id ?? m.chapterId ?? '',
        attendance: m.attendance || {},
      }));
      const dedupedGuests = deduplicateGuests(rawGuests);
      const dedupedTestimonials = deduplicateById(rawTestimonials);

      const memberProfile = memberUserRecord || {
        id: performer.memberId,
        uid: performer.memberId,
        chapter_id: ctx.loggedInChapterId,
        name: performer.name,
      };
      const candidateIds = getCandidateUserIds(memberProfile);
      if (!candidateIds.some((id) => id.toLowerCase() === String(performer.memberId).toLowerCase())) {
        candidateIds.push(String(performer.memberId));
      }
      const memberAliasSet = new Set(
        candidateIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
      );

      const startMs = weekStart.getTime();
      const endMs = weekEnd.getTime();
      const isDateInWeek = (val: any): boolean => {
        if (!val) return false;
        const parsed = parseSafeDate(val);
        if (!parsed) return false;
        const ms = parsed.getTime();
        return ms >= startMs && ms <= endMs;
      };

      // 1. Task Completed Count (derived directly from live DB activity for this member & week)
      const scoreData = calculateMemberGrowthScoreData({
        profile: memberProfile,
        activeDateRange: { start: weekStart, end: weekEnd },
        allReferrals: dedupedRefs,
        oneToOnes: dedupedO2Os,
        meetings: dedupedMeetings,
        guestInvitations: dedupedGuests,
        allSlips: dedupedSlips,
        testimonials: dedupedTestimonials,
        allUsers: ctx.scopedChapterMembers,
      });

      const visibleCompletedTasks: WorkspaceTask[] = (scoreData.tasks || []).filter(
        (t) => !t.isHidden && t.isDone === true
      );
      const completedTasks: CompletedTaskRow[] = visibleCompletedTasks.map((t) => ({
        id: `${performer.memberId}_task_${t.key}`,
        taskName: t.label,
        taskDescription: t.desc || 'Weekly target completed',
        completionDate: dateLabel,
        status: 'Completed',
      }));

      // 2. Referrals Given (strictly sent by selected member in this week)
      const referralsGiven: ReferralGivenRow[] = [];
      const seenRefIds = new Set<string>();
      for (let idx = 0; idx < dedupedRefs.length; idx++) {
        const r: any = dedupedRefs[idx];
        if (!r || !isNormalReferral(r)) continue;
        const senderId = String(
          r.fromUserId || r.from_user_id || r.sender_id || r.authorMemberId || ''
        )
          .trim()
          .toLowerCase();
        if (!memberAliasSet.has(senderId)) continue;

        const rDate = r.createdAt || r.created_at || r.date;
        if (!isDateInWeek(rDate)) continue;

        const key = String(r.id || `ref-${idx}`).trim().toLowerCase();
        if (seenRefIds.has(key)) continue;
        seenRefIds.add(key);

        const senderRawId = String(
          r.fromUserId || r.from_user_id || r.sender_id || r.authorMemberId || ''
        ).trim();
        const referredByName = senderRawId
          ? ctx.resolveMemberName(senderRawId, r.senderName || r.sender_name || performer.name)
          : performer.name || 'Unavailable Member';
        const receiverRawId = String(r.toUserId || r.to_user_id || r.receiver_id || '').trim();
        const receiverName = receiverRawId
          ? ctx.resolveMemberName(receiverRawId, r.receiverName || r.receiver_name || 'Unavailable Member')
          : String(r.receiverName || r.receiver_name || 'Unavailable Member');
        const contactName = String(r.contact_name || r.contactName || r.customer_name || '').trim();
        const contactPhone = String(r.contact_phone || r.contactPhone || r.customer_mobile || '').trim();
        const req = String(r.business_requirement || r.requirement || '').trim();
        const notes = String(r.notes || '').trim();
        const descParts = [
          contactName ? `Contact: ${contactName}${contactPhone ? ` (${contactPhone})` : ''}` : '',
          req || '',
          notes && notes !== req ? notes : '',
        ].filter(Boolean);

        const { dateStr, rawMs } = formatDisplayDate(rDate);
        referralsGiven.push({
          id: String(r.id || `ref-${idx}`),
          referralDate: dateStr,
          referredBy: referredByName,
          referralGivenTo: receiverName,
          referralDescription: descParts.join(' • ') || 'No description provided',
          status: String(r.status || 'Pending').trim(),
          rawMs,
        });
      }
      referralsGiven.sort((a, b) => b.rawMs - a.rawMs);

      // 3. 1-to-1 Meetings (strictly involving selected member in this week, excluding cancelled)
      const oneToOneMeetings: OneToOneMeetingRow[] = [];
      const seenO2OIds = new Set<string>();
      for (let idx = 0; idx < dedupedO2Os.length; idx++) {
        const m: any = dedupedO2Os[idx];
        if (!m) continue;
        const statusUpper = String(m.status || '').trim().toUpperCase();
        if (
          statusUpper === 'CANCELLED' ||
          statusUpper === 'CANCELED' ||
          statusUpper === 'NOT_COMPLETED' ||
          m.isCancelled === true ||
          m.is_cancelled === true
        ) {
          continue;
        }

        const participantCandidates = [
          m.organizer_id,
          m.creatorId,
          m.creator_id,
          m.sender_id,
          m.member_id,
          m.receiver_id,
          m.requester_id,
          m.participant_id,
          m.from_user_id,
          m.to_user_id,
          ...(Array.isArray(m.participantIds) ? m.participantIds : []),
          ...(Array.isArray(m.participant_ids) ? m.participant_ids : []),
        ]
          .map((id) => String(id || '').trim().toLowerCase())
          .filter(Boolean);

        if (!participantCandidates.some((id) => memberAliasSet.has(id))) continue;

        const sDate = m.scheduled_date || m.date || m.meeting_date;
        const cDate = m.created_at || m.createdAt;
        const compDate = m.completed_at || m.completedAt;
        if (!isDateInWeek(sDate) && !isDateInWeek(cDate) && !isDateInWeek(compDate)) {
          continue;
        }

        const key = String(m.id || `o2o-${idx}`).trim().toLowerCase();
        if (seenO2OIds.has(key)) continue;
        seenO2OIds.add(key);

        const partnerId =
          participantCandidates.find((id) => !memberAliasSet.has(id)) || '';
        const partnerName = partnerId
          ? ctx.resolveMemberName(partnerId, 'Network Member')
          : 'Network Member';

        const displayDate = sDate || compDate || cDate;
        const { dateStr, rawMs } = formatDisplayDate(displayDate);
        const timeStr = String(m.scheduled_time || m.time || m.meeting_time || '').trim();
        const title = String(m.title || '1-to-1 Meeting').trim();
        const venue = String(m.venue || m.meeting_location || m.location || '').trim();
        const notes = String(m.notes || m.agenda || m.description || '').trim();
        const detailParts = [
          title,
          venue ? `Venue: ${venue}` : '',
          notes ? notes : '',
          m.status ? `Status: ${String(m.status).trim()}` : '',
        ].filter(Boolean);

        oneToOneMeetings.push({
          id: String(m.id || `o2o-${idx}`),
          meetingDate: timeStr ? `${dateStr} (${timeStr})` : dateStr,
          memberName: partnerName,
          meetingDetails: detailParts.join(' • ') || '1-to-1 Meeting',
          rawMs,
        });
      }
      oneToOneMeetings.sort((a, b) => b.rawMs - a.rawMs);

      // 4. Visitors (strictly invited by selected member, confirmed Present, meeting not cancelled)
      const chapterMeetings = dedupedMeetings.filter(
        (m: any) =>
          !isMeetingCancelled(m) &&
          ctx.resolveMeetingChapterId(m) === ctx.loggedInChapterId
      );
      const chapterMeetingsByIdMap = new Map<string, any>();
      chapterMeetings.forEach((m: any) => {
        if (m?.id) chapterMeetingsByIdMap.set(String(m.id).trim().toLowerCase(), m);
      });

      const visitors: VisitorRow[] = [];
      const seenVisitorKeys = new Set<string>();
      for (let idx = 0; idx < dedupedGuests.length; idx++) {
        const g: any = dedupedGuests[idx];
        if (!g) continue;
        const inviterId = extractGuestInviterId(g).toLowerCase();
        if (!memberAliasSet.has(inviterId)) continue;

        const rawMeetingId = String(g.meeting_id || g.meetingId || '').trim().toLowerCase();
        if (
          rawMeetingId &&
          dedupedMeetings.some(
            (m: any) => String(m.id).trim().toLowerCase() === rawMeetingId && isMeetingCancelled(m)
          )
        ) {
          continue;
        }

        const guestMeetingDateRaw = g.meeting_date || g.meetingDate || g.date;
        let matchedMeeting = rawMeetingId ? chapterMeetingsByIdMap.get(rawMeetingId) : undefined;
        if (!matchedMeeting && !rawMeetingId && guestMeetingDateRaw) {
          matchedMeeting = chapterMeetings.find((m: any) => {
            const mDateRaw = m.date || m.meeting_date;
            return mDateRaw && isSameMeetingDate(mDateRaw, guestMeetingDateRaw);
          });
        }

        const dateToCheck = matchedMeeting
          ? matchedMeeting.date || matchedMeeting.meeting_date || guestMeetingDateRaw
          : guestMeetingDateRaw || g.createdAt || g.created_at;

        if (!isDateInWeek(dateToCheck)) continue;
        if (!ctx.isVisitorConfirmedPresent(g, matchedMeeting)) continue;

        const visitorKey = String(g.id || `vis-${idx}`).trim().toLowerCase();
        if (seenVisitorKeys.has(visitorKey)) continue;
        seenVisitorKeys.add(visitorKey);

        const guestName = String(g.guest_name || g.guestName || g.name || 'Visitor').trim();
        const guestPhone = String(
          g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || ''
        ).trim();
        const guestBiz = String(
          g.guest_business || g.business_category || g.guestBusiness || ''
        ).trim();
        const meetingTitle = String(
          matchedMeeting?.title || matchedMeeting?.topic || g.meeting_title || 'Chapter Meeting'
        ).trim();

        const { dateStr, rawMs } = formatDisplayDate(dateToCheck);
        const detailParts = [
          guestPhone ? `Phone: ${guestPhone}` : '',
          guestBiz ? `Business: ${guestBiz}` : '',
          `Meeting: ${meetingTitle}`,
        ].filter(Boolean);

        visitors.push({
          id: String(g.id || `vis-${idx}`),
          visitorName: guestName,
          meetingDate: dateStr,
          visitorDetails: detailParts.join(' • ') || 'Chapter Meeting Visitor',
          status: 'Present',
          rawMs,
        });
      }
      visitors.sort((a, b) => b.rawMs - a.rawMs);

      setMetrics({
        completedTasks,
        referralsGiven,
        oneToOneMeetings,
        visitors,
      });
    } catch (err: any) {
      setError(err?.message || 'Unable to load performance records. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [performer, weekStart, weekEnd, dateLabel, memberUserRecord, ctx]);

  useEffect(() => {
    if (!performer || !weekStart || !weekEnd) return;
    fetchMemberRecords();
  }, [performer, weekStart, weekEnd, reloadNonce, fetchMemberRecords]);

  if (!performer) return null;

  const metricCards: Array<{
    key: TopPerformerMetricKey;
    label: string;
    count: number;
    icon: React.ReactNode;
    accentBorder: string;
    accentText: string;
    accentBg: string;
  }> = [
    {
      key: 'tasks',
      label: 'Task Completed Count',
      count: metrics?.completedTasks.length ?? 0,
      icon: <CheckCircle2 size={18} />,
      accentBorder: 'border-amber-500/25 hover:border-amber-400/60',
      accentText: 'text-amber-400',
      accentBg: 'bg-amber-500/10 border-amber-500/25',
    },
    {
      key: 'referrals',
      label: 'Referrals Given',
      count: metrics?.referralsGiven.length ?? 0,
      icon: <Share2 size={18} />,
      accentBorder: 'border-[#E53935]/25 hover:border-[#E53935]/60',
      accentText: 'text-[#E53935]',
      accentBg: 'bg-[#E53935]/10 border-[#E53935]/25',
    },
    {
      key: 'one_to_ones',
      label: '1-to-1 Meetings',
      count: metrics?.oneToOneMeetings.length ?? 0,
      icon: <Users size={18} />,
      accentBorder: 'border-purple-500/25 hover:border-purple-400/60',
      accentText: 'text-purple-400',
      accentBg: 'bg-purple-500/10 border-purple-500/25',
    },
    {
      key: 'visitors',
      label: 'Visitors',
      count: metrics?.visitors.length ?? 0,
      icon: <UserPlus size={18} />,
      accentBorder: 'border-blue-500/25 hover:border-blue-400/60',
      accentText: 'text-blue-400',
      accentBg: 'bg-blue-500/10 border-blue-500/25',
    },
  ];

  const activeMetricMeta = activeMetric
    ? metricCards.find((m) => m.key === activeMetric) || null
    : null;

  return (
    <>
      {/* Popup 1: Selected Top Performer — ONLY the 4 requested performance metrics */}
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-5 bg-black/75 backdrop-blur-sm"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label={`${performer.name} performance details`}
      >
        <div
          className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-[#0B1220] border border-white/10 rounded-2xl shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-start justify-between gap-3 p-4 sm:p-6 border-b border-white/10">
            <div className="flex items-start gap-3 min-w-0">
              <span
                className={cn(
                  'px-2.5 py-1 rounded-lg text-xs font-black border shrink-0 mt-0.5',
                  rankBadgeStyle
                )}
              >
                #{performer.rank}
              </span>
              <div className="min-w-0">
                <h3 className="text-lg sm:text-xl font-black text-white leading-snug break-words">
                  {performer.name}
                </h3>
                <p className="text-xs font-semibold text-[#9CA3AF] mt-1 flex items-center gap-1.5 flex-wrap">
                  <Calendar size={12} className="shrink-0" />
                  <span>Week: {dateLabel}</span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close member details"
              className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-300 hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <X size={16} />
            </button>
          </div>

          {/* Body: Loading / Error / 4 Clickable Metrics */}
          <div className="p-4 sm:p-6">
            {loading ? (
              <div className="flex flex-col items-center justify-center py-12 gap-3 text-neutral-300">
                <Loader2 size={26} className="animate-spin text-amber-400" />
                <p className="text-xs font-semibold text-[#9CA3AF]">
                  Loading actual records for {performer.name}...
                </p>
              </div>
            ) : error ? (
              <div className="bg-red-500/10 border border-red-500/25 rounded-2xl p-6 text-center space-y-3">
                <AlertCircle size={26} className="text-red-400 mx-auto" />
                <p className="text-sm font-bold text-white">Unable to Load Member Metrics</p>
                <p className="text-xs text-red-200/80 break-words">{error}</p>
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-xs font-bold text-white cursor-pointer"
                >
                  <RefreshCw size={13} />
                  <span>Retry</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                {metricCards.map((card) => (
                  <button
                    key={card.key}
                    type="button"
                    onClick={() => setActiveMetric(card.key)}
                    className={cn(
                      'w-full text-left bg-[#111827] border rounded-2xl p-4 sm:p-5 transition-all cursor-pointer group flex items-center justify-between gap-4 min-h-[96px]',
                      card.accentBorder
                    )}
                  >
                    <div className="min-w-0">
                      <span className="text-[11px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                        {card.label}
                      </span>
                      <span
                        className={cn(
                          'text-3xl font-black mt-1.5 block tabular-nums group-hover:underline',
                          card.accentText
                        )}
                      >
                        {card.count}
                      </span>
                      <span className="text-[11px] font-semibold text-[#9CA3AF] mt-1 block">
                        Click to view records
                      </span>
                    </div>
                    <div
                      className={cn(
                        'w-11 h-11 rounded-xl border flex items-center justify-center shrink-0',
                        card.accentBg,
                        card.accentText
                      )}
                    >
                      {card.icon}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Popup 2: Separate Detailed Records Table Popup */}
      {activeMetric && activeMetricMeta && metrics && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-2.5 sm:p-5 bg-black/80 backdrop-blur-sm"
          onClick={() => setActiveMetric(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`${performer.name} ${activeMetricMeta.label} details`}
        >
          <div
            className="relative w-full max-w-4xl max-h-[90vh] flex flex-col bg-[#0B1220] border border-white/10 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header with Total Count at top */}
            <div className="flex flex-wrap items-start justify-between gap-3 p-4 sm:p-5 border-b border-white/10 shrink-0">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => setActiveMetric(null)}
                  aria-label="Back to member metrics"
                  className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-300 hover:text-white transition-colors cursor-pointer shrink-0 mt-0.5"
                >
                  <ArrowLeft size={16} />
                </button>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-base sm:text-lg font-black text-white leading-snug break-words">
                      {activeMetricMeta.label}
                    </h4>
                    <span
                      className={cn(
                        'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-black border tabular-nums',
                        activeMetricMeta.accentBg,
                        activeMetricMeta.accentText
                      )}
                    >
                      Total: {activeMetricMeta.count}
                    </span>
                  </div>
                  <p className="text-xs font-semibold text-[#9CA3AF] mt-1 break-words">
                    {performer.name} • Week: {dateLabel}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setActiveMetric(null)}
                aria-label="Close detailed table"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 hover:text-white transition-colors cursor-pointer shrink-0"
              >
                <X size={15} />
                <span className="hidden sm:inline">Close</span>
              </button>
            </div>

            {/* Table / Mobile Cards Content */}
            <div className="flex-1 overflow-y-auto p-3.5 sm:p-5">
              {activeMetricMeta.count === 0 ? (
                <div className="bg-[#111827] border border-white/5 rounded-2xl p-8 text-center space-y-2">
                  <p className="text-sm font-bold text-white">No Records Found</p>
                  <p className="text-xs font-semibold text-[#9CA3AF]">
                    No {activeMetricMeta.label.toLowerCase()} records were found for{' '}
                    {performer.name} during {dateLabel}.
                  </p>
                </div>
              ) : activeMetric === 'tasks' ? (
                <>
                  <div className="hidden md:block overflow-x-auto rounded-xl border border-white/10">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-[#111827] text-[11px] font-extrabold uppercase tracking-wider text-[#9CA3AF]">
                        <tr>
                          <th className="px-4 py-3 border-b border-white/10">Task Name</th>
                          <th className="px-4 py-3 border-b border-white/10">Task Description</th>
                          <th className="px-4 py-3 border-b border-white/10 whitespace-nowrap">Completion Date</th>
                          <th className="px-4 py-3 border-b border-white/10">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 text-xs">
                        {metrics.completedTasks.map((row) => (
                          <tr key={row.id} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-3 font-bold text-white">{row.taskName}</td>
                            <td className="px-4 py-3 text-neutral-300">{row.taskDescription}</td>
                            <td className="px-4 py-3 text-neutral-300 whitespace-nowrap">{row.completionDate}</td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span className={cn('px-2.5 py-0.5 rounded-full text-[10px] font-bold border', getStatusBadgeClasses(row.status))}>
                                {row.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="md:hidden space-y-2.5">
                    {metrics.completedTasks.map((row) => (
                      <div key={row.id} className="bg-[#111827] border border-white/10 rounded-xl p-3.5 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-bold text-white break-words">{row.taskName}</span>
                          <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0', getStatusBadgeClasses(row.status))}>
                            {row.status}
                          </span>
                        </div>
                        <p className="text-xs text-neutral-300 break-words">{row.taskDescription}</p>
                        <p className="text-[11px] font-semibold text-[#9CA3AF]">
                          Completion Date: <span className="text-neutral-200">{row.completionDate}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              ) : activeMetric === 'referrals' ? (
                <>
                  <div className="hidden md:block overflow-x-auto rounded-xl border border-white/10">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-[#111827] text-[11px] font-extrabold uppercase tracking-wider text-[#9CA3AF]">
                        <tr>
                          <th className="px-4 py-3 border-b border-white/10 whitespace-nowrap">Referral Date</th>
                          <th className="px-4 py-3 border-b border-white/10">Referred By</th>
                          <th className="px-4 py-3 border-b border-white/10">Referred To</th>
                          <th className="px-4 py-3 border-b border-white/10">Referral Description</th>
                          <th className="px-4 py-3 border-b border-white/10">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 text-xs">
                        {metrics.referralsGiven.map((row) => (
                          <tr key={row.id} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-3 text-neutral-300 whitespace-nowrap">{row.referralDate}</td>
                            <td className="px-4 py-3 font-semibold text-neutral-200">{row.referredBy}</td>
                            <td className="px-4 py-3 font-bold text-white">{row.referralGivenTo}</td>
                            <td className="px-4 py-3 text-neutral-300">{row.referralDescription}</td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span className={cn('px-2.5 py-0.5 rounded-full text-[10px] font-bold border', getStatusBadgeClasses(row.status))}>
                                {row.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="md:hidden space-y-2.5">
                    {metrics.referralsGiven.map((row) => (
                      <div key={row.id} className="bg-[#111827] border border-white/10 rounded-xl p-3.5 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-[11px] font-semibold text-[#9CA3AF]">
                              Referred By: <span className="text-neutral-200">{row.referredBy}</span>
                            </p>
                            <p className="text-sm font-bold text-white break-words">
                              Referred To: {row.referralGivenTo}
                            </p>
                          </div>
                          <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0', getStatusBadgeClasses(row.status))}>
                            {row.status}
                          </span>
                        </div>
                        <p className="text-xs text-neutral-300 break-words">{row.referralDescription}</p>
                        <p className="text-[11px] font-semibold text-[#9CA3AF]">
                          Referral Date: <span className="text-neutral-200">{row.referralDate}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              ) : activeMetric === 'one_to_ones' ? (
                <>
                  <div className="hidden md:block overflow-x-auto rounded-xl border border-white/10">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-[#111827] text-[11px] font-extrabold uppercase tracking-wider text-[#9CA3AF]">
                        <tr>
                          <th className="px-4 py-3 border-b border-white/10 whitespace-nowrap">Meeting Date</th>
                          <th className="px-4 py-3 border-b border-white/10">Member Name</th>
                          <th className="px-4 py-3 border-b border-white/10">Meeting Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 text-xs">
                        {metrics.oneToOneMeetings.map((row) => (
                          <tr key={row.id} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-3 text-neutral-300 whitespace-nowrap">{row.meetingDate}</td>
                            <td className="px-4 py-3 font-bold text-white">{row.memberName}</td>
                            <td className="px-4 py-3 text-neutral-300">{row.meetingDetails}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="md:hidden space-y-2.5">
                    {metrics.oneToOneMeetings.map((row) => (
                      <div key={row.id} className="bg-[#111827] border border-white/10 rounded-xl p-3.5 space-y-1.5">
                        <span className="text-sm font-bold text-white block break-words">{row.memberName}</span>
                        <p className="text-xs text-neutral-300 break-words">{row.meetingDetails}</p>
                        <p className="text-[11px] font-semibold text-[#9CA3AF]">
                          Meeting Date: <span className="text-neutral-200">{row.meetingDate}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="hidden md:block overflow-x-auto rounded-xl border border-white/10">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-[#111827] text-[11px] font-extrabold uppercase tracking-wider text-[#9CA3AF]">
                        <tr>
                          <th className="px-4 py-3 border-b border-white/10">Visitor Name</th>
                          <th className="px-4 py-3 border-b border-white/10 whitespace-nowrap">Meeting Date</th>
                          <th className="px-4 py-3 border-b border-white/10">Visitor Details</th>
                          <th className="px-4 py-3 border-b border-white/10">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 text-xs">
                        {metrics.visitors.map((row) => (
                          <tr key={row.id} className="hover:bg-white/[0.02]">
                            <td className="px-4 py-3 font-bold text-white">{row.visitorName}</td>
                            <td className="px-4 py-3 text-neutral-300 whitespace-nowrap">{row.meetingDate}</td>
                            <td className="px-4 py-3 text-neutral-300">{row.visitorDetails}</td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span className={cn('px-2.5 py-0.5 rounded-full text-[10px] font-bold border', getStatusBadgeClasses(row.status))}>
                                {row.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="md:hidden space-y-2.5">
                    {metrics.visitors.map((row) => (
                      <div key={row.id} className="bg-[#111827] border border-white/10 rounded-xl p-3.5 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-bold text-white break-words">{row.visitorName}</span>
                          <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0', getStatusBadgeClasses(row.status))}>
                            {row.status}
                          </span>
                        </div>
                        <p className="text-xs text-neutral-300 break-words">{row.visitorDetails}</p>
                        <p className="text-[11px] font-semibold text-[#9CA3AF]">
                          Meeting Date: <span className="text-neutral-200">{row.meetingDate}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
