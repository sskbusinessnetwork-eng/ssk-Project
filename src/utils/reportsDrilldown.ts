import { isNormalReferral } from '../types';
import {
  assignCompetitionRanks,
  isExcludedAdminMember,
  resolveMemberCompanyAndCategory,
} from './adminExclusion';
import { getCleanFullName, getDisplayPosition } from './authUtils';
import { parseSafeDate, safeFormat as format } from './dateUtils';
import {
  calculateMemberGrowthScoreData,
  WorkspaceTask,
} from './growthScore';
import { formatDateDDMMYYYY, isMemberActive } from './memberStatus';
import { isMeetingCancelled, isSameMeetingDate } from './recurringMeetingUtils';
import { deduplicateSlips } from './deduplicateSlips';
import {
  deduplicateGuests,
  deduplicateReferrals,
  formatReferralReference,
  isDeletedOrArchivedUser,
  resolveSlipAmount,
} from './referralAnalytics';

export type PerformanceMetricTabKey =
  | 'present'
  | 'absent'
  | 'guests'
  | 'meetings'
  | 'referrals'
  | 'business_given'
  | 'visitors'
  | 'one_to_ones'
  | 'testimonials'
  | 'tasks';

export interface PerformanceDetailRecord {
  id: string;
  memberId: string;
  memberName: string;
  companyName: string;
  businessCategory: string;
  chapterName: string;
  directionStatus: string;
  details: string;
  visitorDetails?: string;
  referralDetails?: string;
  dateStr: string;
  rawDateMs: number;
  status: string;
  amount: number | null;
  performancePeriod: string;
}

export interface PerformanceDetailTab {
  key: PerformanceMetricTabKey;
  label: string;
  count: number;
  totalAmount?: number | null;
}

export interface PerformanceDetailDataset {
  key: string;
  activeTab: PerformanceMetricTabKey;
  title: string;
  subtitle: string;
  performancePeriod: string;
  records: PerformanceDetailRecord[];
  totalCount: number;
  totalAmount: number | null;
  showAmountColumn: boolean;
  showTotalAmount: boolean;
  showDirectionColumn: boolean;
  memberColumnLabel: string;
  detailsColumnLabel: string;
  selectedMemberFilterName?: string | null;
  tabs?: PerformanceDetailTab[];
}

export interface ContributorHelpersContext {
  loggedInChapterId: string;
  loggedInChapterObj?: any;
  chapters: any[];
  usersByIdMap: Map<string, any>;
  allUsersByIdMap?: Map<string, any>;
  chaptersByIdMap: Map<string, any>;
  scopedChapterMembers: any[];
  scopedChapterMemberIdsSet: Set<string>;
  resolveUserChapterId: (u?: any) => string;
  resolveMeetingChapterId: (m: any) => string;
  resolveMemberName: (id?: string | null, fallback?: string) => string;
  isVisitorConfirmedPresent: (g: any, meeting?: any) => boolean;
}

export function formatINR(amount: number | null | undefined): string {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return '₹0';
  return `₹${Math.round(num).toLocaleString('en-IN')}`;
}

function formatRecordDateDMY(rawDate: any): { dateStr: string; rawDateMs: number } {
  if (!rawDate) return { dateStr: 'N/A', rawDateMs: 0 };
  const parsed = parseSafeDate(rawDate);
  const dmy = formatDateDDMMYYYY(rawDate, '');
  if (parsed) {
    return {
      dateStr: dmy || format(parsed, 'dd-MM-yyyy'),
      rawDateMs: parsed.getTime(),
    };
  }
  return {
    dateStr: dmy || String(rawDate).trim() || 'N/A',
    rawDateMs: 0,
  };
}

function resolveChapterLabelFromId(
  chapterId: string,
  chaptersByIdMap: Map<string, any>,
  fallback: string = 'Not Available'
): string {
  if (chapterId && chaptersByIdMap.has(chapterId)) {
    const ch = chaptersByIdMap.get(chapterId);
    const name = String(ch?.name || ch?.chapter_name || ch?.chapterName || '').trim();
    if (name) return name;
  }
  return fallback;
}

function resolveMemberSnapshot(
  rawUserId: string,
  ctx: ContributorHelpersContext,
  fallbackName: string = 'Unavailable Member',
  fallbackChapterName: string = 'Not Available'
) {
  const cleanId = String(rawUserId || '').trim();
  const u = cleanId
    ? ctx.usersByIdMap.get(cleanId) || ctx.allUsersByIdMap?.get(cleanId)
    : undefined;
  const canonicalId = u ? String(u.uid || u.id || cleanId).trim() : cleanId;
  const name = u
    ? (() => {
        const clean = getCleanFullName(u.name || u.full_name || u.displayName || '');
        if (clean && !['member', 'unknown member', 'unknown'].includes(clean.toLowerCase())) {
          return isDeletedOrArchivedUser(u) ? `${clean} (Unavailable)` : clean;
        }
        return isDeletedOrArchivedUser(u) ? 'Unavailable Member' : ctx.resolveMemberName(cleanId, fallbackName);
      })()
    : ctx.resolveMemberName(cleanId, fallbackName);
  const { companyName, businessCategory } = resolveMemberCompanyAndCategory(u);
  const resolvedChapId = u ? ctx.resolveUserChapterId(u) : '';
  const explicitChapName = String(u?.chapterName || u?.chapter_name || '').trim();
  const chapterName = resolveChapterLabelFromId(
    resolvedChapId,
    ctx.chaptersByIdMap,
    explicitChapName || fallbackChapterName
  );
  return {
    user: u,
    canonicalId,
    name,
    companyName,
    businessCategory,
    chapterName,
  };
}

export function extractGuestInviterId(g: any): string {
  return String(
    g?.invited_by_user_id ||
      g?.invitedByUserId ||
      g?.invited_by ||
      g?.invitedBy ||
      g?.createdBy ||
      g?.created_by ||
      g?.inviterId ||
      g?.inviter_id ||
      g?.user_id ||
      g?.memberId ||
      g?.member_id ||
      ''
  ).trim();
}

