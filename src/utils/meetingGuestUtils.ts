export interface IndianMobileValidationResult {
  valid: boolean;
  digits10: string;
  formatted: string;
  error?: string;
}

export interface MeetingGuestEntry {
  id: string;
  meeting_id?: string;
  guest_name: string;
  guest_phone: string;
  guest_whatsapp?: string;
  invited_by: string;
  invited_by_name: string;
  status?: string;
  attendance_status?: string;
  isNew?: boolean;
}

export interface ResolvedMeetingGuest {
  id: string;
  meetingId: string;
  guestName: string;
  guestPhone: string;
  invitedBy: string;
  inviterName: string;
  status: string;
}

/**
 * Validates an Indian mobile number.
 * Accepts 10 digits starting with 6, 7, 8, or 9, and strips optional
 * +91 / 91 / leading 0 prefixes, spaces, hyphens, parentheses, and dots.
 */
export function validateIndianMobileNumber(input?: string | number | null): IndianMobileValidationResult {
  const raw = String(input ?? '').trim();
  if (!raw) {
    return {
      valid: false,
      digits10: '',
      formatted: '',
      error: 'Guest phone number is required.'
    };
  }

  // Reject alphabetic characters (other than optional tel: prefix)
  const strippedScheme = raw.replace(/^tel:/i, '').trim();
  if (/[a-zA-Z]/.test(strippedScheme)) {
    return {
      valid: false,
      digits10: '',
      formatted: '',
      error: 'Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9).'
    };
  }

  let digits = strippedScheme.replace(/\D+/g, '');

  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  if (!/^[6-9]\d{9}$/.test(digits)) {
    return {
      valid: false,
      digits10: digits,
      formatted: '',
      error: 'Please enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9).'
    };
  }

  return {
    valid: true,
    digits10: digits,
    formatted: digits
  };
}

export function extractIndianMobileDigits(input?: string | number | null): string {
  const rawDigits = String(input ?? '').replace(/\D+/g, '');
  if (rawDigits.length === 12 && rawDigits.startsWith('91')) {
    return rawDigits.slice(2);
  }
  if (rawDigits.length === 11 && rawDigits.startsWith('0')) {
    return rawDigits.slice(1);
  }
  if (rawDigits.length > 10) {
    return rawDigits.slice(-10);
  }
  return rawDigits;
}

export function isSameIndianMobile(
  phoneA?: string | number | null,
  phoneB?: string | number | null
): boolean {
  const dA = extractIndianMobileDigits(phoneA);
  const dB = extractIndianMobileDigits(phoneB);
  return Boolean(dA && dB && dA.length === 10 && dB.length === 10 && dA === dB);
}

export interface GuestValidationResult {
  valid: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
}

export function validateMeetingGuestList(
  guests: Array<{
    id?: string;
    guest_name?: string;
    guest_phone?: string;
    invited_by?: string;
    invited_by_name?: string;
  }>,
  options?: {
    existingMeetingGuests?: Array<{
      id?: string;
      guest_phone?: string;
      guest_whatsapp?: string;
    }>;
  }
): GuestValidationResult {
  const fieldErrors: Record<string, string> = {};
  const seenPhones = new Map<string, string>();

  // Seed phones from existing guests not present in `guests` list (when validating incremental additions)
  const draftIds = new Set(guests.map((g) => String(g.id || '')).filter(Boolean));
  for (const existing of options?.existingMeetingGuests || []) {
    const existingId = String(existing.id || '');
    if (existingId && draftIds.has(existingId)) continue;
    const rawPhone = existing.guest_phone || existing.guest_whatsapp || '';
    const d10 = extractIndianMobileDigits(rawPhone);
    if (d10.length === 10) {
      seenPhones.set(d10, existingId || d10);
    }
  }

  for (let i = 0; i < guests.length; i++) {
    const guest = guests[i];
    const rowKey = String(guest.id || `row_${i}`);
    const name = String(guest.guest_name || '').trim();
    const phoneCheck = validateIndianMobileNumber(guest.guest_phone);
    const inviterId = String(guest.invited_by || '').trim();
    const inviterName = String(guest.invited_by_name || '').trim();

    if (!name) {
      const msg = 'Guest Name is required.';
      fieldErrors[`${rowKey}.guest_name`] = msg;
      return { valid: false, error: msg, fieldErrors };
    }

    if (!phoneCheck.valid) {
      const msg = phoneCheck.error || 'Valid Indian mobile number is required.';
      fieldErrors[`${rowKey}.guest_phone`] = msg;
      return { valid: false, error: msg, fieldErrors };
    }

    if (!inviterId && !inviterName) {
      const msg = 'Invited By / Inviter Name is required.';
      fieldErrors[`${rowKey}.invited_by`] = msg;
      return { valid: false, error: msg, fieldErrors };
    }

    const existingOwner = seenPhones.get(phoneCheck.digits10);
    if (existingOwner && existingOwner !== rowKey) {
      const msg = `Duplicate guest phone number (${phoneCheck.digits10}) is already added to this meeting.`;
      fieldErrors[`${rowKey}.guest_phone`] = msg;
      return { valid: false, error: msg, fieldErrors };
    }

    seenPhones.set(phoneCheck.digits10, rowKey);
  }

  return { valid: true };
}

