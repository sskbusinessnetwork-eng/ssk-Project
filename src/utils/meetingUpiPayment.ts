export const MEETING_UPI_QR_IMAGE_URL =
  'https://wfbkgfotpzscjyaanzpx.supabase.co/storage/v1/object/public/profile_photos/QR/Screenshot%202026-12-18%20120249.png';

export interface MeetingUpiPaymentRecord {
  paymentKey: string;
  meetingId: string;
  memberId: string;
  memberName: string;
  amount: number;
  paymentMethod: 'UPI';
  paymentStatus: 'PAID';
  paymentDate: string;
  confirmedAt: string;
  confirmedBy?: string;
  confirmedByName?: string;
  transactionReference?: string;
}

export function isUpiPaymentOption(option: string | null | undefined): boolean {
  const normalized = String(option || '').trim().toLowerCase();
  return (
    normalized === 'paid upi' ||
    normalized === 'paid via upi' ||
    normalized === 'upi'
  );
}

export function normalizePaymentOptionValue(option: string | null | undefined): string {
  if (isUpiPaymentOption(option)) return 'Paid UPI';
  const trimmed = String(option || '').trim();
  if (trimmed === 'Paid Cash' || trimmed.toUpperCase() === 'CASH') return 'Paid Cash';
  if (trimmed === 'Wallet' || trimmed.toUpperCase() === 'WALLET') return 'Wallet';
  if (trimmed === 'Not Paid' || trimmed.toUpperCase() === 'NOT PAID') return 'Not Paid';
  return trimmed;
}

export function mapSavedPaymentToDropdownOption(
  paymentStatus: unknown,
  paymentMethod: unknown,
  attendanceStatus?: unknown
): string {
  const statusUpper = String(paymentStatus || '').trim().toUpperCase();
  const methodUpper = String(paymentMethod || '').trim().toUpperCase();

  if (statusUpper === 'PAID') {
    if (methodUpper === 'CASH') return 'Paid Cash';
    if (methodUpper === 'WALLET') return 'Wallet';
    if (methodUpper === 'UPI' || methodUpper === 'PAID UPI' || methodUpper === 'PAID VIA UPI') {
      return 'Paid UPI';
    }
    return 'Paid UPI';
  }

  const attUpper = String(attendanceStatus || '').trim().toUpperCase();
  const isAttended = ['PRESENT', 'YES', 'SUBSTITUTE', 'LATE'].includes(attUpper);
  if (isAttended && statusUpper === 'NOT PAID') {
    return 'Not Paid';
  }

  return '';
}

export function resolveUpdatePaymentAmount(
  configuredMeetingAmount: number | string | null | undefined,
  memberStoredAmount?: number | string | null | undefined
): number {
  const configured = Number(configuredMeetingAmount);
  if (Number.isFinite(configured) && configured > 0) {
    return Math.round(configured * 100) / 100;
  }
  const stored = Number(memberStoredAmount);
  if (Number.isFinite(stored) && stored > 0) {
    return Math.round(stored * 100) / 100;
  }
  return 0;
}

export function normalizeTransactionReference(ref: string | null | undefined): string {
  return String(ref || '').trim();
}

export function createUpiPaymentRecord(params: {
  meetingId: string;
  memberId: string;
  memberName: string;
  amount: number;
  paymentDate: string;
  transactionReference?: string;
  confirmedBy?: string;
  confirmedByName?: string;
  confirmedAt?: string;
}): MeetingUpiPaymentRecord {
  const cleanAmount = Math.max(0, Math.round((Number(params.amount) || 0) * 100) / 100);
  const cleanRef = normalizeTransactionReference(params.transactionReference);
  return {
    paymentKey: `${params.meetingId}:${params.memberId}`,
    meetingId: String(params.meetingId),
    memberId: String(params.memberId),
    memberName: String(params.memberName || 'Member').trim() || 'Member',
    amount: cleanAmount,
    paymentMethod: 'UPI',
    paymentStatus: 'PAID',
    paymentDate: String(params.paymentDate),
    confirmedAt: params.confirmedAt || new Date().toISOString(),
    ...(params.confirmedBy ? { confirmedBy: String(params.confirmedBy) } : {}),
    ...(params.confirmedByName ? { confirmedByName: String(params.confirmedByName) } : {}),
    ...(cleanRef ? { transactionReference: cleanRef } : {})
  };
}