export function computeMeetingSummaryWithRecords(params: {
  ctx: ContributorHelpersContext;
  meetings: any[];
  guestInvitations: any[];
  rangeStart: Date | null;
  rangeEnd: Date | null;
  rangeLabel: string;
  isInvalid: boolean;
}) {
  const { ctx, meetings, guestInvitations, rangeStart, rangeEnd, rangeLabel, isInvalid } = params;

  const empty = {
    presentCount: 0,
    absentCount: 0,
    totalMeetings: 0,
    guestCount: 0,
    presentRecords: [] as PerformanceDetailRecord[],
    absentRecords: [] as PerformanceDetailRecord[],
    guestRecords: [] as PerformanceDetailRecord[],
    meetingRecords: [] as PerformanceDetailRecord[],
  };

  if (!ctx.loggedInChapterId || isInvalid || !rangeStart || !rangeEnd) {
    return empty;
  }

  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  const chapterFallback = resolveChapterLabelFromId(
    ctx.loggedInChapterId,
    ctx.chaptersByIdMap,
    'Chapter'
  );

  const isDateInSummaryRange = (val: any): boolean => {
    if (!val) return false;
    const parsed = parseSafeDate(val);
    if (!parsed) return false;
    const ms = parsed.getTime();
    return ms >= rangeStartMs && ms <= rangeEndMs;
  };

  const filteredMeetings = meetings
    .filter((m) => {
      if (isMeetingCancelled(m)) return false;
      const meetingChapId = ctx.resolveMeetingChapterId(m);
      if (!meetingChapId || meetingChapId !== ctx.loggedInChapterId) return false;
      const rawDateVal = m.date || m.meeting_date || m.createdAt || m.created_at;
      return isDateInSummaryRange(rawDateVal);
    })
    .sort((a, b) => {
      const da = parseSafeDate(a.date || a.meeting_date || a.createdAt || a.created_at)?.getTime() || 0;
      const db = parseSafeDate(b.date || b.meeting_date || b.createdAt || b.created_at)?.getTime() || 0;
      return db - da;
    });

  let totalPresentCount = 0;
  let totalAbsentCount = 0;
  const presentRecords: PerformanceDetailRecord[] = [];
  const absentRecords: PerformanceDetailRecord[] = [];
  const meetingRecords: PerformanceDetailRecord[] = [];

  filteredMeetings.forEach((m) => {
    const rawMeetingDate = m.date || m.meeting_date || m.createdAt || m.created_at;
    const { dateStr, rawDateMs } = formatRecordDateDMY(rawMeetingDate);
    const meetingTitle = String(m.title || m.topic || `${chapterFallback} Meeting`).trim();
    const venue = String(m.location || m.venue || '').trim();
    const timeStr = String(m.time || '').trim();

    let mPresent = 0;
    let mAbsent = 0;
    let mFees = 0;

    if (m.attendance && typeof m.attendance === 'object') {
      Object.entries(m.attendance).forEach(([memberId, rawStatus]) => {
        if (!rawStatus) return;
        const cleanMemberId = String(memberId).trim();
        const knownUser = ctx.usersByIdMap.get(cleanMemberId);
        if (knownUser && isExcludedAdminMember(knownUser, ctx.chapters)) return;
        if (!ctx.scopedChapterMemberIdsSet.has(cleanMemberId)) return;

        const snap = resolveMemberSnapshot(cleanMemberId, ctx, 'Member', chapterFallback);
        const rawFee =
          m.amountCollected?.[cleanMemberId] ??
          m.amount_collected?.[cleanMemberId] ??
          0;
        const feeVal = Number(rawFee) || 0;
        if (feeVal > 0) mFees += feeVal;

        const s = String(rawStatus).trim().toUpperCase();
        const prettyStatus =
          s === 'YES'
            ? 'Present'
            : s === 'NO'
              ? 'Absent'
              : s.charAt(0) + s.slice(1).toLowerCase();

        const rec: PerformanceDetailRecord = {
          id: `${m.id}_${cleanMemberId}_${s}`,
          memberId: snap.canonicalId,
          memberName: snap.name,
          companyName: snap.companyName,
          businessCategory: snap.businessCategory,
          chapterName: snap.chapterName,
          directionStatus: 'Attendance',
          details: [
            `Meeting: ${meetingTitle}`,
            venue ? `Venue: ${venue}` : '',
            timeStr ? `Time: ${timeStr}` : '',
          ]
            .filter(Boolean)
            .join(' • '),
          dateStr,
          rawDateMs,
          status: prettyStatus,
          amount: feeVal > 0 ? feeVal : null,
          performancePeriod: rangeLabel,
        };

        if (['PRESENT', 'YES', 'SUBSTITUTE', 'LATE'].includes(s)) {
          totalPresentCount++;
          mPresent++;
          presentRecords.push(rec);
        } else if (['ABSENT', 'NO', 'MEDICAL'].includes(s)) {
          totalAbsentCount++;
          mAbsent++;
          absentRecords.push(rec);
        }
      });
    }

    const hostId = String(m.adminId || m.admin_id || m.host_id || m.created_by || '').trim();
    const hostSnap = hostId
      ? resolveMemberSnapshot(hostId, ctx, `${chapterFallback} Organizer`, chapterFallback)
      : {
          canonicalId: '',
          name: `${chapterFallback} Meeting`,
          companyName: chapterFallback,
          businessCategory: 'Chapter Meeting',
          chapterName: chapterFallback,
        };
    const isCompleted =
      m.status === 'COMPLETED' || m.isCompleted === true || m.isCompleted === 'true';

    meetingRecords.push({
      id: String(m.id),
      memberId: hostSnap.canonicalId,
      memberName: hostSnap.name,
      companyName: hostSnap.companyName,
      businessCategory: hostSnap.businessCategory,
      chapterName: chapterFallback,
      directionStatus: 'Chapter Meeting',
      details: [
        meetingTitle,
        timeStr ? `Time: ${timeStr}` : '',
        venue ? `Venue: ${venue}` : '',
        `Marked: ${mPresent} Present, ${mAbsent} Absent`,
      ]
        .filter(Boolean)
        .join(' • '),
      dateStr: timeStr ? `${dateStr} (${timeStr})` : dateStr,
      rawDateMs,
      status: isCompleted ? 'Completed' : String(m.status || 'Scheduled'),
      amount: mFees > 0 ? mFees : null,
      performancePeriod: rangeLabel,
    });
  });

  // Guests marked as Present
  const chapterMeetings = meetings.filter(
    (m) => !isMeetingCancelled(m) && ctx.resolveMeetingChapterId(m) === ctx.loggedInChapterId
  );
  const chapterMeetingsByIdMap = new Map<string, any>();
  chapterMeetings.forEach((m) => {
    if (m && m.id) chapterMeetingsByIdMap.set(String(m.id).trim(), m);
  });

  const allMeetingsByIdMap = new Map<string, any>();
  meetings.forEach((m) => {
    if (m && m.id) allMeetingsByIdMap.set(String(m.id).trim(), m);
  });

  let guestCount = 0;
  const countedGuestKeys = new Set<string>();
  const guestRecords: PerformanceDetailRecord[] = [];
  const chapAdminId = ctx.loggedInChapterObj?.chapter_admin_id
    ? String(ctx.loggedInChapterObj.chapter_admin_id).trim()
    : '';

  guestInvitations.forEach((g, idx) => {
    if (!g) return;

    const rawMeetingId = String(g.meeting_id || g.meetingId || '').trim();
    const guestMeetingDateRaw = g.meeting_date || g.meetingDate || g.date;

    const anyMatchedMeeting = rawMeetingId ? allMeetingsByIdMap.get(rawMeetingId) : undefined;
    if (anyMatchedMeeting) {
      if (isMeetingCancelled(anyMatchedMeeting)) return;
      const anyMeetingChapId = ctx.resolveMeetingChapterId(anyMatchedMeeting);
      if (anyMeetingChapId && anyMeetingChapId !== ctx.loggedInChapterId) return;
    }

    const gChapRaw = String(
      g.chapter_id || g.invited_by_chapter || g.invitedByChapter || g.chapterId || ''
    ).trim();

    if (gChapRaw && gChapRaw !== ctx.loggedInChapterId && (!chapAdminId || gChapRaw !== chapAdminId)) {
      const chapUser = ctx.usersByIdMap.get(gChapRaw);
      const resolvedFromChapRaw = chapUser ? ctx.resolveUserChapterId(chapUser) : '';
      if (resolvedFromChapRaw !== ctx.loggedInChapterId) return;
    }

    const rawInviterId = extractGuestInviterId(g);

    let matchedMeeting = rawMeetingId ? chapterMeetingsByIdMap.get(rawMeetingId) : undefined;
    if (!matchedMeeting && guestMeetingDateRaw) {
      matchedMeeting = chapterMeetings.find((m) => {
        const mDateRaw = m.date || m.meeting_date;
        return mDateRaw && isSameMeetingDate(mDateRaw, guestMeetingDateRaw);
      });
    }

    const isExplicitlyInChapter =
      Boolean(matchedMeeting) ||
      (gChapRaw !== '' &&
        (gChapRaw === ctx.loggedInChapterId ||
          (chapAdminId !== '' && gChapRaw === chapAdminId) ||
          (ctx.usersByIdMap.has(gChapRaw) &&
            ctx.resolveUserChapterId(ctx.usersByIdMap.get(gChapRaw)) === ctx.loggedInChapterId))) ||
      (rawInviterId !== '' &&
        (ctx.scopedChapterMemberIdsSet.has(rawInviterId) ||
          (ctx.usersByIdMap.has(rawInviterId) &&
            ctx.resolveUserChapterId(ctx.usersByIdMap.get(rawInviterId)) === ctx.loggedInChapterId)));

    if (!isExplicitlyInChapter) return;

    let dateToCheck: any;
    if (matchedMeeting) {
      if (isMeetingCancelled(matchedMeeting)) return;
      dateToCheck =
        matchedMeeting.date ||
        matchedMeeting.meeting_date ||
        guestMeetingDateRaw ||
        matchedMeeting.createdAt ||
        matchedMeeting.created_at;
      if (!isDateInSummaryRange(dateToCheck)) return;
      if (!ctx.isVisitorConfirmedPresent(g, matchedMeeting)) return;
    } else {
      dateToCheck =
        guestMeetingDateRaw ||
        g.attendance_updated_at ||
        g.updated_at ||
        g.createdAt ||
        g.created_at;
      if (!isDateInSummaryRange(dateToCheck)) return;
      if (!ctx.isVisitorConfirmedPresent(g, undefined)) return;
    }

    const guestPhoneNorm = String(g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || '')
      .replace(/\D/g, '')
      .slice(-10);
    const guestNameNorm = String(g.guest_name || g.guestName || g.name || '').trim().toLowerCase();
    const guestIdentity = guestPhoneNorm || guestNameNorm;
    const uniqueKey = matchedMeeting
      ? guestIdentity
        ? `${matchedMeeting.id}_${guestIdentity}`
        : g.id
        ? `${matchedMeeting.id}_${String(g.id)}`
        : `${matchedMeeting.id}_${rawInviterId}_${idx}`
      : guestIdentity
      ? `${dateToCheck}_${guestIdentity}`
      : String(g.id || `${dateToCheck}_${rawInviterId}_${idx}`);

    if (countedGuestKeys.has(uniqueKey)) return;
    countedGuestKeys.add(uniqueKey);
    guestCount += 1;

    const inviterSnap = resolveMemberSnapshot(
      rawInviterId,
      ctx,
      g.invited_by_name || g.inviterName || 'Chapter Member',
      chapterFallback
    );
    const guestName = String(g.guest_name || g.guestName || g.name || 'Visitor').trim();
    const guestPhone = String(
      g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || ''
    ).trim();
    const guestBiz = String(g.guest_business || g.business_category || g.guestBusiness || '').trim();
    const meetingTitle = String(
      matchedMeeting?.title || matchedMeeting?.topic || g.meeting_title || 'Chapter Meeting'
    ).trim();
    const { dateStr, rawDateMs } = formatRecordDateDMY(dateToCheck);
    const visitorDetails = [
      `Visitor: ${guestName}${guestPhone ? ` (${guestPhone})` : ''}`,
      guestBiz ? `Category: ${guestBiz}` : '',
      `Meeting: ${meetingTitle}`,
    ]
      .filter(Boolean)
      .join(' • ');

    guestRecords.push({
      id: String(g.id || `summary-guest-${idx}`),
      memberId: inviterSnap.canonicalId,
      memberName: inviterSnap.name,
      companyName: inviterSnap.companyName,
      businessCategory: inviterSnap.businessCategory,
      chapterName: inviterSnap.chapterName,
      directionStatus: 'Present Visitor',
      details: visitorDetails,
      visitorDetails,
      dateStr,
      rawDateMs,
      status: 'Present',
      amount: null,
      performancePeriod: rangeLabel,
    });
  });

  guestRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  return {
    presentCount: totalPresentCount,
    absentCount: totalAbsentCount,
    totalMeetings: filteredMeetings.length,
    guestCount,
    presentRecords,
    absentRecords,
    guestRecords,
    meetingRecords,
  };
}

