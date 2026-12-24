import { isNormalReferral, isOfflineReferral } from '../types';
import { parseSafeDate } from './dateUtils';
import { deduplicateSlips } from './deduplicateSlips';
import { getISTDateString, getISTDayBounds } from './growthScore';

export interface BusinessTransactionRow {
  id: string;
  slipId: string;
  referralId: string;
  displayReferralId: string;
  date: string;
  rawDate: Date | null;
  givenById: string;
  givenByName: string;
  receivedById: string;
  receivedByName: string;
  customerName: string;
  businessDescription: string;
  businessValue: number;
  thankYouSlipAmount: number;
  status: string;
  notes: string;
  chapterId: string;
  isOffline: boolean;
  directionForUser?: 'given' | 'received' | 'both' | 'other';
}

export interface BusinessSummary {
  businessSentTotal: number;
  businessGeneratedTotal: number;
  businessReceivedTotal: number;
  totalBusiness: number;
  thisMonthBusiness: number;
  todayBusiness: number;
  businessSentCount: number;
  businessReceivedCount: number;
  thankYouSlipsSentCount: number;
  thankYouSlipsReceivedCount: number;
}

export function normalizeId(val: any): string {
  if (val === null || val === undefined) return '';
  const str = String(val).trim();
  if (!str || str === 'null' || str === 'undefined') return '';
  return str.toLowerCase();
}

export function getCandidateUserIds(user: any): string[] {
  if (!user) return [];
  const raw = [
    user.id,
    user.uid,
    user.user_id,
    user.userId,
    user.member_id,
    user.memberId,
  ];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (item === null || item === undefined) continue;
    const str = String(item).trim();
    if (!str || str === 'null' || str === 'undefined') continue;
    const key = str.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(str);
    }
  }
  return result;
}

export function buildCandidateIdSet(user: any): Set<string> {
  return new Set(getCandidateUserIds(user).map((id) => id.toLowerCase()));
}

export function idsMatch(idA: any, idB: any): boolean {
  const a = normalizeId(idA);
  const b = normalizeId(idB);
  return Boolean(a && b && a === b);
}

/**
 * Resolves the authoritative referral sender (Given By) and receiver (Received By) IDs.
 */
export function getReferralParticipantIds(ref: any): { senderId: string; receiverId: string } {
  if (!ref) return { senderId: '', receiverId: '' };
  const senderId = String(ref.sender_id || ref.from_user_id || ref.fromUserId || '').trim();
  const receiverId = String(ref.receiver_id || ref.to_user_id || ref.toUserId || '').trim();
  return { senderId, receiverId };
}

/**
 * Resolves Thank You Slip creator (submitted by / business receiver) and recipient (credited to / referral giver).
 * Note DB semantics:
 * - slip.from_user_id / slip.sender_id / slip.submitted_by = member submitting the Thank You Slip (Received the referral & business)
 * - slip.to_user_id / slip.receiver_id = member receiving the Thank You Slip (Gave the referral / generated the business)
 */
export function getSlipParticipantIds(
  slip: any,
  linkedReferral?: any
): {
  slipSenderId: string;
  slipReceiverId: string;
  businessGivenById: string;
  businessReceivedById: string;
} {
  const slipSenderId = String(
    slip?.from_user_id || slip?.fromUserId || slip?.submitted_by || slip?.sender_id || ''
  ).trim();
  const slipReceiverId = String(
    slip?.to_user_id || slip?.toUserId || slip?.receiver_id || ''
  ).trim();

  if (linkedReferral) {
    const refParts = getReferralParticipantIds(linkedReferral);
    return {
      slipSenderId,
      slipReceiverId,
      businessGivenById: refParts.senderId || slipReceiverId,
      businessReceivedById: refParts.receiverId || slipSenderId,
    };
  }

  return {
    slipSenderId,
    slipReceiverId,
    businessGivenById: slipReceiverId,
    businessReceivedById: slipSenderId,
  };
}

/**
 * Single source of truth for Thank You Slip / Referral business monetary value.
 */
