export interface SearchableMeetingMember {
  mId: string;
  memberName: string;
  mobileNumber?: string;
  memberCode?: string;
  roleLabel?: string;
}

export function normalizePhoneDigits(phone: string | null | undefined): string {
  return String(phone || '').replace(/\D+/g, '');
}

export function filterMeetingMembers<T extends SearchableMeetingMember>(
  members: T[],
  rawQuery: string
): T[] {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return members;

  const queryLower = trimmed.toLowerCase();
  const queryDigits = normalizePhoneDigits(trimmed);

  return members.filter((member) => {
    const nameLower = String(member.memberName || '').toLowerCase();
    if (nameLower.includes(queryLower)) {
      return true;
    }

    const rawPhoneLower = String(member.mobileNumber || '').toLowerCase();
    if (rawPhoneLower && rawPhoneLower.includes(queryLower)) {
      return true;
    }

    if (queryDigits.length > 0) {
      const memberDigits = normalizePhoneDigits(member.mobileNumber);
      if (memberDigits && memberDigits.includes(queryDigits)) {
        return true;
      }
    }

    const memberCodeLower = String(member.memberCode || '').toLowerCase();
    if (memberCodeLower && memberCodeLower.includes(queryLower)) {
      return true;
    }

    const memberIdLower = String(member.mId || '').toLowerCase();
    if (memberIdLower && memberIdLower.includes(queryLower)) {
      return true;
    }

    return false;
  });
}