export function computeContributorsWithRecords(params: {
  ctx: ContributorHelpersContext;
  referrals: any[];
  thankYouSlips: any[];
  meetings: any[];
  guestInvitations: any[];
  selectedAssociateId: string;
  rangeStart: Date | null;
  rangeEnd: Date | null;
  rangeLabel: string;
  isInvalid: boolean;
}) {
  const {
    ctx,
    referrals,
    thankYouSlips,
    meetings,
    guestInvitations,
    selectedAssociateId,
    rangeStart,
    rangeEnd,
    rangeLabel,
    isInvalid,
  } = params;

  const emptyResult = {
    topReferrals: [] as Array<{
      memberId: string;
      name: string;
      companyName: string;
      businessCategory: string;
      count: number;
      rank: number;
    }>,
    topBusinessGiven: [] as Array<{
      memberId: string;
      name: string;
      companyName: string;
      businessCategory: string;
      amount: number;
      count: number;
      rank: number;
    }>,
    topVisitors: [] as Array<{
      memberId: string;
      name: string;
      companyName: string;
      businessCategory: string;
      count: number;
      rank: number;
    }>,
    allMemberContributions: [] as Array<{
      rank: number;
      memberId: string;
      name: string;
      companyName: string;
      businessCategory: string;
      referralsCount: number;
      slipsCount: number;
      contributionAmount: number;
      visitorsCount: number;
      latestDate: string;
    }>,
    contributionTransactions: [] as Array<{
      id: string;
      date: string;
      dateMs: number;
      memberId: string;
      memberName: string;
      companyName: string;
      businessCategory: string;
      receivedByName: string;
      referralId: string;
      amount: number;
    }>,
    referralRecords: [] as PerformanceDetailRecord[],
    businessSlipRecords: [] as PerformanceDetailRecord[],
    visitorRecords: [] as PerformanceDetailRecord[],
    totals: {
      totalMembers: 0,
      totalReferrals: 0,
      totalSlips: 0,
      totalAmount: 0,
      totalVisitors: 0,
    },
  };

  if (!ctx.loggedInChapterId || isInvalid || !rangeStart || !rangeEnd) {
    return emptyResult;
  }

  const startMs = rangeStart.getTime();
  const endMs = rangeEnd.getTime();
  const chapterFallback = resolveChapterLabelFromId(
    ctx.loggedInChapterId,
    ctx.chaptersByIdMap,
    'Chapter'
  );

  const allowedChapterMemberIds = new Set<string>();
  const eligibleMembersByCanonicalId = new Map<string, any>();
  ctx.scopedChapterMembers.forEach((u) => {
    if (isExcludedAdminMember(u, ctx.chapters)) return;
    const canonical = String(u.uid || u.id || '').trim();
    if (u.id) allowedChapterMemberIds.add(String(u.id).trim());
    if (u.uid) allowedChapterMemberIds.add(String(u.uid).trim());
    if (canonical && !eligibleMembersByCanonicalId.has(canonical)) {
      eligibleMembersByCanonicalId.set(canonical, u);
    }
  });

  const getMemberMeta = (memberId: string) => {
    const u = eligibleMembersByCanonicalId.get(memberId) || ctx.usersByIdMap.get(memberId);
    const { companyName, businessCategory } = resolveMemberCompanyAndCategory(u);
    return {
      name: ctx.resolveMemberName(memberId),
      companyName,
      businessCategory,
      chapterName: resolveChapterLabelFromId(
        ctx.loggedInChapterId,
        ctx.chaptersByIdMap,
        String(u?.chapterName || u?.chapter_name || chapterFallback)
      ),
    };
  };

  const isDateInSelectedRange = (val: any): boolean => {
    if (!val) return false;
    const d = parseSafeDate(val);
    if (!d) return false;
    const t = d.getTime();
    return t >= startMs && t <= endMs;
  };

  const getCanonicalChapterMemberId = (rawId: string): string | null => {
    if (!rawId) return null;
    const trimmed = String(rawId).trim();
    if (!trimmed) return null;
    const u = ctx.usersByIdMap.get(trimmed);
    if (u) {
      if (isExcludedAdminMember(u, ctx.chapters)) return null;
      const canonical = String(u.uid || u.id).trim();
      if (!allowedChapterMemberIds.has(canonical) && !allowedChapterMemberIds.has(trimmed)) {
        return null;
      }
      return canonical;
    }
    return allowedChapterMemberIds.has(trimmed) ? trimmed : null;
  };

  const referralCountsMap = new Map<string, number>();
  const latestDateMap = new Map<string, number>();
  const referralRecords: PerformanceDetailRecord[] = [];
  const countedReferralIds = new Set<string>();

  const recordLatestDate = (memberId: string, rawDate: any) => {
    const parsed = parseSafeDate(rawDate);
    if (!parsed) return;
    const ms = parsed.getTime();
    const prev = latestDateMap.get(memberId) || 0;
    if (ms > prev) latestDateMap.set(memberId, ms);
  };

  const dedupedReferrals = deduplicateReferrals(referrals);
  const dedupedSlips = deduplicateSlips(thankYouSlips);

  dedupedReferrals.forEach((r, idx) => {
    if (!isNormalReferral(r)) return;
    const rDate = r.createdAt || r.created_at || r.date;
    if (!isDateInSelectedRange(rDate)) return;

    const senderRawId = String(r.fromUserId || r.from_user_id || r.sender_id || '');
    const memberId = getCanonicalChapterMemberId(senderRawId);
    if (!memberId) return;

    const dedupeKey = String(r.id || `${memberId}_${rDate}_${idx}`);
    if (countedReferralIds.has(dedupeKey)) return;
    countedReferralIds.add(dedupeKey);

    referralCountsMap.set(memberId, (referralCountsMap.get(memberId) || 0) + 1);
    recordLatestDate(memberId, rDate);

    if (selectedAssociateId === 'ALL' || memberId === selectedAssociateId) {
      const meta = getMemberMeta(memberId);
      const receiverRawId = String(r.toUserId || r.to_user_id || r.receiver_id || '').trim();
      const receiverName = receiverRawId
        ? ctx.resolveMemberName(receiverRawId, r.receiverName || r.receiver_name || 'Unavailable Member')
        : String(r.receiverName || r.receiver_name || 'Unavailable Member');
      const leadName = String(r.contact_name || r.contactName || r.customer_name || 'N/A').trim();
      const leadPhone = String(r.contact_phone || r.contactPhone || r.customer_mobile || '').trim();
      const req = String(r.business_requirement || r.requirement || '').trim();
      const refCode = formatReferralReference(String(r.id || ''));
      const refAmt = Number(r.business_amount || r.businessAmount || 0);
      const { dateStr, rawDateMs } = formatRecordDateDMY(rDate);
      const details = [
        `Referred By: ${meta.name}`,
        `Referred To: ${receiverName}`,
        `Lead: ${leadName}${leadPhone ? ` (${leadPhone})` : ''}`,
        req ? `Req: ${req}` : '',
        refCode !== 'N/A' ? `Ref: ${refCode}` : '',
      ]
        .filter(Boolean)
        .join(' • ');

      referralRecords.push({
        id: dedupeKey,
        memberId,
        memberName: meta.name,
        companyName: meta.companyName,
        businessCategory: meta.businessCategory,
        chapterName: meta.chapterName,
        directionStatus: 'Given',
        details,
        referralDetails: details,
        dateStr,
        rawDateMs,
        status: String(r.status || 'NEW').trim(),
        amount: Number.isFinite(refAmt) && refAmt > 0 ? refAmt : null,
        performancePeriod: rangeLabel,
      });
    }
  });

  referralRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  const allReferralSorted = Array.from(referralCountsMap.entries())
    .filter(([, count]) => count > 0)
    .map(([memberId, count]) => {
      const meta = getMemberMeta(memberId);
      return {
        memberId,
        name: meta.name,
        companyName: meta.companyName,
        businessCategory: meta.businessCategory,
        count,
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const allReferralRanked = assignCompetitionRanks(allReferralSorted, (item) => item.count);

  const referralsByIdMap = new Map<string, any>();
  referrals.forEach((r) => {
    if (r?.id) referralsByIdMap.set(String(r.id).trim().toLowerCase(), r);
  });

  const businessGivenMap = new Map<string, { amount: number; count: number }>();
  const contributionTransactions: typeof emptyResult.contributionTransactions = [];
  const businessSlipRecords: PerformanceDetailRecord[] = [];
  const countedSlipIds = new Set<string>();

  dedupedSlips.forEach((s, idx) => {
    const sDate = s.createdAt || s.created_at || s.date;
    if (!isDateInSelectedRange(sDate)) return;

    const refId = String(s.referralId || s.referral_id || '').trim().toLowerCase();
    const linkedRef = refId ? referralsByIdMap.get(refId) : undefined;

    const rawGiverId = linkedRef
      ? String(linkedRef.fromUserId || linkedRef.from_user_id || linkedRef.sender_id || '')
      : String(s.toUserId || s.to_user_id || s.receiver_id || '');

    const memberId = getCanonicalChapterMemberId(rawGiverId);
    if (!memberId) return;

    const amount = resolveSlipAmount(s, linkedRef);
    if (amount <= 0) return;

    const slipKey = String(s.id || `${memberId}_${sDate}_${amount}_${idx}`);
    if (countedSlipIds.has(slipKey)) return;
    countedSlipIds.add(slipKey);

    const prev = businessGivenMap.get(memberId) || { amount: 0, count: 0 };
    businessGivenMap.set(memberId, {
      amount: prev.amount + amount,
      count: prev.count + 1,
    });
    recordLatestDate(memberId, sDate);

    if (selectedAssociateId === 'ALL' || memberId === selectedAssociateId) {
      const meta = getMemberMeta(memberId);
      const receiverRawId = linkedRef
        ? String(linkedRef.toUserId || linkedRef.to_user_id || linkedRef.receiver_id || '')
        : String(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || '');
      const receivedByName = receiverRawId
        ? ctx.resolveMemberName(
            receiverRawId,
            linkedRef?.receiverName || linkedRef?.receiver_name || s.fromUserName || s.sender_name || 'Unavailable Member'
          )
        : 'Unavailable Member';
      const slipGivenById = String(
        s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || linkedRef?.toUserId || linkedRef?.to_user_id || linkedRef?.receiver_id || ''
      ).trim();
      const slipReceivedById = String(
        s.toUserId || s.to_user_id || s.receiver_id || linkedRef?.fromUserId || linkedRef?.from_user_id || linkedRef?.sender_id || ''
      ).trim();
      const tysGivenByName = slipGivenById
        ? ctx.resolveMemberName(
            slipGivenById,
            s.fromUserName || s.sender_name || linkedRef?.receiverName || linkedRef?.receiver_name || 'Unavailable Member'
          )
        : 'Unavailable Member';
      const tysReceivedByName = slipReceivedById
        ? ctx.resolveMemberName(
            slipReceivedById,
            s.toUserName || s.receiver_name || linkedRef?.senderName || linkedRef?.sender_name || 'Unavailable Member'
          )
        : 'Unavailable Member';
      const parsedSlipDate = parseSafeDate(sDate);
      const { dateStr, rawDateMs } = formatRecordDateDMY(sDate);
      const customerName = String(
        s.customer_name ||
          s.customerName ||
          s.contact_name ||
          linkedRef?.contact_name ||
          linkedRef?.contactName ||
          linkedRef?.customer_name ||
          'Client'
      ).trim();
      const desc = String(
        s.business_requirement ||
          s.businessRequirement ||
          s.requirement ||
          linkedRef?.business_requirement ||
          linkedRef?.requirement ||
          s.notes ||
          s.thank_you_message ||
          ''
      ).trim();
      const refCode = formatReferralReference(refId);

      contributionTransactions.push({
        id: slipKey,
        date: parsedSlipDate ? format(parsedSlipDate, 'dd MMM yyyy') : String(sDate || 'N/A'),
        dateMs: parsedSlipDate ? parsedSlipDate.getTime() : 0,
        memberId,
        memberName: meta.name,
        companyName: meta.companyName,
        businessCategory: meta.businessCategory,
        receivedByName,
        referralId: refId || 'Direct',
        amount,
      });

      const details = [
        `Given By (TYS): ${tysGivenByName}`,
        `Received By (TYS): ${tysReceivedByName}`,
        `Customer: ${customerName}`,
        refCode !== 'N/A' ? `Ref: ${refCode}` : '',
        desc || '',
      ]
        .filter(Boolean)
        .join(' • ');

      businessSlipRecords.push({
        id: slipKey,
        memberId,
        memberName: meta.name,
        companyName: meta.companyName,
        businessCategory: meta.businessCategory,
        chapterName: meta.chapterName,
        directionStatus: 'Business Given',
        details,
        referralDetails: details,
        dateStr,
        rawDateMs,
        status: String(linkedRef?.status || s.status || 'Completed').trim(),
        amount,
        performancePeriod: rangeLabel,
      });
    }
  });

  contributionTransactions.sort((a, b) => b.dateMs - a.dateMs || b.amount - a.amount);
  businessSlipRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || (b.amount || 0) - (a.amount || 0));

  const allBusinessSorted = Array.from(businessGivenMap.entries())
    .filter(([, data]) => data.amount > 0)
    .map(([memberId, data]) => {
      const meta = getMemberMeta(memberId);
      return {
        memberId,
        name: meta.name,
        companyName: meta.companyName,
        businessCategory: meta.businessCategory,
        amount: data.amount,
        count: data.count,
      };
    })
    .sort((a, b) => b.amount - a.amount || b.count - a.count || a.name.localeCompare(b.name));

  const allBusinessRanked = assignCompetitionRanks(allBusinessSorted, (item) =>
    Math.round(item.amount * 100)
  );

  // Visitors Got In
  const chapterMeetings = meetings.filter(
    (m) => !isMeetingCancelled(m) && ctx.resolveMeetingChapterId(m) === ctx.loggedInChapterId
  );
  const chapterMeetingsByIdMap = new Map<string, any>();
  chapterMeetings.forEach((m) => {
    if (m && m.id) chapterMeetingsByIdMap.set(String(m.id).trim(), m);
  });

  const visitorCountsMap = new Map<string, number>();
  const countedVisitorKeys = new Set<string>();
  const visitorRecords: PerformanceDetailRecord[] = [];

  guestInvitations.forEach((g, idx) => {
    if (!g) return;

    const gChapRaw = String(
      g.chapter_id || g.invited_by_chapter || g.invitedByChapter || g.chapterId || ''
    ).trim();
    if (gChapRaw && gChapRaw !== ctx.loggedInChapterId) {
      const chapAdminId = ctx.loggedInChapterObj?.chapter_admin_id
        ? String(ctx.loggedInChapterObj.chapter_admin_id).trim()
        : '';
      if (!chapAdminId || gChapRaw !== chapAdminId) return;
    }

    const rawInviterId = extractGuestInviterId(g);
    const memberId = getCanonicalChapterMemberId(rawInviterId);
    if (!memberId) return;

    const rawMeetingId = String(g.meeting_id || g.meetingId || '').trim();
    const guestMeetingDateRaw = g.meeting_date || g.meetingDate || g.date;

    let matchedMeeting = rawMeetingId ? chapterMeetingsByIdMap.get(rawMeetingId) : undefined;
    if (!matchedMeeting && guestMeetingDateRaw) {
      matchedMeeting = chapterMeetings.find((m) => {
        const mDateRaw = m.date || m.meeting_date;
        return mDateRaw && isSameMeetingDate(mDateRaw, guestMeetingDateRaw);
      });
    }

    if (!matchedMeeting || isMeetingCancelled(matchedMeeting)) return;

    const meetingDateToCheck =
      matchedMeeting.date || matchedMeeting.meeting_date || guestMeetingDateRaw;
    if (!isDateInSelectedRange(meetingDateToCheck)) return;
    if (!ctx.isVisitorConfirmedPresent(g, matchedMeeting)) return;

    const guestPhoneNorm = String(g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || '')
      .replace(/\D/g, '')
      .slice(-10);
    const guestNameNorm = String(g.guest_name || g.guestName || g.name || '').trim().toLowerCase();
    const guestIdentity = guestPhoneNorm || guestNameNorm;
    const visitorUniqueKey = guestIdentity
      ? `${matchedMeeting.id}_${guestIdentity}`
      : g.id
      ? `${matchedMeeting.id}_${String(g.id)}`
      : `${matchedMeeting.id}_${memberId}_${idx}`;
    if (countedVisitorKeys.has(visitorUniqueKey)) return;
    countedVisitorKeys.add(visitorUniqueKey);

    visitorCountsMap.set(memberId, (visitorCountsMap.get(memberId) || 0) + 1);
    recordLatestDate(memberId, meetingDateToCheck);

    if (selectedAssociateId === 'ALL' || memberId === selectedAssociateId) {
      const meta = getMemberMeta(memberId);
      const guestName = String(g.guest_name || g.guestName || g.name || 'Visitor').trim();
      const guestPhone = String(
        g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || ''
      ).trim();
      const guestBiz = String(g.guest_business || g.business_category || g.guestBusiness || '').trim();
      const meetingTitle = String(
        matchedMeeting.title || matchedMeeting.topic || g.meeting_title || 'Chapter Meeting'
      ).trim();
      const { dateStr, rawDateMs } = formatRecordDateDMY(meetingDateToCheck);
      const visitorDetails = [
        `Visitor: ${guestName}${guestPhone ? ` (${guestPhone})` : ''}`,
        guestBiz ? `Category: ${guestBiz}` : '',
        `Meeting: ${meetingTitle}`,
      ]
        .filter(Boolean)
        .join(' • ');

      visitorRecords.push({
        id: String(g.id || `contrib-visitor-${idx}`),
        memberId,
        memberName: meta.name,
        companyName: meta.companyName,
        businessCategory: meta.businessCategory,
        chapterName: meta.chapterName,
        directionStatus: 'Visitor Got In',
        details: visitorDetails,
        visitorDetails,
        dateStr,
        rawDateMs,
        status: 'Present',
        amount: null,
        performancePeriod: rangeLabel,
      });
    }
  });

  visitorRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  const allVisitorSorted = Array.from(visitorCountsMap.entries())
    .filter(([, count]) => count > 0)
    .map(([memberId, count]) => {
      const meta = getMemberMeta(memberId);
      return {
        memberId,
        name: meta.name,
        companyName: meta.companyName,
        businessCategory: meta.businessCategory,
        count,
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const allVisitorRanked = assignCompetitionRanks(allVisitorSorted, (item) => item.count);

  const targetMembersForTable =
    selectedAssociateId === 'ALL'
      ? Array.from(eligibleMembersByCanonicalId.keys())
      : [selectedAssociateId];

  const unsortedAllContributions = targetMembersForTable.map((memberId) => {
    const meta = getMemberMeta(memberId);
    const biz = businessGivenMap.get(memberId) || { amount: 0, count: 0 };
    const refCount = referralCountsMap.get(memberId) || 0;
    const visCount = visitorCountsMap.get(memberId) || 0;
    const latestMs = latestDateMap.get(memberId) || 0;
    return {
      memberId,
      name: meta.name,
      companyName: meta.companyName,
      businessCategory: meta.businessCategory,
      referralsCount: refCount,
      slipsCount: biz.count,
      contributionAmount: biz.amount,
      visitorsCount: visCount,
      latestDate: latestMs > 0 ? format(new Date(latestMs), 'dd MMM yyyy') : 'No Activity',
    };
  });

  unsortedAllContributions.sort((a, b) => {
    if (b.contributionAmount !== a.contributionAmount) {
      return b.contributionAmount - a.contributionAmount;
    }
    if (b.referralsCount !== a.referralsCount) {
      return b.referralsCount - a.referralsCount;
    }
    if (b.visitorsCount !== a.visitorsCount) {
      return b.visitorsCount - a.visitorsCount;
    }
    return a.name.localeCompare(b.name);
  });

  const allMemberContributions = assignCompetitionRanks(
    unsortedAllContributions,
    (item) => Math.round(item.contributionAmount * 100)
  );

  const totals = allMemberContributions.reduce(
    (acc, m) => ({
      totalMembers: acc.totalMembers + 1,
      totalReferrals: acc.totalReferrals + m.referralsCount,
      totalSlips: acc.totalSlips + m.slipsCount,
      totalAmount: acc.totalAmount + m.contributionAmount,
      totalVisitors: acc.totalVisitors + m.visitorsCount,
    }),
    {
      totalMembers: 0,
      totalReferrals: 0,
      totalSlips: 0,
      totalAmount: 0,
      totalVisitors: 0,
    }
  );

  if (selectedAssociateId === 'ALL') {
    return {
      topReferrals: allReferralRanked.slice(0, 5),
      topBusinessGiven: allBusinessRanked.slice(0, 5),
      topVisitors: allVisitorRanked.slice(0, 5),
      allMemberContributions,
      contributionTransactions,
      referralRecords,
      businessSlipRecords,
      visitorRecords,
      totals,
    };
  }

  const selectedMeta = getMemberMeta(selectedAssociateId);
  const memberRef = allReferralRanked.find((r) => r.memberId === selectedAssociateId);
  const memberBiz = allBusinessRanked.find((b) => b.memberId === selectedAssociateId);
  const memberVis = allVisitorRanked.find((v) => v.memberId === selectedAssociateId);

  return {
    topReferrals: [
      memberRef || {
        memberId: selectedAssociateId,
        name: selectedMeta.name,
        companyName: selectedMeta.companyName,
        businessCategory: selectedMeta.businessCategory,
        count: 0,
        rank: 0,
      },
    ],
    topBusinessGiven: [
      memberBiz || {
        memberId: selectedAssociateId,
        name: selectedMeta.name,
        companyName: selectedMeta.companyName,
        businessCategory: selectedMeta.businessCategory,
        amount: 0,
        count: 0,
        rank: 0,
      },
    ],
    topVisitors: [
      memberVis || {
        memberId: selectedAssociateId,
        name: selectedMeta.name,
        companyName: selectedMeta.companyName,
        businessCategory: selectedMeta.businessCategory,
        count: 0,
        rank: 0,
      },
    ],
    allMemberContributions,
    contributionTransactions,
    referralRecords,
    businessSlipRecords,
    visitorRecords,
    totals,
  };
}

export function computeEntireChapterPerformanceWithRecords(params: {
  ctx: ContributorHelpersContext;
  referrals: any[];
  thankYouSlips: any[];
  meetings: any[];
  guestInvitations: any[];
  rangeStart: Date | null;
  rangeEnd: Date | null;
  monthsCount: number;
  rangeLabel: string;
  isInvalid: boolean;
}) {
  const {
    ctx,
    referrals,
    thankYouSlips,
    meetings,
    guestInvitations,
    rangeStart,
    rangeEnd,
    monthsCount,
    rangeLabel,
    isInvalid,
  } = params;

  const safeMonths = Math.max(1, monthsCount || 1);
  if (isInvalid || !rangeStart || !rangeEnd) {
    return {
      totalReferrals: 0,
      avgReferrals: 0,
      totalBusinessGiven: 0,
      avgBusinessGiven: 0,
      totalVisitorsGotIn: 0,
      avgVisitorsGotIn: 0,
      monthsCount: 1,
      referralRecords: [] as PerformanceDetailRecord[],
      businessSlipRecords: [] as PerformanceDetailRecord[],
      visitorRecords: [] as PerformanceDetailRecord[],
    };
  }

  const startMs = rangeStart.getTime();
  const endMs = rangeEnd.getTime();

  const isDateInGlobalRange = (val: any): boolean => {
    if (!val) return false;
    const d = parseSafeDate(val);
    if (!d) return false;
    const t = d.getTime();
    return t >= startMs && t <= endMs;
  };

  // 1. Referrals Given across ALL CHAPTERS (excluding Admin Member)
  let totalReferrals = 0;
  const referralsByIdMap = new Map<string, any>();
  referrals.forEach((r) => {
    if (r?.id) referralsByIdMap.set(String(r.id).trim().toLowerCase(), r);
  });
  const dedupedGlobalReferrals = deduplicateReferrals(referrals);
  const dedupedGlobalSlips = deduplicateSlips(thankYouSlips);
  const referralRecords: PerformanceDetailRecord[] = [];
  const countedGlobalRefIds = new Set<string>();

  dedupedGlobalReferrals.forEach((r, idx) => {
    if (!r) return;
    if (!isNormalReferral(r)) return;
    const refKey = String(r.id || `global-ref-${idx}`).trim().toLowerCase();
    if (countedGlobalRefIds.has(refKey)) return;
    countedGlobalRefIds.add(refKey);

    const fromId = String(r.fromUserId || r.from_user_id || r.sender_id || '').trim();
    const senderUser = fromId ? ctx.usersByIdMap.get(fromId) : undefined;
    if (senderUser && isExcludedAdminMember(senderUser, ctx.chapters)) return;

    const rDate = r.createdAt || r.created_at || r.date;
    if (!isDateInGlobalRange(rDate)) return;

    totalReferrals += 1;

    const senderSnap = resolveMemberSnapshot(
      fromId,
      ctx,
      r.senderName || r.sender_name || 'Unavailable Member',
      resolveChapterLabelFromId(String(r.chapter_id || r.chapterId || '').trim(), ctx.chaptersByIdMap)
    );
    const receiverRawId = String(r.toUserId || r.to_user_id || r.receiver_id || '').trim();
    const receiverName = receiverRawId
      ? ctx.resolveMemberName(receiverRawId, r.receiverName || r.receiver_name || 'Unavailable Member')
      : String(r.receiverName || r.receiver_name || 'Unavailable Member');
    const leadName = String(r.contact_name || r.contactName || r.customer_name || 'N/A').trim();
    const leadPhone = String(r.contact_phone || r.contactPhone || r.customer_mobile || '').trim();
    const req = String(r.business_requirement || r.requirement || '').trim();
    const refCode = formatReferralReference(String(r.id || ''));
    const refAmt = Number(r.business_amount || r.businessAmount || 0);
    const { dateStr, rawDateMs } = formatRecordDateDMY(rDate);
    const details = [
      `Referred By: ${senderSnap.name}`,
      `Referred To: ${receiverName}`,
      `Lead: ${leadName}${leadPhone ? ` (${leadPhone})` : ''}`,
      req ? `Req: ${req}` : '',
      refCode !== 'N/A' ? `Ref: ${refCode}` : '',
    ]
      .filter(Boolean)
      .join(' • ');

    referralRecords.push({
      id: String(r.id || `global-ref-${idx}`),
      memberId: senderSnap.canonicalId,
      memberName: senderSnap.name,
      companyName: senderSnap.companyName,
      businessCategory: senderSnap.businessCategory,
      chapterName: senderSnap.chapterName,
      directionStatus: 'Given',
      details,
      referralDetails: details,
      dateStr,
      rawDateMs,
      status: String(r.status || 'NEW').trim(),
      amount: Number.isFinite(refAmt) && refAmt > 0 ? refAmt : null,
      performancePeriod: rangeLabel,
    });
  });

  referralRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  // 2. Business Given across ALL CHAPTERS (excluding Admin Member)
  let totalBusinessGiven = 0;
  const businessSlipRecords: PerformanceDetailRecord[] = [];

  const countedGlobalSlipIds = new Set<string>();

  dedupedGlobalSlips.forEach((s, idx) => {
    if (!s) return;
    const slipKey = String(s.id || `global-slip-${idx}`).trim().toLowerCase();
    if (countedGlobalSlipIds.has(slipKey)) return;
    countedGlobalSlipIds.add(slipKey);
    const sDate = s.createdAt || s.created_at || s.date;
    if (!isDateInGlobalRange(sDate)) return;

    const refId = String(s.referralId || s.referral_id || '').trim().toLowerCase();
    const linkedRef = refId ? referralsByIdMap.get(refId) : undefined;

    const giverId = linkedRef
      ? String(linkedRef.fromUserId || linkedRef.from_user_id || linkedRef.sender_id || '').trim()
      : String(s.toUserId || s.to_user_id || s.receiver_id || '').trim();
    const giverUser = giverId ? ctx.usersByIdMap.get(giverId) : undefined;
    if (giverUser && isExcludedAdminMember(giverUser, ctx.chapters)) return;

    const amount = resolveSlipAmount(s, linkedRef);
    if (amount <= 0) return;

    totalBusinessGiven += amount;

    const giverSnap = resolveMemberSnapshot(
      giverId,
      ctx,
      linkedRef?.senderName || s.toUserName || 'Unavailable Member',
      resolveChapterLabelFromId(String(s.chapter_id || s.chapterId || '').trim(), ctx.chaptersByIdMap)
    );
    const slipGivenById = String(
      s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || linkedRef?.toUserId || linkedRef?.to_user_id || linkedRef?.receiver_id || ''
    ).trim();
    const slipReceivedById = String(
      s.toUserId || s.to_user_id || s.receiver_id || linkedRef?.fromUserId || linkedRef?.from_user_id || linkedRef?.sender_id || ''
    ).trim();
    const tysGivenByName = slipGivenById
      ? ctx.resolveMemberName(
          slipGivenById,
          s.fromUserName || s.sender_name || linkedRef?.receiverName || linkedRef?.receiver_name || 'Unavailable Member'
        )
      : 'Unavailable Member';
    const tysReceivedByName = slipReceivedById
      ? ctx.resolveMemberName(
          slipReceivedById,
          s.toUserName || s.receiver_name || linkedRef?.senderName || linkedRef?.sender_name || 'Unavailable Member'
        )
      : 'Unavailable Member';
    const customerName = String(
      s.customer_name ||
        s.customerName ||
        s.contact_name ||
        linkedRef?.contact_name ||
        linkedRef?.contactName ||
        linkedRef?.customer_name ||
        'Client'
    ).trim();
    const desc = String(
      s.business_requirement ||
        s.businessRequirement ||
        s.requirement ||
        linkedRef?.business_requirement ||
        linkedRef?.requirement ||
        s.notes ||
        s.thank_you_message ||
        ''
    ).trim();
    const refCode = formatReferralReference(refId);
    const { dateStr, rawDateMs } = formatRecordDateDMY(sDate);
    const details = [
      `Given By (TYS): ${tysGivenByName}`,
      `Received By (TYS): ${tysReceivedByName}`,
      `Customer: ${customerName}`,
      refCode !== 'N/A' ? `Ref: ${refCode}` : '',
      desc || '',
    ]
      .filter(Boolean)
      .join(' • ');

    businessSlipRecords.push({
      id: String(s.id || `global-slip-${idx}`),
      memberId: giverSnap.canonicalId,
      memberName: giverSnap.name,
      companyName: giverSnap.companyName,
      businessCategory: giverSnap.businessCategory,
      chapterName: giverSnap.chapterName,
      directionStatus: 'Business Given',
      details,
      referralDetails: details,
      dateStr,
      rawDateMs,
      status: String(linkedRef?.status || s.status || 'Completed').trim(),
      amount,
      performancePeriod: rangeLabel,
    });
  });

  businessSlipRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || (b.amount || 0) - (a.amount || 0));

  // 3. Visitors Got In across ALL CHAPTERS (excluding Admin Member)
  const allMeetingsByIdMap = new Map<string, any>();
  meetings.forEach((m) => {
    if (m && m.id && !isMeetingCancelled(m)) {
      allMeetingsByIdMap.set(String(m.id).trim(), m);
    }
  });

  let totalVisitorsGotIn = 0;
  const countedGlobalVisitors = new Set<string>();
  const visitorRecords: PerformanceDetailRecord[] = [];

  guestInvitations.forEach((g, idx) => {
    if (!g) return;

    const rawInviterId = extractGuestInviterId(g);
    const inviterUser = rawInviterId ? ctx.usersByIdMap.get(rawInviterId) : undefined;
    if (inviterUser && isExcludedAdminMember(inviterUser, ctx.chapters)) return;

    const rawMeetingId = String(g.meeting_id || g.meetingId || '').trim();
    const guestMeetingDateRaw = g.meeting_date || g.meetingDate || g.date;

    let matchedMeeting = rawMeetingId ? allMeetingsByIdMap.get(rawMeetingId) : undefined;
    if (!matchedMeeting && guestMeetingDateRaw) {
      matchedMeeting = meetings.find((m) => {
        if (isMeetingCancelled(m)) return false;
        const mDateRaw = m.date || m.meeting_date;
        return mDateRaw && isSameMeetingDate(mDateRaw, guestMeetingDateRaw);
      });
    }

    let dateToCheck: any;
    if (matchedMeeting) {
      if (isMeetingCancelled(matchedMeeting)) return;
      dateToCheck = matchedMeeting.date || matchedMeeting.meeting_date || guestMeetingDateRaw;
      if (!isDateInGlobalRange(dateToCheck)) return;
      if (!ctx.isVisitorConfirmedPresent(g, matchedMeeting)) return;
    } else {
      dateToCheck = guestMeetingDateRaw || g.createdAt || g.created_at;
      if (!isDateInGlobalRange(dateToCheck)) return;
      if (!ctx.isVisitorConfirmedPresent(g, undefined)) return;
    }

    const guestPhoneNorm = String(g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || '')
      .replace(/\D/g, '')
      .slice(-10);
    const guestNameNorm = String(g.guest_name || g.guestName || g.name || '').trim().toLowerCase();
    const guestIdentity = guestPhoneNorm || guestNameNorm;
    const visitorKey = matchedMeeting
      ? guestIdentity
        ? `${matchedMeeting.id}_${guestIdentity}`
        : g.id
        ? `${matchedMeeting.id}_${String(g.id)}`
        : `${matchedMeeting.id}_${idx}`
      : guestIdentity
      ? `${dateToCheck}_${guestIdentity}`
      : String(g.id || `${dateToCheck}_${idx}`);

    if (countedGlobalVisitors.has(visitorKey)) return;
    countedGlobalVisitors.add(visitorKey);
    totalVisitorsGotIn += 1;

    const meetingChapId = matchedMeeting ? ctx.resolveMeetingChapterId(matchedMeeting) : '';
    const gChapFallback = resolveChapterLabelFromId(
      meetingChapId || String(g.chapter_id || g.invited_by_chapter || g.chapterId || '').trim(),
      ctx.chaptersByIdMap,
      String(g.chapter_name || 'Not Available')
    );
    const inviterSnap = resolveMemberSnapshot(
      rawInviterId,
      ctx,
      g.invited_by_name || g.inviterName || 'Chapter Member',
      gChapFallback
    );
    const guestName = String(g.guest_name || g.guestName || g.name || 'Visitor').trim();
    const guestPhone = String(
      g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || ''
    ).trim();
    const guestBiz = String(g.guest_business || g.business_category || g.guestBusiness || '').trim();
    const meetingTitle = String(
      matchedMeeting?.title || matchedMeeting?.topic || g.meeting_title || 'Chapter Meeting'
    ).trim();
    const { dateStr, rawDateMs } = formatRecordDateDMY(dateToCheck);
    const visitorDetails = [
      `Visitor: ${guestName}${guestPhone ? ` (${guestPhone})` : ''}`,
      guestBiz ? `Category: ${guestBiz}` : '',
      `Meeting: ${meetingTitle}`,
    ]
      .filter(Boolean)
      .join(' • ');

    visitorRecords.push({
      id: String(g.id || `global-visitor-${idx}`),
      memberId: inviterSnap.canonicalId,
      memberName: inviterSnap.name,
      companyName: inviterSnap.companyName,
      businessCategory: inviterSnap.businessCategory,
      chapterName: inviterSnap.chapterName !== 'Not Available' ? inviterSnap.chapterName : gChapFallback,
      directionStatus: 'Visitor Got In',
      details: visitorDetails,
      visitorDetails,
      dateStr,
      rawDateMs,
      status: 'Present',
      amount: null,
      performancePeriod: rangeLabel,
    });
  });

  visitorRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  return {
    totalReferrals,
    avgReferrals: totalReferrals / safeMonths,
    totalBusinessGiven,
    avgBusinessGiven: totalBusinessGiven / safeMonths,
    totalVisitorsGotIn,
    avgVisitorsGotIn: totalVisitorsGotIn / safeMonths,
    monthsCount: safeMonths,
    referralRecords,
    businessSlipRecords,
    visitorRecords,
  };
}

export function computeWeeklyChapterWithRecords(params: {
  ctx: ContributorHelpersContext;
  referrals: any[];
  thankYouSlips: any[];
  oneToOnes: any[];
  guestInvitations: any[];
  meetings: any[];
  testimonials: any[];
  rangeStart: Date | null;
  rangeEnd: Date | null;
  rangeLabel: string;
  isInvalid: boolean;
}) {
  const {
    ctx,
    referrals,
    thankYouSlips,
    oneToOnes,
    guestInvitations,
    meetings,
    testimonials,
    rangeStart,
    rangeEnd,
    rangeLabel,
    isInvalid,
  } = params;

  const empty = {
    totalReferrals: 0,
    totalBusiness: 0,
    totalOneToOnes: 0,
    totalVisitors: 0,
    totalTestimonials: 0,
    dateLabel: '',
    referralRecords: [] as PerformanceDetailRecord[],
    businessRecords: [] as PerformanceDetailRecord[],
    oneToOneRecords: [] as PerformanceDetailRecord[],
    visitorRecords: [] as PerformanceDetailRecord[],
    testimonialRecords: [] as PerformanceDetailRecord[],
  };

  if (!ctx.loggedInChapterId || isInvalid || !rangeStart || !rangeEnd) {
    return empty;
  }

  const startMs = rangeStart.getTime();
  const endMs = rangeEnd.getTime();
  const chapAdminId = ctx.loggedInChapterObj?.chapter_admin_id
    ? String(ctx.loggedInChapterObj.chapter_admin_id).trim()
    : '';
  const chapterFallback = resolveChapterLabelFromId(
    ctx.loggedInChapterId,
    ctx.chaptersByIdMap,
    'Chapter'
  );

  const isDateInPeriod = (val: any): boolean => {
    if (!val) return false;
    const parsed = parseSafeDate(val);
    if (!parsed) return false;
    const ms = parsed.getTime();
    return ms >= startMs && ms <= endMs;
  };

  const isMemberOfLoggedInChapter = (rawUserId: any): boolean => {
    const uid = String(rawUserId || '').trim();
    if (!uid) return false;
    const u = ctx.usersByIdMap.get(uid);
    if (u && isExcludedAdminMember(u, ctx.chapters)) return false;
    if (ctx.scopedChapterMemberIdsSet.has(uid)) return true;
    if (!u) return false;
    return ctx.resolveUserChapterId(u) === ctx.loggedInChapterId;
  };

  // 1. Referrals
  let totalReferrals = 0;
  const referralsByIdMap = new Map<string, any>();
  referrals.forEach((r) => {
    if (r?.id) referralsByIdMap.set(String(r.id).trim().toLowerCase(), r);
  });
  const dedupedWeeklyReferrals = deduplicateReferrals(referrals);
  const dedupedWeeklySlips = deduplicateSlips(thankYouSlips);
  const referralRecords: PerformanceDetailRecord[] = [];
  const countedRefIds = new Set<string>();

  dedupedWeeklyReferrals.forEach((r, idx) => {
    if (!r) return;
    if (!isNormalReferral(r)) return;

    const rChap = String(r.chapter_id || r.chapterId || '').trim();
    const fromId = String(r.fromUserId || r.from_user_id || r.sender_id || '').trim();
    const senderUser = fromId ? ctx.usersByIdMap.get(fromId) : undefined;
    if (senderUser && isExcludedAdminMember(senderUser, ctx.chapters)) return;

    const belongsToChapter =
      isMemberOfLoggedInChapter(fromId) ||
      (!fromId && rChap !== '' && (rChap === ctx.loggedInChapterId || (chapAdminId !== '' && rChap === chapAdminId)));
    if (!belongsToChapter) return;

    const rawDate = r.createdAt || r.created_at || r.date;
    if (!isDateInPeriod(rawDate)) return;

    const key = String(r.id || `wref-${idx}`);
    if (countedRefIds.has(key)) return;
    countedRefIds.add(key);

    totalReferrals += 1;
    const senderSnap = resolveMemberSnapshot(
      fromId,
      ctx,
      r.senderName || r.sender_name || 'Unavailable Member',
      chapterFallback
    );
    const receiverRawId = String(r.toUserId || r.to_user_id || r.receiver_id || '').trim();
    const receiverName = receiverRawId
      ? ctx.resolveMemberName(receiverRawId, r.receiverName || r.receiver_name || 'Unavailable Member')
      : String(r.receiverName || r.receiver_name || 'Unavailable Member');
    const leadName = String(r.contact_name || r.contactName || r.customer_name || 'N/A').trim();
    const leadPhone = String(r.contact_phone || r.contactPhone || r.customer_mobile || '').trim();
    const req = String(r.business_requirement || r.requirement || '').trim();
    const refCode = formatReferralReference(String(r.id || ''));
    const refAmt = Number(r.business_amount || r.businessAmount || 0);
    const { dateStr, rawDateMs } = formatRecordDateDMY(rawDate);
    const details = [
      `Referred By: ${senderSnap.name}`,
      `Referred To: ${receiverName}`,
      `Lead: ${leadName}${leadPhone ? ` (${leadPhone})` : ''}`,
      req ? `Req: ${req}` : '',
      refCode !== 'N/A' ? `Ref: ${refCode}` : '',
    ]
      .filter(Boolean)
      .join(' • ');

    referralRecords.push({
      id: key,
      memberId: senderSnap.canonicalId,
      memberName: senderSnap.name,
      companyName: senderSnap.companyName,
      businessCategory: senderSnap.businessCategory,
      chapterName: senderSnap.chapterName,
      directionStatus: 'Given',
      details,
      referralDetails: details,
      dateStr,
      rawDateMs,
      status: String(r.status || 'NEW').trim(),
      amount: Number.isFinite(refAmt) && refAmt > 0 ? refAmt : null,
      performancePeriod: rangeLabel,
    });
  });

  referralRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  // 2. Total Business
  let totalBusiness = 0;
  const businessRecords: PerformanceDetailRecord[] = [];
  const countedSlipIds = new Set<string>();

  dedupedWeeklySlips.forEach((s, idx) => {
    if (!s) return;
    const rawDate = s.createdAt || s.created_at || s.date;
    if (!isDateInPeriod(rawDate)) return;

    const sChap = String(s.chapter_id || s.chapterId || '').trim();
    const refId = String(s.referralId || s.referral_id || '').trim().toLowerCase();
    const linkedRef = refId ? referralsByIdMap.get(refId) : undefined;

    const fromId = String(
      s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || ''
    ).trim();
    const toId = String(s.toUserId || s.to_user_id || s.receiver_id || '').trim();
    const refGiverId = linkedRef
      ? String(linkedRef.fromUserId || linkedRef.from_user_id || linkedRef.sender_id || '').trim()
      : '';

    const giverId = refGiverId || toId;
    const giverUser = giverId ? ctx.usersByIdMap.get(giverId) : undefined;
    if (giverUser && isExcludedAdminMember(giverUser, ctx.chapters)) return;

    const belongsToChapter =
      isMemberOfLoggedInChapter(giverId) ||
      (!giverId &&
        sChap !== '' &&
        (sChap === ctx.loggedInChapterId || (chapAdminId !== '' && sChap === chapAdminId)));
    if (!belongsToChapter) return;

    const val = resolveSlipAmount(s, linkedRef);
    if (val <= 0) return;

    const key = String(s.id || `wslip-${idx}`);
    if (countedSlipIds.has(key)) return;
    countedSlipIds.add(key);

    totalBusiness += val;
    const giverSnap = resolveMemberSnapshot(
      giverId,
      ctx,
      linkedRef?.senderName || s.toUserName || 'Unavailable Member',
      chapterFallback
    );
    const slipGivenById = String(
      fromId || linkedRef?.toUserId || linkedRef?.to_user_id || linkedRef?.receiver_id || ''
    ).trim();
    const slipReceivedById = String(
      toId || linkedRef?.fromUserId || linkedRef?.from_user_id || linkedRef?.sender_id || ''
    ).trim();
    const tysGivenByName = slipGivenById
      ? ctx.resolveMemberName(
          slipGivenById,
          s.fromUserName || s.sender_name || linkedRef?.receiverName || linkedRef?.receiver_name || 'Unavailable Member'
        )
      : 'Unavailable Member';
    const tysReceivedByName = slipReceivedById
      ? ctx.resolveMemberName(
          slipReceivedById,
          s.toUserName || s.receiver_name || linkedRef?.senderName || linkedRef?.sender_name || 'Unavailable Member'
        )
      : 'Unavailable Member';
    const customerName = String(
      s.customer_name ||
        s.customerName ||
        s.contact_name ||
        linkedRef?.contact_name ||
        linkedRef?.contactName ||
        linkedRef?.customer_name ||
        'Client'
    ).trim();
    const desc = String(
      s.business_requirement ||
        s.businessRequirement ||
        s.requirement ||
        linkedRef?.business_requirement ||
        linkedRef?.requirement ||
        s.notes ||
        s.thank_you_message ||
        ''
    ).trim();
    const refCode = formatReferralReference(refId);
    const { dateStr, rawDateMs } = formatRecordDateDMY(rawDate);
    const details = [
      `Given By (TYS): ${tysGivenByName}`,
      `Received By (TYS): ${tysReceivedByName}`,
      `Customer: ${customerName}`,
      refCode !== 'N/A' ? `Ref: ${refCode}` : '',
      desc || '',
    ]
      .filter(Boolean)
      .join(' • ');

    businessRecords.push({
      id: key,
      memberId: giverSnap.canonicalId,
      memberName: giverSnap.name,
      companyName: giverSnap.companyName,
      businessCategory: giverSnap.businessCategory,
      chapterName: giverSnap.chapterName,
      directionStatus: 'Business Given',
      details,
      referralDetails: details,
      dateStr,
      rawDateMs,
      status: String(linkedRef?.status || s.status || 'Completed').trim(),
      amount: val,
      performancePeriod: rangeLabel,
    });
  });

  businessRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || (b.amount || 0) - (a.amount || 0));

  // 3. 1-to-1 Meetings
  let totalOneToOnes = 0;
  const countedOneToOneIds = new Set<string>();
  const oneToOneRecords: PerformanceDetailRecord[] = [];

  oneToOnes.forEach((m) => {
    if (!m) return;
    const statusUpper = String(m.status || '').trim().toUpperCase();
    if (
      statusUpper === 'CANCELLED' ||
      statusUpper === 'CANCELED' ||
      statusUpper === 'NOT_COMPLETED' ||
      m.isCancelled === true ||
      m.is_cancelled === true
    ) {
      return;
    }

    const mChap = String(m.chapter_id || m.chapterId || '').trim();
    const senderId = String(
      m.sender_id || m.organizer_id || m.creator_id || m.creatorId || ''
    ).trim();
    const receiverId = String(
      m.receiver_id ||
        m.member_id ||
        (Array.isArray(m.participantIds) && m.participantIds[0]) ||
        (Array.isArray(m.participant_ids) && m.participant_ids[0]) ||
        ''
    ).trim();

    if (
      mChap &&
      mChap !== ctx.loggedInChapterId &&
      (!chapAdminId || mChap !== chapAdminId) &&
      !isMemberOfLoggedInChapter(senderId) &&
      !isMemberOfLoggedInChapter(receiverId)
    ) {
      return;
    }

    const belongsToChapter =
      (mChap !== '' && (mChap === ctx.loggedInChapterId || (chapAdminId !== '' && mChap === chapAdminId))) ||
      isMemberOfLoggedInChapter(senderId) ||
      isMemberOfLoggedInChapter(receiverId);
    if (!belongsToChapter) return;

    const scheduledDateRaw = m.scheduled_date || m.date || m.meeting_date;
    const createdDateRaw = m.created_at || m.createdAt;
    const completedDateRaw = m.completed_at || m.completedAt;

    if (
      !isDateInPeriod(scheduledDateRaw) &&
      !isDateInPeriod(createdDateRaw) &&
      !isDateInPeriod(completedDateRaw)
    ) {
      return;
    }

    const key = String(m.id || `${senderId}_${receiverId}_${scheduledDateRaw || createdDateRaw}`);
    if (countedOneToOneIds.has(key)) return;
    countedOneToOneIds.add(key);
    totalOneToOnes += 1;

    const primaryId = isMemberOfLoggedInChapter(senderId) ? senderId : receiverId || senderId;
    const partnerId = primaryId === senderId ? receiverId : senderId;
    const primarySnap = resolveMemberSnapshot(primaryId, ctx, 'Member', chapterFallback);
    const partnerSnap = resolveMemberSnapshot(partnerId, ctx, 'Partner', chapterFallback);
    const displayDateRaw = scheduledDateRaw || completedDateRaw || createdDateRaw;
    const { dateStr, rawDateMs } = formatRecordDateDMY(displayDateRaw);
    const timeStr = String(m.scheduled_time || m.time || m.meeting_time || '').trim();
    const venue = String(m.venue || m.meeting_location || m.location || '').trim();
    const title = String(m.title || 'One-to-One Meeting').trim();

    oneToOneRecords.push({
      id: key,
      memberId: primarySnap.canonicalId,
      memberName: primarySnap.name,
      companyName: primarySnap.companyName,
      businessCategory: primarySnap.businessCategory,
      chapterName: primarySnap.chapterName,
      directionStatus: '1-to-1 Meeting',
      details: [
        `With: ${partnerSnap.name}${partnerSnap.companyName !== 'Not Available' ? ` (${partnerSnap.companyName})` : ''}`,
        title,
        venue ? `Venue: ${venue}` : '',
      ]
        .filter(Boolean)
        .join(' • '),
      dateStr: timeStr ? `${dateStr} (${timeStr})` : dateStr,
      rawDateMs,
      status: String(m.status || 'SCHEDULED').trim(),
      amount: null,
      performancePeriod: rangeLabel,
    });
  });

  oneToOneRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  // 4. Visitors (Present)
  let totalVisitors = 0;
  const countedVisitors = new Set<string>();
  const visitorRecords: PerformanceDetailRecord[] = [];

  const chapterMeetings = meetings.filter(
    (m) => !isMeetingCancelled(m) && ctx.resolveMeetingChapterId(m) === ctx.loggedInChapterId
  );
  const chapterMeetingsByIdMap = new Map<string, any>();
  chapterMeetings.forEach((m) => {
    if (m && m.id) chapterMeetingsByIdMap.set(String(m.id).trim(), m);
  });
  const allMeetingsByIdMap = new Map<string, any>();
  meetings.forEach((m) => {
    if (m && m.id) allMeetingsByIdMap.set(String(m.id).trim(), m);
  });

  guestInvitations.forEach((g, idx) => {
    if (!g) return;

    const rawMeetingId = String(g.meeting_id || g.meetingId || '').trim();
    const guestMeetingDateRaw = g.meeting_date || g.meetingDate || g.date;

    const anyMatchedMeeting = rawMeetingId ? allMeetingsByIdMap.get(rawMeetingId) : undefined;
    if (anyMatchedMeeting) {
      if (isMeetingCancelled(anyMatchedMeeting)) return;
      const anyMeetingChapId = ctx.resolveMeetingChapterId(anyMatchedMeeting);
      if (anyMeetingChapId && anyMeetingChapId !== ctx.loggedInChapterId) return;
    }

    const gChapId = String(
      g.chapter_id || g.invited_by_chapter || g.invitedByChapter || g.chapterId || ''
    ).trim();

    if (gChapId && gChapId !== ctx.loggedInChapterId && (!chapAdminId || gChapId !== chapAdminId)) {
      const chapUser = ctx.usersByIdMap.get(gChapId);
      const resolvedFromChap = chapUser ? ctx.resolveUserChapterId(chapUser) : '';
      if (resolvedFromChap !== ctx.loggedInChapterId) return;
    }

    const gInviterId = extractGuestInviterId(g);
    const inviterUser = gInviterId ? ctx.usersByIdMap.get(gInviterId) : undefined;
    if (inviterUser && isExcludedAdminMember(inviterUser, ctx.chapters)) return;

    let matchedMeeting = rawMeetingId ? chapterMeetingsByIdMap.get(rawMeetingId) : undefined;
    if (!matchedMeeting && guestMeetingDateRaw) {
      matchedMeeting = chapterMeetings.find((m) => {
        const mDateRaw = m.date || m.meeting_date;
        return mDateRaw && isSameMeetingDate(mDateRaw, guestMeetingDateRaw);
      });
    }

    const isChapterGuest =
      Boolean(matchedMeeting) ||
      (gChapId !== '' &&
        (gChapId === ctx.loggedInChapterId ||
          (chapAdminId !== '' && gChapId === chapAdminId) ||
          isMemberOfLoggedInChapter(gChapId))) ||
      isMemberOfLoggedInChapter(gInviterId);

    if (!isChapterGuest) return;

    let dateToCheck: any;
    if (matchedMeeting) {
      if (isMeetingCancelled(matchedMeeting)) return;
      dateToCheck =
        matchedMeeting.date ||
        matchedMeeting.meeting_date ||
        guestMeetingDateRaw ||
        matchedMeeting.createdAt ||
        matchedMeeting.created_at;
      if (!isDateInPeriod(dateToCheck)) return;
      if (!ctx.isVisitorConfirmedPresent(g, matchedMeeting)) return;
    } else {
      dateToCheck =
        guestMeetingDateRaw ||
        g.attendance_updated_at ||
        g.updated_at ||
        g.createdAt ||
        g.created_at;
      if (!isDateInPeriod(dateToCheck)) return;
      if (!ctx.isVisitorConfirmedPresent(g, undefined)) return;
    }

    const guestPhoneNorm = String(g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || '')
      .replace(/\D/g, '')
      .slice(-10);
    const guestNameNorm = String(g.guest_name || g.guestName || g.name || '').trim().toLowerCase();
    const guestIdentity = guestPhoneNorm || guestNameNorm;
    const visitorKey = matchedMeeting
      ? guestIdentity
        ? `${matchedMeeting.id}_${guestIdentity}`
        : g.id
        ? `${matchedMeeting.id}_${String(g.id)}`
        : `${matchedMeeting.id}_${idx}`
      : guestIdentity
      ? `${dateToCheck}_${guestIdentity}`
      : String(g.id || `${dateToCheck}_${idx}`);

    if (countedVisitors.has(visitorKey)) return;
    countedVisitors.add(visitorKey);
    totalVisitors += 1;

    const inviterSnap = resolveMemberSnapshot(
      gInviterId,
      ctx,
      g.invited_by_name || g.inviterName || 'Chapter Member',
      chapterFallback
    );
    const guestName = String(g.guest_name || g.guestName || g.name || 'Visitor').trim();
    const guestPhone = String(
      g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || ''
    ).trim();
    const guestBiz = String(g.guest_business || g.business_category || g.guestBusiness || '').trim();
    const meetingTitle = String(
      matchedMeeting?.title || matchedMeeting?.topic || g.meeting_title || 'Chapter Meeting'
    ).trim();
    const { dateStr, rawDateMs } = formatRecordDateDMY(dateToCheck);
    const visitorDetails = [
      `Visitor: ${guestName}${guestPhone ? ` (${guestPhone})` : ''}`,
      guestBiz ? `Category: ${guestBiz}` : '',
      `Meeting: ${meetingTitle}`,
    ]
      .filter(Boolean)
      .join(' • ');

    visitorRecords.push({
      id: String(g.id || `wvisitor-${idx}`),
      memberId: inviterSnap.canonicalId,
      memberName: inviterSnap.name,
      companyName: inviterSnap.companyName,
      businessCategory: inviterSnap.businessCategory,
      chapterName: inviterSnap.chapterName,
      directionStatus: 'Visitor Got In',
      details: visitorDetails,
      visitorDetails,
      dateStr,
      rawDateMs,
      status: 'Present',
      amount: null,
      performancePeriod: rangeLabel,
    });
  });

  visitorRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  // 5. Testimonials
  let totalTestimonials = 0;
  const countedTestimonialIds = new Set<string>();
  const testimonialRecords: PerformanceDetailRecord[] = [];

  testimonials.forEach((t) => {
    if (!t) return;
    const rawDate = t.createdAt || t.created_at || t.date;
    if (!isDateInPeriod(rawDate)) return;

    const tChap = String(t.chapter_id || t.chapterId || '').trim();
    if (tChap && tChap !== ctx.loggedInChapterId && (!chapAdminId || tChap !== chapAdminId)) {
      return;
    }

    const authorId = String(
      t.author_id || t.authorId || t.authorMemberId || t.sender_id || t.from_user_id || ''
    ).trim();
    const receiverId = String(
      t.receiver_id || t.receiverId || t.receiverMemberId || t.to_user_id || t.recipient_id || ''
    ).trim();

    const belongsToChapter =
      isMemberOfLoggedInChapter(authorId) ||
      isMemberOfLoggedInChapter(receiverId) ||
      (tChap !== '' && (tChap === ctx.loggedInChapterId || (chapAdminId !== '' && tChap === chapAdminId)));
    if (!belongsToChapter) return;

    const key = String(t.id || `${authorId}_${receiverId}_${rawDate}`);
    if (countedTestimonialIds.has(key)) return;
    countedTestimonialIds.add(key);
    totalTestimonials += 1;

    const primaryId = isMemberOfLoggedInChapter(authorId) ? authorId : receiverId || authorId;
    const authorSnap = resolveMemberSnapshot(authorId, ctx, 'Member', chapterFallback);
    const receiverName = receiverId ? ctx.resolveMemberName(receiverId, 'Member') : 'Member';
    const messageText = String(t.content || t.message || t.testimonial || '').trim();
    const truncated =
      messageText.length > 90 ? `${messageText.slice(0, 87)}...` : messageText || 'Testimonial exchanged';
    const { dateStr, rawDateMs } = formatRecordDateDMY(rawDate);

    testimonialRecords.push({
      id: key,
      memberId: primaryId ? resolveMemberSnapshot(primaryId, ctx).canonicalId : '',
      memberName: authorSnap.name,
      companyName: authorSnap.companyName,
      businessCategory: authorSnap.businessCategory,
      chapterName: authorSnap.chapterName,
      directionStatus: 'Testimonial',
      details: `To: ${receiverName} • "${truncated}"`,
      dateStr,
      rawDateMs,
      status: String(t.status || 'Published').trim(),
      amount: null,
      performancePeriod: rangeLabel,
    });
  });

  testimonialRecords.sort((a, b) => b.rawDateMs - a.rawDateMs || a.memberName.localeCompare(b.memberName));

  return {
    totalReferrals,
    totalBusiness,
    totalOneToOnes,
    totalVisitors,
    totalTestimonials,
    dateLabel: rangeLabel,
    referralRecords,
    businessRecords,
    oneToOneRecords,
    visitorRecords,
    testimonialRecords,
  };
}

export interface TopPerformerDetailItem {
  memberId: string;
  name: string;
  category: string;
  businessName: string;
  chapterName: string;
  photoURL: string;
  growthScore: number;
  status: 'Needs Action' | 'On Track' | 'Excellent';
  statusColor: string;
  completedTasks: number;
  totalTasks: number;
  referralsCount: number;
  businessAmount: number;
  businessSlipsCount: number;
  oneToOnesCount: number;
  visitorsCount: number;
  rank: number;
  referralRecords: PerformanceDetailRecord[];
  businessRecords: PerformanceDetailRecord[];
  oneToOneRecords: PerformanceDetailRecord[];
  visitorRecords: PerformanceDetailRecord[];
  taskRecords: PerformanceDetailRecord[];
}

export function computeTopPerformanceOfWeekWithRecords(params: {
  ctx: ContributorHelpersContext;
  referrals: any[];
  thankYouSlips: any[];
  oneToOnes: any[];
  meetings: any[];
  guestInvitations: any[];
  testimonials: any[];
  rangeStart: Date | null;
  rangeEnd: Date | null;
  dateLabel: string;
}) {
  const {
    ctx,
    referrals,
    thankYouSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    testimonials,
    rangeStart,
    rangeEnd,
    dateLabel,
  } = params;

  if (!ctx.loggedInChapterId || !rangeStart || !rangeEnd) {
    return {
      topPerformers: [] as TopPerformerDetailItem[],
      dateLabel,
    };
  }

  const startMs = rangeStart.getTime();
  const endMs = rangeEnd.getTime();
  const chapterName = resolveChapterLabelFromId(
    ctx.loggedInChapterId,
    ctx.chaptersByIdMap,
    'Chapter'
  );

  const isDateInLastWeek = (val: any): boolean => {
    if (!val) return false;
    const parsed = parseSafeDate(val);
    if (!parsed) return false;
    const ms = parsed.getTime();
    return ms >= startMs && ms <= endMs;
  };

  const candidateMembers = ctx.scopedChapterMembers.filter(
    (u) => isMemberActive(u) && !isExcludedAdminMember(u, ctx.chapters)
  );

  if (candidateMembers.length === 0) {
    return {
      topPerformers: [] as TopPerformerDetailItem[],
      dateLabel,
    };
  }

  const referralsByIdMap = new Map<string, any>();
  referrals.forEach((r) => {
    if (r && r.id) referralsByIdMap.set(String(r.id).trim().toLowerCase(), r);
  });
  const dedupedTopReferrals = deduplicateReferrals(referrals);
  const dedupedTopSlips = deduplicateSlips(thankYouSlips);
  const dedupedTopGuests = deduplicateGuests(guestInvitations);

  const chapterMeetings = meetings.filter(
    (m) => !isMeetingCancelled(m) && ctx.resolveMeetingChapterId(m) === ctx.loggedInChapterId
  );
  const chapterMeetingsByIdMap = new Map<string, any>();
  chapterMeetings.forEach((m) => {
    if (m && m.id) chapterMeetingsByIdMap.set(String(m.id).trim(), m);
  });

  const scoredMembers = candidateMembers.map((member) => {
    const memberId = String(member.uid || member.id).trim();
    const memberAliasSet = new Set(
      [member.uid, member.id].map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
    );
    const { companyName, businessCategory } = resolveMemberCompanyAndCategory(member);
    const memberName = getCleanFullName(
      member.name || member.full_name || member.displayName || 'Member'
    );

    const scoreData = calculateMemberGrowthScoreData({
      profile: member,
      activeDateRange: { start: rangeStart, end: rangeEnd },
      allReferrals: dedupedTopReferrals,
      oneToOnes,
      meetings,
      guestInvitations: dedupedTopGuests,
      allSlips: dedupedTopSlips,
      testimonials,
      allUsers: ctx.scopedChapterMembers,
    });

    // 1. Referrals Given in Last Week
    let referralsCount = 0;
    const referralRecords: PerformanceDetailRecord[] = [];
    const seenRefKeys = new Set<string>();

    dedupedTopReferrals.forEach((r, idx) => {
      if (!r || !isNormalReferral(r)) return;
      const sender = String(
        r.fromUserId || r.from_user_id || r.sender_id || r.authorMemberId || ''
      ).trim().toLowerCase();
      if (!memberAliasSet.has(sender)) return;
      const rDate = r.createdAt || r.created_at || r.date;
      if (!isDateInLastWeek(rDate)) return;

      const key = String(r.id || `top-ref-${memberId}-${idx}`);
      if (seenRefKeys.has(key)) return;
      seenRefKeys.add(key);

      referralsCount += 1;
      const receiverRawId = String(r.toUserId || r.to_user_id || r.receiver_id || '').trim();
      const receiverName = receiverRawId
        ? ctx.resolveMemberName(receiverRawId, r.receiverName || r.receiver_name || 'Unavailable Member')
        : String(r.receiverName || r.receiver_name || 'Unavailable Member');
      const leadName = String(r.contact_name || r.contactName || r.customer_name || 'N/A').trim();
      const leadPhone = String(r.contact_phone || r.contactPhone || r.customer_mobile || '').trim();
      const req = String(r.business_requirement || r.requirement || '').trim();
      const refCode = formatReferralReference(String(r.id || ''));
      const refAmt = Number(r.business_amount || r.businessAmount || 0);
      const { dateStr, rawDateMs } = formatRecordDateDMY(rDate);
      const details = [
        `Referred By: ${memberName}`,
        `Referred To: ${receiverName}`,
        `Lead: ${leadName}${leadPhone ? ` (${leadPhone})` : ''}`,
        req ? `Req: ${req}` : '',
        refCode !== 'N/A' ? `Ref: ${refCode}` : '',
      ]
        .filter(Boolean)
        .join(' • ');

      referralRecords.push({
        id: key,
        memberId,
        memberName,
        companyName,
        businessCategory,
        chapterName,
        directionStatus: 'Given',
        details,
        referralDetails: details,
        dateStr,
        rawDateMs,
        status: String(r.status || 'NEW').trim(),
        amount: Number.isFinite(refAmt) && refAmt > 0 ? refAmt : null,
        performancePeriod: `Last Week (${dateLabel})`,
      });
    });

    // 2. Business Given in Last Week
    let businessAmount = 0;
    const businessRecords: PerformanceDetailRecord[] = [];
    const seenSlipKeys = new Set<string>();

    dedupedTopSlips.forEach((s, idx) => {
      if (!s) return;
      const sDate = s.createdAt || s.created_at || s.date;
      if (!isDateInLastWeek(sDate)) return;

      const refId = String(s.referralId || s.referral_id || '').trim().toLowerCase();
      const linkedRef = refId ? referralsByIdMap.get(refId) : undefined;
      const giverId = linkedRef
        ? String(linkedRef.fromUserId || linkedRef.from_user_id || linkedRef.sender_id || '').trim().toLowerCase()
        : String(s.toUserId || s.to_user_id || s.receiver_id || '').trim().toLowerCase();

      if (!memberAliasSet.has(giverId)) return;

      const val = resolveSlipAmount(s, linkedRef);
      if (val <= 0) return;

      const key = String(s.id || `top-slip-${memberId}-${idx}`);
      if (seenSlipKeys.has(key)) return;
      seenSlipKeys.add(key);

      businessAmount += val;
      const slipGivenById = String(
        s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || linkedRef?.toUserId || linkedRef?.to_user_id || linkedRef?.receiver_id || ''
      ).trim();
      const slipReceivedById = String(
        s.toUserId || s.to_user_id || s.receiver_id || linkedRef?.fromUserId || linkedRef?.from_user_id || linkedRef?.sender_id || ''
      ).trim();
      const tysGivenByName = slipGivenById
        ? ctx.resolveMemberName(
            slipGivenById,
            s.fromUserName || s.sender_name || linkedRef?.receiverName || linkedRef?.receiver_name || 'Unavailable Member'
          )
        : 'Unavailable Member';
      const tysReceivedByName = slipReceivedById
        ? ctx.resolveMemberName(
            slipReceivedById,
            s.toUserName || s.receiver_name || linkedRef?.senderName || linkedRef?.sender_name || 'Unavailable Member'
          )
        : 'Unavailable Member';
      const customerName = String(
        s.customer_name ||
          s.customerName ||
          s.contact_name ||
          linkedRef?.contact_name ||
          linkedRef?.contactName ||
          linkedRef?.customer_name ||
          'Client'
      ).trim();
      const desc = String(
        s.business_requirement ||
          s.businessRequirement ||
          s.requirement ||
          linkedRef?.business_requirement ||
          linkedRef?.requirement ||
          s.notes ||
          s.thank_you_message ||
          ''
      ).trim();
      const refCode = formatReferralReference(refId);
      const { dateStr, rawDateMs } = formatRecordDateDMY(sDate);
      const details = [
        `Given By (TYS): ${tysGivenByName}`,
        `Received By (TYS): ${tysReceivedByName}`,
        `Customer: ${customerName}`,
        refCode !== 'N/A' ? `Ref: ${refCode}` : '',
        desc || '',
      ]
        .filter(Boolean)
        .join(' • ');

      businessRecords.push({
        id: key,
        memberId,
        memberName,
        companyName,
        businessCategory,
        chapterName,
        directionStatus: 'Business Given',
        details,
        referralDetails: details,
        dateStr,
        rawDateMs,
        status: String(linkedRef?.status || s.status || 'Completed').trim(),
        amount: val,
        performancePeriod: `Last Week (${dateLabel})`,
      });
    });

    // 3. 1-to-1 Meetings in Last Week
    let oneToOnesCount = 0;
    const oneToOneRecords: PerformanceDetailRecord[] = [];
    const seenO2OKeys = new Set<string>();

    oneToOnes.forEach((m, idx) => {
      if (!m) return;
      const statusUpper = String(m.status || '').trim().toUpperCase();
      if (
        statusUpper === 'CANCELLED' ||
        statusUpper === 'CANCELED' ||
        statusUpper === 'NOT_COMPLETED' ||
        m.isCancelled === true ||
        m.is_cancelled === true
      ) {
        return;
      }

      const isParticipant =
        [m.organizer_id, m.creatorId, m.creator_id, m.sender_id, m.member_id, m.receiver_id].some(
          (id) => id && memberAliasSet.has(String(id).trim())
        ) ||
        (Array.isArray(m.participantIds) &&
          m.participantIds.some((id: any) => memberAliasSet.has(String(id).trim())));
      if (!isParticipant) return;

      const sDate = m.scheduled_date || m.date || m.meeting_date;
      const cDate = m.created_at || m.createdAt;
      const compDate = m.completed_at || m.completedAt;
      if (!isDateInLastWeek(sDate) && !isDateInLastWeek(cDate) && !isDateInLastWeek(compDate)) {
        return;
      }

      const key = String(m.id || `top-o2o-${memberId}-${idx}`);
      if (seenO2OKeys.has(key)) return;
      seenO2OKeys.add(key);

      oneToOnesCount += 1;
      const senderId = String(m.sender_id || m.organizer_id || m.creator_id || m.creatorId || '').trim();
      const receiverId = String(
        m.receiver_id ||
          m.member_id ||
          (Array.isArray(m.participantIds) && m.participantIds[0]) ||
          ''
      ).trim();
      const partnerId = memberAliasSet.has(senderId) ? receiverId : senderId;
      const partnerSnap = resolveMemberSnapshot(partnerId, ctx, 'Partner', chapterName);
      const displayDate = sDate || compDate || cDate;
      const { dateStr, rawDateMs } = formatRecordDateDMY(displayDate);
      const timeStr = String(m.scheduled_time || m.time || m.meeting_time || '').trim();
      const venue = String(m.venue || m.meeting_location || m.location || '').trim();
      const title = String(m.title || 'One-to-One Meeting').trim();

      oneToOneRecords.push({
        id: key,
        memberId,
        memberName,
        companyName,
        businessCategory,
        chapterName,
        directionStatus: '1-to-1 Meeting',
        details: [
          `With: ${partnerSnap.name}${partnerSnap.companyName !== 'Not Available' ? ` (${partnerSnap.companyName})` : ''}`,
          title,
          venue ? `Venue: ${venue}` : '',
        ]
          .filter(Boolean)
          .join(' • '),
        dateStr: timeStr ? `${dateStr} (${timeStr})` : dateStr,
        rawDateMs,
        status: String(m.status || 'SCHEDULED').trim(),
        amount: null,
        performancePeriod: `Last Week (${dateLabel})`,
      });
    });

    // 4. Visitors (Present) in Last Week
    let visitorsCount = 0;
    const visitorRecords: PerformanceDetailRecord[] = [];
    const seenVisitorKeys = new Set<string>();

    guestInvitations.forEach((g, idx) => {
      if (!g) return;
      const inviterId = extractGuestInviterId(g);
      if (!memberAliasSet.has(inviterId)) return;

      const rawMeetingId = String(g.meeting_id || g.meetingId || '').trim();
      if (rawMeetingId && meetings.some((m) => String(m.id) === rawMeetingId && isMeetingCancelled(m))) {
        return;
      }
      const guestMeetingDateRaw = g.meeting_date || g.meetingDate || g.date;
      let matchedMeeting = rawMeetingId ? chapterMeetingsByIdMap.get(rawMeetingId) : undefined;
      if (!matchedMeeting && !rawMeetingId && guestMeetingDateRaw) {
        matchedMeeting = chapterMeetings.find((m) => {
          const mDateRaw = m.date || m.meeting_date;
          return mDateRaw && isSameMeetingDate(mDateRaw, guestMeetingDateRaw);
        });
      }

      const dateToCheck = matchedMeeting
        ? matchedMeeting.date || matchedMeeting.meeting_date || guestMeetingDateRaw
        : guestMeetingDateRaw || g.createdAt || g.created_at;

      if (!isDateInLastWeek(dateToCheck)) return;
      if (!ctx.isVisitorConfirmedPresent(g, matchedMeeting)) return;

      const visitorKey = matchedMeeting
        ? g.id
          ? `${matchedMeeting.id}_${String(g.id)}`
          : `${matchedMeeting.id}_${String(g.guest_phone || g.guest_name || idx)}`
        : String(g.id || `top-vis-${memberId}-${idx}`);
      if (seenVisitorKeys.has(visitorKey)) return;
      seenVisitorKeys.add(visitorKey);

      visitorsCount += 1;
      const guestName = String(g.guest_name || g.guestName || g.name || 'Visitor').trim();
      const guestPhone = String(
        g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || ''
      ).trim();
      const guestBiz = String(g.guest_business || g.business_category || g.guestBusiness || '').trim();
      const meetingTitle = String(
        matchedMeeting?.title || matchedMeeting?.topic || g.meeting_title || 'Chapter Meeting'
      ).trim();
      const { dateStr, rawDateMs } = formatRecordDateDMY(dateToCheck);
      const visitorDetails = [
        `Visitor: ${guestName}${guestPhone ? ` (${guestPhone})` : ''}`,
        guestBiz ? `Category: ${guestBiz}` : '',
        `Meeting: ${meetingTitle}`,
      ]
        .filter(Boolean)
        .join(' • ');

      visitorRecords.push({
        id: visitorKey,
        memberId,
        memberName,
        companyName,
        businessCategory,
        chapterName,
        directionStatus: 'Visitor Got In',
        details: visitorDetails,
        visitorDetails,
        dateStr,
        rawDateMs,
        status: 'Present',
        amount: null,
        performancePeriod: `Last Week (${dateLabel})`,
      });
    });

    // 5. Workspace Tasks Breakdown
    const visibleTasks: WorkspaceTask[] = (scoreData.tasks || []).filter((t) => !t.isHidden);
    const taskRecords: PerformanceDetailRecord[] = visibleTasks.map((t) => ({
      id: `${memberId}_task_${t.key}`,
      memberId,
      memberName,
      companyName,
      businessCategory,
      chapterName,
      directionStatus: `${t.pointsVal} pts`,
      details: `${t.label} — ${t.desc}`,
      dateStr: dateLabel,
      rawDateMs: startMs,
      status: t.isDone ? 'Completed' : t.isFailed ? 'Missed' : 'Pending',
      amount: null,
      performancePeriod: `Last Week (${dateLabel})`,
    }));

    return {
      memberId,
      name: memberName,
      category: businessCategory,
      businessName: companyName,
      chapterName,
      photoURL: member.photoURL || member.profile_photo || '',
      growthScore: scoreData.score,
      status: scoreData.status,
      statusColor: scoreData.statusColor,
      completedTasks: scoreData.completed_tasks,
      totalTasks: scoreData.total_tasks,
      referralsCount,
      businessAmount,
      businessSlipsCount: businessRecords.length,
      oneToOnesCount,
      visitorsCount,
      referralRecords,
      businessRecords,
      oneToOneRecords,
      visitorRecords,
      taskRecords,
    };
  });

  scoredMembers.sort((a, b) => {
    if (b.growthScore !== a.growthScore) return b.growthScore - a.growthScore;
    if (b.completedTasks !== a.completedTasks) return b.completedTasks - a.completedTasks;
    if (b.referralsCount !== a.referralsCount) return b.referralsCount - a.referralsCount;
    if (b.businessAmount !== a.businessAmount) return b.businessAmount - a.businessAmount;
    if (b.oneToOnesCount !== a.oneToOnesCount) return b.oneToOnesCount - a.oneToOnesCount;
    if (b.visitorsCount !== a.visitorsCount) return b.visitorsCount - a.visitorsCount;
    return a.name.localeCompare(b.name);
  });

  const best = scoredMembers[0] || null;
  const hasAnyActivity =
    best &&
    (best.growthScore > 0 ||
      best.completedTasks > 0 ||
      best.referralsCount > 0 ||
      best.businessAmount > 0 ||
      best.oneToOnesCount > 0 ||
      best.visitorsCount > 0);

  if (!hasAnyActivity) {
    return {
      topPerformers: [] as TopPerformerDetailItem[],
      dateLabel,
    };
  }

  const ranked = assignCompetitionRanks(
    scoredMembers,
    (m) => `${m.growthScore}_${m.completedTasks}_${m.referralsCount}_${Math.round(m.businessAmount)}`
  );

  return {
    topPerformers: ranked.slice(0, 5),
    dateLabel,
  };
}

export function filterAndPaginatePerformanceRecords(
  records: PerformanceDetailRecord[],
  options: {
    searchQuery?: string;
    page?: number;
    pageSize?: number;
  }
) {
  const { searchQuery = '', page = 1, pageSize = 12 } = options;
  const q = searchQuery.trim().toLowerCase();

  const filtered = q
    ? (records || []).filter((r) =>
        [
          r.memberName,
          r.companyName,
          r.businessCategory,
          r.chapterName,
          r.directionStatus,
          r.details,
          r.dateStr,
          r.status,
          r.performancePeriod,
          r.amount !== null ? String(r.amount) : '',
        ].some((v) => String(v || '').toLowerCase().includes(q))
      )
    : records || [];

  const filteredTotalAmount = filtered.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const paginated = filtered.slice(startIdx, startIdx + pageSize);

  return {
    filtered,
    paginated,
    totalCount: filtered.length,
    filteredTotalAmount,
    totalPages,
    currentPage: safePage,
    startIndex: filtered.length === 0 ? 0 : startIdx + 1,
    endIndex: startIdx + paginated.length,
  };
}