export function resolveSlipAmount(slip: any, linkedReferral?: any): number {
  if (!slip) return 0;
  const slipAmount = Number(
    slip.businessValue ??
      slip.business_value ??
      slip.amount ??
      slip.transactionValue ??
      slip.transaction_value ??
      0
  );
  const refAmount = Number(linkedReferral?.business_amount || linkedReferral?.businessAmount || 0);

  if (Number.isFinite(refAmount) && refAmount > 0) {
    if (Number.isFinite(slipAmount) && slipAmount > 0) {
      const slipUpdatedMs = parseSafeDate(slip.updated_at || slip.updatedAt)?.getTime() || 0;
      const refUpdatedMs = parseSafeDate(linkedReferral?.updated_at || linkedReferral?.updatedAt)?.getTime() || 0;
      if (slipUpdatedMs > 0 && slipUpdatedMs > refUpdatedMs) {
        return slipAmount;
      }
    }
    return refAmount;
  }

  return Number.isFinite(slipAmount) ? slipAmount : 0;
}

/**
 * Generic deduplication by record ID (case-insensitive), keeping the most recently updated entry.
 */
export function deduplicateById<T extends Record<string, any>>(items: T[]): T[] {
  if (!Array.isArray(items)) return [];
  const byId = new Map<string, T>();
  const noId: T[] = [];
  for (const item of items) {
    if (!item) continue;
    const rawId = String(item.id || '').trim();
    if (!rawId) {
      noId.push(item);
      continue;
    }
    const key = rawId.toLowerCase();
    const existing = byId.get(key);
    if (!existing) {
      byId.set(key, item);
    } else {
      const existingTime =
        parseSafeDate(existing.updated_at || existing.updatedAt || existing.created_at || existing.createdAt)?.getTime() || 0;
      const currentTime =
        parseSafeDate(item.updated_at || item.updatedAt || item.created_at || item.createdAt)?.getTime() || 0;
      if (currentTime >= existingTime) {
        byId.set(key, item);
      }
    }
  }
  return [...byId.values(), ...noId];
}

/**
 * Deduplicates guest invitation/visitor records by ID and by (meeting_id/date, phone/name) fingerprint
 * so duplicate rows with different IDs for the same guest and meeting are counted once.
 */
export function deduplicateGuests<T extends Record<string, any>>(guests: T[]): T[] {
  if (!Array.isArray(guests)) return [];
  const byId = deduplicateById(guests);
  const byFingerprint = new Map<string, T>();
  const passthrough: T[] = [];

  for (const g of byId) {
    const meetingKey = String(g.meeting_id || g.meetingId || g.meeting_date || g.date || '').trim().toLowerCase();
    const phoneDigits = String(g.guest_phone || g.phone || g.mobile || g.contact_phone || '')
      .replace(/\D/g, '')
      .slice(-10);
    const guestName = String(g.guest_name || g.guestName || g.name || '')
      .trim()
      .toLowerCase();

    const inviterId = String(
      g.invited_by_user_id || g.invited_by || g.created_by || g.createdBy || g.inviter_id || g.inviterId || g.user_id || g.member_id || ''
    ).trim().toLowerCase();

    // Require reliable meeting identifier (meeting_id or meeting_date) and either a phone number
    // or (guest name + inviter ID). Never merge records using guest name or phone alone.
    if (!meetingKey || (!phoneDigits && (!guestName || !inviterId))) {
      passthrough.push(g);
      continue;
    }

    const fp = phoneDigits ? `${meetingKey}|p:${phoneDigits}` : `${meetingKey}|n:${guestName}|i:${inviterId}`;
    const existing = byFingerprint.get(fp);
    if (!existing) {
      byFingerprint.set(fp, g);
    } else {
      // Prefer records marked Present/Attended over Pending, otherwise prefer latest updated
      const isPresentStatus = (row: any) => {
        const st = String(row.attendance_status || row.attendanceStatus || row.status || '').toLowerCase();
        return row.attended === true || row.is_present === true || st.includes('present') || st.includes('attended');
      };
      const existingPresent = isPresentStatus(existing);
      const currentPresent = isPresentStatus(g);
      if (currentPresent && !existingPresent) {
        byFingerprint.set(fp, g);
      } else if (currentPresent === existingPresent) {
        const existingTime =
          parseSafeDate(existing.attendance_updated_at || existing.updated_at || existing.updatedAt || existing.created_at || existing.createdAt)?.getTime() || 0;
        const currentTime =
          parseSafeDate(g.attendance_updated_at || g.updated_at || g.updatedAt || g.created_at || g.createdAt)?.getTime() || 0;
        if (currentTime >= existingTime) {
          byFingerprint.set(fp, g);
        }
      }
    }
  }

  return [...byFingerprint.values(), ...passthrough];
}

