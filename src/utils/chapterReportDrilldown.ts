import { isNormalReferral } from '../types';
import {
  isExcludedAdminMember,
  resolveMemberCompanyAndCategory,
} from './adminExclusion';
import { parseSafeDate, safeFormat as format } from './dateUtils';
import { getISTDayBounds, isDateInRange } from './growthScore';
import {
  formatDateDDMMYYYY,
  getMemberInactiveReasons,
  getMemberStatusLabel,
  getSubscriptionDates,
  isMemberActive,
} from './memberStatus';
import {
  getMeetingTimestampInIST,
  isMeetingCancelled,
  isMeetingDone,
} from './recurringMeetingUtils';
import { deduplicateSlips } from './deduplicateSlips';
import {
  buildUsersLookupMap,
  deduplicateGuests,
  deduplicateReferrals,
  formatReferralReference,
  resolveReferralParticipants,
  resolveSlipAmount,
  resolveSlipDisplayParticipants,
  resolveUserDisplayName,
} from './referralAnalytics';

export type ChapterDrilldownCategoryKey =
  | 'active_members'
  | 'inactive_members'
  | 'referrals_sent'
  | 'referrals_received'
  | 'business_sent'
  | 'business_received'
  | 'tys_sent'
  | 'tys_received'
  | 'meetings_scheduled'
  | 'meetings_attended'
  | 'meetings_all'
  | 'o2o_scheduled'
  | 'o2o_completed'
  | 'guests_invited'
  | 'visitors_attended';

export interface ChapterDrilldownRecord {
  id: string;
  memberName: string;
  companyName: string;
  businessCategory: string;
  chapterName: string;
  details: string;
  dateStr: string;
  rawDate: Date | null;
  status: string;
  amount: number | null;
  referenceId?: string;
  secondaryNote?: string;
}

export interface ChapterDrilldownTabOption {
  key: ChapterDrilldownCategoryKey;
  label: string;
  count: number;
  totalAmount?: number;
}

export interface ChapterDrilldownDataset {
  key: ChapterDrilldownCategoryKey;
  title: string;
  subtitle: string;
  records: ChapterDrilldownRecord[];
  totalCount: number;
  totalAmount: number | null;
  showAmountColumn: boolean;
  showTotalAmount: boolean;
  memberColumnLabel: string;
  detailsColumnLabel: string;
  tabs: ChapterDrilldownTabOption[];
}

export interface BuildChapterDrilldownInput {
  category: ChapterDrilldownCategoryKey;
  userChapterId: string | number | null | undefined;
  chapterNameFallback?: string;
  allUsersList: any[];
  lookupUsers?: any[];
  chapters?: any[];
  allReferrals: any[];
  allSlips: any[];
  oneToOnes: any[];
  meetings: any[];
  guestInvitations: any[];
  activeDateRange: { start: Date; end: Date } | null;
}

function buildChaptersLookupMap(chapters?: any[]): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(chapters)) return map;
  for (const c of chapters) {
    if (!c || !c.id) continue;
    const name = String(c.chapter_name || c.chapterName || c.name || '').trim();
    if (name) {
      map.set(String(c.id).trim().toLowerCase(), name);
    }
  }
  return map;
}

function resolveChapterName(
  chapterId: unknown,
  chaptersMap: Map<string, string>,
  explicitName?: unknown,
  fallback: string = 'Not Available'
): string {
  const explicit = String(explicitName || '').trim();
  const idKey = String(chapterId || '').trim().toLowerCase();
  if (idKey && chaptersMap.has(idKey)) {
    return chaptersMap.get(idKey)!;
  }
  if (explicit) return explicit;
  return fallback || 'Not Available';
}

function formatDateDisplay(val: unknown): { dateStr: string; rawDate: Date | null } {
  if (!val) return { dateStr: 'N/A', rawDate: null };
  const rawDate = parseSafeDate(val);
  if (!rawDate) {
    const str = String(val).trim();
    return { dateStr: str || 'N/A', rawDate: null };
  }
  return {
    dateStr: format(rawDate, 'dd MMM yyyy'),
    rawDate,
  };
}

function getUserFromMap(
  userId: unknown,
  usersMap: Map<string, any>
): any | undefined {
  const key = String(userId || '').trim().toLowerCase();
  if (!key) return undefined;
  return usersMap.get(key);
}

function resolveMemberInfo(
  userOrId: any,
  usersMap: Map<string, any>,
  chaptersMap: Map<string, string>,
  chapterFallback: string,
  candidateName?: string | null,
  fallbackName: string = 'Unavailable Member'
) {
  const userObj =
    userOrId && typeof userOrId === 'object'
      ? userOrId
      : getUserFromMap(userOrId, usersMap);

  const memberName = userObj
    ? resolveUserDisplayName(
        userObj.id || userObj.uid,
        usersMap,
        candidateName,
        fallbackName
      )
    : resolveUserDisplayName(
        typeof userOrId === 'string' || typeof userOrId === 'number'
          ? userOrId
          : '',
        usersMap,
        candidateName,
        fallbackName
      );

  const { companyName, businessCategory } =
    resolveMemberCompanyAndCategory(userObj);

  const chapterName = resolveChapterName(
    userObj?.chapter_id || userObj?.chapterId || userObj?.adminId,
    chaptersMap,
    userObj?.chapterName || userObj?.chapter_name,
    chapterFallback
  );

  return {
    userObj,
    memberName,
    companyName,
    businessCategory,
    chapterName,
  };
}

