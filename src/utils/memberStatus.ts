export interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
  ymd: string; // YYYY-MM-DD (for <input type="date"> and lexicographical comparisons)
  dmy: string; // DD-MM-YYYY (canonical display & Supabase storage format)
}

function isValidCalendarYMD(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

function toCalendarDateParts(y: number, m: number, d: number): CalendarDateParts | null {
  if (!isValidCalendarYMD(y, m, d)) return null;
  const yyyy = String(y).padStart(4, '0');
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return {
    year: y,
    month: m,
    day: d,
    ymd: `${yyyy}-${mm}-${dd}`,
    dmy: `${dd}-${mm}-${yyyy}`,
  };
}

/**
 * Pure calendar parser: handles DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, YYYY/MM/DD,
 * ISO midnight UTC strings (e.g. 2027-08-22T00:00:00.000Z), and Date/timestamp values
 * without ever shifting by -1/+1 day due to local OS timezones.
 */
export function parseCalendarDateParts(val: any): CalendarDateParts | null {
  if (val === null || val === undefined || val === '') return null;

  if (val instanceof Date) {
    if (isNaN(val.getTime())) return null;
    // Interpret Date object in IST calendar
    const ist = new Date(val.getTime() + 19_800_000);
    return toCalendarDateParts(ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate());
  }

  const strVal = String(val).trim();
  if (!strVal) return null;

  // 1. DD-MM-YYYY or DD/MM/YYYY (optionally followed by time/whitespace)
  const matchDDMMYYYY = strVal.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:\s|$|T)/);
  if (matchDDMMYYYY) {
    const d = parseInt(matchDDMMYYYY[1], 10);
    const m = parseInt(matchDDMMYYYY[2], 10);
    const y = parseInt(matchDDMMYYYY[3], 10);
    return toCalendarDateParts(y, m, d);
  }

  // 2. YYYY-MM-DD or YYYY/MM/DD (including ISO strings like 2027-08-22T00:00:00.000Z)
  const matchYYYYMMDD = strVal.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|T|\s)/);
  if (matchYYYYMMDD) {
    const y = parseInt(matchYYYYMMDD[1], 10);
    const m = parseInt(matchYYYYMMDD[2], 10);
    const d = parseInt(matchYYYYMMDD[3], 10);
    // If ISO string with a non-midnight time and explicit Z/offset, convert to IST date;
    // otherwise (date-only or T00:00:00), extract the literal calendar YYYY-MM-DD directly.
    const isoTimeMatch = strVal.match(/T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i);
    if (isoTimeMatch) {
      const hh = parseInt(isoTimeMatch[1], 10);
      const min = parseInt(isoTimeMatch[2], 10);
      const sec = parseInt(isoTimeMatch[3] || '0', 10);
      const hasOffset = Boolean(isoTimeMatch[4]);
      if (hasOffset && (hh !== 0 || min !== 0 || sec !== 0)) {
        const parsedMs = Date.parse(strVal);
        if (!isNaN(parsedMs)) {
          const ist = new Date(parsedMs + 19_800_000);
          return toCalendarDateParts(ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate());
        }
      }
    }
    return toCalendarDateParts(y, m, d);
  }

  // 3. Fallback Date object parsing (e.g., "23 Aug 2026" or JS Date string) -> IST calendar date
  const parsedMs = Date.parse(strVal);
  if (!isNaN(parsedMs)) {
    const ist = new Date(parsedMs + 19_800_000);
    return toCalendarDateParts(ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate());
  }

  return null;
}

export function parseDateToYYYYMMDD(val: any): { ymd: string; date: Date | null } {
  const parts = parseCalendarDateParts(val);
  if (!parts) return { ymd: '', date: null };
  // Construct local Date at 23:59:59 so local timezone offset does not expire day early
  const date = new Date(parts.year, parts.month - 1, parts.day, 23, 59, 59);
  return { ymd: parts.ymd, date };
}

/**
 * Format any supported date string/value cleanly as DD-MM-YYYY without timezone shifts.
 */
export function formatDateDDMMYYYY(val: any, fallback = 'N/A'): string {
  const parts = parseCalendarDateParts(val);
  return parts ? parts.dmy : fallback;
}

/**
 * Format any supported date string/value cleanly as YYYY-MM-DD for <input type="date">.
 */