/**
 * Deduplicates referral lists while preserving distinct referrals:
 * 1. Exact ID duplicates are collapsed (latest updated_at wins).
 * 2. Accidental duplicate submissions (same sender, same receiver, same normalized phone/contact_name,
 *    same non-empty requirement, AND same IST calendar date or submitted within 5 minutes) are collapsed.
 *    Genuine repeat referrals to the same contact on different dates are always preserved independently.
 */
export function deduplicateReferrals<T extends Record<string, any>>(referrals: T[]): T[] {
  if (!referrals || !Array.isArray(referrals)) return [];

  const byId = new Map<string, T>();
  for (const r of referrals) {
    if (!r) continue;
    const id = String(r.id || '').trim();
    if (!id) continue;
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, r);
    } else {
      const existingTime = parseSafeDate(existing.updated_at || existing.updatedAt || existing.created_at || existing.createdAt)?.getTime() || 0;
      const currentTime = parseSafeDate(r.updated_at || r.updatedAt || r.created_at || r.createdAt)?.getTime() || 0;
      if (currentTime >= existingTime) {
        byId.set(id, r);
      }
    }
  }

  const STATUS_PRIORITY: Record<string, number> = {
    COMPLETED: 5,
    CONVERTED: 4,
    CLOSED: 4,
    CONTACTED: 3,
    IN_PROGRESS: 2,
    NEW: 1,
    PENDING: 1,
    NOT_CONVERTED: 2,
    REJECTED: 2,
  };

  const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;
  const byBaseKey = new Map<string, Array<{ record: T; dateStr: string; timeMs: number }>>();
  const passthrough: T[] = [];

  for (const r of byId.values()) {
    // Never merge offline marker referrals by fingerprint
    if (isOfflineReferral(r)) {
      passthrough.push(r);
      continue;
    }
    const { senderId, receiverId } = getReferralParticipantIds(r);
    const phoneDigits = String(r.contact_phone || r.contactPhone || r.customer_mobile || '')
      .replace(/\D/g, '')
      .slice(-10);
    const contactName = String(r.contact_name || r.contactName || r.customer_name || '')
      .trim()
      .toLowerCase();
    const req = String(r.business_requirement || r.requirement || '')
      .trim()
      .toLowerCase();
    const parsedDate = parseSafeDate(r.created_at || r.createdAt || r.date);

    // Require participants, contact identifier, requirement, and a valid timestamp.
    // Never collapse referrals using contact name or phone number alone.
    if (!senderId || !receiverId || (!phoneDigits && !contactName) || !req || !parsedDate) {
      passthrough.push(r);
      continue;
    }

    const baseKey = `${senderId.toLowerCase()}|${receiverId.toLowerCase()}|${phoneDigits || contactName}|${req}`;
    const dateStr = getISTDateString(parsedDate);
    const timeMs = parsedDate.getTime();

    const bucket = byBaseKey.get(baseKey);
    if (!bucket) {
      byBaseKey.set(baseKey, [{ record: r, dateStr, timeMs }]);
      continue;
    }

    // Only collapse if submitted on the same IST date or within 5 minutes (accidental double-submit across midnight).
    const matchIdx = bucket.findIndex(
      (entry) => entry.dateStr === dateStr || Math.abs(entry.timeMs - timeMs) <= DUPLICATE_WINDOW_MS
    );
    if (matchIdx === -1) {
      bucket.push({ record: r, dateStr, timeMs });
    } else {
      const existing = bucket[matchIdx].record;
      const existingStatus = String(existing.status || '').toUpperCase().replace(/[^A-Z_]/g, '_');
      const currentStatus = String(r.status || '').toUpperCase().replace(/[^A-Z_]/g, '_');
      const existingPrio = STATUS_PRIORITY[existingStatus] || 0;
      const currentPrio = STATUS_PRIORITY[currentStatus] || 0;

      if (currentPrio > existingPrio) {
        bucket[matchIdx] = { record: r, dateStr, timeMs };
      } else if (currentPrio === existingPrio) {
        // Keep earliest created record on tie
        if (timeMs > 0 && (bucket[matchIdx].timeMs === 0 || timeMs < bucket[matchIdx].timeMs)) {
          bucket[matchIdx] = { record: r, dateStr, timeMs };
        }
      }
    }
  }

  const kept: T[] = [];
  for (const bucket of byBaseKey.values()) {
    for (const entry of bucket) {
      kept.push(entry.record);
    }
  }

  return [...kept, ...passthrough].sort((a, b) => {
    const tA = parseSafeDate(a.created_at || a.createdAt || 0)?.getTime() || 0;
    const tB = parseSafeDate(b.created_at || b.createdAt || 0)?.getTime() || 0;
    return tB - tA;
  });
}