export function resolveInviterDisplayName(
  guest: {
    invited_by?: string | null;
    invited_by_user_id?: string | null;
    invited_by_name?: string | null;
  },
  usersMap?: Record<string, { name?: string; displayName?: string; full_name?: string }>
): string {
  const inviterId = String(guest.invited_by || guest.invited_by_user_id || '').trim();
  if (inviterId && usersMap) {
    const matched =
      usersMap[inviterId] ||
      Object.entries(usersMap).find(([k]) => k.toLowerCase() === inviterId.toLowerCase())?.[1];
    const resolvedFromUser = matched?.name || matched?.displayName || matched?.full_name;
    if (resolvedFromUser && String(resolvedFromUser).trim()) {
      return String(resolvedFromUser).trim();
    }
  }
  const fallback = String(guest.invited_by_name || '').trim();
  return fallback || '—';
}

export function resolveMeetingGuestsForDisplay(
  meeting: {
    id?: string;
    memberNotes?: any;
    member_notes?: any;
  },
  guestsByMeetingId: Record<string, any[]>,
  usersMap?: Record<string, { name?: string; displayName?: string; full_name?: string }>
): ResolvedMeetingGuest[] {
  const mId = String(meeting?.id || '').trim();
  const dbRows = (mId && Array.isArray(guestsByMeetingId[mId])) ? guestsByMeetingId[mId] : [];
  const rawNotes = meeting?.memberNotes || meeting?.member_notes || {};
  const fallbackRows = Array.isArray(rawNotes?.__guests) ? rawNotes.__guests : [];

  const merged: any[] = [];
  const seenIds = new Set<string>();
  const seenPhones = new Set<string>();

  for (const row of [...dbRows, ...fallbackRows]) {
    if (!row) continue;
    const gId = String(row.id || '').trim();
    const gPhone = String(row.guest_phone || row.guest_whatsapp || row.mobile || row.phone || '').trim();
    const phone10 = extractIndianMobileDigits(gPhone);

    if (gId && seenIds.has(gId)) continue;
    if (phone10.length === 10 && seenPhones.has(phone10)) continue;

    if (gId) seenIds.add(gId);
    if (phone10.length === 10) seenPhones.add(phone10);
    merged.push(row);
  }

  return merged.map((g, idx) => ({
    id: String(g.id || `${mId}-guest-${idx}`),
    meetingId: mId,
    guestName: String(g.guest_name || g.name || '—').trim() || '—',
    guestPhone: String(g.guest_phone || g.guest_whatsapp || g.mobile || g.phone || '—').trim() || '—',
    invitedBy: String(g.invited_by || g.invited_by_user_id || '').trim(),
    inviterName: resolveInviterDisplayName(g, usersMap),
    status: String(g.attendance_status || g.status || 'Pending').trim() || 'Pending'
  }));
}

export function doesMeetingMatchGuestQuery(
  guests: ResolvedMeetingGuest[],
  rawQuery: string
): boolean {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return true;

  const queryLower = trimmed.toLowerCase();
  const queryDigits = String(trimmed).replace(/\D+/g, '');

  return guests.some((guest) => {
    const guestNameLower = String(guest.guestName || '').toLowerCase();
    if (guestNameLower && guestNameLower !== '—' && guestNameLower.includes(queryLower)) {
      return true;
    }

    const inviterNameLower = String(guest.inviterName || '').toLowerCase();
    if (inviterNameLower && inviterNameLower !== '—' && inviterNameLower.includes(queryLower)) {
      return true;
    }

    const rawPhoneLower = String(guest.guestPhone || '').toLowerCase();
    if (rawPhoneLower && rawPhoneLower !== '—' && rawPhoneLower.includes(queryLower)) {
      return true;
    }

    if (queryDigits.length > 0) {
      const guestDigits = String(guest.guestPhone || '').replace(/\D+/g, '');
      if (guestDigits && guestDigits.includes(queryDigits)) {
        return true;
      }
    }

    return false;
  });
}

export function filterMeetingsByGuestQuery<T extends { id?: string; memberNotes?: any; member_notes?: any }>(
  meetings: T[],
  rawQuery: string,
  guestsByMeetingId: Record<string, any[]>,
  usersMap?: Record<string, { name?: string; displayName?: string; full_name?: string }>
): T[] {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) return meetings;

  return meetings.filter((meeting) => {
    const resolved = resolveMeetingGuestsForDisplay(meeting, guestsByMeetingId, usersMap);
    return doesMeetingMatchGuestQuery(resolved, trimmed);
  });
}