/**
 * Maps a clicked StatGrid card / sub-row label or Chapter Details card label
 * to the exact canonical ChapterDrilldownCategoryKey.
 */
export function mapCardLabelToDrilldownKey(
  label: string
): ChapterDrilldownCategoryKey | null {
  const norm = String(label || '').trim().toLowerCase();
  if (!norm) return null;

  if (norm === 'active members' || norm === 'active') return 'active_members';
  if (norm === 'inactive members' || norm === 'inactive') return 'inactive_members';

  if (norm.includes('thank you')) {
    if (norm.includes('sent')) return 'tys_sent';
    if (norm.includes('received')) return 'tys_received';
    return 'tys_sent';
  }

  if (norm.includes('business')) {
    if (norm.includes('received')) return 'business_received';
    if (norm.includes('sent')) return 'business_sent';
    return 'business_sent';
  }

  if (norm.includes('referral')) {
    if (norm.includes('received')) return 'referrals_received';
    if (norm.includes('sent')) return 'referrals_sent';
    return 'referrals_sent';
  }

  if (norm.includes('one-to-one') || norm.includes('one to one') || norm.includes('1-to-1')) {
    if (norm.includes('completed')) return 'o2o_completed';
    if (norm.includes('scheduled')) return 'o2o_scheduled';
    return 'o2o_scheduled';
  }

  if (norm.includes('meeting')) {
    if (norm.includes('attended') || norm.includes('completed')) return 'meetings_attended';
    if (norm.includes('scheduled')) return 'meetings_scheduled';
    return 'meetings_all';
  }

  if (norm.includes('guest')) {
    if (norm.includes('attended') || norm.includes('visitor')) return 'visitors_attended';
    if (norm.includes('invited')) return 'guests_invited';
    return 'guests_invited';
  }

  return null;
}

/**
 * Builds verified drill-down records for every Chapter Report summary card.
 * Filtering, deduplication, and calculation predicates match MyReport.tsx 1:1
 * so that record counts and summed amounts equal the summary card values exactly.
 */