export function buildUsersLookupMap(users: any[]): Map<string, any> {
  const map = new Map<string, any>();
  if (!Array.isArray(users)) return map;
  for (const u of users) {
    if (!u) continue;
    const keys = [u.id, u.uid, u.user_id, u.userId, u.member_id, u.memberId];
    for (const k of keys) {
      if (k !== null && k !== undefined && String(k).trim()) {
        map.set(String(k).trim().toLowerCase(), u);
      }
    }
  }
  return map;
}

const INVALID_NAME_VALUES = new Set([
  'member',
  'this member',
  'unknown member',
  'unknown',
  'partner',
  'a partner',
  'user',
  'n/a',
  'na',
  'null',
  'undefined',
  '[object object]',
  'referrer',
  'recipient',
  'sender',
  'receiver',
]);

export function isDeletedOrArchivedUser(u: any): boolean {
  if (!u || typeof u !== 'object') return false;
  const isDeletedFlag = u.deleted === true || u.deleted === 'true';
  const st = String(u.status || '').trim().toUpperCase();
  const ms = String(u.membershipStatus || u.membership_status || '').trim().toUpperCase();
  return isDeletedFlag || st === 'DELETED' || ms === 'DELETED';
}

export function resolveUserDisplayName(
  userId: string | number | null | undefined,
  usersMap: Map<string, any>,
  candidateName?: string | null,
  fallback = 'Unavailable Member'
): string {
  const idStr = userId !== null && userId !== undefined ? String(userId).trim() : '';
  if (idStr) {
    const u = usersMap.get(idStr.toLowerCase());
    if (u) {
      const name = String(u.name || u.displayName || u.full_name || '').trim();
      const deleted = isDeletedOrArchivedUser(u);
      if (name && !INVALID_NAME_VALUES.has(name.toLowerCase())) {
        return deleted ? `${name} (Unavailable)` : name;
      }
      if (deleted) {
        return 'Unavailable Member';
      }
    }
  }
  if (candidateName && typeof candidateName === 'string') {
    const clean = candidateName.trim();
    if (clean && !INVALID_NAME_VALUES.has(clean.toLowerCase())) {
      return clean;
    }
  }
  return fallback;
}

export interface ResolvedReferralParticipants {
  referredById: string;
  referredByName: string;
  referredToId: string;
  referredToName: string;
  isReferredByUnavailable: boolean;
  isReferredToUnavailable: boolean;
}

/**
 * Authoritative name + ID resolution for Referrals:
 * - Referred By: sender_id / from_user_id (member who gave the referral)
 * - Referred To: receiver_id / to_user_id (member who received the referral)
 */
export function resolveReferralParticipants(
  ref: any,
  usersMap: Map<string, any>,
  fallback = 'Unavailable Member'
): ResolvedReferralParticipants {
  const { senderId, receiverId } = getReferralParticipantIds(ref);
  const senderUser = senderId ? usersMap.get(senderId.toLowerCase()) : undefined;
  const receiverUser = receiverId ? usersMap.get(receiverId.toLowerCase()) : undefined;

  const senderCandidate =
    ref?.sender?.name ||
    ref?.sender_name ||
    ref?.senderName ||
    ref?.fromUserName ||
    ref?.from_user_name ||
    null;
  const receiverCandidate =
    ref?.receiver?.name ||
    ref?.receiver_name ||
    ref?.receiverName ||
    ref?.toUserName ||
    ref?.to_user_name ||
    null;

  const referredByName = resolveUserDisplayName(senderId, usersMap, senderCandidate, fallback);
  const referredToName = resolveUserDisplayName(receiverId, usersMap, receiverCandidate, fallback);

  return {
    referredById: senderId,
    referredByName,
    referredToId: receiverId,
    referredToName,
    isReferredByUnavailable:
      !senderId || isDeletedOrArchivedUser(senderUser) || referredByName === fallback,
    isReferredToUnavailable:
      !receiverId || isDeletedOrArchivedUser(receiverUser) || referredToName === fallback,
  };
}