export function formatDateForInputYMD(val: any): string {
  const parts = parseCalendarDateParts(val);
  return parts ? parts.ymd : '';
}

/**
 * Canonical storage format in Supabase users & member_subscriptions: DD-MM-YYYY.
 */
export function formatDateForStorageDMY(val: any): string {
  const parts = parseCalendarDateParts(val);
  return parts ? parts.dmy : '';
}

/**
 * Pure calendar year addition (e.g. "2026-08-23" + 1 year = "2027-08-23";
 * Feb 29 in leap year + 1 year = Feb 28 in non-leap year).
 */
export function addCalendarYearsYMD(val: any, years = 1): string {
  const parts = parseCalendarDateParts(val);
  if (!parts) return '';
  const targetYear = parts.year + years;
  const maxDayInMonth = new Date(Date.UTC(targetYear, parts.month, 0)).getUTCDate();
  const targetDay = Math.min(parts.day, maxDayInMonth);
  const res = toCalendarDateParts(targetYear, parts.month, targetDay);
  return res ? res.ymd : '';
}

export function getTodayISTYMD(now: Date = new Date()): string {
  const istNow = new Date(now.getTime() + 19_800_000);
  const y = istNow.getUTCFullYear();
  const m = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const d = String(istNow.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function diffDaysBetweenYMD(fromYmd: string, toYmd: string): number | null {
  if (!fromYmd || !toYmd) return null;
  const f = fromYmd.split('-').map(Number);
  const t = toYmd.split('-').map(Number);
  if (f.length !== 3 || t.length !== 3 || f.some(isNaN) || t.some(isNaN)) return null;
  const fromMs = Date.UTC(f[0], f[1] - 1, f[2]);
  const toMs = Date.UTC(t[0], t[1] - 1, t[2]);
  return Math.round((toMs - fromMs) / 86_400_000);
}

function pickFirstValidDateParts(...candidates: any[]): { raw: string; parts: CalendarDateParts } | null {
  for (const c of candidates) {
    if (c === null || c === undefined) continue;
    const str = String(c).trim();
    if (!str) continue;
    const parts = parseCalendarDateParts(str);
    if (parts) return { raw: str, parts };
  }
  return null;
}

export function getSubscriptionDates(u: any): {
  startDate: Date | null;
  endDate: Date | null;
  startDateStr: string; // YYYY-MM-DD
  endDateStr: string;   // YYYY-MM-DD
  startDisplay: string; // DD-MM-YYYY
  endDisplay: string;   // DD-MM-YYYY
  rawStart: string;
  rawEnd: string;
} {
  if (!u) {
    return {
      startDate: null,
      endDate: null,
      startDateStr: '',
      endDateStr: '',
      startDisplay: '',
      endDisplay: '',
      rawStart: '',
      rawEnd: '',
    };
  }

  const startMatch = pickFirstValidDateParts(
    u.subscriptionStartDate,
    u.subscriptionStart,
    u.subscription_start,
    u.subscription_start_date
  );
  const endMatch = pickFirstValidDateParts(
    u.subscriptionEndDate,
    u.subscriptionEnd,
    u.subscription_end,
    u.subscription_end_date
  );

  const startDateStr = startMatch ? startMatch.parts.ymd : '';
  const endDateStr = endMatch ? endMatch.parts.ymd : '';

  return {
    startDate: startMatch
      ? new Date(startMatch.parts.year, startMatch.parts.month - 1, startMatch.parts.day, 23, 59, 59)
      : null,
    endDate: endMatch
      ? new Date(endMatch.parts.year, endMatch.parts.month - 1, endMatch.parts.day, 23, 59, 59)
      : null,
    startDateStr,
    endDateStr,
    startDisplay: startMatch ? startMatch.parts.dmy : '',
    endDisplay: endMatch ? endMatch.parts.dmy : '',
    rawStart: startMatch ? startMatch.raw : '',
    rawEnd: endMatch ? endMatch.raw : '',
  };
}

export type SubscriptionStatusType = 'Active' | 'Inactive / Expired' | 'Pending';

export function computeSubscriptionStatusFromDates(startVal: any, endVal: any, now: Date = new Date()): SubscriptionStatusType {
  const startParts = parseCalendarDateParts(startVal);
  const endParts = parseCalendarDateParts(endVal);
  if (!startParts && !endParts) return 'Inactive / Expired';

  const todayYMD = getTodayISTYMD(now);
  if (endParts && todayYMD > endParts.ymd) return 'Inactive / Expired';
  if (startParts && todayYMD < startParts.ymd) return 'Pending';
  return 'Active';
}

/**
 * Builds canonical DD-MM-YYYY subscription fields keeping all users table columns synced.
 */
export function buildSyncedSubscriptionPayload(startVal: any, endVal: any, now: Date = new Date()) {
  const startDmy = formatDateForStorageDMY(startVal);
  const endDmy = formatDateForStorageDMY(endVal);
  const subStatus = computeSubscriptionStatusFromDates(startDmy || startVal, endDmy || endVal, now);
  const dbSubStatus = subStatus === 'Inactive / Expired' ? 'Expired' : subStatus;
  const dbMembershipStatus = subStatus === 'Inactive / Expired' ? 'SUSPENDED' : 'ACTIVE';

  return {
    subscription_start: startDmy,
    subscriptionStart: startDmy,
    subscriptionStartDate: startDmy,
    subscription_end: endDmy,
    subscriptionEnd: endDmy,
    subscriptionEndDate: endDmy,
    subscriptionStatus: dbSubStatus,
    membershipStatus: dbMembershipStatus,
  };
}

export function getSubscriptionStatus(u: any): SubscriptionStatusType {
  if (!u) return 'Inactive / Expired';
  if (u.role === 'MASTER_ADMIN') return 'Active';

  const { startDateStr, endDateStr } = getSubscriptionDates(u);

  // If no dates are present at all
  if (!endDateStr && !startDateStr) {
    const rawStatus = (u.membership_status || u.membershipStatus || u.subscription_status || u.subscriptionStatus || u.status || '').trim().toLowerCase();
    if (rawStatus === 'active') return 'Active';
    return 'Inactive / Expired';
  }

  return computeSubscriptionStatusFromDates(startDateStr, endDateStr);
}

export function isMemberActive(u: any): boolean {
  if (!u) return false;
  if (u.role === 'MASTER_ADMIN') return true;

  // Account level suspension/inactive check
  const rawAccountStatus = (u.account_status || u.accountStatus || '').trim().toUpperCase();
  if (rawAccountStatus === 'SUSPENDED' || rawAccountStatus === 'INACTIVE') {
    return false;
  }
  
  const rawMembershipStatus = (u.membership_status || u.membershipStatus || u.status || '').trim().toUpperCase();
  if (rawMembershipStatus === 'INACTIVE' || rawMembershipStatus === 'SUSPENDED') {
    return false;
  }

  if (u.is_locked === true || u.isLocked === true || u.locked === true) {
    return false;
  }

  const subStatus = getSubscriptionStatus(u);
  return subStatus === 'Active' || subStatus === 'Pending';
}

export function getMemberStatusLabel(u: any): 'Active' | 'Inactive / Expired' | 'Pending' {
  if (!u) return 'Inactive / Expired';
  if (u.role === 'MASTER_ADMIN') return 'Active';
  return getSubscriptionStatus(u);
}

export function getMemberInactiveReasons(u: any): string[] {
  const reasons: string[] = [];
  if (!u) return ['No User'];
  if (u.role === 'MASTER_ADMIN') return [];

  const subStatus = getSubscriptionStatus(u);
  if (subStatus === 'Inactive / Expired') {
    const { endDateStr } = getSubscriptionDates(u);
    if (!endDateStr) {
      reasons.push('No Subscription Date');
    } else {
      reasons.push('Subscription Expired');
    }
  } else if (subStatus === 'Pending') {
    reasons.push('Subscription Not Started Yet');
  }

  const rawAccountStatus = (u.account_status || u.accountStatus || '').trim().toUpperCase();
  if (rawAccountStatus === 'SUSPENDED' || rawAccountStatus === 'INACTIVE') {
    reasons.push(`Account ${rawAccountStatus}`);
  }
  
  const rawMembershipStatus = (u.membership_status || u.membershipStatus || u.status || '').trim().toUpperCase();
  if (rawMembershipStatus === 'INACTIVE' || rawMembershipStatus === 'SUSPENDED') {
    reasons.push(`Membership ${rawMembershipStatus}`);
  }

  if (u.is_locked === true || u.locked === true) {
    reasons.push('Account Locked');
  }

  return reasons;
}