export function buildChapterReportDrilldownDataset(
  input: BuildChapterDrilldownInput
): ChapterDrilldownDataset {
  const {
    category,
    userChapterId,
    chapterNameFallback = 'My Chapter',
    allUsersList = [],
    lookupUsers = [],
    chapters = [],
    allReferrals = [],
    allSlips = [],
    oneToOnes = [],
    meetings = [],
    guestInvitations = [],
    activeDateRange,
  } = input;

  const usersMap = buildUsersLookupMap([...lookupUsers, ...allUsersList]);
  const chaptersMap = buildChaptersLookupMap(chapters);
  const resolvedChapterLabel = resolveChapterName(
    userChapterId,
    chaptersMap,
    chapterNameFallback,
    chapterNameFallback
  );

  // Chapter Users (excluding Admin Member accounts, identical to MyReport.tsx)
  const chapterUsers = allUsersList.filter((u) => {
    if (isExcludedAdminMember(u, chapters)) return false;
    return String(u.chapter_id || u.chapterId || u.adminId) === String(userChapterId);
  });

  const chapterUserIdSet = new Set<string>();
  chapterUsers.forEach((u) => {
    if (u.id) chapterUserIdSet.add(String(u.id).trim().toLowerCase());
    if (u.uid) chapterUserIdSet.add(String(u.uid).trim().toLowerCase());
  });

  const activeUsersList = chapterUsers.filter((u) => isMemberActive(u));
  const inactiveUsersList = chapterUsers.filter((u) => !isMemberActive(u));

  // Deduplicate source records so duplicate DB rows never inflate counts or totals
  const dedupedReferrals = deduplicateReferrals(allReferrals);
  const dedupedSlips = deduplicateSlips(allSlips);
  const dedupedGuests = deduplicateGuests(guestInvitations);

  // Date-filtered collections (identical predicates to MyReport.tsx)
  const effectiveReferrals = activeDateRange
    ? dedupedReferrals.filter((r) =>
        isDateInRange(r.created_at || r.createdAt, activeDateRange.start, activeDateRange.end)
      )
    : dedupedReferrals;

  const effectiveSlips = activeDateRange
    ? dedupedSlips.filter((s) =>
        isDateInRange(s.created_at || s.createdAt, activeDateRange.start, activeDateRange.end)
      )
    : dedupedSlips;

  const effectiveOneToOnes = activeDateRange
    ? oneToOnes.filter((m) =>
        isDateInRange(
          m.date || m.meeting_date || m.scheduled_date || m.created_at || m.createdAt,
          activeDateRange.start,
          activeDateRange.end
        )
      )
    : oneToOnes;

  const effectiveMeetings = activeDateRange
    ? meetings.filter((m) =>
        isDateInRange(
          m.date || m.meeting_date || m.createdAt || m.created_at,
          activeDateRange.start,
          activeDateRange.end
        )
      )
    : meetings;

  const effectiveGuests = activeDateRange
    ? dedupedGuests.filter((g) =>
        isDateInRange(g.created_at || g.createdAt, activeDateRange.start, activeDateRange.end)
      )
    : dedupedGuests;

  // Index ALL raw referrals so slips referencing collapsed duplicate referral IDs still join properly
  const referralById = new Map<string, any>();
  allReferrals.forEach((r) => {
    if (r?.id) referralById.set(String(r.id).trim().toLowerCase(), r);
  });

  // Referrals scoped to chapter (normalized IDs and complete sender/receiver field aliases)
  const chapterReferrals = effectiveReferrals.filter((r) => {
    if (!isNormalReferral(r)) return false;
    const fromId = String(r.fromUserId || r.from_user_id || r.sender_id || '').trim().toLowerCase();
    const toId = String(r.toUserId || r.to_user_id || r.receiver_id || '').trim().toLowerCase();
    return chapterUserIdSet.has(fromId) || chapterUserIdSet.has(toId);
  });

  const referralsSentRows = chapterReferrals.filter((r) =>
    chapterUserIdSet.has(String(r.fromUserId || r.from_user_id || r.sender_id || '').trim().toLowerCase())
  );
  const referralsReceivedRows = chapterReferrals.filter((r) =>
    chapterUserIdSet.has(String(r.toUserId || r.to_user_id || r.receiver_id || '').trim().toLowerCase())
  );

  // Slips scoped to chapter (normalized IDs and complete sender/receiver field aliases)
  const chapterSlips = effectiveSlips.filter((s) => {
    const fromId = String(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || '').trim().toLowerCase();
    const toId = String(s.toUserId || s.to_user_id || s.receiver_id || '').trim().toLowerCase();
    const ref = referralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
    const refFromId = ref ? String(ref.fromUserId || ref.from_user_id || ref.sender_id || '').trim().toLowerCase() : '';
    const refToId = ref ? String(ref.toUserId || ref.to_user_id || ref.receiver_id || '').trim().toLowerCase() : '';
    return (
      chapterUserIdSet.has(fromId) ||
      chapterUserIdSet.has(toId) ||
      (refFromId !== '' && chapterUserIdSet.has(refFromId)) ||
      (refToId !== '' && chapterUserIdSet.has(refToId))
    );
  });

  const getSlipDirectionParticipants = (s: any) => {
    const ref = referralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
    const senderId = ref
      ? String(ref.fromUserId || ref.from_user_id || ref.sender_id || '').trim().toLowerCase()
      : String(s.toUserId || s.to_user_id || s.receiver_id || '').trim().toLowerCase();
    const receiverId = ref
      ? String(ref.toUserId || ref.to_user_id || ref.receiver_id || '').trim().toLowerCase()
      : String(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || '').trim().toLowerCase();
    const amount = resolveSlipAmount(s, ref);
    return { ref, senderId, receiverId, amount };
  };

  const businessSentEntries = chapterSlips
    .map((s) => ({ slip: s, ...getSlipDirectionParticipants(s) }))
    .filter((entry) => chapterUserIdSet.has(entry.senderId));

  const businessReceivedEntries = chapterSlips
    .map((s) => ({ slip: s, ...getSlipDirectionParticipants(s) }))
    .filter((entry) => chapterUserIdSet.has(entry.receiverId));

  const businessSentTotal = businessSentEntries.reduce((acc, e) => acc + e.amount, 0);
  const businessReceivedTotal = businessReceivedEntries.reduce((acc, e) => acc + e.amount, 0);

  // One-to-One Meetings scoped to chapter
  const chapterO2O = effectiveOneToOnes.filter((m) => {
    const st = String(m.status || '').toUpperCase();
    if (st === 'CANCELLED' || st === 'CANCELED') return false;
    return (
      [m.organizer_id, m.creatorId, m.creator_id, m.sender_id, m.member_id, m.receiver_id].some(
        (id) => id && chapterUserIdSet.has(String(id).trim().toLowerCase())
      ) ||
      (Array.isArray(m.participantIds) &&
        m.participantIds.some((pid: any) => chapterUserIdSet.has(String(pid).trim().toLowerCase())))
    );
  });
  const o2oCompletedList = chapterO2O.filter(
    (m) => String(m.status || '').toUpperCase() === 'COMPLETED'
  );

  // Meetings scoped to chapter
  const chapterMeetings = effectiveMeetings.filter(
    (m) =>
      String(m.chapter_id || m.chapterId || '').trim().toLowerCase() === String(userChapterId || '').trim().toLowerCase() &&
      !isMeetingCancelled(m)
  );
  const meetingsAttendedList = chapterMeetings.filter(
    (m) => m.status === 'COMPLETED' || m.isCompleted === true || m.isCompleted === 'true'
  );
  const nowMs = Date.now();
  const meetingsScheduledList = chapterMeetings.filter((m) => {
    if (isMeetingDone(m)) return false;
    const mTs = getMeetingTimestampInIST(
      m.date || m.meeting_date || m.createdAt || m.created_at,
      m.time
    );
    return mTs !== null && mTs >= nowMs;
  });

  // Guests scoped to chapter
  const isGuestInChapter = (g: any) => {
    const gChap = String(
      g.chapter_id || g.invited_by_chapter || g.invitedByChapter || g.chapterId || ''
    ).trim().toLowerCase();
    const targetChap = String(userChapterId || '').trim().toLowerCase();
    if (gChap && targetChap && gChap === targetChap) return true;
    const inviterId = String(
      g.invited_by_user_id ||
        g.invitedByUserId ||
        g.invited_by ||
        g.invitedBy ||
        g.createdBy ||
        g.created_by ||
        g.inviterId ||
        g.inviter_id ||
        g.user_id ||
        g.memberId ||
        ''
    ).trim().toLowerCase();
    return Boolean(inviterId && chapterUserIdSet.has(inviterId));
  };

  const guestsInvitedList = effectiveGuests.filter(isGuestInChapter);
  const visitorsAttendedList = dedupedGuests.filter((g) => {
    const st = String(g.status || g.attendance_status || '').toLowerCase();
    if (st !== 'present' && st !== 'attended') return false;
    if (activeDateRange) {
      const d = parseSafeDate(
        g.attendance_updated_at ||
          g.updated_at ||
          g.meeting_date ||
          g.createdAt ||
          g.created_at ||
          g.date
      );
      if (!d || !isDateInRange(d, activeDateRange.start, activeDateRange.end)) return false;
    }
    return isGuestInChapter(g);
  });

  // Build records per category
  const mapMemberRows = (list: any[]): ChapterDrilldownRecord[] =>
    list.map((u, idx) => {
      const info = resolveMemberInfo(
        u,
        usersMap,
        chaptersMap,
        resolvedChapterLabel,
        u.name || u.full_name || u.displayName
      );
      const { endDateStr } = getSubscriptionDates(u);
      const subDateVal = endDateStr || u.created_at || u.createdAt;
      const { dateStr, rawDate } = formatDateDisplay(subDateVal);
      const position = String(u.position || u.chapter_position || 'Member')
        .replace(/_/g, ' ')
        .trim();
      const phone = String(u.phone || u.mobile || '').trim();
      const email = String(u.email || '').trim();
      const reasons = !isMemberActive(u) ? getMemberInactiveReasons(u) : [];
      const detailsParts = [
        position ? `Role: ${position}` : '',
        phone ? `Phone: ${phone}` : '',
        email ? `Email: ${email}` : '',
        reasons.length > 0 ? `Note: ${reasons.join(', ')}` : 'Subscription Active',
      ].filter(Boolean);

      return {
        id: String(u.id || u.uid || `member-${idx}`),
        memberName: info.memberName,
        companyName: info.companyName,
        businessCategory: info.businessCategory,
        chapterName: info.chapterName,
        details: detailsParts.join(' • '),
        dateStr: endDateStr ? `Valid till ${formatDateDDMMYYYY(endDateStr)}` : dateStr,
        rawDate,
        status: getMemberStatusLabel(u),
        amount: null,
      };
    });

  const mapReferralRows = (
    list: any[],
    direction: 'sent' | 'received'
  ): ChapterDrilldownRecord[] =>
    list.map((r, idx) => {
      const participants = resolveReferralParticipants(r, usersMap, 'Unavailable Member');
      const primaryId =
        direction === 'sent' ? participants.referredById : participants.referredToId;

      const primaryInfo = resolveMemberInfo(
        primaryId,
        usersMap,
        chaptersMap,
        resolvedChapterLabel,
        direction === 'sent'
          ? participants.referredByName
          : participants.referredToName,
        'Unavailable Member'
      );

      const leadName = String(
        r.contact_name || r.contactName || r.customer_name || 'N/A'
      ).trim();
      const leadPhone = String(
        r.contact_phone || r.contactPhone || r.customer_mobile || ''
      ).trim();
      const req = String(r.business_requirement || r.requirement || '').trim();
      const refCode = formatReferralReference(String(r.id || ''));
      const { dateStr, rawDate } = formatDateDisplay(r.created_at || r.createdAt);
      const refAmt = Number(r.business_amount || r.businessAmount || 0);

      const detailParts = [
        `Referred By: ${participants.referredByName}`,
        `Referred To: ${participants.referredToName}`,
        `Lead: ${leadName}${leadPhone ? ` (${leadPhone})` : ''}`,
        req ? `Req: ${req}` : '',
      ].filter(Boolean);

      return {
        id: String(r.id || `ref-${idx}`),
        memberName: primaryInfo.memberName,
        companyName: primaryInfo.companyName,
        businessCategory: primaryInfo.businessCategory,
        chapterName: primaryInfo.chapterName,
        details: detailParts.join(' • '),
        dateStr,
        rawDate,
        status: String(r.status || 'NEW').trim(),
        amount: Number.isFinite(refAmt) && refAmt > 0 ? refAmt : null,
        referenceId: refCode,
      };
    });

  const mapSlipRows = (
    entries: Array<{ slip: any; ref: any; senderId: string; receiverId: string; amount: number }>,
    mode: 'business_sent' | 'business_received' | 'tys_sent' | 'tys_received'
  ): ChapterDrilldownRecord[] =>
    entries.map(({ slip: s, ref, senderId, receiverId, amount }, idx) => {
      // For business_sent and tys_received, the chapter member is the referral sender / slip recipient.
      // For business_received and tys_sent, the chapter member is the referral receiver / slip submitter.
      const isSenderFocused = mode === 'business_sent' || mode === 'tys_received';
      const primaryId = isSenderFocused ? senderId : receiverId;

      const primaryInfo = resolveMemberInfo(
        primaryId,
        usersMap,
        chaptersMap,
        resolvedChapterLabel,
        isSenderFocused
          ? ref?.senderName || ref?.sender_name || s.toUserName || s.receiver_name
          : ref?.receiverName || ref?.receiver_name || s.fromUserName || s.sender_name,
        'Unavailable Member'
      );

      // Resolve authoritative Thank You Slip sender (Given By) and recipient (Received By)
      const slipParticipants = resolveSlipDisplayParticipants(s, usersMap, 'Unavailable Member');
      const slipGivenByName =
        slipParticipants.givenById || !ref
          ? slipParticipants.givenByName
          : resolveUserDisplayName(
              ref.toUserId || ref.to_user_id || ref.receiver_id,
              usersMap,
              ref.receiverName || ref.receiver_name,
              'Unavailable Member'
            );
      const slipReceivedByName =
        slipParticipants.receivedById || !ref
          ? slipParticipants.receivedByName
          : resolveUserDisplayName(
              ref.fromUserId || ref.from_user_id || ref.sender_id,
              usersMap,
              ref.senderName || ref.sender_name,
              'Unavailable Member'
            );

      const customerName = String(
        s.customer_name ||
          s.customerName ||
          s.contact_name ||
          ref?.contact_name ||
          ref?.contactName ||
          ref?.customer_name ||
          'Client'
      ).trim();

      const desc = String(
        s.business_requirement ||
          s.businessRequirement ||
          s.requirement ||
          ref?.business_requirement ||
          ref?.requirement ||
          s.notes ||
          s.thank_you_message ||
          ''
      ).trim();

      const refIdRaw = String(s.referralId || s.referral_id || '').trim();
      const refCode = formatReferralReference(refIdRaw);
      const { dateStr, rawDate } = formatDateDisplay(
        s.created_at || s.createdAt || s.date
      );

      const relationParts =
        mode === 'business_sent' || mode === 'business_received'
          ? [
              `Given By (TYS): ${slipGivenByName}`,
              `Received By (TYS): ${slipReceivedByName}`,
            ]
          : [
              `Given By: ${slipGivenByName}`,
              `Received By: ${slipReceivedByName}`,
            ];

      const detailParts = [
        ...relationParts,
        `Customer: ${customerName}`,
        refCode !== 'N/A' ? `Ref: ${refCode}` : '',
        desc || '',
      ].filter(Boolean);

      return {
        id: `${mode}-${String(s.id || idx)}`,
        memberName: primaryInfo.memberName,
        companyName: primaryInfo.companyName,
        businessCategory: primaryInfo.businessCategory,
        chapterName: primaryInfo.chapterName,
        details: detailParts.join(' • '),
        dateStr,
        rawDate,
        status: String(ref?.status || s.status || 'Completed').trim(),
        amount,
        referenceId: refCode,
      };
    });

  const mapMeetingRows = (list: any[]): ChapterDrilldownRecord[] =>
    list.map((m, idx) => {
      const hostId = m.admin_id || m.host_id || m.created_by || '';
      const hostUser = getUserFromMap(hostId, usersMap);
      const hostIsExcludedAdmin = hostUser ? isExcludedAdminMember(hostUser, chapters) : false;

      // Summarize attendance & collection across chapter members
      const attendanceMap =
        m.attendance && typeof m.attendance === 'object' ? m.attendance : {};
      const amountMap =
        m.amount_collected && typeof m.amount_collected === 'object'
          ? m.amount_collected
          : {};

      let presentCount = 0;
      let absentCount = 0;
      let subCount = 0;
      Object.entries(attendanceMap).forEach(([uid, st]) => {
        const u = getUserFromMap(uid, usersMap);
        if (u && isExcludedAdminMember(u, chapters)) return;
        const norm = String(st || '').toLowerCase();
        if (norm === 'present') presentCount++;
        else if (norm === 'substitute' || norm === 'sub') subCount++;
        else if (norm === 'absent') absentCount++;
      });

      let collectedTotal = 0;
      Object.entries(amountMap).forEach(([uid, amt]) => {
        const u = getUserFromMap(uid, usersMap);
        if (u && isExcludedAdminMember(u, chapters)) return;
        const num = Number(amt || 0);
        if (Number.isFinite(num) && num > 0) collectedTotal += num;
      });
      const meetingAmt = Number(m.meeting_amount || m.default_amount || 0);
      const displayAmt =
        collectedTotal > 0 ? collectedTotal : meetingAmt > 0 ? meetingAmt : null;

      let memberName = `${resolvedChapterLabel} Meeting`;
      let companyName = 'Chapter Event';
      let businessCategory = 'Weekly / Chapter Meeting';

      if (hostUser && !hostIsExcludedAdmin) {
        const hostInfo = resolveMemberInfo(
          hostUser,
          usersMap,
          chaptersMap,
          resolvedChapterLabel
        );
        memberName = hostInfo.memberName;
        companyName = hostInfo.companyName;
        businessCategory = hostInfo.businessCategory;
      }

      const title = String(m.title || m.topic || 'Weekly Chapter Meeting').trim();
      const location = String(m.location || m.venue || '').trim();
      const timeStr = String(m.time || '').trim();
      const { dateStr, rawDate } = formatDateDisplay(
        m.date || m.meeting_date || m.created_at || m.createdAt
      );

      const attParts: string[] = [];
      if (presentCount > 0 || absentCount > 0 || subCount > 0) {
        attParts.push(
          `Attendance: ${presentCount} Present, ${subCount} Substitute, ${absentCount} Absent`
        );
      }
      const detailParts = [
        title,
        timeStr ? `Time: ${timeStr}` : '',
        location ? `Venue: ${location}` : '',
        ...attParts,
      ].filter(Boolean);

      const isCompleted =
        m.status === 'COMPLETED' || m.isCompleted === true || m.isCompleted === 'true';

      return {
        id: String(m.id || `meeting-${idx}`),
        memberName,
        companyName,
        businessCategory,
        chapterName: resolveChapterName(
          m.chapter_id || m.chapterId,
          chaptersMap,
          m.chapter_name,
          resolvedChapterLabel
        ),
        details: detailParts.join(' • '),
        dateStr: timeStr ? `${dateStr} (${timeStr})` : dateStr,
        rawDate,
        status: isCompleted ? 'Completed' : String(m.status || 'Scheduled'),
        amount: displayAmt,
      };
    });

  const mapO2ORows = (list: any[]): ChapterDrilldownRecord[] =>
    list.map((m, idx) => {
      const initiatorCandidates = [
        m.organizer_id,
        m.sender_id,
        m.creator_id,
        m.creatorId,
      ]
        .filter(Boolean)
        .map(String);
      const partnerCandidates = [m.receiver_id, m.member_id]
        .filter(Boolean)
        .map(String);

      const allParticipants = [
        ...initiatorCandidates,
        ...partnerCandidates,
        ...(Array.isArray(m.participantIds) ? m.participantIds.map(String) : []),
      ];

      const primaryId =
        allParticipants.find((id) => chapterUserIdSet.has(id)) ||
        allParticipants[0] ||
        '';
      const partnerId =
        allParticipants.find((id) => id !== primaryId) ||
        partnerCandidates[0] ||
        '';

      const primaryInfo = resolveMemberInfo(
        primaryId,
        usersMap,
        chaptersMap,
        resolvedChapterLabel,
        m.sender_name || m.organizer_name
      );
      const partnerInfo = resolveMemberInfo(
        partnerId,
        usersMap,
        chaptersMap,
        resolvedChapterLabel,
        m.receiver_name || m.partner_name,
        'Partner'
      );

      const { dateStr, rawDate } = formatDateDisplay(
        m.date || m.meeting_date || m.scheduled_date || m.created_at || m.createdAt
      );
      const timeStr = String(m.scheduled_time || m.time || m.meeting_time || '').trim();
      const venue = String(m.venue || m.meeting_location || m.location || '').trim();
      const title = String(m.title || 'One-to-One Meeting').trim();
      const notes = String(m.notes || m.description || '').trim();

      const detailParts = [
        `With: ${partnerInfo.memberName}${
          partnerInfo.companyName !== 'Not Available'
            ? ` (${partnerInfo.companyName})`
            : ''
        }`,
        title,
        venue ? `Venue: ${venue}` : '',
        notes ? `Notes: ${notes}` : '',
      ].filter(Boolean);

      return {
        id: String(m.id || `o2o-${idx}`),
        memberName: primaryInfo.memberName,
        companyName: primaryInfo.companyName,
        businessCategory: primaryInfo.businessCategory,
        chapterName: primaryInfo.chapterName,
        details: detailParts.join(' • '),
        dateStr: timeStr ? `${dateStr} (${timeStr})` : dateStr,
        rawDate,
        status: String(m.status || 'SCHEDULED').trim(),
        amount: null,
      };
    });

  const mapGuestRows = (list: any[], attendedMode: boolean): ChapterDrilldownRecord[] =>
    list.map((g, idx) => {
      const inviterId = String(
        g.invited_by_user_id ||
          g.invitedByUserId ||
          g.invited_by ||
          g.invitedBy ||
          g.createdBy ||
          g.created_by ||
          g.inviterId ||
          g.inviter_id ||
          g.user_id ||
          g.memberId ||
          ''
      ).trim();

      const inviterInfo = resolveMemberInfo(
        inviterId,
        usersMap,
        chaptersMap,
        resolvedChapterLabel,
        g.invited_by_name || g.inviterName,
        'Chapter Member'
      );

      const guestName = String(g.guest_name || g.guestName || g.name || 'Guest').trim();
      const guestPhone = String(
        g.guest_phone || g.guestPhone || g.phone || g.guest_whatsapp || ''
      ).trim();
      const guestBiz = String(
        g.guest_business || g.business_category || g.guestBusiness || ''
      ).trim();
      const meetingTitle = String(g.meeting_title || 'Chapter Meeting').trim();
      const venue = String(g.venue || g.meeting_venue || '').trim();

      const dateVal = attendedMode
        ? g.attendance_updated_at ||
          g.updated_at ||
          g.meeting_date ||
          g.createdAt ||
          g.created_at ||
          g.date
        : g.meeting_date || g.created_at || g.createdAt;
      const { dateStr, rawDate } = formatDateDisplay(dateVal);

      const detailParts = [
        `Guest: ${guestName}${guestPhone ? ` (${guestPhone})` : ''}`,
        guestBiz ? `Guest Business: ${guestBiz}` : '',
        meetingTitle ? `Meeting: ${meetingTitle}` : '',
        venue ? `Venue: ${venue}` : '',
      ].filter(Boolean);

      const chapterName = resolveChapterName(
        g.chapter_id || g.invited_by_chapter || g.invitedByChapter || g.chapterId,
        chaptersMap,
        g.chapter_name || inviterInfo.chapterName,
        resolvedChapterLabel
      );

      return {
        id: String(g.id || `guest-${idx}`),
        memberName: inviterInfo.memberName,
        companyName: inviterInfo.companyName,
        businessCategory: inviterInfo.businessCategory,
        chapterName,
        details: detailParts.join(' • '),
        dateStr,
        rawDate,
        status: String(g.attendance_status || g.status || 'Pending').trim(),
        amount: null,
      };
    });

  // Return exact dataset matching the requested category
  switch (category) {
    case 'active_members':
    case 'inactive_members': {
      const activeRecords = mapMemberRows(activeUsersList);
      const inactiveRecords = mapMemberRows(inactiveUsersList);
      const isAct = category === 'active_members';
      const selected = isAct ? activeRecords : inactiveRecords;
      return {
        key: category,
        title: isAct ? 'Active Chapter Members' : 'Inactive Chapter Members',
        subtitle: `${resolvedChapterLabel} — ${isAct ? 'Active subscription & account status' : 'Expired, suspended, or inactive members'}`,
        records: selected,
        totalCount: selected.length,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        memberColumnLabel: 'Member Name',
        detailsColumnLabel: 'Member & Subscription Details',
        tabs: [
          { key: 'active_members', label: 'Active Members', count: activeRecords.length },
          { key: 'inactive_members', label: 'Inactive Members', count: inactiveRecords.length },
        ],
      };
    }

    case 'referrals_sent':
    case 'referrals_received': {
      const sentRecords = mapReferralRows(referralsSentRows, 'sent');
      const receivedRecords = mapReferralRows(referralsReceivedRows, 'received');
      const isSent = category === 'referrals_sent';
      const selected = isSent ? sentRecords : receivedRecords;
      return {
        key: category,
        title: isSent ? 'Referrals Sent' : 'Referrals Received',
        subtitle: `${resolvedChapterLabel} — Complete referral records`,
        records: selected,
        totalCount: selected.length,
        totalAmount: null,
        showAmountColumn: selected.some((r) => r.amount !== null && r.amount > 0),
        showTotalAmount: false,
        memberColumnLabel: isSent ? 'Given By (Member)' : 'Received By (Member)',
        detailsColumnLabel: 'Referral Details',
        tabs: [
          { key: 'referrals_sent', label: 'Sent', count: sentRecords.length },
          { key: 'referrals_received', label: 'Received', count: receivedRecords.length },
        ],
      };
    }

    case 'business_sent':
    case 'business_received': {
      const sentRecords = mapSlipRows(businessSentEntries, 'business_sent');
      const receivedRecords = mapSlipRows(businessReceivedEntries, 'business_received');
      const isSent = category === 'business_sent';
      const selected = isSent ? sentRecords : receivedRecords;
      const selectedTotal = isSent ? businessSentTotal : businessReceivedTotal;
      return {
        key: category,
        title: isSent ? 'Business Sent (Generated)' : 'Business Received',
        subtitle: `${resolvedChapterLabel} — Verified transaction records & amounts`,
        records: selected,
        totalCount: selected.length,
        totalAmount: selectedTotal,
        showAmountColumn: true,
        showTotalAmount: true,
        memberColumnLabel: isSent ? 'Generated By (Member)' : 'Received By (Member)',
        detailsColumnLabel: 'Transaction Details',
        tabs: [
          {
            key: 'business_sent',
            label: 'Business Sent',
            count: sentRecords.length,
            totalAmount: businessSentTotal,
          },
          {
            key: 'business_received',
            label: 'Business Received',
            count: receivedRecords.length,
            totalAmount: businessReceivedTotal,
          },
        ],
      };
    }

    case 'tys_sent':
    case 'tys_received': {
      const sentRecords = mapSlipRows(businessReceivedEntries, 'tys_sent');
      const receivedRecords = mapSlipRows(businessSentEntries, 'tys_received');
      const isSent = category === 'tys_sent';
      const selected = isSent ? sentRecords : receivedRecords;
      const selectedTotal = isSent ? businessReceivedTotal : businessSentTotal;
      return {
        key: category,
        title: isSent ? 'Thank You Slips Sent' : 'Thank You Slips Received',
        subtitle: `${resolvedChapterLabel} — Verified Thank You Slip records`,
        records: selected,
        totalCount: selected.length,
        totalAmount: selectedTotal,
        showAmountColumn: true,
        showTotalAmount: true,
        memberColumnLabel: isSent ? 'Submitted By (Member)' : 'Credited To (Member)',
        detailsColumnLabel: 'Thank You Slip Details',
        tabs: [
          {
            key: 'tys_sent',
            label: 'Sent',
            count: sentRecords.length,
            totalAmount: businessReceivedTotal,
          },
          {
            key: 'tys_received',
            label: 'Received',
            count: receivedRecords.length,
            totalAmount: businessSentTotal,
          },
        ],
      };
    }

    case 'meetings_scheduled':
    case 'meetings_attended':
    case 'meetings_all': {
      const scheduledRecords = mapMeetingRows(meetingsScheduledList);
      const attendedRecords = mapMeetingRows(meetingsAttendedList);
      const allRecords = mapMeetingRows(chapterMeetings);
      const selected =
        category === 'meetings_scheduled'
          ? scheduledRecords
          : category === 'meetings_attended'
            ? attendedRecords
            : allRecords;
      const totalMeetingAmount = selected.reduce(
        (sum, r) => sum + (Number(r.amount) || 0),
        0
      );
      return {
        key: category,
        title:
          category === 'meetings_scheduled'
            ? 'Chapter Meetings — Scheduled'
            : category === 'meetings_attended'
              ? 'Chapter Meetings — Attended / Completed'
              : 'Chapter Meetings — All Records',
        subtitle: `${resolvedChapterLabel} — Chapter meeting sessions & attendance`,
        records: selected,
        totalCount: selected.length,
        totalAmount: totalMeetingAmount > 0 ? totalMeetingAmount : null,
        showAmountColumn: selected.some((r) => r.amount !== null && r.amount > 0),
        showTotalAmount: totalMeetingAmount > 0,
        memberColumnLabel: 'Meeting Host / Organizer',
        detailsColumnLabel: 'Meeting & Attendance Details',
        tabs: [
          {
            key: 'meetings_scheduled',
            label: 'Scheduled',
            count: scheduledRecords.length,
          },
          {
            key: 'meetings_attended',
            label: 'Attended',
            count: attendedRecords.length,
          },
          {
            key: 'meetings_all',
            label: 'All Meetings',
            count: allRecords.length,
          },
        ],
      };
    }

    case 'o2o_scheduled':
    case 'o2o_completed': {
      const scheduledRecords = mapO2ORows(chapterO2O);
      const completedRecords = mapO2ORows(o2oCompletedList);
      const isComp = category === 'o2o_completed';
      const selected = isComp ? completedRecords : scheduledRecords;
      return {
        key: category,
        title: isComp
          ? 'One-to-One Meetings — Completed'
          : 'One-to-One Meetings — Scheduled',
        subtitle: `${resolvedChapterLabel} — Member 1-to-1 meeting records`,
        records: selected,
        totalCount: selected.length,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        memberColumnLabel: 'Member',
        detailsColumnLabel: 'Meeting & Partner Details',
        tabs: [
          {
            key: 'o2o_scheduled',
            label: 'Scheduled',
            count: scheduledRecords.length,
          },
          {
            key: 'o2o_completed',
            label: 'Completed',
            count: completedRecords.length,
          },
        ],
      };
    }

    case 'guests_invited':
    case 'visitors_attended': {
      const invitedRecords = mapGuestRows(guestsInvitedList, false);
      const attendedRecords = mapGuestRows(visitorsAttendedList, true);
      const isAtt = category === 'visitors_attended';
      const selected = isAtt ? attendedRecords : invitedRecords;
      return {
        key: category,
        title: isAtt ? 'Guests — Visitor Attended' : 'Guests — Invited',
        subtitle: `${resolvedChapterLabel} — Invited guests & visitor attendance`,
        records: selected,
        totalCount: selected.length,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        memberColumnLabel: 'Invited By (Member)',
        detailsColumnLabel: 'Guest & Meeting Details',
        tabs: [
          {
            key: 'guests_invited',
            label: 'Invited',
            count: invitedRecords.length,
          },
          {
            key: 'visitors_attended',
            label: 'Visitor Attended',
            count: attendedRecords.length,
          },
        ],
      };
    }
  }
}

export function filterAndPaginateDrilldownRecords(
  records: ChapterDrilldownRecord[],
  options: {
    searchQuery?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    pageSize?: number;
  }
) {
  const {
    searchQuery = '',
    startDate = '',
    endDate = '',
    page = 1,
    pageSize = 12,
  } = options;

  const q = searchQuery.trim().toLowerCase();
  const startBounds = startDate ? getISTDayBounds(startDate).start : null;
  const endBounds = endDate ? getISTDayBounds(endDate).end : null;

  const filtered = (records || []).filter((r) => {
    if (startBounds && r.rawDate && r.rawDate < startBounds) return false;
    if (endBounds && r.rawDate && r.rawDate > endBounds) return false;

    if (q) {
      const matched = [
        r.memberName,
        r.companyName,
        r.businessCategory,
        r.chapterName,
        r.details,
        r.dateStr,
        r.status,
        r.referenceId,
        r.amount !== null ? String(r.amount) : '',
      ].some((v) => String(v || '').toLowerCase().includes(q));
      if (!matched) return false;
    }
    return true;
  });

  const filteredTotalAmount = filtered.reduce(
    (sum, r) => sum + (Number(r.amount) || 0),
    0
  );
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