export interface ResolvedSlipDisplayParticipants {
  givenById: string;
  givenByName: string;
  receivedById: string;
  receivedByName: string;
  isGivenByUnavailable: boolean;
  isReceivedByUnavailable: boolean;
}

/**
 * Authoritative name + ID resolution for Thank You Slips:
 * - Given By: from_user_id / submitted_by / sender_id (member who sent the Thank You Slip)
 * - Received By: to_user_id / receiver_id (member who received the Thank You Slip)
 */
export function resolveSlipDisplayParticipants(
  slip: any,
  usersMap: Map<string, any>,
  fallback = 'Unavailable Member'
): ResolvedSlipDisplayParticipants {
  const { slipSenderId, slipReceiverId } = getSlipParticipantIds(slip);
  const senderUser = slipSenderId ? usersMap.get(slipSenderId.toLowerCase()) : undefined;
  const receiverUser = slipReceiverId ? usersMap.get(slipReceiverId.toLowerCase()) : undefined;

  const givenByCandidate =
    slip?.fromUserName ||
    slip?.from_user_name ||
    slip?.senderName ||
    slip?.sender_name ||
    slip?.submittedByName ||
    slip?.submitted_by_name ||
    null;
  const receivedByCandidate =
    slip?.toUserName ||
    slip?.to_user_name ||
    slip?.receiverName ||
    slip?.receiver_name ||
    null;

  const givenByName = resolveUserDisplayName(slipSenderId, usersMap, givenByCandidate, fallback);
  const receivedByName = resolveUserDisplayName(slipReceiverId, usersMap, receivedByCandidate, fallback);

  return {
    givenById: slipSenderId,
    givenByName,
    receivedById: slipReceiverId,
    receivedByName,
    isGivenByUnavailable:
      !slipSenderId || isDeletedOrArchivedUser(senderUser) || givenByName === fallback,
    isReceivedByUnavailable:
      !slipReceiverId || isDeletedOrArchivedUser(receiverUser) || receivedByName === fallback,
  };
}

/**
 * Formats a short, readable reference for Referral IDs while preserving full ID for lookup.
 */
export function formatReferralReference(referralId: string): string {
  const clean = String(referralId || '').trim();
  if (!clean || clean === 'null' || clean === 'undefined') return 'N/A';
  if (clean.startsWith('offline_')) {
    return `OFF-${clean.slice(-6).toUpperCase()}`;
  }
  if (clean.length > 12 && clean.includes('-')) {
    return `REF-${clean.slice(0, 8).toUpperCase()}`;
  }
  return clean;
}

/**
 * Computes consistent business totals from deduplicated Thank You Slips and Referrals.
 */