export function upsertUpiPaymentRecord(
  existingRecords: Record<string, MeetingUpiPaymentRecord> | null | undefined,
  newRecord: MeetingUpiPaymentRecord
): {
  ok: boolean;
  error?: string;
  isDuplicateSameRecord?: boolean;
  records: Record<string, MeetingUpiPaymentRecord>;
} {
  const nextRecords: Record<string, MeetingUpiPaymentRecord> = {
    ...(existingRecords && typeof existingRecords === 'object' ? existingRecords : {})
  };

  const incomingRefNorm = normalizeTransactionReference(newRecord.transactionReference).toUpperCase();
  if (incomingRefNorm) {
    for (const [existingMemberId, rec] of Object.entries(nextRecords)) {
      if (!rec) continue;
      if (String(existingMemberId) === String(newRecord.memberId)) continue;
      const existingRefNorm = normalizeTransactionReference(rec.transactionReference).toUpperCase();
      if (existingRefNorm && existingRefNorm === incomingRefNorm) {
        return {
          ok: false,
          error: `Transaction reference "${newRecord.transactionReference}" is already recorded for ${rec.memberName || 'another member'} in this meeting.`,
          records: nextRecords
        };
      }
    }
  }

  const prevForMember = nextRecords[newRecord.memberId];
  const isDuplicateSameRecord = Boolean(
    prevForMember &&
      prevForMember.paymentKey === newRecord.paymentKey &&
      prevForMember.paymentStatus === 'PAID' &&
      prevForMember.paymentMethod === 'UPI' &&
      Number(prevForMember.amount) === Number(newRecord.amount) &&
      normalizeTransactionReference(prevForMember.transactionReference).toUpperCase() === incomingRefNorm
  );

  nextRecords[newRecord.memberId] = newRecord;

  return {
    ok: true,
    isDuplicateSameRecord,
    records: nextRecords
  };
}

export function buildSingleMemberUpiPersistencePayload(params: {
  meeting: any;
  memberId: string;
  attendanceStatus: string;
  record: MeetingUpiPaymentRecord;
  mergedUpiRecords: Record<string, MeetingUpiPaymentRecord>;
  configuredMeetingAmount: number;
}) {
  const { meeting, memberId, attendanceStatus, record, mergedUpiRecords, configuredMeetingAmount } = params;
  const rawNotes: Record<string, any> = {
    ...(meeting?.memberNotes || meeting?.member_notes || {})
  };

  const cleanAttendance: Record<string, string> = {
    ...(meeting?.attendance || rawNotes.__attendance || {})
  };
  if (attendanceStatus) {
    cleanAttendance[memberId] = attendanceStatus;
  }

  const nextPaymentStatus: Record<string, string> = {
    ...(meeting?.paymentStatus || meeting?.payment_status || rawNotes.__paymentStatus || {}),
    [memberId]: 'PAID'
  };

  const nextPaymentMethods: Record<string, string> = {
    ...(meeting?.paymentMethods || meeting?.payment_methods || rawNotes.__paymentMethods || {}),
    [memberId]: 'UPI'
  };

  const nextAmountCollected: Record<string, number> = {
    ...(meeting?.amountCollected || meeting?.amount_collected || rawNotes.__amountCollected || {}),
    [memberId]: record.amount
  };

  const effectiveMeetingAmount =
    configuredMeetingAmount > 0
      ? configuredMeetingAmount
      : Number(meeting?.meetingAmount ?? meeting?.meeting_amount ?? rawNotes.__meetingAmount ?? 0) || 0;

  const updatedMemberNotes: Record<string, any> = {
    ...rawNotes,
    __attendance: cleanAttendance,
    __meetingAmount: effectiveMeetingAmount,
    __paymentStatus: nextPaymentStatus,
    __paymentMethods: nextPaymentMethods,
    __amountCollected: nextAmountCollected,
    __upiPaymentRecords: mergedUpiRecords
  };

  return {
    attendance: cleanAttendance,
    paymentStatus: nextPaymentStatus,
    paymentMethods: nextPaymentMethods,
    amountCollected: nextAmountCollected,
    meetingAmount: effectiveMeetingAmount,
    memberNotes: updatedMemberNotes
  };
}
