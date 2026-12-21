import { Chapter, UserProfile } from '../types';

export interface MemberCompanyAndCategory {
  companyName: string;
  businessCategory: string;
}

const EXCLUDED_ADMIN_NAMES = new Set([
  'member admin',
  'admin member',
  'master admin',
  'super admin',
]);

function normalizeToken(value: unknown): string {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/**
 * Unpacks serialized JSON or `|||` metadata stored inside `profile_photo` / `photoURL`
 * without losing fields when users are loaded from a raw Supabase query.
 */
export function unpackMemberMetadata(rawUser: any): Record<string, any> {
  if (!rawUser || typeof rawUser !== 'object') return {};
  const rawPhoto =
    rawUser.profile_photo ?? rawUser.photo_url ?? rawUser.photoURL ?? '';
  if (typeof rawPhoto !== 'string') return {};
  const trimmed = rawPhoto.trim();
  if (!trimmed) return {};

  if (trimmed.includes('|||')) {
    const parts = trimmed.split('|||');
    if (parts[1]) {
      try {
        const parsed = JSON.parse(parts[1]);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // ignore malformed metadata
      }
    }
  } else if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        return parsed.extra && typeof parsed.extra === 'object'
          ? parsed.extra
          : parsed;
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return {};
}

/**
 * Resolves a member's Company Name and Business Category directly from
 * top-level columns or unpacked profile metadata, falling back to "Not Available".
 */
export function resolveMemberCompanyAndCategory(
  user: any
): MemberCompanyAndCategory {
  if (!user || typeof user !== 'object') {
    return {
      companyName: 'Not Available',
      businessCategory: 'Not Available',
    };
  }

  const extra = unpackMemberMetadata(user);

  const rawCompany = String(
    user.businessName ||
      user.business_name ||
      user.companyName ||
      user.company_name ||
      user.company ||
      user.business ||
      extra.businessName ||
      extra.business_name ||
      extra.companyName ||
      extra.company_name ||
      extra.company ||
      ''
  ).trim();

  const rawCategory = String(
    user.category ||
      user.businessCategory ||
      user.business_category ||
      user.categoryName ||
      user.category_name ||
      extra.category ||
      extra.businessCategory ||
      extra.business_category ||
      extra.categoryName ||
      extra.category_name ||
      ''
  ).trim();

  return {
    companyName: rawCompany || 'Not Available',
    businessCategory: rawCategory || 'Not Available',
  };
}

/**
 * Determines whether a user account is an Admin Member (Master Admin / Chapter Admin
 * non-member administrative account) that MUST be excluded from Attendance Reports,
 * Contribution Reports, Meetings member lists/rosters, Member dropdowns, and exports.
 *
 * Real chapter office bearers (President, Vice President, Treasurer, Secretary) who have
 * `role === 'MEMBER'` and `position === 'president' | 'vice_president' | 'treasurer' | 'secretary'`
 * are regular members and MUST NOT be excluded.
 */
export function isExcludedAdminMember(
  user: Partial<UserProfile> | Record<string, any> | null | undefined,
  chapters?: Array<Partial<Chapter> | Record<string, any>>
): boolean {
  if (!user || typeof user !== 'object') return false;

  const roleUpper = String((user as any).role || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  const posNorm = normalizeToken(
    (user as any).position || (user as any).chapter_position || (user as any).chapterPosition
  );
  const chapterPosNorm = normalizeToken((user as any).chapter_position);

  // Master Admin & Chapter Admin accounts are administrative accounts, not participating members
  if (roleUpper === 'MASTER_ADMIN' || roleUpper === 'SUPER_ADMIN') {
    return true;
  }
  if (roleUpper === 'CHAPTER_ADMIN') {
    return true;
  }
  if (
    posNorm === 'master_admin' ||
    posNorm === 'super_admin' ||
    posNorm === 'chapter_admin' ||
    chapterPosNorm === 'chapter_admin'
  ) {
    return true;
  }

  const rawName = String(
    (user as any).name || (user as any).full_name || (user as any).displayName || ''
  )
    .trim()
    .toLowerCase();

  if (EXCLUDED_ADMIN_NAMES.has(rawName)) {
    return true;
  }

  // If the account has no normal member role and matches a chapter's chapter_admin_id
  if (chapters && chapters.length > 0 && roleUpper !== 'MEMBER') {
    const uid = String((user as any).id || (user as any).uid || '').trim();
    if (
      uid &&
      chapters.some((c) => String((c as any)?.chapter_admin_id || '').trim() === uid)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Assigns standard competition ranks (1, 1, 3, 4...) to an already-sorted array
 * so tied performers share the exact same rank.
 */
export function assignCompetitionRanks<T>(
  sortedItems: T[],
  getScore: (item: T) => number | string
): Array<T & { rank: number }> {
  let currentRank = 0;
  let lastScore: number | string | undefined;

  return sortedItems.map((item, idx) => {
    const score = getScore(item);
    if (idx === 0 || score !== lastScore) {
      currentRank = idx + 1;
      lastScore = score;
    }
    return {
      ...item,
      rank: currentRank,
    };
  });
}