export function computeBusinessSummary(params: {
  slips: any[];
  referrals: any[];
  targetUserIds?: Set<string> | string[];
  chapterUserIds?: Set<string> | string[];
  referenceNow?: Date;
}): BusinessSummary {
  const dedupedSlips = deduplicateSlips(params.slips || []);

  // Index ALL raw referrals so slips referencing collapsed duplicate referral IDs still join properly.
  const referralById = new Map<string, any>();
  for (const r of params.referrals || []) {
    if (r?.id != null) referralById.set(String(r.id).trim().toLowerCase(), r);
  }

  const targetSet =
    params.targetUserIds instanceof Set
      ? new Set(Array.from(params.targetUserIds).map((id) => id.toLowerCase()))
      : Array.isArray(params.targetUserIds)
      ? new Set(params.targetUserIds.map((id) => String(id).toLowerCase()))
      : null;

  const chapterSet =
    params.chapterUserIds instanceof Set
      ? new Set(Array.from(params.chapterUserIds).map((id) => id.toLowerCase()))
      : Array.isArray(params.chapterUserIds)
      ? new Set(params.chapterUserIds.map((id) => String(id).toLowerCase()))
      : null;

  const scopeSet = targetSet || chapterSet;

  const now = params.referenceNow || new Date();
  const { start: todayStart, end: todayEnd } = getISTDayBounds(now);
  const istNowParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const currentISTYear = istNowParts.find((p) => p.type === 'year')?.value;
  const currentISTMonth = istNowParts.find((p) => p.type === 'month')?.value;

  let businessSentTotal = 0;
  let businessReceivedTotal = 0;
  let thisMonthBusiness = 0;
  let todayBusiness = 0;
  let businessSentCount = 0;
  let businessReceivedCount = 0;
  let thankYouSlipsSentCount = 0;
  let thankYouSlipsReceivedCount = 0;

  for (const s of dedupedSlips) {
    const refId = String(s.referralId || s.referral_id || '').trim().toLowerCase();
    const linkedRef = refId ? referralById.get(refId) : undefined;
    const val = resolveSlipAmount(s, linkedRef);

    const { slipSenderId, slipReceiverId, businessGivenById, businessReceivedById } =
      getSlipParticipantIds(s, linkedRef);

    const givenByLower = businessGivenById.toLowerCase();
    const receivedByLower = businessReceivedById.toLowerCase();
    const slipSenderLower = slipSenderId.toLowerCase();
    const slipReceiverLower = slipReceiverId.toLowerCase();

    const isSentMatch = scopeSet ? scopeSet.has(givenByLower) : true;
    const isReceivedMatch = scopeSet ? scopeSet.has(receivedByLower) : true;

    if (scopeSet ? scopeSet.has(slipSenderLower) : true) {
      thankYouSlipsSentCount++;
    }
    if (scopeSet ? scopeSet.has(slipReceiverLower) : true) {
      thankYouSlipsReceivedCount++;
    }

    if (isSentMatch) {
      businessSentTotal += val;
      businessSentCount++;
    }
    if (isReceivedMatch) {
      businessReceivedTotal += val;
      businessReceivedCount++;
    }

    if (isSentMatch || isReceivedMatch) {
      const d = parseSafeDate(s.createdAt || s.created_at || s.date);
      if (d) {
        const dParts = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
        }).formatToParts(d);
        const dYear = dParts.find((p) => p.type === 'year')?.value;
        const dMonth = dParts.find((p) => p.type === 'month')?.value;
        if (dYear === currentISTYear && dMonth === currentISTMonth) {
          thisMonthBusiness += val;
        }
        if (d >= todayStart && d <= todayEnd) {
          todayBusiness += val;
        }
      }
    }
  }

  return {
    businessSentTotal,
    businessGeneratedTotal: businessSentTotal,
    businessReceivedTotal,
    totalBusiness: targetSet ? businessSentTotal + businessReceivedTotal : businessSentTotal,
    thisMonthBusiness,
    todayBusiness,
    businessSentCount,
    businessReceivedCount,
    thankYouSlipsSentCount,
    thankYouSlipsReceivedCount,
  };
}

export interface BuildTransactionsOptions {
  slips: any[];
  referrals: any[];
  users: any[];
  viewerProfile?: any;
  scopedUserIds?: string[] | Set<string>;
  scopedChapterId?: string;
}

/**
 * Builds deduplicated, role-authorized 9-column Business Value Transaction rows.
 * Authorization Rules:
 * - MASTER_ADMIN: Can view all transactions (or filtered by scopedUserIds / scopedChapterId).
 * - CHAPTER_ADMIN / Chapter Leaders viewing chapter report: Scoped to their own chapter's members.
 * - MEMBER (or Personal Analytics scope): Strictly limited to transactions where user is Given By OR Received By.
 */
export function buildBusinessTransactions(options: BuildTransactionsOptions): BusinessTransactionRow[] {
  const { slips, referrals, users, viewerProfile, scopedUserIds, scopedChapterId } = options;

  const dedupedSlips = deduplicateSlips(slips || []);
  const usersMap = buildUsersLookupMap(users || []);

  // Index ALL raw referrals so slips referencing collapsed duplicate referral IDs still join properly.
  const referralById = new Map<string, any>();
  for (const r of referrals || []) {
    if (r?.id != null) referralById.set(String(r.id).trim().toLowerCase(), r);
  }

  const viewerRole = String(viewerProfile?.role || '').trim().toUpperCase();
  const isMasterAdmin = viewerRole === 'MASTER_ADMIN';
  const viewerCandidateSet = buildCandidateIdSet(viewerProfile);

  const explicitScopeSet =
    scopedUserIds instanceof Set
      ? new Set(Array.from(scopedUserIds).map((id) => id.toLowerCase()))
      : Array.isArray(scopedUserIds) && scopedUserIds.length > 0
      ? new Set(scopedUserIds.map((id) => String(id).toLowerCase()))
      : null;

  const effectiveChapterId = String(
    scopedChapterId || (!isMasterAdmin ? viewerProfile?.chapter_id || viewerProfile?.chapterId || '' : '')
  )
    .trim()
    .toLowerCase();

  const chapterUserIdSet = new Set<string>();
  if (effectiveChapterId) {
    for (const u of users || []) {
      const uChap = String(u.chapter_id || u.chapterId || '').trim().toLowerCase();
      if (uChap && uChap === effectiveChapterId) {
        if (u.id) chapterUserIdSet.add(String(u.id).trim().toLowerCase());
        if (u.uid) chapterUserIdSet.add(String(u.uid).trim().toLowerCase());
      }
    }
  }

  const rows: BusinessTransactionRow[] = [];

  for (const s of dedupedSlips) {
    const slipId = String(s.id || '');
    const referralId = String(s.referralId || s.referral_id || '').trim();
    const linkedRef = referralId ? referralById.get(referralId.toLowerCase()) : undefined;

    const { businessGivenById, businessReceivedById } = getSlipParticipantIds(s, linkedRef);
    const givenByLower = businessGivenById.toLowerCase();
    const receivedByLower = businessReceivedById.toLowerCase();

    const slipChapId = String(
      s.chapter_id || s.chapterId || linkedRef?.chapter_id || linkedRef?.chapterId || ''
    )
      .trim()
      .toLowerCase();

    // Authorization & Scope filtering
    if (explicitScopeSet) {
      if (!explicitScopeSet.has(givenByLower) && !explicitScopeSet.has(receivedByLower)) {
        continue;
      }
    } else if (!isMasterAdmin) {
      if (scopedChapterId && effectiveChapterId) {
        const inChapter =
          (slipChapId && slipChapId === effectiveChapterId) ||
          chapterUserIdSet.has(givenByLower) ||
          chapterUserIdSet.has(receivedByLower);
        if (!inChapter) continue;
      } else {
        // Strict personal ownership check for member views
        if (!viewerCandidateSet.has(givenByLower) && !viewerCandidateSet.has(receivedByLower)) {
          continue;
        }
      }
    } else if (effectiveChapterId) {
      const inChapter =
        (slipChapId && slipChapId === effectiveChapterId) ||
        chapterUserIdSet.has(givenByLower) ||
        chapterUserIdSet.has(receivedByLower);
      if (!inChapter) continue;
    }

    const givenByName = resolveUserDisplayName(
      businessGivenById,
      usersMap,
      linkedRef?.senderName ||
        linkedRef?.sender_name ||
        linkedRef?.fromUserName ||
        s.toUserName ||
        s.to_user_name ||
        s.receiverName ||
        s.receiver_name,
      'Unavailable Member'
    );
    const receivedByName = resolveUserDisplayName(
      businessReceivedById,
      usersMap,
      linkedRef?.receiverName ||
        linkedRef?.receiver_name ||
        linkedRef?.toUserName ||
        s.fromUserName ||
        s.from_user_name ||
        s.senderName ||
        s.sender_name,
      'Unavailable Member'
    );

    const customerName = String(
      s.customer_name ||
        s.customerName ||
        s.contact_name ||
        linkedRef?.contact_name ||
        linkedRef?.contactName ||
        linkedRef?.customer_name ||
        'Client'
    ).trim();

    const offlineFlag =
      isOfflineReferral(linkedRef) ||
      s.referral_source === 'offline' ||
      s.referralSource === 'offline' ||
      String(s.business_requirement || s.businessRequirement || '').trim().toLowerCase() ===
        'offline referral' ||
      referralId.startsWith('offline_');

    const businessDescription = String(
      s.business_requirement ||
        s.businessRequirement ||
        s.requirement ||
        linkedRef?.business_requirement ||
        linkedRef?.requirement ||
        s.notes ||
        s.thank_you_message ||
        (offlineFlag ? 'Offline Referral Business' : 'Referred Business')
    ).trim();

    const thankYouSlipAmount = Number(
      s.business_value ?? s.businessValue ?? s.amount ?? s.transactionValue ?? 0
    );
    const businessValue = resolveSlipAmount(s, linkedRef);

    const status = String(
      linkedRef?.status || (offlineFlag ? 'Offline Completed' : 'Completed')
    ).trim();

    const createdStr = String(s.created_at || s.createdAt || s.date || '');
    const rawDate = parseSafeDate(createdStr);

    const compareSet = explicitScopeSet || viewerCandidateSet;
    const isGiven = compareSet.has(givenByLower);
    const isReceived = compareSet.has(receivedByLower);
    let directionForUser: BusinessTransactionRow['directionForUser'] = 'other';
    if (isGiven && isReceived) directionForUser = 'both';
    else if (isGiven) directionForUser = 'given';
    else if (isReceived) directionForUser = 'received';

    rows.push({
      id: slipId || `${referralId}-${createdStr}`,
      slipId,
      referralId: referralId || 'N/A',
      displayReferralId: formatReferralReference(referralId),
      date: createdStr,
      rawDate,
      givenById: businessGivenById,
      givenByName,
      receivedById: businessReceivedById,
      receivedByName,
      customerName: customerName || 'Client',
      businessDescription: businessDescription || '-',
      businessValue,
      thankYouSlipAmount: Number.isFinite(thankYouSlipAmount) ? thankYouSlipAmount : businessValue,
      status,
      notes: String(s.notes || s.thank_you_message || '').trim(),
      chapterId: slipChapId,
      isOffline: offlineFlag,
      directionForUser,
    });
  }

  return rows.sort((a, b) => {
    const tA = a.rawDate?.getTime() || 0;
    const tB = b.rawDate?.getTime() || 0;
    return tB - tA;
  });
}

/**
 * Helper to check if a referral list already contains a duplicate normal referral.
 */
export function findDuplicateReferral(
  existingReferrals: any[],
  params: {
    senderId: string;
    receiverId: string;
    contactName: string;
    contactPhone: string;
    requirement: string;
    createdAt?: string | Date | number;
  }
): any | undefined {
  const sId = normalizeId(params.senderId);
  const rId = normalizeId(params.receiverId);
  const targetPhone = String(params.contactPhone || '').replace(/\D/g, '').slice(-10);
  const targetName = String(params.contactName || '').trim().toLowerCase();
  const targetReq = String(params.requirement || '').trim().toLowerCase();
  const targetDate = parseSafeDate(params.createdAt ?? new Date());
  const targetDay = targetDate ? getISTDateString(targetDate) : '';
  const targetMs = targetDate?.getTime() || 0;
  const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;

  return (existingReferrals || []).find((r) => {
    if (!r || !isNormalReferral(r)) return false;
    const st = String(r.status || '').toUpperCase().trim();
    if (st === 'REJECTED' || st === 'CANCELLED') return false;

    const { senderId, receiverId } = getReferralParticipantIds(r);
    if (normalizeId(senderId) !== sId || normalizeId(receiverId) !== rId) return false;

    const existingPhone = String(r.contact_phone || r.contactPhone || r.customer_mobile || '')
      .replace(/\D/g, '')
      .slice(-10);
    const existingName = String(r.contact_name || r.contactName || r.customer_name || '')
      .trim()
      .toLowerCase();
    const existingReq = String(r.business_requirement || r.requirement || '')
      .trim()
      .toLowerCase();

    const phoneMatch = Boolean(targetPhone && existingPhone && targetPhone === existingPhone);
    const nameMatch = Boolean(targetName && existingName && targetName === existingName);
    const reqMatch = Boolean(targetReq && existingReq && targetReq === existingReq);

    if (!((phoneMatch && reqMatch) || (phoneMatch && nameMatch && reqMatch))) {
      return false;
    }

    // Allow repeat referrals to the same contact with the same requirement on different dates.
    const existingDate = parseSafeDate(r.created_at || r.createdAt || r.date);
    if (existingDate && targetDate) {
      const sameDay = getISTDateString(existingDate) === targetDay;
      const withinWindow = Math.abs(existingDate.getTime() - targetMs) <= DUPLICATE_WINDOW_MS;
      return sameDay || withinWindow;
    }

    return true;
  });
}
