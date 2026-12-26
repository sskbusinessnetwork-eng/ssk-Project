import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { 
  Calendar, 
  Plus, 
  CheckCircle2, 
  XCircle, 
  UserPlus, 
  Clock, 
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Loader2,
  Users,
  MapPin,
  FileText,
  Save,
  TrendingUp,
  AlertCircle,
  Settings,
  Shield,
  Filter,
  Info,
  Building,
  Eye,
  ExternalLink,
  PhoneCall,
  Settings2,
  Wallet,
  QrCode,
  X,
  Check,
  Search,
  Pencil,
  RefreshCw,
  Receipt
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { Avatar } from '../components/Avatar';
import { supabase } from '../lib/supabaseClient';
import { getCleanFullName, getDisplayPosition, isChapterLeaderRole } from '../utils/authUtils';
import { databaseService } from '../services/databaseService';
import { walletService } from '../services/walletService';
import { Meeting, UserProfile, AttendanceStatus } from '../types';
import { fetchWithTimeout } from '../utils/directoryCache';
import { where, orderBy, limit, normalizeMeetingRecord, keysToCamel } from '../lib/database';
import { startOfWeek, endOfWeek, isSameDay, addDays, addWeeks, addMonths, setDate, isAfter, startOfDay, isBefore, isValid } from 'date-fns';
import { safeFormat as format } from '../utils/dateUtils';
import { cn } from '../lib/utils';
import { Modal } from '../components/Modal';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { parseTimeTo24h, formatTime12h, parseTo12hParts } from '../utils/timeUtils';
import { getTodayISTYMD } from '../utils/memberStatus';
import { extractCleanPhotoUrl, extractMemberExtraData } from '../components/OfflineReferralMemberSelect';
import { isExcludedAdminMember, resolveMemberCompanyAndCategory } from '../utils/adminExclusion';
import {
  TIMEZONE_IST,
  getISTNow,
  parseMeetingDateParts,
  calculateNextOccurrence,
  getMeetingTimestampInIST,
  isMeetingCompleted,
  isMeetingCancelled,
  isMeetingDone,
  isMeetingInPastInIST,
  isMeetingPending,
  isMeetingUpcomingInIST,
  isSameMeetingDate,
  formatMeetingDateDisplay,
  getMeetingExactDateTime,
  sortMemberUpcomingAndPendingMeetings,
  isMemberUpcomingDashboardRole,
  getMemberUpcomingMeetingsDisplay
} from '../utils/recurringMeetingUtils';
import {
  MEETING_UPI_QR_IMAGE_URL,
  MeetingUpiPaymentRecord,
  isUpiPaymentOption,
  mapSavedPaymentToDropdownOption,
  resolveUpdatePaymentAmount,
  createUpiPaymentRecord,
  upsertUpiPaymentRecord,
  buildSingleMemberUpiPersistencePayload
} from '../utils/meetingUpiPayment';
import { filterMeetingMembers } from '../utils/meetingMemberSearch';

export {
  isMeetingCompleted,
  isMeetingCancelled,
  isMeetingDone,
  isMeetingInPastInIST,
  isMeetingPending,
  isMeetingUpcomingInIST,
  isSameMeetingDate,
  formatMeetingDateDisplay,
  getMeetingExactDateTime
};

interface MeetingPaymentMeta {
  receiptNumber: string;
  upiTransactionId: string;
  upiPaymentNote: string;
  cashHandoverDetails: string;
  otherPaymentReferences: string;
}

const EMPTY_PAYMENT_META: MeetingPaymentMeta = {
  receiptNumber: '',
  upiTransactionId: '',
  upiPaymentNote: '',
  cashHandoverDetails: '',
  otherPaymentReferences: '',
};

function extractMeetingPaymentMeta(rawNotes: any): MeetingPaymentMeta {
  const safe = rawNotes && typeof rawNotes === 'object' ? rawNotes : {};
  const meta = safe.__paymentMeta || safe.__payment_meta;
  if (meta && typeof meta === 'object') {
    return {
      receiptNumber: String(meta.receiptNumber ?? meta.receipt_number ?? ''),
      upiTransactionId: String(meta.upiTransactionId ?? meta.upi_transaction_id ?? ''),
      upiPaymentNote: String(meta.upiPaymentNote ?? meta.upi_payment_note ?? ''),
      cashHandoverDetails: String(meta.cashHandoverDetails ?? meta.cash_handover_details ?? ''),
      otherPaymentReferences: String(meta.otherPaymentReferences ?? meta.other_payment_references ?? ''),
    };
  }
  const legacyText = String(safe.__paymentDetails ?? safe.__payment_details ?? '').trim();
  return {
    ...EMPTY_PAYMENT_META,
    ...(legacyText ? { otherPaymentReferences: legacyText } : {}),
  };
}

function formatMeetingPaymentMeta(meta: MeetingPaymentMeta): string {
  const parts: string[] = [];
  if (meta.receiptNumber.trim()) parts.push(`Receipt #: ${meta.receiptNumber.trim()}`);
  if (meta.upiTransactionId.trim()) parts.push(`UPI Txn ID: ${meta.upiTransactionId.trim()}`);
  if (meta.upiPaymentNote.trim()) parts.push(`UPI Note: ${meta.upiPaymentNote.trim()}`);
  if (meta.cashHandoverDetails.trim()) parts.push(`Cash Handover: ${meta.cashHandoverDetails.trim()}`);
  if (meta.otherPaymentReferences.trim()) parts.push(`Other Ref: ${meta.otherPaymentReferences.trim()}`);
  return parts.join(' | ');
}

function hasAnyPaymentMeta(meta: MeetingPaymentMeta): boolean {
  return Boolean(
    meta.receiptNumber.trim() ||
    meta.upiTransactionId.trim() ||
    meta.upiPaymentNote.trim() ||
    meta.cashHandoverDetails.trim() ||
    meta.otherPaymentReferences.trim()
  );
}

function getSavedMeetingCount(meeting: any, field: 'member' | 'guest'): { value: number | undefined; explicitlySaved: boolean } {
  if (!meeting || typeof meeting !== 'object') return { value: undefined, explicitlySaved: false };
  const rawNotes = meeting.memberNotes || meeting.member_notes || {};
  const countsObj = rawNotes.__counts || {};
  const explicitlySaved = Boolean(rawNotes.__countsSaved ?? rawNotes.__counts_saved);

  const rawDb = field === 'member'
    ? (meeting.member_count ?? meeting.memberCount)
    : (meeting.guest_count ?? meeting.guestCount);
  const rawMeta = field === 'member'
    ? (countsObj.memberCount ?? countsObj.member_count ?? rawNotes.__memberCount ?? rawNotes.__member_count)
    : (countsObj.guestCount ?? countsObj.guest_count ?? rawNotes.__guestCount ?? rawNotes.__guest_count);

  const parseNum = (v: any): number | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const dbNum = parseNum(rawDb);
  const metaNum = parseNum(rawMeta);

  if (explicitlySaved) {
    return { value: dbNum !== undefined ? dbNum : metaNum, explicitlySaved: true };
  }
  if (dbNum !== undefined && dbNum > 0) return { value: dbNum, explicitlySaved: false };
  if (metaNum !== undefined && metaNum > 0) return { value: metaNum, explicitlySaved: false };
  return { value: undefined, explicitlySaved: false };
}

export function getAttendanceDisplay(status?: string) {
  if (!status || status.trim() === '' || status.toUpperCase() === 'PENDING' || status.toUpperCase() === 'NOT MARKED') {
    return { label: 'Pending', color: 'bg-amber-500/10 text-amber-400 border border-amber-500/20 font-medium' };
  }
  
  const statusUpper = status.toUpperCase();
  if (statusUpper === 'PRESENT' || statusUpper === 'YES') {
    return { label: 'Present', color: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' };
  }
  if (statusUpper === 'ABSENT' || statusUpper === 'NO') {
    return { label: 'Absent', color: 'bg-red-500/10 text-red-400 border border-red-500/20' };
  }
  if (statusUpper === 'SUBSTITUTE') {
    return { label: 'Substitute', color: 'bg-blue-500/10 text-blue-400 border border-blue-500/20' };
  }
  if (statusUpper === 'MEDICAL') {
    return { label: 'Medical', color: 'bg-purple-500/10 text-purple-400 border border-purple-500/20' };
  }
  if (statusUpper === 'LATE') {
    return { label: 'Late', color: 'bg-amber-500/10 text-amber-400 border border-amber-500/20' };
  }
  return { label: status, color: 'bg-amber-500/10 text-amber-400 border border-amber-500/20 font-medium' };
}

const getAttendanceStatusColor = (status: string) => {
  const s = String(status || '').toLowerCase();
  if (s === 'present') return 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20';
  if (s === 'absent') return 'text-red-400 bg-red-500/10 border-red-500/20';
  if (s === 'substitute') return 'text-blue-400 bg-blue-500/10 border-blue-500/20';
  if (s === 'medical') return 'text-purple-400 bg-purple-500/10 border-purple-500/20';
  if (s === 'late') return 'text-purple-400 bg-purple-500/10 border-purple-500/20';
  if (s === 'pending' || !s) return 'text-amber-400 bg-amber-500/10 border-amber-500/20 font-bold';
  return 'text-neutral-400 bg-[#151C2E] border-white/10';
};

interface ModalMemberAttendanceRowProps {
  mId: string;
  memberName: string;
  companyName: string;
  businessCategory: string;
  roleLabel: string;
  availableBalance: number;
  existingDebitAmount: number;
  attendanceVal: string;
  memberPayOption: string;
  configuredMeetingAmt: number;
  upiPaymentRecord?: MeetingUpiPaymentRecord | null;
  isHighlighted?: boolean;
  onAttendanceChange: (mId: string, newStatus: string) => void;
  onPaymentChange: (mId: string, option: string, availableBalance: number, existingDebitAmount: number) => void;
  onOpenUpiQr?: (mId: string) => void;
}

const ModalMemberAttendanceRow = React.memo(function ModalMemberAttendanceRow({
  mId,
  memberName,
  companyName,
  businessCategory,
  roleLabel,
  availableBalance,
  existingDebitAmount,
  attendanceVal,
  memberPayOption,
  configuredMeetingAmt,
  upiPaymentRecord,
  isHighlighted,
  onAttendanceChange,
  onPaymentChange,
  onOpenUpiQr,
}: ModalMemberAttendanceRowProps) {
  const isAttended = attendanceVal === 'Present' || attendanceVal === 'Substitute' || attendanceVal === 'Late';
  const effectiveWalletAvailable = availableBalance + existingDebitAmount;
  const isWalletInsufficient =
    isAttended &&
    memberPayOption === 'Wallet' &&
    configuredMeetingAmt > 0 &&
    effectiveWalletAvailable < configuredMeetingAmt;

  return (
    <div
      data-member-row-id={mId}
      className={cn(
        "flex flex-col p-4 sm:p-5 gap-3 transition-colors group",
        isHighlighted
          ? "bg-emerald-500/[0.06] ring-1 ring-inset ring-emerald-500/40"
          : "hover:bg-[#151C2E]"
      )}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="text-[13px] sm:text-sm font-bold text-white truncate group-hover:text-primary transition-colors">
              {memberName}
            </h4>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-[10px] font-bold text-emerald-400">
              <Wallet size={10} />
              ₹{availableBalance.toLocaleString('en-IN')}
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap text-[11px] text-neutral-300 font-medium mt-0.5">
            {roleLabel && (
              <>
                <span className="text-primary font-bold uppercase tracking-wider">{roleLabel}</span>
                <span>&bull;</span>
              </>
            )}
            <span className="text-white font-semibold">Company: {companyName && companyName !== 'Not Available' ? companyName : 'Not Available'}</span>
            <span>&bull;</span>
            <span className="text-neutral-400">Category: {businessCategory && businessCategory !== 'Not Available' ? businessCategory : 'Not Available'}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 sm:gap-3 w-full sm:w-auto">
          <select
            value={attendanceVal || 'Pending'}
            onChange={(e) => onAttendanceChange(mId, e.target.value)}
            className={cn(
              "flex-1 sm:flex-none px-2 py-1.5 sm:px-3 sm:py-2 text-[11px] sm:text-xs font-bold uppercase tracking-wider rounded-lg border outline-none appearance-none cursor-pointer text-center",
              getAttendanceStatusColor(attendanceVal)
            )}
          >
            <option value="Pending" className="bg-[#111827] text-amber-400 font-bold">Pending</option>
            <option value="Present" className="bg-[#111827] text-emerald-400 font-bold">Present</option>
            <option value="Absent" className="bg-[#111827] text-red-400 font-bold">Absent</option>
            <option value="Substitute" className="bg-[#111827] text-blue-400 font-bold">Substitute</option>
            <option value="Medical" className="bg-[#111827] text-purple-400 font-bold">Medical</option>
            <option value="Late" className="bg-[#111827] text-purple-400 font-bold">Late</option>
          </select>

          {isAttended && (
            <>
              <div className="flex items-center gap-1.5 px-3 py-1.5 sm:py-2 bg-black/20 border border-white/5 rounded-lg text-[11px] sm:text-xs font-bold text-neutral-300 shrink-0">
                <span className="text-[10px] uppercase font-bold text-neutral-400">Amount:</span>
                <span className="text-white font-extrabold">₹{configuredMeetingAmt}</span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] uppercase font-bold text-neutral-400 hidden sm:inline">Payment:</span>
                <select
                  value={memberPayOption}
                  onChange={(e) => onPaymentChange(mId, e.target.value, availableBalance, existingDebitAmount)}
                  className={cn(
                    "px-2.5 py-1.5 sm:py-2 text-[11px] sm:text-xs font-bold uppercase tracking-wider rounded-lg border outline-none cursor-pointer transition-colors",
                    memberPayOption === 'Not Paid' || memberPayOption === ''
                      ? "bg-red-500/10 text-red-400 border-red-500/30"
                      : isWalletInsufficient
                        ? "bg-red-500/10 text-red-400 border-red-500/40 ring-1 ring-red-500/40"
                        : memberPayOption === 'Wallet'
                          ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                          : "bg-blue-500/10 text-blue-400 border-blue-500/30"
                  )}
                >
                  <option value="" className="bg-[#111827] text-neutral-400">Select Payment *</option>
                  <option value="Not Paid" className="bg-[#111827] text-white">Not Paid</option>
                  <option value="Paid UPI" className="bg-[#111827] text-white">Paid via UPI</option>
                  <option value="Paid Cash" className="bg-[#111827] text-white">Paid Cash</option>
                  <option value="Wallet" className="bg-[#111827] text-white">Wallet (₹{availableBalance})</option>
                </select>
                {isUpiPaymentOption(memberPayOption) && onOpenUpiQr && (
                  <button
                    type="button"
                    onClick={() => onOpenUpiQr(mId)}
                    title="Open UPI QR Code Popup"
                    className="p-1.5 sm:p-2 rounded-lg bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/30 transition-colors cursor-pointer shrink-0"
                  >
                    <QrCode size={14} />
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {isAttended && isUpiPaymentOption(memberPayOption) && upiPaymentRecord && (
        <div className="px-3 py-1.5 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-300 text-[11px] font-semibold flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />
            <span>
              UPI Confirmed &bull; ₹{Number(upiPaymentRecord.amount || configuredMeetingAmt).toLocaleString('en-IN')}
              {upiPaymentRecord.paymentDate ? ` • ${upiPaymentRecord.paymentDate}` : ''}
              {upiPaymentRecord.transactionReference ? ` • Ref: ${upiPaymentRecord.transactionReference}` : ''}
            </span>
          </span>
        </div>
      )}
      {isWalletInsufficient && (
        <div className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-xs font-bold flex items-center gap-2">
          <AlertCircle size={14} className="shrink-0" />
          <span>Insufficient wallet balance. Available balance: ₹{availableBalance}. Please choose UPI or Cash.</span>
        </div>
      )}
    </div>
  );
});

function calculateOccurrences(
  frequency: 'Weekly' | 'Monthly',
  day: string,
  date: number,
  time: string
): Date[] {
  const nextInfo = calculateNextOccurrence(frequency, day, date, time);
  return [new Date(nextInfo.timestampMs)];
}

async function syncDefaultMeetings(adminId: string, chapterId: string, setup: {
  frequency: 'Weekly' | 'Monthly';
  day: string;
  date: number;
  time: string;
  location: string;
  meetingAmount?: number | string;
  meeting_amount?: number | string;
  enabled: boolean;
}, forceDateUpdate: boolean = false) {
  const targetChapterId = chapterId || adminId;
  if (!targetChapterId) return;

  let allMeetings: Meeting[] = [];
  try {
    const list = await databaseService.list<Meeting>('meetings', []);
    allMeetings = list.filter(m => {
      const mChap = m.chapter_id || (m as any).chapterId;
      const mAdmin = m.adminId || (m as any).admin_id;
      return mChap === targetChapterId || mAdmin === targetChapterId || (adminId && (mChap === adminId || mAdmin === adminId));
    });
  } catch (e) {}

  try {
    const { data: supaMeetings } = await supabase
      .from('meetings')
      .select('*')
      .or(`chapter_id.eq.${targetChapterId},admin_id.eq.${targetChapterId}${adminId ? `,chapter_id.eq.${adminId},admin_id.eq.${adminId}` : ''}`);
    if (supaMeetings && supaMeetings.length > 0) {
      const map = new Map<string, any>();
      allMeetings.forEach(m => map.set(m.id, m));
      supaMeetings.forEach((sm: any) => {
        const merged = normalizeMeetingRecord({
          ...map.get(sm.id),
          ...sm,
          isCompleted: sm.is_completed ?? sm.isCompleted,
          isRecurring: sm.is_recurring ?? sm.isRecurring,
          adminId: sm.admin_id ?? sm.adminId,
          chapter_id: sm.chapter_id ?? sm.chapterId
        });
        map.set(sm.id, merged);
      });
      allMeetings = Array.from(map.values());
    }
  } catch (e) {}

  // If recurring is disabled, do not create any new recurring meetings
  if (!setup.enabled) {
    return;
  }

  // Calculate the upcoming occurrence date in IST strictly based on recurring rule
  let occurrence = calculateNextOccurrence(setup.frequency, setup.day, setup.date, setup.time);
  let occurrenceDateString = occurrence.dateString; // YYYY-MM-DD
  let occurrenceTime = setup.time || occurrence.timeFormatted;
  let occurrenceLocation = setup.location || '';

  // Loop to find the next valid occurrence date that isn't already "done" (completed or cancelled)
  const defaultAmtNum = setup.meetingAmount !== undefined && setup.meetingAmount !== ''
    ? Number(setup.meetingAmount)
    : (setup.meeting_amount !== undefined && setup.meeting_amount !== '' ? Number(setup.meeting_amount) : 0);

  let safetyCounter = 0;
  while (safetyCounter < 5) {
    const existingDoneMeeting = allMeetings.find(m => 
      isMeetingDone(m) && 
      isSameMeetingDate(m.date, occurrenceDateString)
    );
    
    if (existingDoneMeeting) {
      const nextBase = new Date(occurrence.timestampMs + 24 * 60 * 60 * 1000);
      occurrence = calculateNextOccurrence(setup.frequency, setup.day, setup.date, setup.time, nextBase);
      occurrenceDateString = occurrence.dateString;
      occurrenceTime = setup.time || occurrence.timeFormatted;
      safetyCounter++;
    } else {
      break;
    }
  }

  // 1. Look for any existing meeting on that exact upcoming date (whether recurring or standard)
  const exactUpcomingMeeting = allMeetings.find(m => 
    !isMeetingDone(m) && 
    isSameMeetingDate(m.date, occurrenceDateString)
  );

  if (exactUpcomingMeeting) {
    // Existing record on that exact date -> PRESERVE & UPDATE metadata only if needed
    const currentChap = exactUpcomingMeeting.chapter_id || (exactUpcomingMeeting as any).chapterId;
    const currentAdmin = exactUpcomingMeeting.adminId || (exactUpcomingMeeting as any).admin_id;
    const currentRecurring = exactUpcomingMeeting.isRecurring ?? (exactUpcomingMeeting as any).is_recurring;
    const needsMetadataUpdate =
      forceDateUpdate ||
      !currentRecurring ||
      (targetChapterId && String(currentChap || '') !== String(targetChapterId)) ||
      (adminId && String(currentAdmin || '') !== String(adminId));

    if (needsMetadataUpdate) {
      const updatePayload: any = {
        isRecurring: true,
        chapter_id: targetChapterId,
        adminId: adminId || targetChapterId
      };
      
      if (forceDateUpdate) {
        updatePayload.time = occurrenceTime;
        updatePayload.location = occurrenceLocation;
        if (defaultAmtNum > 0) {
          updatePayload.meetingAmount = defaultAmtNum;
          updatePayload.meeting_amount = defaultAmtNum;
          updatePayload.memberNotes = {
            ...(exactUpcomingMeeting.memberNotes || {}),
            __meetingAmount: defaultAmtNum
          };
        }
      }
      
      await databaseService.update('meetings', exactUpcomingMeeting.id, updatePayload);
      try {
        const supabaseUpdatePayload: any = {
          is_recurring: true,
          chapter_id: targetChapterId,
          admin_id: adminId || targetChapterId
        };
        if (forceDateUpdate) {
          supabaseUpdatePayload.time = occurrenceTime;
          supabaseUpdatePayload.location = occurrenceLocation;
          if (defaultAmtNum > 0) {
            supabaseUpdatePayload.meeting_amount = defaultAmtNum;
            supabaseUpdatePayload.meetingAmount = defaultAmtNum;
            supabaseUpdatePayload.member_notes = {
              ...(exactUpcomingMeeting.memberNotes || {}),
              __meetingAmount: defaultAmtNum
            };
          }
        }
        await supabase.from('meetings').update(supabaseUpdatePayload).eq('id', exactUpcomingMeeting.id);
      } catch (e) {}
    }
  } else {
    // If forceDateUpdate is true, check if there is an existing future recurring meeting (without attendance) on another date that should be shifted to the new nearest occurrence
    const existingFutureRecurring = allMeetings.find(m => {
      if (isMeetingDone(m) || isMeetingInPastInIST(m)) return false;
      const isRec = Boolean(m.isRecurring || (m as any)?.is_recurring);
      const hasAttendance = m.attendance && Object.keys(m.attendance).length > 0;
      return isRec && !hasAttendance;
    });

    if (forceDateUpdate && existingFutureRecurring) {
      // Reposition the existing unstarted recurring meeting to the correct next occurrence date
      const updatePayload: any = {
        date: occurrenceDateString,
        time: occurrenceTime,
        location: occurrenceLocation,
        isRecurring: true,
        chapter_id: targetChapterId,
        adminId: adminId || targetChapterId
      };
      if (defaultAmtNum > 0) {
        updatePayload.meetingAmount = defaultAmtNum;
        updatePayload.meeting_amount = defaultAmtNum;
        updatePayload.memberNotes = {
          ...(existingFutureRecurring.memberNotes || {}),
          __meetingAmount: defaultAmtNum
        };
      }
      await databaseService.update('meetings', existingFutureRecurring.id, updatePayload);
      try {
        const supabaseUpdatePayload: any = {
          date: occurrenceDateString,
          time: occurrenceTime,
          location: occurrenceLocation,
          is_recurring: true,
          chapter_id: targetChapterId,
          admin_id: adminId || targetChapterId
        };
        if (defaultAmtNum > 0) {
          supabaseUpdatePayload.meeting_amount = defaultAmtNum;
          supabaseUpdatePayload.meetingAmount = defaultAmtNum;
          supabaseUpdatePayload.member_notes = {
            ...(existingFutureRecurring.memberNotes || {}),
            __meetingAmount: defaultAmtNum
          };
        }
        await supabase.from('meetings').update(supabaseUpdatePayload).eq('id', existingFutureRecurring.id);
      } catch (e) {}
    } else {
      // Create new upcoming meeting record on the calculated nearest occurrence date
      const newMeeting: Omit<Meeting, 'id'> = {
        adminId: adminId || targetChapterId,
        chapter_id: targetChapterId,
        date: occurrenceDateString,
        time: occurrenceTime,
        location: occurrenceLocation,
        meetingAmount: defaultAmtNum,
        meeting_amount: defaultAmtNum,
        attendance: {},
        amountCollected: {},
        memberNotes: {
          __meetingAmount: defaultAmtNum
        },
        notes: '',
        isCompleted: false,
        createdAt: new Date().toISOString(),
        status: 'UPCOMING',
        isRecurring: true
      };
      const newId = await databaseService.create('meetings', newMeeting);
      try {
        await supabase.from('meetings').insert([{
          id: newId,
          admin_id: adminId || targetChapterId,
          chapter_id: targetChapterId,
          date: occurrenceDateString,
          time: occurrenceTime,
          location: occurrenceLocation,
          meeting_amount: defaultAmtNum,
          meetingAmount: defaultAmtNum,
          member_notes: {
            __meetingAmount: defaultAmtNum
          },
          status: 'UPCOMING',
          is_recurring: true,
          created_at: new Date().toISOString()
        }]);
      } catch (e) {}
    }
  }
}

export function Meetings() {
  const { profile, refreshProfile } = useAuth();
  const [searchParams] = useSearchParams();
  const urlMeetingId = searchParams.get('meetingId');

  // --- 1. All State Hooks ---
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [members, setMembers] = useState<UserProfile[]>([]);
  const [selectedMeeting, setSelectedMeeting] = useState<Meeting | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSavingNotes, setIsSavingNotes] = useState(false);
  const [notes, setNotes] = useState('');
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [adminAdmins, setAdminAdmins] = useState<UserProfile[]>([]);
  const [scheduleData, setScheduleData] = useState({
    date: '',
    time: '',
    location: '',
    adminId: '',
    meetingAmount: ''
  });

  const [isDefaultSetupOpen, setIsDefaultSetupOpen] = useState(false);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [isCancelConfirmOpen, setIsCancelConfirmOpen] = useState(false);
  const [modalChapterMembers, setModalChapterMembers] = useState<UserProfile[]>([]);
  const [isNotesModalOpen, setIsNotesModalOpen] = useState(false);
  const [isMemberHistoryModalOpen, setIsMemberHistoryModalOpen] = useState(false);
  const [isAttendanceDetailsOpen, setIsAttendanceDetailsOpen] = useState(false);
  const [isAmountDetailsOpen, setIsAmountDetailsOpen] = useState(false);
  const [selectedAdminId, setSelectedAdminId] = useState<string>('');
  const [isMeetingDetailsModalOpen, setIsMeetingDetailsModalOpen] = useState(false);
  const [detailsMeeting, setDetailsMeeting] = useState<Meeting | null>(null);
  const [tempMeetingAmount, setTempMeetingAmount] = useState<number | ''>('');
  const [tempPaymentOptions, setTempPaymentOptions] = useState<Record<string, string>>({});
  const [tempAttendance, setTempAttendance] = useState<Record<string, AttendanceStatus>>({});
  const [tempAmount, setTempAmount] = useState<Record<string, number>>({});
  const [tempMemberNotes, setTempMemberNotes] = useState<Record<string, string>>({});
  const [tempNotes, setTempNotes] = useState('');
  const [tempPaymentDetails, setTempPaymentDetails] = useState('');
  const [tempPaymentMeta, setTempPaymentMeta] = useState<MeetingPaymentMeta>({ ...EMPTY_PAYMENT_META });
  const [pendingSaveAction, setPendingSaveAction] = useState<{ completeRequested: boolean } | null>(null);
  const [tempDate, setTempDate] = useState('');
  const [tempTime, setTempTime] = useState('');
  const [tempLocation, setTempLocation] = useState('');
  const [tempStatus, setTempStatus] = useState<'UPCOMING' | 'PENDING' | 'COMPLETED' | 'CANCELLED'>('UPCOMING');
  const [tempMemberCount, setTempMemberCount] = useState<number | ''>('');
  const [tempGuestCount, setTempGuestCount] = useState<number | ''>('');
  const countsTouchedRef = useRef<{ member: boolean; guest: boolean }>({ member: false, guest: false });
  const [meetingGuests, setMeetingGuests] = useState<any[]>([]);
  const [tempGuestAttendance, setTempGuestAttendance] = useState<Record<string, string>>({});
  const [guestInviters, setGuestInviters] = useState<Record<string, any>>({});
  const [upcomingPage, setUpcomingPage] = useState(1);
  const [upcomingPerPage, setUpcomingPerPage] = useState(10);
  const [upiQrModal, setUpiQrModal] = useState<{
    isOpen: boolean;
    memberId: string;
    memberName: string;
    transactionReference: string;
  } | null>(null);
  const [upiQrError, setUpiQrError] = useState<string | null>(null);
  const [upiQrImageLoaded, setUpiQrImageLoaded] = useState<boolean>(false);
  const [upiQrImageError, setUpiQrImageError] = useState<boolean>(false);
  const [isConfirmingUpiPayment, setIsConfirmingUpiPayment] = useState<boolean>(false);
  const [memberSearchQuery, setMemberSearchQuery] = useState<string>('');
  const [selectedSearchMemberId, setSelectedSearchMemberId] = useState<string | null>(null);
  const [isMemberSearchResultsOpen, setIsMemberSearchResultsOpen] = useState<boolean>(false);

  const [defaultSetupData, setDefaultSetupData] = useState({
    adminId: '',
    frequency: 'Weekly' as 'Weekly' | 'Monthly',
    day: 'Monday',
    date: 1,
    time: '',
    location: '',
    meetingAmount: '' as number | string,
    enabled: false
  });

  const [currentTime, setCurrentTime] = useState(new Date());
  const [showAllFutureMeetings, setShowAllFutureMeetings] = useState(false);
  const [isMemberUpcomingExpanded, setIsMemberUpcomingExpanded] = useState(false);

  const [chaptersMap, setChaptersMap] = useState<Record<string, any>>({});
  const [chaptersList, setChaptersList] = useState<any[]>([]);
  const [usersMap, setUsersMap] = useState<Record<string, UserProfile>>({});
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);

  const [isAttendanceReportOpen, setIsAttendanceReportOpen] = useState(false);
  const [futurePresentations, setFuturePresentations] = useState<any[]>([]);
  const [reportMeeting, setReportMeeting] = useState<Meeting | null>(null);
  const [reportGuests, setReportGuests] = useState<any[]>([]);

  const [readOnlyMeeting, setReadOnlyMeeting] = useState<Meeting | null>(null);
  const [readOnlyGuests, setReadOnlyGuests] = useState<any[]>([]);
  const [isReadOnlyModalOpen, setIsReadOnlyModalOpen] = useState(false);

  // --- 2. Roles & Active Chapter ID ---
  const isChapterAdmin = isChapterLeaderRole(profile);
  const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
  const isMemberUpcomingView = isMemberUpcomingDashboardRole(profile);
  const isPending = profile?.membershipStatus === 'PENDING' && !isMasterAdmin;

  useEffect(() => {
    setIsMemberUpcomingExpanded(false);
  }, [profile?.uid, profile?.id, profile?.role]);

  const userChapId = profile?.chapter_id || (profile as any)?.chapterId;
  const activeChapterId = isMasterAdmin ? selectedAdminId : userChapId;

  // --- Admin Backend Pagination State (Chapter Admin & Master Admin) ---
  const ADMIN_PAGE_SIZE = 10;
  const [adminUpcomingExpanded, setAdminUpcomingExpanded] = useState(false);
  const [adminUpcomingPage, setAdminUpcomingPage] = useState(1);
  const [adminUpcomingItems, setAdminUpcomingItems] = useState<Meeting[]>([]);
  const [adminUpcomingTotal, setAdminUpcomingTotal] = useState(0);
  const [adminUpcomingTotalPages, setAdminUpcomingTotalPages] = useState(0);
  const [adminUpcomingLoading, setAdminUpcomingLoading] = useState(false);
  const [adminUpcomingError, setAdminUpcomingError] = useState<string | null>(null);

  const [adminHistoryExpanded, setAdminHistoryExpanded] = useState(false);
  const [adminHistoryPage, setAdminHistoryPage] = useState(1);
  const [adminHistoryItems, setAdminHistoryItems] = useState<Meeting[]>([]);
  const [adminHistoryTotal, setAdminHistoryTotal] = useState(0);
  const [adminHistoryTotalPages, setAdminHistoryTotalPages] = useState(0);
  const [adminHistoryAttendedCount, setAdminHistoryAttendedCount] = useState(0);
  const [adminHistoryLoading, setAdminHistoryLoading] = useState(false);
  const [adminHistoryError, setAdminHistoryError] = useState<string | null>(null);

  const adminCallerId = String(profile?.uid || profile?.id || '').trim();
  const adminUpcomingReqRef = useRef(0);
  const adminHistoryReqRef = useRef(0);

  const fetchAdminPaginatedMeetings = useCallback(
    async (section: 'upcoming' | 'history', targetPage: number, isExpanded: boolean) => {
      if (isMemberUpcomingView || !adminCallerId) return;
      const effectiveLimit = isExpanded ? ADMIN_PAGE_SIZE : 1;
      const effectivePage = isExpanded ? Math.max(1, targetPage) : 1;
      const reqId = section === 'upcoming'
        ? ++adminUpcomingReqRef.current
        : ++adminHistoryReqRef.current;

      if (section === 'upcoming') {
        setAdminUpcomingLoading(true);
        setAdminUpcomingError(null);
      } else {
        setAdminHistoryLoading(true);
        setAdminHistoryError(null);
      }

      try {
        const params = new URLSearchParams({
          section,
          page: String(effectivePage),
          limit: String(effectiveLimit),
          callerId: adminCallerId
        });
        if (isMasterAdmin && selectedAdminId) {
          params.set('chapterId', selectedAdminId);
        } else if (!isMasterAdmin && userChapId) {
          params.set('chapterId', String(userChapId));
        }

        const resp = await fetchWithTimeout(`/api/meetings/paginated?${params.toString()}`, {
          method: 'GET',
          headers: { Accept: 'application/json' }
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data?.success) {
          throw new Error(data?.message || data?.error || 'Unable to load meetings.');
        }

        // Ignore stale out-of-order responses
        const activeReqId = section === 'upcoming'
          ? adminUpcomingReqRef.current
          : adminHistoryReqRef.current;
        if (reqId !== activeReqId) return;

        const normalizedItems: Meeting[] = Array.isArray(data.items)
          ? data.items.map((row: any) => normalizeMeetingRecord(keysToCamel(row)))
          : [];
        const total = Number(data.total || 0);
        const totalPagesForTen = total > 0 ? Math.ceil(total / ADMIN_PAGE_SIZE) : 0;

        if (section === 'upcoming') {
          setAdminUpcomingItems(normalizedItems);
          setAdminUpcomingTotal(total);
          setAdminUpcomingTotalPages(totalPagesForTen);
        } else {
          setAdminHistoryItems(normalizedItems);
          setAdminHistoryTotal(total);
          setAdminHistoryTotalPages(totalPagesForTen);
          if (typeof data.attendedCount === 'number') {
            setAdminHistoryAttendedCount(data.attendedCount);
          }
        }
      } catch (err: any) {
        const activeReqId = section === 'upcoming'
          ? adminUpcomingReqRef.current
          : adminHistoryReqRef.current;
        if (reqId !== activeReqId) return;

        const msg = err?.message || 'Unable to load meetings. Please try again.';
        if (section === 'upcoming') {
          setAdminUpcomingError(msg);
        } else {
          setAdminHistoryError(msg);
        }
      } finally {
        const activeReqId = section === 'upcoming'
          ? adminUpcomingReqRef.current
          : adminHistoryReqRef.current;
        if (reqId === activeReqId) {
          if (section === 'upcoming') {
            setAdminUpcomingLoading(false);
          } else {
            setAdminHistoryLoading(false);
          }
        }
      }
    },
    [isMemberUpcomingView, adminCallerId, isMasterAdmin, selectedAdminId, userChapId]
  );

  // Reset admin pagination state when chapter filter or account changes
  useEffect(() => {
    if (isMemberUpcomingView) return;
    setAdminUpcomingExpanded(false);
    setAdminUpcomingPage(1);
    setAdminHistoryExpanded(false);
    setAdminHistoryPage(1);
  }, [isMemberUpcomingView, adminCallerId, selectedAdminId, userChapId]);

  useEffect(() => {
    if (isMemberUpcomingView || !adminCallerId) return;
    fetchAdminPaginatedMeetings('upcoming', adminUpcomingPage, adminUpcomingExpanded);
  }, [isMemberUpcomingView, adminCallerId, adminUpcomingPage, adminUpcomingExpanded, fetchAdminPaginatedMeetings]);

  useEffect(() => {
    if (isMemberUpcomingView || !adminCallerId) return;
    fetchAdminPaginatedMeetings('history', adminHistoryPage, adminHistoryExpanded);
  }, [isMemberUpcomingView, adminCallerId, adminHistoryPage, adminHistoryExpanded, fetchAdminPaginatedMeetings]);

  useEffect(() => {
    if (isMemberUpcomingView || !adminCallerId) return;
    const handleMeetingsRefresh = () => {
      fetchAdminPaginatedMeetings('upcoming', adminUpcomingPage, adminUpcomingExpanded);
      fetchAdminPaginatedMeetings('history', adminHistoryPage, adminHistoryExpanded);
    };
    window.addEventListener('meetings-updated', handleMeetingsRefresh);
    window.addEventListener('dashboard-refresh', handleMeetingsRefresh);
    return () => {
      window.removeEventListener('meetings-updated', handleMeetingsRefresh);
      window.removeEventListener('dashboard-refresh', handleMeetingsRefresh);
    };
  }, [
    isMemberUpcomingView,
    adminCallerId,
    adminUpcomingPage,
    adminUpcomingExpanded,
    adminHistoryPage,
    adminHistoryExpanded,
    fetchAdminPaginatedMeetings
  ]);

  // --- 3. Helper Functions ---
  const getChapterName = (m: Meeting): string => {
    if (!m) return 'SSK Chapter';
    const cId = m.chapter_id;
    if (cId && chaptersMap[cId]?.chapter_name) {
      return chaptersMap[cId].chapter_name;
    }
    const adminUser = m.adminId ? usersMap[m.adminId] : null;
    if (adminUser?.chapterName) return adminUser.chapterName;
    if (adminUser?.chapter_id && chaptersMap[adminUser.chapter_id]?.chapter_name) {
      return chaptersMap[adminUser.chapter_id].chapter_name;
    }
    if (cId && usersMap[cId]?.chapterName) return usersMap[cId].chapterName;
    if (cId) {
      const matched = allUsers.find(u => u.chapter_id === cId && u.chapterName);
      if (matched?.chapterName) return matched.chapterName;
    }
    return 'SSK Chapter';
  };

  const getMeetingCanonicalChapterKey = (m: Meeting): string => {
    if (m.chapter_id) return m.chapter_id;
    if ((m as any).chapterId) return (m as any).chapterId;
    const adminUser = m.adminId ? usersMap[m.adminId] : null;
    if (adminUser?.chapter_id) return adminUser.chapter_id;
    if (adminUser?.uid) return adminUser.uid;
    const name = getChapterName(m);
    if (name && name !== 'SSK Chapter') return name;
    return m.adminId || 'unassigned';
  };

  const isDefaultSetupComplete = Boolean(
    defaultSetupData.frequency &&
    (defaultSetupData.frequency === 'Weekly' ? defaultSetupData.day : defaultSetupData.date) &&
    defaultSetupData.time &&
    defaultSetupData.location.trim()
  );

  const canUserUpdateMeeting = (meeting: Meeting | null): boolean => {
    if (!profile || !meeting) return false;
    if (profile.role === 'MASTER_ADMIN') return true;

    const isChapAdminRole = isChapterLeaderRole(profile);
    if (!isChapAdminRole) return false;

    const userChap = profile.chapter_id || (profile as any).chapterId;
    const meetingChap = meeting.chapter_id || (meeting as any).chapterId || (meeting.adminId ? usersMap[meeting.adminId]?.chapter_id : null);

    if (userChap && meetingChap && String(userChap).trim() === String(meetingChap).trim()) {
      return true;
    }
    if (meeting.adminId && (profile.uid === meeting.adminId || profile.id === meeting.adminId)) {
      return true;
    }
    return false;
  };

  const canUserViewReport = (meeting: Meeting | null): boolean => {
    if (!profile || !meeting) return false;
    if (profile.role === 'MASTER_ADMIN') return true;

    const isChapAdminRole = isChapterLeaderRole(profile);
    if (!isChapAdminRole) return false;

    const userChap = profile.chapter_id || (profile as any).chapterId;
    const meetingChap = meeting.chapter_id || (meeting as any).chapterId || (meeting.adminId ? usersMap[meeting.adminId]?.chapter_id : null);

    if (userChap && meetingChap && String(userChap).trim() === String(meetingChap).trim()) {
      return true;
    }
    if (meeting.adminId && (profile.uid === meeting.adminId || profile.id === meeting.adminId)) {
      return true;
    }
    return false;
  };

  const getMemberPositionLabel = (member: any): string => {
    if (!member) return '';
    const mId = String(member.id || member.uid || '');
    const mChapId = member.chapter_id || (member as any).chapterId;
    const chap = mChapId ? chaptersMap[mChapId] : null;

    const rawRole = String(member.role || '').trim().toUpperCase();
    const rawPos = String(member.position || member.chapter_position || '')
      .trim()
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ');

    if (
      rawRole === 'CHAPTER_ADMIN' ||
      rawPos === 'chapter admin' ||
      (chap && mId && String(chap.chapter_admin_id) === mId)
    ) {
      return 'CHAPTER ADMIN';
    }
    if (
      rawRole === 'VICE_PRESIDENT' ||
      rawPos === 'vice president' ||
      rawPos === 'vp' ||
      (chap && mId && String(chap.vice_president_id) === mId)
    ) {
      return 'VICE PRESIDENT';
    }
    if (
      rawRole === 'PRESIDENT' ||
      rawPos === 'president' ||
      (chap && mId && String(chap.president_id) === mId)
    ) {
      return 'PRESIDENT';
    }
    if (
      rawRole === 'TREASURER' ||
      rawPos === 'treasurer' ||
      (chap && mId && String(chap.treasurer_id) === mId)
    ) {
      return 'TREASURER';
    }
    return '';
  };

  const getUserAttendanceBadge = (m: Meeting, userUid?: string) => {
    if (isMeetingCancelled(m)) {
      return {
        label: 'CANCELLED',
        color: 'bg-red-500/10 text-red-400 border-red-500/20 font-bold'
      };
    }

    if (!userUid || !m.attendance) {
      return {
        label: 'PENDING',
        color: 'bg-amber-500/10 text-amber-400 border-amber-500/20 font-bold'
      };
    }

    let rawStatus = m.attendance[userUid];
    if (!rawStatus) {
      const entry = Object.entries(m.attendance).find(([k]) => k.toLowerCase() === userUid.toLowerCase());
      if (entry) rawStatus = entry[1];
    }

    if (!rawStatus) {
      return {
        label: 'PENDING',
        color: 'bg-amber-500/10 text-amber-400 border-amber-500/20 font-bold'
      };
    }

    const s = String(rawStatus).toUpperCase().trim();
    if (s === 'PRESENT' || s === 'YES') {
      return {
        label: 'PRESENT',
        color: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
      };
    }
    if (s === 'ABSENT' || s === 'NO') {
      return {
        label: 'ABSENT',
        color: 'bg-red-500/10 text-red-400 border-red-500/20'
      };
    }
    if (s === 'PENDING' || s === 'NOT MARKED') {
      return {
        label: 'PENDING',
        color: 'bg-amber-500/10 text-amber-400 border-amber-500/20 font-bold'
      };
    }
    if (s === 'MEDICAL') {
      return {
        label: 'MEDICAL',
        color: 'bg-purple-500/10 text-purple-400 border-purple-500/20'
      };
    }
    if (s === 'SUBSTITUTE') {
      return {
        label: 'SUBSTITUTE',
        color: 'bg-blue-500/10 text-blue-400 border-blue-500/20'
      };
    }
    if (s === 'LATE') {
      return {
        label: 'LATE',
        color: 'bg-purple-500/10 text-purple-400 border-purple-500/20'
      };
    }

    return {
      label: s,
      color: 'bg-amber-500/10 text-amber-400 border-amber-500/20 font-bold'
    };
  };

  const getScheduledByName = (m: Meeting): string => {
    return getChapterName(m);
  };

  // --- 4. Derived Data Collections ---
  const filteredMeetings = activeChapterId 
    ? meetings.filter(m => {
        const mChap = m.chapter_id || (m as any).chapterId;
        const mAdmin = m.adminId || (m as any).admin_id;
        const cKey = getMeetingCanonicalChapterKey(m);
        return mChap === activeChapterId || mAdmin === activeChapterId || cKey === activeChapterId || (profile?.uid && mAdmin === profile.uid);
      })
    : meetings;

  const primaryFocusMeeting = React.useMemo(() => {
    if (urlMeetingId) {
      const found = meetings.find(m => String(m.id) === String(urlMeetingId));
      if (found) return found;
    }
    const userChapIdStr = String(profile?.chapter_id || (profile as any)?.chapterId || '').trim();
    const actionableMeetings = (isMasterAdmin ? meetings : filteredMeetings).filter(m => {
      if (isMeetingDone(m)) return false;
      const mChap = String(m.chapter_id || (m as any)?.chapterId || m.adminId || '').trim();
      return !userChapIdStr || !mChap || mChap === userChapIdStr;
    });
    if (actionableMeetings.length > 0) {
      // Prioritize pending meeting that needs Admin update, or the earliest upcoming meeting
      const pendingOne = actionableMeetings.find(m => isMeetingPending(m));
      if (pendingOne) return pendingOne;

      return [...actionableMeetings].sort((a, b) => getMeetingTimestampInIST(a.date, a.time) - getMeetingTimestampInIST(b.date, b.time))[0];
    }
    return null;
  }, [meetings, filteredMeetings, urlMeetingId, profile?.chapter_id, isMasterAdmin]);

  const handleMarkUserAttendance = async (meeting: Meeting, status: 'Present' | 'Absent') => {
    if (!profile || !meeting) return;
    if (!canUserUpdateMeeting(meeting)) {
      setError("Only Chapter Admin or Position Holders can update meeting attendance.");
      return;
    }
    const uId = profile.uid || profile.id;

    const currentAttendance = { ...(meeting.attendance || {}) };
    currentAttendance[uId] = status;

    setMeetings(prev => prev.map(m => m.id === meeting.id ? { ...m, attendance: currentAttendance } : m));
    if (selectedMeeting?.id === meeting.id) {
      setSelectedMeeting(prev => prev ? { ...prev, attendance: currentAttendance } : null);
    }

    try {
      await supabase
        .from('meetings')
        .update({ attendance: currentAttendance })
        .eq('id', meeting.id);
    } catch (e) {
      console.error('Failed to update attendance in Supabase:', e);
    }

    try {
      await databaseService.update('meetings', meeting.id, { attendance: currentAttendance });
    } catch (e) {
      console.error('Failed to update attendance in local DB:', e);
    }

    window.dispatchEvent(new CustomEvent('dashboard-refresh'));
    window.dispatchEvent(new CustomEvent('profile-updated'));
    if (refreshProfile) refreshProfile();

    if (status === 'Present') {
      setSuccess('Attendance marked as Present! Growth score points awarded.');
    } else {
      setSuccess('Attendance recorded as Absent.');
    }
  };

  useEffect(() => {
    const loadChaptersAndUsers = async () => {
      try {
        const { data: chData } = await supabase.from('chapters').select('*');
        if (chData) {
          const cMap: Record<string, any> = {};
          chData.forEach(c => {
            cMap[c.id] = c;
          });
          setChaptersMap(cMap);
          setChaptersList(chData);
        }

        const { data: uData } = await supabase.from('users').select('*');
        if (uData) {
          const uMap: Record<string, UserProfile> = {};
          const uList: UserProfile[] = uData
            .filter((row: any) => !(row.deleted === true || row.deleted === 'true' || row.status === 'DELETED' || row.membership_status === 'DELETED'))
            .map((row: any) => {
              const rawPhoto = row.profile_photo || row.photo_url || row.photoURL || '';
              const extra = extractMemberExtraData(rawPhoto);
              const cleanPhoto = extractCleanPhotoUrl(rawPhoto);
              const prof: UserProfile = {
                uid: row.id,
                id: row.id,
                name: row.name || row.displayName || row.full_name || 'Member',
                email: row.email,
                phone: row.phone,
                businessName: row.businessName || row.business_name || extra.businessName || extra.business_name || '',
                chapterName: row.chapter_name || row.chapter || '',
                category: row.category || row.business_category || row.businessCategory || extra.category || extra.business_category || '',
                role: row.role,
                position: row.position || extra.position || '',
                membershipStatus: row.status || row.membershipStatus || 'ACTIVE',
                createdAt: row.created_at,
                photoURL: cleanPhoto,
                chapter_id: row.chapter_id,
                adminId: row.admin_id || row.adminId || row.created_by,
                status: row.status || 'ACTIVE'
              };
              if (row.id) uMap[row.id] = prof;
              if (row.uid && row.uid !== row.id) uMap[row.uid] = prof;
              return prof;
            });
          setUsersMap(uMap);
          setAllUsers(uList);
        }
      } catch (err) {
        console.error("Error loading chapters or users in Meetings:", err);
      }
    };

    loadChaptersAndUsers();
    
    const unsubPresentations = databaseService.subscribe<any>('future_presentations', [], (presentations) => {
      setFuturePresentations(presentations || []);
    });

    return () => {
      unsubPresentations();
    };
  }, []);

  const handleOpenReadOnlyMeetingDetails = async (meeting: Meeting) => {
    setReadOnlyMeeting(meeting);
    setIsReadOnlyModalOpen(false); // reset first
    try {
      const { data: guests } = await supabase
        .from('guest_invitations')
        .select('*')
        .eq('meeting_id', meeting.id);
      setReadOnlyGuests(guests || []);
    } catch (err) {
      console.error("Error fetching guests for read only:", err);
      setReadOnlyGuests([]);
    }
    setTimeout(() => {
      setIsReadOnlyModalOpen(true);
    }, 10);
  };

  useEffect(() => {
    const attend = searchParams.get('attend');
    const openDetails = searchParams.get('openDetails');
    if ((attend === 'true' || openDetails === 'true') && primaryFocusMeeting && !isReadOnlyModalOpen) {
      handleOpenReadOnlyMeetingDetails(primaryFocusMeeting);
    }
  }, [searchParams, primaryFocusMeeting]);

  const handleOpenAttendanceReport = async (meeting: Meeting) => {
    if (!canUserViewReport(meeting)) {
      handleOpenReadOnlyMeetingDetails(meeting);
      return;
    }
    setReportMeeting(meeting);
    setIsAttendanceReportOpen(true);
    try {
      const { data: guests } = await supabase
        .from('guest_invitations')
        .select('*')
        .eq('meeting_id', meeting.id);
      setReportGuests(guests || []);
    } catch (err) {
      console.error("Error fetching guests for report:", err);
      setReportGuests([]);
    }
  };


  const isAnyModalOpenRef = useRef(false);
  useEffect(() => {
    isAnyModalOpenRef.current =
      isUpdateModalOpen ||
      isScheduleModalOpen ||
      isDefaultSetupOpen ||
      isCancelConfirmOpen ||
      isNotesModalOpen ||
      isMemberHistoryModalOpen ||
      isAttendanceDetailsOpen ||
      isAmountDetailsOpen ||
      isMeetingDetailsModalOpen ||
      isAttendanceReportOpen ||
      isReadOnlyModalOpen ||
      Boolean(upiQrModal?.isOpen);
  }, [
    isUpdateModalOpen,
    isScheduleModalOpen,
    isDefaultSetupOpen,
    isCancelConfirmOpen,
    isNotesModalOpen,
    isMemberHistoryModalOpen,
    isAttendanceDetailsOpen,
    isAmountDetailsOpen,
    isMeetingDetailsModalOpen,
    isAttendanceReportOpen,
    isReadOnlyModalOpen,
    upiQrModal?.isOpen
  ]);

  useEffect(() => {
    if (isUpdateModalOpen && selectedMeeting) {
      let isCancelled = false;
      const getPositionRank = (u: any) => {
        const pos = String(u.position || u.chapter_position || '').toLowerCase();
        if (pos === 'president') return 1;
        if (pos.includes('vice')) return 2;
        if (pos === 'secretary') return 3;
        if (pos === 'treasurer') return 4;
        return 5;
      };

      const fetchModalData = async () => {
        try {
          const meetingChapId = 
            selectedMeeting.chapter_id || 
            (selectedMeeting as any).chapterId || 
            (selectedMeeting.adminId ? usersMap[selectedMeeting.adminId]?.chapter_id : null) || 
            (profile?.chapter_id);
          const allChaptersList = Object.values(chaptersMap);

          // Immediately pre-seed modal checklist from already-loaded allUsers so UI responds with zero delay
          if (meetingChapId && allUsers.length > 0) {
            const preSeeded = allUsers
              .filter((u: any) => !(u.deleted === true || u.deleted === 'true' || u.status === 'DELETED' || u.membershipStatus === 'DELETED'))
              .filter((u: any) => !isExcludedAdminMember(u, allChaptersList) && String(u.chapter_id || '') === String(meetingChapId))
              .sort((a, b) => {
                const rankA = getPositionRank(a);
                const rankB = getPositionRank(b);
                if (rankA !== rankB) return rankA - rankB;
                return (a.name || '').localeCompare(b.name || '');
              });
            if (preSeeded.length > 0) {
              setModalChapterMembers(preSeeded);
            }
          }

          // Fetch latest meeting row, chapter members, and meeting-specific guests concurrently
          const [freshMeetingRes, cUsersRes, guestsRes] = await Promise.all([
            supabase.from('meetings').select('*').eq('id', selectedMeeting.id).maybeSingle(),
            meetingChapId
              ? supabase.from('users').select('*').eq('chapter_id', meetingChapId)
              : Promise.resolve({ data: null }),
            supabase.from('guest_invitations').select('*').eq('meeting_id', selectedMeeting.id)
          ]);

          if (isCancelled) return;

          const latestMeetingRecord: any = freshMeetingRes?.data
            ? normalizeMeetingRecord({ ...freshMeetingRes.data })
            : selectedMeeting;
          const latestRawNotes: any = latestMeetingRecord?.memberNotes || latestMeetingRecord?.member_notes || {};

          if (freshMeetingRes?.data) {
            // Re-hydrate remarks and structured payment details from fresh DB row so refresh/reopen always reflects latest saved values
            const freshRemarks = String(
              latestMeetingRecord.notes ||
              latestRawNotes.__meetingRemarks ||
              latestRawNotes.__meeting_remarks ||
              ''
            );
            const freshPaymentMeta = extractMeetingPaymentMeta(latestRawNotes);
            const freshPaymentDetails = formatMeetingPaymentMeta(freshPaymentMeta) || String(latestRawNotes.__paymentDetails || '');
            setTempNotes(prev => (prev !== '' ? prev : freshRemarks));
            setTempPaymentMeta(prev => (hasAnyPaymentMeta(prev) ? prev : freshPaymentMeta));
            setTempPaymentDetails(prev => (prev !== '' ? prev : freshPaymentDetails));
            setTempMemberNotes(prev => ({ ...(prev || {}), ...latestRawNotes }));
            if (latestMeetingRecord.date) setTempDate(prev => prev || latestMeetingRecord.date);
            if (latestMeetingRecord.time) setTempTime(prev => prev || latestMeetingRecord.time);
            if (latestMeetingRecord.location !== undefined && latestMeetingRecord.location !== null) {
              setTempLocation(prev => (prev !== '' ? prev : String(latestMeetingRecord.location || '')));
            }
          }

          if (meetingChapId) {
            const fetchedList: any[] = cUsersRes?.data ? [...cUsersRes.data] : [];

            let chapterMembersList: UserProfile[] = [];
            if (fetchedList.length > 0) {
              chapterMembersList = fetchedList
                .filter((u: any) => !(u.deleted === true || u.deleted === 'true' || u.status === 'DELETED' || u.membership_status === 'DELETED' || u.membershipStatus === 'DELETED'))
                .filter((u: any) => !isExcludedAdminMember(u, allChaptersList))
                .filter((u: any) => {
                  const st = String(u.status || u.membership_status || u.membershipStatus || 'ACTIVE').toUpperCase();
                  return st === 'ACTIVE' || st === 'APPROVED' || !u.status;
                })
                .map((u: any) => {
                  const rawPhoto = u.profile_photo || u.photoURL || u.photo_url || '';
                  const extra = extractMemberExtraData(rawPhoto);
                  const cleanPhoto = extractCleanPhotoUrl(rawPhoto);
                  const { companyName, businessCategory } = resolveMemberCompanyAndCategory(u);
                  return {
                    ...u,
                    uid: u.uid || u.id,
                    id: u.id || u.uid,
                    name: getCleanFullName(u.name || u.displayName),
                    displayName: getCleanFullName(u.name || u.displayName),
                    position: u.position || u.chapter_position || extra.position || '',
                    chapter_position: u.chapter_position || u.position || extra.position || '',
                    role: u.role,
                    chapter_id: u.chapter_id,
                    businessName: companyName !== 'Not Available' ? companyName : '',
                    category: businessCategory !== 'Not Available' ? businessCategory : '',
                    phone: u.phone || u.mobile || u.phone_number || u.phoneNumber || u.whatsappNumber || extra.phone || extra.mobile || extra.whatsappNumber || '',
                    whatsappNumber: u.whatsappNumber || u.whatsapp_number || extra.whatsappNumber || '',
                    memberId: u.memberId || u.member_id || extra.memberId || '',
                    photoURL: cleanPhoto
                  };
                });
            } else {
              chapterMembersList = allUsers.filter(
                u => !isExcludedAdminMember(u, allChaptersList) && String(u.chapter_id || '') === String(meetingChapId)
              );
            }

            chapterMembersList.sort((a, b) => {
              const rankA = getPositionRank(a);
              const rankB = getPositionRank(b);
              if (rankA !== rankB) return rankA - rankB;
              return (a.name || '').localeCompare(b.name || '');
            });

            setModalChapterMembers(chapterMembersList);
            setTempAttendance(prev => {
              const updated = { ...prev };
              chapterMembersList.forEach(m => {
                const mId = m.id || m.uid;
                if (!updated[mId]) {
                  updated[mId] = 'Pending';
                }
              });
              return updated;
            });

            if (!countsTouchedRef.current.member) {
              const savedM = getSavedMeetingCount(latestMeetingRecord, 'member');
              if (savedM.value !== undefined) {
                setTempMemberCount(savedM.value);
              } else {
                setTempMemberCount(chapterMembersList.length);
              }
            }
          } else {
            setModalChapterMembers([]);
          }

          const guests = (guestsRes?.data || []).filter(
            (g: any) => String(g?.meeting_id || '') === String(selectedMeeting.id)
          );
          setMeetingGuests(guests);

          if (!countsTouchedRef.current.guest) {
            const savedG = getSavedMeetingCount(latestMeetingRecord, 'guest');
            if (savedG.value !== undefined) {
              setTempGuestCount(savedG.value);
            } else {
              setTempGuestCount(guests.length);
            }
          }

          if (guests.length > 0) {
            const inviterIds = [...new Set(guests.map((g: any) => g.invited_by).filter(Boolean))];
            if (inviterIds.length > 0) {
              const resolvedFromCache: Record<string, any> = {};
              const missingIds: string[] = [];
              inviterIds.forEach((id: string) => {
                if (usersMap[id]) resolvedFromCache[id] = usersMap[id];
                else missingIds.push(id);
              });
              if (missingIds.length > 0) {
                const { data: users } = await supabase
                  .from('users')
                  .select('*')
                  .in('uid', missingIds);
                if (!isCancelled && users) {
                  users.forEach((user: any) => {
                    resolvedFromCache[user.uid || user.id] = user;
                  });
                }
              }
              if (!isCancelled) {
                setGuestInviters(resolvedFromCache);
              }
            }
            
            const initialGuestAttendance: Record<string, string> = {};
            guests.forEach((g: any) => {
              const raw = String(g.status || g.attendance_status || '').trim();
              const rawUpper = raw.toUpperCase();
              if (rawUpper === 'PRESENT' || rawUpper === 'YES') {
                initialGuestAttendance[g.id] = 'Present';
              } else if (rawUpper === 'ABSENT' || rawUpper === 'NO') {
                initialGuestAttendance[g.id] = 'Absent';
              } else {
                initialGuestAttendance[g.id] = 'Pending';
              }
            });
            setTempGuestAttendance(initialGuestAttendance);
          } else {
            setTempGuestAttendance({});
          }
        } catch (err) {
          console.error("Error fetching modal data:", err);
        }
      };
      
      fetchModalData();
      return () => {
        isCancelled = true;
      };
    }
  }, [isUpdateModalOpen, selectedMeeting?.id]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!isAnyModalOpenRef.current) {
        setCurrentTime(new Date());
      }
    }, 30000); // 30s intervals; skip ticks while modals are open to keep clicks/typing responsive
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (profile?.role === 'MASTER_ADMIN') {
      databaseService.list<UserProfile>('users', [where('position', '==', 'chapter_admin')])
        .then(setAdminAdmins)
        .catch(err => console.warn("Meetings load chapter admins notice:", err));
    } else if (isChapterAdmin) {
      setAdminAdmins([profile]);
    } else if (profile?.role === 'MEMBER' && profile.chapter_id) {
      // Find the chapter admin of this member's chapter
      databaseService.list<UserProfile>('users', [
        where('chapter_id', '==', profile.chapter_id),
        where('position', '==', 'chapter_admin')
      ]).then(admins => {
        if (admins && admins.length > 0) {
          setAdminAdmins(admins);
        } else {
          // Fallback to old field
          databaseService.get<UserProfile>('users', profile.chapter_id)
            .then(admin => {
              if (admin) setAdminAdmins([admin]);
            })
            .catch(err => console.warn("Meetings fallback load admin notice:", err));
        }
      }).catch(err => console.warn("Meetings load chapter admin notice:", err));
    }
  }, [profile, isChapterAdmin]);

  const fetchChapterMeetingVenue = async (chapterId?: string): Promise<string> => {
    let activeChapterId = chapterId || profile?.chapter_id;
    
    if (!activeChapterId && profile?.uid) {
      try {
        const { data: userData } = await supabase
          .from('users')
          .select('chapter_id')
          .eq('uid', profile.uid)
          .maybeSingle();
        if (userData?.chapter_id) {
          activeChapterId = userData.chapter_id;
        }
      } catch (e) {
        console.error("Error fetching user chapter_id:", e);
      }
    }

    if (!activeChapterId) {
      return "No Meeting Venue Configured for this Chapter.";
    }

    try {
      const { data: chapterData, error } = await supabase
        .from('chapters')
        .select('meeting_venue')
        .eq('id', activeChapterId)
        .maybeSingle();

      if (error || !chapterData) {
        return "No Meeting Venue Configured for this Chapter.";
      }

      const venue = chapterData.meeting_venue ? String(chapterData.meeting_venue).trim() : '';
      if (!venue) {
        return "No Meeting Venue Configured for this Chapter.";
      }

      return venue;
    } catch (err) {
      console.error("Error fetching chapter meeting venue:", err);
      return "No Meeting Venue Configured for this Chapter.";
    }
  };

  useEffect(() => {
    const chapterId = isMasterAdmin ? selectedAdminId : profile?.chapter_id;
    if (!chapterId && !profile?.uid) {
      setDefaultSetupData({
        adminId: '',
        frequency: 'Weekly',
        day: 'Monday',
        date: 1,
        time: '07:30',
        location: '',
        enabled: false
      });
      return;
    }

    const loadAndSyncSetup = async () => {
      try {
        const venue = await fetchChapterMeetingVenue(chapterId);

        let adminUserId = isChapterAdmin ? (profile?.uid || profile?.id) : null;
        if (!adminUserId && chapterId) {
          const admins = await databaseService.list<UserProfile>('users', [
            where('chapter_id', '==', chapterId),
            where('position', '==', 'chapter_admin')
          ]);
          if (admins && admins.length > 0) {
            adminUserId = admins[0].uid || admins[0].id;
          }
        }
        if (!adminUserId) adminUserId = profile?.uid || profile?.id || chapterId || '';

        let setupDataObj: any = null;
        if (adminUserId) {
          let adminProfile = await databaseService.get<UserProfile & { defaultMeetingSetup?: any, default_meeting_setup?: any }>('users', adminUserId);
          setupDataObj = adminProfile?.defaultMeetingSetup || adminProfile?.default_meeting_setup;
        }

        if (!setupDataObj && isChapterAdmin && profile) {
          setupDataObj = profile.defaultMeetingSetup || (profile as any)?.default_meeting_setup;
        }

        if (!setupDataObj && adminUserId) {
          try {
            const { data: uData } = await supabase.from('users').select('default_meeting_setup, defaultMeetingSetup').or(`id.eq.${adminUserId},uid.eq.${adminUserId}`).maybeSingle();
            if (uData) {
              setupDataObj = uData.default_meeting_setup || uData.defaultMeetingSetup;
            }
          } catch (e) {}
        }

        if (!setupDataObj && chapterId) {
          try {
            const { data: chapAdmins } = await supabase
              .from('users')
              .select('default_meeting_setup, defaultMeetingSetup')
              .eq('chapter_id', chapterId)
              .not('default_meeting_setup', 'is', null)
              .limit(1);
            if (chapAdmins && chapAdmins[0]) {
              setupDataObj = chapAdmins[0].default_meeting_setup || chapAdmins[0].defaultMeetingSetup;
            }
          } catch (e) {}
        }

        const isEnabled = setupDataObj && (setupDataObj.enabled === true || setupDataObj.enabled === 'true');
        const rawAmt = setupDataObj
          ? (setupDataObj.meetingAmount ?? setupDataObj.meeting_amount ?? '')
          : '';
        const savedAmountStr = rawAmt !== undefined && rawAmt !== null && rawAmt !== '' ? String(rawAmt) : '';

        if (isEnabled) {
          const setup = {
            adminId: adminUserId,
            frequency: setupDataObj.frequency || 'Weekly',
            day: setupDataObj.day || 'Monday',
            date: setupDataObj.date || 1,
            time: setupDataObj.time || '',
            location: setupDataObj.location || venue,
            meetingAmount: savedAmountStr,
            enabled: true
          };
          setDefaultSetupData(setup);

          if (chapterId || adminUserId) {
            syncDefaultMeetings(adminUserId, chapterId || adminUserId || '', setup).catch(err => {
              console.warn("Background default meetings sync notice:", err);
            });
          }
        } else {
          const disabledSetup = {
            adminId: adminUserId,
            frequency: setupDataObj?.frequency || ('Weekly' as const),
            day: setupDataObj?.day || 'Monday',
            date: setupDataObj?.date || 1,
            time: setupDataObj?.time || '',
            location: setupDataObj?.location || venue || '',
            meetingAmount: savedAmountStr,
            enabled: false
          };
          setDefaultSetupData(disabledSetup);

          if (chapterId || adminUserId) {
            syncDefaultMeetings(adminUserId, chapterId || adminUserId || '', disabledSetup).catch(err => {
              console.warn("Background default meetings disable sync notice:", err);
            });
          }
        }
      } catch (err) {
        console.error("Error loading default meeting setup:", err);
      }
    };

    loadAndSyncSetup();
  }, [isMasterAdmin, selectedAdminId, isChapterAdmin, profile?.uid, profile?.chapter_id]);

  useEffect(() => {
    if (isScheduleModalOpen) {
      const chapterId = isMasterAdmin ? selectedAdminId : profile?.chapter_id;
      const defaultAmtStr = defaultSetupData.meetingAmount !== '' && defaultSetupData.meetingAmount !== undefined && defaultSetupData.meetingAmount !== null
        ? String(defaultSetupData.meetingAmount)
        : '';
      fetchChapterMeetingVenue(chapterId).then(venue => {
        setScheduleData(prev => ({
          ...prev,
          adminId: chapterId || profile?.chapter_id || '',
          location: venue,
          meetingAmount: prev.meetingAmount !== '' ? prev.meetingAmount : defaultAmtStr
        }));
      }).catch(err => console.warn("Meetings fetch venue notice:", err));
    }
  }, [isScheduleModalOpen, isMasterAdmin, selectedAdminId, profile?.chapter_id, defaultSetupData.meetingAmount]);

  useEffect(() => {
    if (!profile) return;
    
    setLoading(true);
    setFetchError(null);

    const timeoutId = setTimeout(() => {
      if (loading) {
        setLoading(false);
        console.error("Meetings loading timed out");
      }
    }, 10000);

    const userChapId = profile?.chapter_id || (profile as any)?.chapterId;
    const chapterId = isMasterAdmin ? selectedAdminId : userChapId;
    
    if (!isMasterAdmin && !chapterId) {
      // Attempt to resolve chapterId if not on profile
      supabase.from('users').select('chapter_id').eq('id', profile.uid).maybeSingle().then(
        ({ data: uData }) => {
          const resolvedId = uData?.chapter_id;
          if (resolvedId) {
            if (refreshProfile) refreshProfile();
          } else {
            setMeetings([]);
            setLoading(false);
            clearTimeout(timeoutId);
          }
        },
        (err) => {
          console.warn("Meetings resolve chapter notice:", err);
          setMeetings([]);
          setLoading(false);
          clearTimeout(timeoutId);
        }
      );
    }

    const targetChapterId = chapterId || userChapId;

    const constraints = isMasterAdmin 
      ? (selectedAdminId ? [where('chapter_id', '==', selectedAdminId), orderBy('date', 'desc')] : [orderBy('date', 'desc')])
      : targetChapterId ? [where('chapter_id', '==', targetChapterId), orderBy('date', 'desc'), limit(50)] : [orderBy('date', 'desc'), limit(50)];

    const isMeetingDoneLocal = (m: Meeting) => isMeetingDone(m);

    const unsubscribe = databaseService.subscribe<Meeting>('meetings', constraints, (data) => {
      setMeetings(data);
      setFetchError(null);

      const now = new Date();
      const start = startOfWeek(now);
      const end = endOfWeek(now);
      
      const actionableMeetings = data.filter(m => !isMeetingDone(m) && getMeetingExactDateTime(m) >= startOfDay(now));
      const thisWeekMeeting = actionableMeetings.find(m => {
        const mDate = getMeetingExactDateTime(m);
        return mDate >= start && mDate <= end;
      });
      
      const nearestActionable = [...actionableMeetings].sort((a, b) => 
        getMeetingExactDateTime(a).getTime() - getMeetingExactDateTime(b).getTime()
      )[0];
      
      setSelectedMeeting(prev => {
        if (!prev) {
          return thisWeekMeeting || nearestActionable || data[0] || null;
        }
        const updated = data.find(m => m.id === prev.id);
        return updated || prev;
      });

      setLoading(false);
      clearTimeout(timeoutId);
    }, (error) => {
      setLoading(false);
      clearTimeout(timeoutId);
      console.error("Meetings subscription error:", error);
      setFetchError("Unable to load upcoming meetings. Please try again.");
    });

    return () => {
      unsubscribe();
      clearTimeout(timeoutId);
    };
  }, [profile?.uid, profile?.chapter_id, (profile as any)?.chapterId, selectedAdminId, isMasterAdmin]);

  useEffect(() => {
    if (selectedMeeting?.id) {
      setNotes(selectedMeeting.notes || '');
    }
  }, [selectedMeeting?.id, selectedMeeting?.notes]);

  useEffect(() => {
    // Fetch members for attendance/details once per user/chapter context
    const fetchMembers = async () => {
      try {
        const { data: usersData } = await supabase.from('users').select('*');
        if (usersData && usersData.length > 0) {
          const activeMembers = usersData
            .filter(m => m.status === 'ACTIVE' || m.membershipStatus === 'ACTIVE' || !m.status)
            .map(u => ({
              ...u,
              uid: u.uid || u.id,
              name: getCleanFullName(u.name || u.displayName),
              displayName: getCleanFullName(u.name || u.displayName)
            }));
          setMembers(activeMembers);
        } else {
          let data = await databaseService.list<UserProfile>('users', []);
          setMembers(data);
        }
      } catch (err) {
        console.error("Error fetching members:", err);
      }
    };

    fetchMembers();
  }, [isMasterAdmin, isChapterAdmin, profile?.uid, selectedAdminId, profile?.chapter_id]);

  const handleScheduleMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isMasterAdmin) {
      const msg = 'Master Admin has view-only access to meetings.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }
    const adminId = profile?.uid || scheduleData.adminId;
    const activeChapterId = profile?.chapter_id || (profile as any)?.chapterId || (isMasterAdmin ? selectedAdminId : '');
    
    if (!adminId && !activeChapterId) {
      const msg = 'Please select or assign an admin or chapter before scheduling a meeting.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }
    
    setIsSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      let finalChapterId = activeChapterId;
      if (!finalChapterId && adminId) {
        const adminUser = await databaseService.get<UserProfile>('users', adminId);
        if (adminUser?.chapter_id || (adminUser as any)?.chapterId) {
          finalChapterId = adminUser.chapter_id || (adminUser as any)?.chapterId;
        }
      }
      if (!finalChapterId && adminId) {
        const { data: cData } = await supabase.from('chapters').select('id').or(`chapter_admin_id.eq.${adminId},president_id.eq.${adminId},vice_president_id.eq.${adminId},treasurer_id.eq.${adminId}`).limit(1);
        if (cData && cData.length > 0) {
          finalChapterId = cData[0].id;
        }
      }

      // 1. Pending Meeting Guard:
      // If there is already a Pending Meeting that has not been updated/completed by Admin,
      // do NOT allow scheduling another upcoming meeting. The existing pending meeting must be completed first!
      const targetChapStr = String(finalChapterId || adminId || '').trim();
      const existingPending = meetings.find(m => {
        const mChap = String(m.chapter_id || (m as any)?.chapterId || m.adminId || '').trim();
        return mChap === targetChapStr && isMeetingPending(m);
      });

      if (existingPending) {
        const msg = 'There is already a pending meeting for this chapter that has not been updated/completed by Admin. Please update and complete the pending meeting first.';
        setError(msg);
        showError(msg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      const defaultAmtStr = defaultSetupData.meetingAmount !== '' && defaultSetupData.meetingAmount !== undefined && defaultSetupData.meetingAmount !== null
        ? String(defaultSetupData.meetingAmount)
        : '';
      const meetingAmountNum = scheduleData.meetingAmount !== ''
        ? Number(scheduleData.meetingAmount)
        : (defaultAmtStr !== '' ? Number(defaultAmtStr) : 0);
      const newMeeting: Omit<Meeting, 'id'> = {
        adminId: adminId || profile?.uid || '',
        chapter_id: finalChapterId || adminId,
        date: scheduleData.date,
        time: scheduleData.time,
        location: scheduleData.location,
        meetingAmount: meetingAmountNum,
        meeting_amount: meetingAmountNum,
        attendance: {},
        amountCollected: {},
        paymentStatus: {},
        paymentMethods: {},
        memberNotes: {
          __meetingAmount: meetingAmountNum
        },
        isCompleted: false,
      createdAt: new Date().toISOString(),
        status: 'UPCOMING'
      };

      await databaseService.create('meetings', newMeeting);
      
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));

      setSuccess('Meeting scheduled successfully!');
      triggerSuccessToast('Meeting scheduled successfully!');
      setTimeout(() => {
        setIsScheduleModalOpen(false);
        setSuccess(null);
      }, 1500);
    } catch (err: any) {
      console.error('Error scheduling meeting:', err);
      const errMsg = err.message || 'Failed to schedule meeting. Please try again.';
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenDefaultSetupModal = async () => {
    setError(null);
    setSuccess(null);
    const targetAdminId = isMasterAdmin ? selectedAdminId : (profile?.uid || profile?.id);
    const chapterId = isMasterAdmin ? selectedAdminId : profile?.chapter_id;
    
    let setupDataObj: any = null;

    if (targetAdminId) {
      try {
        const dbUser = await databaseService.get<any>('users', targetAdminId);
        setupDataObj = dbUser?.defaultMeetingSetup || dbUser?.default_meeting_setup;
      } catch (e) {}

      if (!setupDataObj) {
        try {
          const { data: uData } = await supabase.from('users').select('default_meeting_setup, defaultMeetingSetup').or(`id.eq.${targetAdminId},uid.eq.${targetAdminId}`).maybeSingle();
          if (uData) {
            setupDataObj = uData.default_meeting_setup || uData.defaultMeetingSetup;
          }
        } catch (e) {}
      }
    }

    if (!setupDataObj && isChapterAdmin && profile) {
      setupDataObj = profile.defaultMeetingSetup || (profile as any)?.default_meeting_setup;
    }

    if (!setupDataObj && chapterId) {
      try {
        const { data: chapAdmins } = await supabase
          .from('users')
          .select('default_meeting_setup, defaultMeetingSetup')
          .eq('chapter_id', chapterId)
          .not('default_meeting_setup', 'is', null)
          .limit(1);
        if (chapAdmins && chapAdmins[0]) {
          setupDataObj = chapAdmins[0].default_meeting_setup || chapAdmins[0].defaultMeetingSetup;
        }
      } catch (e) {}
    }

    const isEnabled = setupDataObj && (setupDataObj.enabled === true || setupDataObj.enabled === 'true');
    const rawAmt = setupDataObj
      ? (setupDataObj.meetingAmount ?? setupDataObj.meeting_amount ?? '')
      : '';
    const savedAmountStr = rawAmt !== undefined && rawAmt !== null && rawAmt !== '' ? String(rawAmt) : '';

    setDefaultSetupData({
      adminId: targetAdminId || '',
      frequency: setupDataObj?.frequency || 'Weekly',
      day: setupDataObj?.day || 'Monday',
      date: setupDataObj?.date || 1,
      time: setupDataObj?.time || '',
      location: setupDataObj?.location || '',
      meetingAmount: savedAmountStr,
      enabled: Boolean(isEnabled)
    });
    setIsDefaultSetupOpen(true);
  };

  const handleUpdateDefaultSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isMasterAdmin) {
      setError('Master Admin has view-only access to meetings.');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      const adminId = isChapterAdmin ? (profile?.uid || profile?.id) : defaultSetupData.adminId;
      const activeChapterId = isMasterAdmin ? selectedAdminId : profile?.chapter_id;
      
      if (!adminId) {
        throw new Error('No chapter admin associated or selected.');
      }

      const parsedAmount = defaultSetupData.meetingAmount !== '' && defaultSetupData.meetingAmount !== undefined && defaultSetupData.meetingAmount !== null
        ? Number(defaultSetupData.meetingAmount)
        : 0;

      // Turn OFF Recurring
      if (!defaultSetupData.enabled) {
        const disabledSetupDoc = {
          frequency: defaultSetupData.frequency || ('Weekly' as const),
          day: defaultSetupData.day || 'Monday',
          date: defaultSetupData.date || 1,
          time: defaultSetupData.time || '',
          location: defaultSetupData.location || '',
          meetingAmount: parsedAmount,
          meeting_amount: parsedAmount,
          enabled: false
        };

        await databaseService.update('users', adminId, {
          defaultMeetingSetup: disabledSetupDoc,
          default_meeting_setup: disabledSetupDoc
        });

        try {
          await supabase.from('users').update({
            default_meeting_setup: disabledSetupDoc,
            defaultMeetingSetup: disabledSetupDoc
          }).or(`id.eq.${adminId},uid.eq.${adminId}`);
        } catch (e) {}

        const targetChapterId = activeChapterId || adminId;
        await syncDefaultMeetings(adminId, targetChapterId, disabledSetupDoc);

        setDefaultSetupData({
          adminId,
          frequency: defaultSetupData.frequency || 'Weekly',
          day: defaultSetupData.day || 'Monday',
          date: defaultSetupData.date || 1,
          time: defaultSetupData.time || '',
          location: defaultSetupData.location || '',
          meetingAmount: defaultSetupData.meetingAmount !== '' ? String(defaultSetupData.meetingAmount) : '',
          enabled: false
        });

        if (profile && (profile.uid === adminId || profile.id === adminId)) {
          profile.defaultMeetingSetup = disabledSetupDoc;
          (profile as any).default_meeting_setup = disabledSetupDoc;
        }

        if (refreshProfile) await refreshProfile();
        window.dispatchEvent(new CustomEvent('dashboard-refresh'));

        setSuccess('Default setup saved successfully.');
        setTimeout(() => {
          setIsDefaultSetupOpen(false);
          setSuccess(null);
        }, 1200);
        return;
      }

      // Turn ON or Update Recurring
      if (!defaultSetupData.time || !defaultSetupData.location.trim()) {
        const msg = 'Please complete all required fields (time and location).';
        setError(msg);
        showError(msg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      const enabledSetupDoc = {
        frequency: defaultSetupData.frequency,
        day: defaultSetupData.day,
        date: defaultSetupData.date,
        time: defaultSetupData.time,
        location: defaultSetupData.location,
        meetingAmount: parsedAmount,
        meeting_amount: parsedAmount,
        enabled: true
      };

      await databaseService.update('users', adminId, {
        defaultMeetingSetup: enabledSetupDoc,
        default_meeting_setup: enabledSetupDoc
      });

      try {
        await supabase.from('users').update({
          default_meeting_setup: enabledSetupDoc,
          defaultMeetingSetup: enabledSetupDoc
        }).or(`id.eq.${adminId},uid.eq.${adminId}`);
      } catch (e) {}

      if (profile && (profile.uid === adminId || profile.id === adminId)) {
        profile.defaultMeetingSetup = enabledSetupDoc;
        (profile as any).default_meeting_setup = enabledSetupDoc;
      }

      const targetChapterId = activeChapterId || adminId;
      await syncDefaultMeetings(adminId, targetChapterId, enabledSetupDoc, true);

      // Instantly refresh chapter meetings in local state
      try {
        const refreshConstraints = isMasterAdmin
          ? (selectedAdminId ? [where('chapter_id', '==', selectedAdminId), orderBy('date', 'desc')] : [orderBy('date', 'desc')])
          : targetChapterId ? [where('chapter_id', '==', targetChapterId), orderBy('date', 'desc'), limit(50)] : [orderBy('date', 'desc'), limit(50)];
        const latestMeetings = await databaseService.list<Meeting>('meetings', refreshConstraints);
        if (latestMeetings && latestMeetings.length > 0) {
          setMeetings(latestMeetings);
        }
      } catch (rErr) {}

      if (refreshProfile) await refreshProfile();
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('meetings-updated'));

      setSuccess('Default setup saved successfully!');
      triggerSuccessToast('Default setup saved successfully!');
      setTimeout(() => {
        setIsDefaultSetupOpen(false);
        setSuccess(null);
      }, 1200);
    } catch (err: any) {
      console.error('Error updating default meeting setup:', err);
      const errMsg = err.message || 'Failed to update default setup.';
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveUpdate = async (completeRequested?: boolean) => {
    if (!selectedMeeting) return;
    if (!canUserUpdateMeeting(selectedMeeting)) {
      const msg = "Only the Chapter Admin of this chapter can update this meeting.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }
    setIsSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const meetingChapId = selectedMeeting.chapter_id || (selectedMeeting as any).chapterId || (selectedMeeting.adminId ? usersMap[selectedMeeting.adminId]?.chapter_id : null) || profile?.chapter_id;
      const allChaptersList = Object.values(chaptersMap);
      const rawMeetingMembers = modalChapterMembers.length > 0 ? modalChapterMembers : members.filter(m => {
        const mChap = m.chapter_id || (m as any)?.chapterId;
        return Boolean(mChap && meetingChapId && String(mChap).trim() === String(meetingChapId).trim());
      });
      const meetingMembers = rawMeetingMembers.filter(m => !isExcludedAdminMember(m, allChaptersList));
      
      const cleanAttendance: Record<string, string> = {};
      let hasPendingMembers = false;

      const configuredMeetingAmt = tempMeetingAmount !== '' && tempMeetingAmount !== undefined ? Number(tempMeetingAmount) : 0;

      // Process and validate member attendance individually
      for (const member of meetingMembers) {
        const mId = member.id || member.uid;
        let status = tempAttendance[mId];
        const amount = tempAmount[mId];
        
        if (!status || String(status).trim() === '' || String(status).trim().toLowerCase() === 'not marked' || String(status).trim().toLowerCase() === 'pending') {
          status = 'Pending';
          hasPendingMembers = true;
        }

        const allowedStatuses = [
          'Present', 'Absent', 'Substitute', 'Medical', 'Late', 'Pending',
          'PRESENT', 'ABSENT', 'SUBSTITUTE', 'MEDICAL', 'LATE', 'PENDING',
          'Yes', 'No', 'YES', 'NO'
        ];
        if (!allowedStatuses.includes(status)) {
          const msg = `Invalid attendance status selected for ${member.name || member.displayName || 'member'}.`;
          setError(msg);
          showError(msg);
          scrollToError();
          setIsSubmitting(false);
          return;
        }

        cleanAttendance[mId] = status;

        // Validate wallet balance if Wallet selected
        const isAttended = ['Present', 'Substitute', 'Late', 'PRESENT', 'SUBSTITUTE', 'LATE', 'Yes', 'YES'].includes(String(status));
        if (isAttended) {
          const pOption = tempPaymentOptions[mId] || '';
          if (pOption === 'Wallet') {
            const walletSummary = walletService.getMemberWalletSummary(member);
            const existingMeetingDebit = selectedMeeting?.id
              ? walletSummary.transactions.find(
                  tx => tx.type === 'DEBIT' && String(tx.meetingId || '') === String(selectedMeeting.id) && !tx.isReversed
                )
              : undefined;
            const effectiveWalletAvailable = walletSummary.availableBalance + (existingMeetingDebit ? Number(existingMeetingDebit.amount) || 0 : 0);
            if (configuredMeetingAmt > 0 && effectiveWalletAvailable < configuredMeetingAmt) {
              const msg = `Insufficient wallet balance for ${member.name || member.displayName || 'member'}. Available: ₹${walletSummary.availableBalance}.`;
              setError(msg);
              showError(msg);
              scrollToError();
              setIsSubmitting(false);
              return;
            }
          }
        }
        
        tempAmount[mId] = amount === undefined ? 0 : amount;
      }

      // Guest Attendance Save Logic & Validation
      const guestUpdates = [];
      if (meetingGuests.length > 0) {
        for (const guest of meetingGuests) {
          let gStatus = tempGuestAttendance[guest.id];
          const gAmount = tempAmount[guest.id];
          
          if (!gStatus || String(gStatus).trim() === '' || String(gStatus).trim().toLowerCase() === 'pending') {
            gStatus = 'Pending';
          }

          const finalGAmount = gAmount === undefined ? 0 : gAmount;
          tempAmount[guest.id] = finalGAmount;
          guestUpdates.push({
            id: guest.id,
            status: gStatus,
            wasNotPresent: guest.status !== 'Present' && guest.attendance_status !== 'Present',
            inviterId: guest.invited_by
          });
        }
      }
      
      if (tempStatus === 'CANCELLED') {
        setIsSubmitting(false);
        await executeCancelMeeting();
        return;
      }

      const effectiveDate = tempDate || selectedMeeting.date;
      const effectiveTime = tempTime || selectedMeeting.time;
      const isDateTimeInPast = isMeetingInPastInIST({ date: effectiveDate, time: effectiveTime });

      // Meeting status logic:
      // 1. If one or more members are still Pending, meeting must remain Pending (or Upcoming if future).
      // 2. Only after admin has updated EVERY member's attendance and clicks Submit/Complete (or selected Completed), mark as Completed.
      // 3. Do not automatically convert Pending members to Absent.
      const shouldComplete = !hasPendingMembers && (completeRequested === true || tempStatus === 'COMPLETED');

      const finalStatus = shouldComplete
        ? 'COMPLETED'
        : (isDateTimeInPast || tempStatus === 'PENDING' ? 'PENDING' : 'UPCOMING');

      const finalMemberCount =
        tempMemberCount === '' || tempMemberCount === undefined || tempMemberCount === null
          ? meetingMembers.length
          : Math.max(0, Number(tempMemberCount) || 0);
      const finalGuestCount =
        tempGuestCount === '' || tempGuestCount === undefined || tempGuestCount === null
          ? meetingGuests.length
          : Math.max(0, Number(tempGuestCount) || 0);

      const finalAmountCollected: Record<string, number> = {};
      const finalPaymentStatus: Record<string, string> = {};
      const finalPaymentMethods: Record<string, string> = {};

      for (const member of meetingMembers) {
        const mId = member.id || member.uid;
        const status = cleanAttendance[mId];
        const isAttended = status && ['Present', 'Substitute', 'Late', 'PRESENT', 'SUBSTITUTE', 'LATE', 'Yes', 'YES'].includes(String(status));

        if (isAttended) {
          const pOption = tempPaymentOptions[mId] || '';
          if (pOption.startsWith('Paid') || pOption === 'Wallet' || isUpiPaymentOption(pOption)) {
            finalPaymentStatus[mId] = 'PAID';
            if (isUpiPaymentOption(pOption)) finalPaymentMethods[mId] = 'UPI';
            else if (pOption === 'Paid Cash') finalPaymentMethods[mId] = 'CASH';
            else if (pOption === 'Wallet') finalPaymentMethods[mId] = 'WALLET';
            else finalPaymentMethods[mId] = 'UPI';
            
            const amt = configuredMeetingAmt > 0
              ? configuredMeetingAmt
              : (tempAmount[mId] !== undefined && tempAmount[mId] !== '' && Number(tempAmount[mId]) > 0
                  ? Number(tempAmount[mId])
                  : 0);
            finalAmountCollected[mId] = amt;
          } else {
            finalPaymentStatus[mId] = 'NOT PAID';
            finalAmountCollected[mId] = 0;
          }
        } else {
          finalPaymentStatus[mId] = 'NOT PAID';
          finalAmountCollected[mId] = 0;
        }
        tempAmount[mId] = finalAmountCollected[mId];
      }

      // Preserve guest payment amounts and methods
      if (meetingGuests.length > 0) {
        for (const guest of meetingGuests) {
          if (tempGuestAttendance[guest.id] && ['present', 'substitute'].includes(String(tempGuestAttendance[guest.id]).toLowerCase())) {
            const gAmt = Number(tempAmount[guest.id]) || 0;
            finalAmountCollected[guest.id] = gAmt;
            if (gAmt > 0) {
              const gOption = tempPaymentOptions[guest.id] || '';
              if (gOption.startsWith('Paid') || gOption === 'Wallet' || isUpiPaymentOption(gOption)) {
                finalPaymentStatus[guest.id] = 'PAID';
                if (isUpiPaymentOption(gOption)) finalPaymentMethods[guest.id] = 'UPI';
                else if (gOption === 'Paid Cash') finalPaymentMethods[guest.id] = 'CASH';
                else if (gOption === 'Wallet') finalPaymentMethods[guest.id] = 'WALLET';
                else finalPaymentMethods[guest.id] = 'UPI';
              } else {
                finalPaymentStatus[guest.id] = 'NOT PAID';
              }
            }
          }
        }
      }

      const existingUpiRecords: Record<string, MeetingUpiPaymentRecord> = {
        ...(((selectedMeeting.memberNotes || (selectedMeeting as any).member_notes || {}).__upiPaymentRecords as Record<string, MeetingUpiPaymentRecord>) || {}),
        ...(((tempMemberNotes as any)?.__upiPaymentRecords as Record<string, MeetingUpiPaymentRecord>) || {})
      };
      const syncedUpiRecords: Record<string, MeetingUpiPaymentRecord> = {};
      Object.entries(existingUpiRecords).forEach(([recMemberId, rec]) => {
        if (!rec) return;
        const mStatus = finalPaymentStatus[recMemberId];
        const mMethod = finalPaymentMethods[recMemberId];
        if (mStatus === 'PAID' && mMethod === 'UPI') {
          syncedUpiRecords[recMemberId] = {
            ...rec,
            amount: finalAmountCollected[recMemberId] ?? rec.amount
          };
        }
      });

      const cleanPaymentMeta: MeetingPaymentMeta = {
        receiptNumber: tempPaymentMeta.receiptNumber.trim(),
        upiTransactionId: tempPaymentMeta.upiTransactionId.trim(),
        upiPaymentNote: tempPaymentMeta.upiPaymentNote.trim(),
        cashHandoverDetails: tempPaymentMeta.cashHandoverDetails.trim(),
        otherPaymentReferences: tempPaymentMeta.otherPaymentReferences.trim(),
      };
      const formattedPaymentDetails = formatMeetingPaymentMeta(cleanPaymentMeta) || tempPaymentDetails.trim();

      const updatedMemberNotes = {
        ...(tempMemberNotes || {}),
        __status: finalStatus,
        __isCompleted: shouldComplete,
        __isCancelled: false,
        __attendance: cleanAttendance || {},
        __counts: {
          memberCount: finalMemberCount,
          guestCount: finalGuestCount
        },
        __memberCount: finalMemberCount,
        __guestCount: finalGuestCount,
        __countsSaved: true,
        __meetingAmount: configuredMeetingAmt,
        __paymentStatus: finalPaymentStatus,
        __paymentMethods: finalPaymentMethods,
        __amountCollected: finalAmountCollected,
        __upiPaymentRecords: syncedUpiRecords,
        __meetingRemarks: tempNotes,
        __paymentDetails: formattedPaymentDetails,
        __paymentMeta: cleanPaymentMeta
      };

      const targetMeetingId = selectedMeeting.id;
      if (!targetMeetingId) {
        throw new Error("Missing meeting ID for update.");
      }

      // Validate and process automatic Wallet deductions / reversals before completing meeting save
      const walletSyncResult = await walletService.validateAndSyncMeetingWalletPayments({
        meetingId: targetMeetingId,
        meetingDate: effectiveDate || getTodayISTYMD(),
        meetingTitle: selectedMeeting.title || selectedMeeting.topic || `${getChapterName(selectedMeeting)} Meeting`,
        chapterMembers: meetingMembers,
        attendanceMap: cleanAttendance || {},
        paymentStatusMap: finalPaymentStatus,
        paymentMethodsMap: finalPaymentMethods,
        amountCollectedMap: finalAmountCollected,
        configuredMeetingAmount: configuredMeetingAmt,
        callerProfile: profile
      });

      if (!walletSyncResult.valid) {
        const walletErrMsg = walletSyncResult.errorMessage || 'Insufficient wallet balance.';
        setError(walletErrMsg);
        showError(walletErrMsg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      const updatePayload: any = {
        updated_at: new Date().toISOString(),
        status: finalStatus,
        is_completed: shouldComplete,
        isCompleted: shouldComplete,
        attendance: cleanAttendance,
        amount_collected: finalAmountCollected,
        amountCollected: finalAmountCollected,
        payment_status: finalPaymentStatus,
        paymentStatus: finalPaymentStatus,
        payment_methods: finalPaymentMethods,
        paymentMethods: finalPaymentMethods,
        meeting_amount: configuredMeetingAmt,
        meetingAmount: configuredMeetingAmt,
        member_notes: updatedMemberNotes,
        notes: tempNotes,
        memberCount: finalMemberCount,
        member_count: finalMemberCount,
        guestCount: finalGuestCount,
        guest_count: finalGuestCount
      };
      if (tempDate) updatePayload.date = tempDate;
      if (tempTime) updatePayload.time = tempTime;
      if (tempLocation !== undefined) updatePayload.location = tempLocation;

      let apiSuccess = false;
      // Try backend API endpoint first
      try {
        const callerId = profile?.uid || profile?.id;
        const apiRes = await fetchWithTimeout('/api/meetings/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            meetingId: targetMeetingId,
            callerId,
            date: tempDate,
            time: tempTime,
            location: tempLocation,
            status: finalStatus,
            meetingAmount: configuredMeetingAmt,
            attendance: cleanAttendance,
            amountCollected: finalAmountCollected,
            paymentStatus: finalPaymentStatus,
            paymentMethods: finalPaymentMethods,
            memberNotes: updatedMemberNotes,
            notes: tempNotes,
            paymentDetails: formattedPaymentDetails,
            paymentMeta: cleanPaymentMeta,
            countsSaved: true,
            isCompleted: shouldComplete,
            guestUpdates,
            memberCount: finalMemberCount,
            guestCount: finalGuestCount
          })
        }, 8_000);

        const text = await apiRes.text();
        let resData: any = null;
        try {
          resData = text ? JSON.parse(text) : null;
        } catch {
          resData = null;
        }

        if (apiRes.ok && resData && resData.success) {
          apiSuccess = true;
        } else if (resData && resData.error && apiRes.status === 403) {
          const errMsg = resData.message || resData.error;
          setError(errMsg);
          showError(errMsg);
          scrollToError();
          setIsSubmitting(false);
          return;
        }
      } catch (apiErr: any) {
        console.warn("API meeting update attempt notice:", apiErr);
      }

      // Always ensure persistence via databaseService.update (which notifies active listeners and verifies Supabase update)
      await databaseService.update('meetings', targetMeetingId, updatePayload);
      if (!apiSuccess && guestUpdates && guestUpdates.length > 0) {
        for (const guest of guestUpdates) {
          try {
            await databaseService.update('guest_invitations', guest.id, {
              status: guest.status,
              attendance_status: guest.status,
              attendance_updated_by: profile?.uid || profile?.id,
              attendance_updated_by_name: profile?.name || profile?.displayName || 'Chapter Admin',
              attendance_updated_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            });
            if (guest.status === 'Present' && guest.wasNotPresent && guest.inviterId) {
              const inviterData = await databaseService.get<any>('users', guest.inviterId);
              if (inviterData) {
                const checklist = inviterData.workspace_checklist || {};
                await databaseService.update('users', guest.inviterId, {
                  workspace_checklist: { ...checklist, task_invite_guest: true, 'Invite a New Guest': true }
                });
              }
            }
          } catch (gErr) {
            console.warn("Error updating guest invitation attendance status:", gErr);
          }
        }
      }

      // Auto-sync matching Future Presentations status based on meeting status & member attendance
      try {
        const matchingPresentations = futurePresentations.filter(p => {
          const pDate = p.presentationDate || p.presentation_date;
          if (!isSameMeetingDate(pDate, effectiveDate) && !isSameMeetingDate(pDate, selectedMeeting.date)) return false;
          const mId = p.memberId || p.member_id;
          const pChap = p.chapter_id || p.chapterId || (mId ? usersMap[mId]?.chapter_id : null);
          if (meetingChapId && pChap && String(meetingChapId) !== String(pChap)) return false;
          return true;
        });

        for (const pres of matchingPresentations) {
          const presMemberId = String(pres.memberId || pres.member_id || '');
          const matchedMemberObj = meetingMembers.find(m => String(m.id || m.uid) === presMemberId || String(m.uid) === presMemberId || String(m.id) === presMemberId);
          const rawAtt =
            cleanAttendance?.[presMemberId] ??
            (matchedMemberObj?.id ? cleanAttendance?.[matchedMemberObj.id] : undefined) ??
            (matchedMemberObj?.uid ? cleanAttendance?.[matchedMemberObj.uid] : undefined);
          const attUpper = String(rawAtt || '').trim().toUpperCase();
          const isAbsent = attUpper === 'ABSENT' || attUpper === 'NO';

          let nextPresStatus = 'Upcoming';
          if (isAbsent) {
            nextPresStatus = 'Absent';
          } else if (shouldComplete) {
            nextPresStatus = 'Completed';
          } else if (isMeetingPending({ ...selectedMeeting, date: effectiveDate, time: tempTime || selectedMeeting.time })) {
            nextPresStatus = 'Pending';
          }

          await databaseService.update('future_presentations', pres.id, {
            status: nextPresStatus,
            updatedAt: new Date().toISOString()
          });
        }
      } catch (presErr) {
        console.warn("Error syncing future presentation status:", presErr);
      }

      // Auto-generate next recurring meeting after completion if setup is enabled
      if (shouldComplete) {
        try {
          const meetingAdminId = selectedMeeting.adminId || profile?.uid || '';
          if (meetingAdminId) {
            const adminProf = await databaseService.get<UserProfile & { defaultMeetingSetup?: any }>('users', meetingAdminId);
            const setupObj = adminProf?.defaultMeetingSetup;
            if (setupObj && setupObj.enabled) {
              await syncDefaultMeetings(meetingAdminId, meetingChapId || meetingAdminId, setupObj);
            }
          }
        } catch (autoErr) {
          console.error("Error generating next recurring meeting after completion:", autoErr);
        }
      }

      const updatedMeetingObj: any = {
        ...selectedMeeting,
        ...updatePayload,
        id: targetMeetingId
      };
      setMeetings(prev => prev.map(m => String(m.id) === String(targetMeetingId) ? { ...m, ...updatedMeetingObj } : m));

      // Immediately re-fetch the updated meeting record and refresh chapter meetings from Supabase
      const refreshedMeeting = await databaseService.get<Meeting>('meetings', targetMeetingId);
      const userChapIdNow = profile?.chapter_id || (profile as any)?.chapterId;
      const chapterIdNow = isMasterAdmin ? selectedAdminId : userChapIdNow;
      const refreshConstraints = isMasterAdmin
        ? (selectedAdminId ? [where('chapter_id', '==', selectedAdminId), orderBy('date', 'desc')] : [orderBy('date', 'desc')])
        : chapterIdNow ? [where('chapter_id', '==', chapterIdNow), orderBy('date', 'desc'), limit(50)] : [orderBy('date', 'desc'), limit(50)];
      const latestMeetings = await databaseService.list<Meeting>('meetings', refreshConstraints);
      if (latestMeetings && latestMeetings.length > 0) {
        const found = latestMeetings.some(m => String(m.id) === String(targetMeetingId));
        if (!found && refreshedMeeting) {
          setMeetings([refreshedMeeting, ...latestMeetings]);
        } else {
          setMeetings(latestMeetings);
        }
      } else if (refreshedMeeting) {
        setMeetings(prev => prev.map(m => String(m.id) === String(targetMeetingId) ? refreshedMeeting : m));
      }

      if (refreshProfile) await refreshProfile();
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('wallet-updated'));

      const successToastMsg = shouldComplete
        ? 'Meeting completed and all attendance records saved successfully!'
        : hasPendingMembers
          ? 'Attendance updates saved. Meeting remains in Pending status until all members are updated.'
          : 'Meeting updates saved successfully!';
      triggerSuccessToast(successToastMsg);
      setPendingSaveAction(null);
      setIsUpdateModalOpen(false);
      setSuccess(null);
      setSelectedMeeting(refreshedMeeting && !isMeetingDone(refreshedMeeting) ? refreshedMeeting : null);
      setTempMemberCount('');
      setTempGuestCount('');
      setTempPaymentDetails('');
      setTempPaymentMeta({ ...EMPTY_PAYMENT_META });
      countsTouchedRef.current = { member: false, guest: false };
    } catch (err: any) {
      console.error("Error updating meeting:", err);
      const errMsg = err?.message || "Failed to update meeting. Please try again.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!selectedMeeting || isMasterAdmin) return;
    setIsSubmitting(true);
    try {
      await databaseService.update('meetings', selectedMeeting.id, { 
        notes: tempNotes,
        memberNotes: {
          ...(selectedMeeting.memberNotes || (selectedMeeting as any).member_notes || {}),
          __meetingRemarks: tempNotes
        },
        updatedAt: new Date().toISOString()
      });
      setMeetings(prev => prev.map(m => String(m.id) === String(selectedMeeting.id)
        ? {
            ...m,
            notes: tempNotes,
            memberNotes: { ...(m.memberNotes || {}), __meetingRemarks: tempNotes }
          }
        : m
      ));
      setSuccess('Meeting notes updated!');
      triggerSuccessToast('Meeting notes updated!');
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      setTimeout(() => {
        setIsNotesModalOpen(false);
        setSuccess(null);
      }, 1500);
    } catch (err: any) {
      const errMsg = err.message || 'Failed to update meeting notes.';
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const executeCancelMeeting = async () => {
    if (!selectedMeeting) return;
    if (!canUserUpdateMeeting(selectedMeeting)) {
      const msg = "Only Chapter Admin or Master Admin can cancel this meeting.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const meetingId = selectedMeeting.id;
      const callerId = profile?.uid || profile?.id;

      let apiSuccess = false;
      let apiErrorMessage = '';

      // 1. Try dedicated /api/meetings/cancel endpoint (uses adminSupabase)
      try {
        const cancelRes = await fetchWithTimeout('/api/meetings/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            meetingId,
            callerId
          })
        }, 8_000);
        const cancelData = await cancelRes.json();
        if (cancelRes.ok && cancelData.success) {
          apiSuccess = true;
        } else {
          apiErrorMessage = cancelData.message || cancelData.error || '';
          console.warn("Cancel API notice:", cancelData);
        }
      } catch (callErr: any) {
        console.warn("Error calling /api/meetings/cancel:", callErr);
      }

      // 2. Fallback to /api/meetings/update if cancel endpoint didn't succeed
      if (!apiSuccess) {
        try {
          const updateRes = await fetchWithTimeout('/api/meetings/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              meetingId,
              callerId,
              isCancelled: true,
              status: 'CANCELLED',
              isCompleted: false
            })
          }, 8_000);
          const updateData = await updateRes.json();
          if (updateRes.ok && updateData.success) {
            apiSuccess = true;
          } else if (!apiErrorMessage) {
            apiErrorMessage = updateData.message || updateData.error || '';
          }
        } catch (updateErr: any) {
          console.warn("Error calling fallback /api/meetings/update:", updateErr);
        }
      }

      // 3. Fallback to direct client Supabase or databaseService
      if (!apiSuccess) {
        try {
          const { error: dbErr } = await supabase
            .from('meetings')
            .update({
              status: 'CANCELLED',
              updated_at: new Date().toISOString()
            })
            .eq('id', meetingId);

          if (!dbErr) {
            apiSuccess = true;
          }
        } catch (clientErr) {
          console.warn("Direct client update notice:", clientErr);
        }
      }

      // Sync with databaseService
      try {
        await databaseService.update('meetings', meetingId, {
          isCompleted: false,
          status: 'CANCELLED',
          updatedAt: new Date().toISOString()
        });
        apiSuccess = true;
      } catch (dsErr) {
        console.warn("databaseService update notice:", dsErr);
      }

      if (!apiSuccess && apiErrorMessage) {
        setError(apiErrorMessage);
        showError(apiErrorMessage);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      // Reverse any wallet deductions associated with this cancelled meeting
      try {
        await walletService.reverseAllMeetingWalletDeductions(meetingId, profile);
      } catch (wRevErr) {
        console.warn("Error reversing meeting wallet deductions on cancel:", wRevErr);
      }

      // Optimistically update local meetings state immediately
      setMeetings(prev => prev.map(m => m.id === meetingId ? {
        ...m,
        isCancelled: true,
        status: 'CANCELLED',
        isCompleted: false,
        is_completed: false
      } : m));

      // Auto-generate next recurring meeting after cancellation if setup is enabled
      try {
        const meetingChapId = selectedMeeting.chapter_id || (selectedMeeting as any).chapterId || profile?.chapter_id;
        const meetingAdminId = selectedMeeting.adminId || profile?.uid || '';
        if (meetingAdminId) {
          const adminProf = await databaseService.get<UserProfile & { defaultMeetingSetup?: any }>('users', meetingAdminId);
          const setupObj = adminProf?.defaultMeetingSetup;
          if (setupObj && setupObj.enabled) {
            await syncDefaultMeetings(meetingAdminId, meetingChapId || meetingAdminId, setupObj);
          }
        }
      } catch (autoErr) {
        console.error("Error generating next recurring meeting after cancellation:", autoErr);
      }

      if (refreshProfile) await refreshProfile();
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));

      triggerSuccessToast('Meeting cancelled and moved to history.');
      setIsCancelConfirmOpen(false);
      setIsUpdateModalOpen(false);
      setSuccess(null);
      setSelectedMeeting(null);
    } catch (err: any) {
      console.error("Error cancelling meeting:", err);
      const errMsg = 'Failed to cancel meeting. Please try again.';
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const nonCancelledMeetings = meetings.filter(m => !isMeetingCancelled(m));
  const userAttendance = nonCancelledMeetings.map(m => {
    const status = m.attendance?.[profile?.uid || ''];
    if (!status) return false;
    const statusUpper = status.toUpperCase();
    return statusUpper === 'PRESENT' || statusUpper === 'YES' || statusUpper === 'SUBSTITUTE' || statusUpper === 'LATE';
  });
  const attendancePercentage = nonCancelledMeetings.length > 0 
    ? Math.round((userAttendance.filter(Boolean).length / nonCancelledMeetings.length) * 100) 
    : 0;

  const getMeetingStatus = (meeting: Meeting) => {
    if (isMeetingCancelled(meeting)) {
      return { label: 'Cancelled', color: 'bg-red-500/10 text-red-400 border-red-500/20' };
    }
    if (isMeetingCompleted(meeting)) {
      return { label: 'Completed', color: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' };
    }
    if (isMeetingPending(meeting)) {
      return { label: 'Pending', color: 'bg-amber-500/10 text-amber-400 border-amber-500/20 font-black' };
    }
    return { label: 'Upcoming', color: 'bg-blue-500/10 text-blue-400 border-blue-500/20' };
  };

  // History: Completed meetings and Cancelled meetings ONLY (after Admin completes/updates or cancels them)
  // Pending meetings must NEVER automatically move to Meeting History
  const completedMeetings = React.useMemo(() => {
    const seenIds = new Set<string>();
    const rawHistory = (isMasterAdmin ? meetings : filteredMeetings)
      .filter(m => isMeetingDone(m))
      .sort((a, b) => getMeetingTimestampInIST(b.date, b.time) - getMeetingTimestampInIST(a.date, a.time));

    const result: Meeting[] = [];
    for (const m of rawHistory) {
      const mId = String(m.id);
      if (!seenIds.has(mId)) {
        seenIds.add(mId);
        result.push(m);
      }
    }
    return result;
  }, [meetings, filteredMeetings, isMasterAdmin]);

  // Render meeting location cleanly with links
  const renderMeetingLocation = (meeting: Meeting) => {
    const rawLoc = (meeting.location || '').trim();
    const explicitLink = (meeting as any).locationUrl || (meeting as any).mapUrl || (meeting as any).link || (meeting as any).meetingLink;
    
    const urlMatch = rawLoc.match(/https?:\/\/[^\s]+/i);
    const foundUrl = urlMatch ? urlMatch[0] : (explicitLink || (rawLoc.startsWith('http') ? rawLoc : null));

    const isOnline = rawLoc.toLowerCase().includes('zoom') || 
                     rawLoc.toLowerCase().includes('http') || 
                     rawLoc.toLowerCase().includes('meet') || 
                     rawLoc.toLowerCase().includes('teams') || 
                     rawLoc.toLowerCase().includes('online');

    if (isOnline) {
      const joinUrl = foundUrl || explicitLink;
      return (
        <div className="space-y-0.5">
          <span className="font-bold text-white text-xs block">Online Meeting</span>
          {joinUrl ? (
            <a
              href={joinUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline font-semibold"
            >
              <ExternalLink size={12} />
              Join Meeting
            </a>
          ) : (
            <span className="text-[10px] text-neutral-400 font-medium">Virtual / Online</span>
          )}
        </div>
      );
    }

    // Physical Address
    const addressText = rawLoc || 'SSK Chapter Venue';
    const mapUrl = foundUrl || explicitLink || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addressText)}`;

    return (
      <div className="space-y-0.5 max-w-[260px]">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-white truncate" title={addressText}>
          <MapPin size={13} className="text-primary shrink-0" />
          <span className="truncate">{addressText}</span>
        </div>
        <a
          href={mapUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline font-bold ml-4"
        >
          View Map
          <ExternalLink size={10} />
        </a>
      </div>
    );
  };

  // Deduplicated Upcoming and Pending Meetings for table/list view (non-completed / non-cancelled)
  // All upcoming and pending meetings remain visible and manageable
  const upcomingTableMeetings = React.useMemo(() => {
    const nonDone = (isMasterAdmin ? meetings : filteredMeetings)
      .filter(m => !isMeetingDone(m))
      .sort((a, b) => getMeetingTimestampInIST(a.date, a.time) - getMeetingTimestampInIST(b.date, b.time));

    const seenIds = new Set<string>();
    const result: Meeting[] = [];

    for (const m of nonDone) {
      const mId = String(m.id);
      if (seenIds.has(mId)) continue;
      seenIds.add(mId);
      result.push(m);
    }

    return result;
  }, [meetings, filteredMeetings, isMasterAdmin]);

  const paginatedUpcomingTableMeetings = React.useMemo(() => {
    const start = (upcomingPage - 1) * upcomingPerPage;
    return upcomingTableMeetings.slice(start, start + upcomingPerPage);
  }, [upcomingTableMeetings, upcomingPage, upcomingPerPage]);
  
  const totalUpcomingPages = Math.ceil(upcomingTableMeetings.length / upcomingPerPage);

  const memberUpcomingMeetings = React.useMemo(() => {
    return sortMemberUpcomingAndPendingMeetings(upcomingTableMeetings);
  }, [upcomingTableMeetings]);

  const displayedUpcomingMeetings = React.useMemo(() => {
    if (!isMemberUpcomingView) {
      return adminUpcomingItems;
    }
    return getMemberUpcomingMeetingsDisplay(memberUpcomingMeetings, isMemberUpcomingExpanded);
  }, [isMemberUpcomingView, isMemberUpcomingExpanded, memberUpcomingMeetings, adminUpcomingItems]);

  const configuredModalMeetingAmt = useMemo(() => {
    if (tempMeetingAmount !== '' && tempMeetingAmount !== undefined) {
      return Number(tempMeetingAmount) || 0;
    }
    return Number(
      selectedMeeting?.meetingAmount ??
      (selectedMeeting as any)?.meeting_amount ??
      (selectedMeeting?.memberNotes as any)?.__meetingAmount ??
      0
    ) || 0;
  }, [tempMeetingAmount, selectedMeeting]);

  const preparedModalMembers = useMemo(() => {
    if (!isUpdateModalOpen && !selectedMeeting) return [];
    const meetingChapId = selectedMeeting?.chapter_id || (selectedMeeting?.adminId ? usersMap[selectedMeeting.adminId]?.chapter_id : null) || profile?.chapter_id;
    const getPositionRank = (u: any) => {
      const label = getMemberPositionLabel(u);
      if (label === 'PRESIDENT') return 1;
      if (label === 'VICE PRESIDENT') return 2;
      if (label === 'TREASURER') return 3;
      return 4;
    };
    const allChaptersList = Object.values(chaptersMap);
    const baseMembers = (modalChapterMembers.length > 0
      ? modalChapterMembers
      : members.filter(m =>
          Boolean(m.chapter_id && meetingChapId && String(m.chapter_id).trim() === String(meetingChapId).trim())
        )
    ).filter(m => !isExcludedAdminMember(m, allChaptersList));

    const sorted = [...baseMembers].sort((a, b) => {
      const rankA = getPositionRank(a);
      const rankB = getPositionRank(b);
      if (rankA !== rankB) return rankA - rankB;
      return (a.name || '').localeCompare(b.name || '');
    });

    return sorted.map((member) => {
      const mId = String(member.id || member.uid || '');
      const roleLabel = getMemberPositionLabel(member);
      const rawExtra = extractMemberExtraData((member as any).profile_photo || member.photoURL || '');
      const mobileNumber = String(
        member.phone ||
        (member as any).mobile ||
        (member as any).phone_number ||
        (member as any).phoneNumber ||
        member.whatsappNumber ||
        (member as any).whatsapp_number ||
        rawExtra.phone ||
        rawExtra.mobile ||
        rawExtra.whatsappNumber ||
        ''
      ).trim();
      const memberCode = String(
        member.memberId ||
        (member as any).member_id ||
        rawExtra.memberId ||
        ''
      ).trim();
      const { companyName, businessCategory } = resolveMemberCompanyAndCategory(member);
      const walletSummary = walletService.getMemberWalletSummary(member);
      const existingMeetingDebit = selectedMeeting?.id
        ? walletSummary.transactions.find(
            tx => tx.type === 'DEBIT' && String(tx.meetingId || '') === String(selectedMeeting.id) && !tx.isReversed
          )
        : undefined;
      return {
        mId,
        memberName: member.name || member.displayName || 'Unknown Member',
        companyName,
        businessCategory,
        mobileNumber,
        memberCode,
        roleLabel,
        availableBalance: walletSummary.availableBalance,
        existingDebitAmount: existingMeetingDebit ? Number(existingMeetingDebit.amount) || 0 : 0,
      };
    });
  }, [isUpdateModalOpen, selectedMeeting, modalChapterMembers, members, usersMap, chaptersMap, profile?.chapter_id]);

  const searchMatchedModalMembers = useMemo(
    () => filterMeetingMembers(preparedModalMembers, memberSearchQuery),
    [preparedModalMembers, memberSearchQuery]
  );

  const displayedModalMembers = useMemo(() => {
    if (selectedSearchMemberId) {
      const matched = preparedModalMembers.filter(m => m.mId === selectedSearchMemberId);
      if (matched.length > 0) return matched;
    }
    if (memberSearchQuery.trim()) {
      return searchMatchedModalMembers;
    }
    return preparedModalMembers;
  }, [preparedModalMembers, searchMatchedModalMembers, selectedSearchMemberId, memberSearchQuery]);

  const modalPaymentSummary = useMemo(() => {
    const rawNotes: any = selectedMeeting?.memberNotes || (selectedMeeting as any)?.member_notes || {};
    const savedMeetingAmt =
      selectedMeeting?.meetingAmount ??
      (selectedMeeting as any)?.meeting_amount ??
      rawNotes.__meetingAmount ??
      rawNotes.__meeting_amount ??
      rawNotes._MeetingAmount ??
      0;
    const configuredAmt =
      tempMeetingAmount !== '' && tempMeetingAmount !== undefined
        ? Number(tempMeetingAmount) || 0
        : Number(savedMeetingAmt) || 0;

    let totalUpiPayment = 0;
    let totalCashPayment = 0;
    let totalWalletPayment = 0;

    const guestIds = new Set<string>((meetingGuests || []).map(g => String(g.id)));
    const allMemberIds = new Set<string>();
    modalChapterMembers.forEach(m => {
      const id = m.id || m.uid;
      if (id) allMemberIds.add(String(id));
    });
    Object.keys(tempAttendance || {}).forEach(k => {
      if (!k.startsWith('_')) allMemberIds.add(String(k));
    });
    Object.keys(tempPaymentOptions || {}).forEach(k => {
      if (!k.startsWith('_')) allMemberIds.add(String(k));
    });

    const seenLower = new Set<string>();
    allMemberIds.forEach(mId => {
      if (guestIds.has(mId)) return;
      const lowerId = mId.toLowerCase();
      if (seenLower.has(lowerId)) return;
      seenLower.add(lowerId);

      const att = String(tempAttendance[mId] ?? tempAttendance[lowerId] ?? '').toUpperCase();
      const isAttended = ['PRESENT', 'YES', 'SUBSTITUTE', 'LATE'].includes(att);
      const payOpt = String(tempPaymentOptions[mId] ?? tempPaymentOptions[lowerId] ?? '').trim();

      if (isAttended && (payOpt.startsWith('Paid') || payOpt === 'Wallet' || isUpiPaymentOption(payOpt))) {
        const rawMemberAmt = Number(tempAmount[mId] ?? tempAmount[lowerId] ?? 0) || 0;
        const memberAmt =
          tempMeetingAmount !== '' && tempMeetingAmount !== undefined
            ? Number(tempMeetingAmount) || 0
            : rawMemberAmt > 0
              ? rawMemberAmt
              : configuredAmt;

        if (isUpiPaymentOption(payOpt)) {
          totalUpiPayment += memberAmt;
        } else if (payOpt === 'Paid Cash') {
          totalCashPayment += memberAmt;
        } else if (payOpt === 'Wallet') {
          totalWalletPayment += memberAmt;
        }
      }
    });

    (meetingGuests || []).forEach(guest => {
      const gId = String(guest.id);
      const gAtt = String(tempGuestAttendance[gId] || '').toUpperCase();
      if (gAtt === 'PRESENT' || gAtt === 'SUBSTITUTE') {
        const gAmt = Number(tempAmount[gId]) || 0;
        if (gAmt > 0) {
          const gOpt = String(tempPaymentOptions[gId] || '').toUpperCase();
          if (gOpt.includes('UPI')) {
            totalUpiPayment += gAmt;
          } else if (gOpt.includes('WALLET')) {
            totalWalletPayment += gAmt;
          } else {
            totalCashPayment += gAmt;
          }
        }
      }
    });

    const presentMembersCount = Object.values(tempAttendance || {}).filter(s => ['PRESENT', 'YES', 'SUBSTITUTE', 'LATE'].includes(String(s).toUpperCase())).length;
    const presentGuestsCount = Object.values(tempGuestAttendance || {}).filter(s => String(s).toUpperCase() === 'PRESENT').length;

    return {
      totalUpiPayment,
      totalCashPayment,
      totalWalletPayment,
      totalCollected: totalUpiPayment + totalCashPayment + totalWalletPayment,
      presentMembersCount,
      presentGuestsCount,
    };
  }, [selectedMeeting, tempMeetingAmount, meetingGuests, modalChapterMembers, tempAttendance, tempPaymentOptions, tempAmount, tempGuestAttendance]);

  const activeUpiQrAmount = useMemo(() => {
    if (!upiQrModal) return configuredModalMeetingAmt;
    return resolveUpdatePaymentAmount(configuredModalMeetingAmt, tempAmount[upiQrModal.memberId]);
  }, [upiQrModal, configuredModalMeetingAmt, tempAmount]);

  const openUpiQrModalForMember = useCallback((mId: string) => {
    const matchedMember =
      preparedModalMembers.find(r => r.mId === mId) ||
      modalChapterMembers.find(m => String(m.id || m.uid) === mId);
    const resolvedName =
      (matchedMember as any)?.memberName ||
      getCleanFullName((matchedMember as any)?.name || (matchedMember as any)?.displayName) ||
      'Member';
    const existingRecords: Record<string, MeetingUpiPaymentRecord> = {
      ...(((selectedMeeting?.memberNotes || (selectedMeeting as any)?.member_notes || {}).__upiPaymentRecords as Record<string, MeetingUpiPaymentRecord>) || {}),
      ...(((tempMemberNotes as any)?.__upiPaymentRecords as Record<string, MeetingUpiPaymentRecord>) || {})
    };
    const existingRef = existingRecords[mId]?.transactionReference || '';

    setUpiQrError(null);
    setUpiQrImageError(false);
    setUpiQrImageLoaded(false);
    setUpiQrModal({
      isOpen: true,
      memberId: mId,
      memberName: resolvedName,
      transactionReference: existingRef
    });
  }, [preparedModalMembers, modalChapterMembers, selectedMeeting, tempMemberNotes]);

  const handleCloseUpiQrModal = useCallback(() => {
    if (isConfirmingUpiPayment) return;
    setUpiQrModal(null);
    setUpiQrError(null);
  }, [isConfirmingUpiPayment]);

  useEffect(() => {
    if (!upiQrModal?.isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCloseUpiQrModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [upiQrModal?.isOpen, handleCloseUpiQrModal]);

  const handleConfirmUpiPayment = useCallback(async () => {
    if (!upiQrModal?.isOpen || !selectedMeeting) return;
    if (isConfirmingUpiPayment) return;

    if (!canUserUpdateMeeting(selectedMeeting)) {
      const authErr = 'Only Chapter Admin or Position Holders can confirm meeting payments.';
      setUpiQrError(authErr);
      showError(authErr);
      return;
    }

    const { memberId, memberName, transactionReference } = upiQrModal;
    const confirmedAmount = resolveUpdatePaymentAmount(configuredModalMeetingAmt, tempAmount[memberId]);
    const existingUpiRecords: Record<string, MeetingUpiPaymentRecord> = {
      ...(((selectedMeeting.memberNotes || (selectedMeeting as any).member_notes || {}).__upiPaymentRecords as Record<string, MeetingUpiPaymentRecord>) || {}),
      ...(((tempMemberNotes as any)?.__upiPaymentRecords as Record<string, MeetingUpiPaymentRecord>) || {})
    };

    const newRecord = createUpiPaymentRecord({
      meetingId: selectedMeeting.id,
      memberId,
      memberName,
      amount: confirmedAmount,
      paymentDate: getTodayISTYMD(),
      transactionReference,
      confirmedBy: profile?.uid || profile?.id || '',
      confirmedByName: profile?.name || profile?.displayName || 'Chapter Admin'
    });

    const upsertRes = upsertUpiPaymentRecord(existingUpiRecords, newRecord);
    if (!upsertRes.ok) {
      const dupErr = upsertRes.error || 'Duplicate UPI payment record detected.';
      setUpiQrError(dupErr);
      showError(dupErr);
      return;
    }

    setIsConfirmingUpiPayment(true);
    setUpiQrError(null);

    try {
      const currentAtt = tempAttendance[memberId] && tempAttendance[memberId] !== 'Pending'
        ? tempAttendance[memberId]
        : 'Present';
      const persistencePayload = buildSingleMemberUpiPersistencePayload({
        meeting: selectedMeeting,
        memberId,
        attendanceStatus: currentAtt,
        record: newRecord,
        mergedUpiRecords: upsertRes.records,
        configuredMeetingAmount: configuredModalMeetingAmt
      });

      let apiRejected = false;
      let apiSuccess = false;
      try {
        const callerId = profile?.uid || profile?.id;
        const apiRes = await fetchWithTimeout('/api/meetings/update', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            meetingId: selectedMeeting.id,
            callerId,
            meetingAmount: persistencePayload.meetingAmount,
            attendance: persistencePayload.attendance,
            amountCollected: persistencePayload.amountCollected,
            paymentStatus: persistencePayload.paymentStatus,
            paymentMethods: persistencePayload.paymentMethods,
            memberNotes: persistencePayload.memberNotes
          })
        }, 8_000);

        const text = await apiRes.text();
        let resData: any = null;
        try {
          resData = text ? JSON.parse(text) : null;
        } catch {
          resData = null;
        }

        if (apiRes.ok && resData?.success) {
          apiSuccess = true;
        } else if (apiRes.status === 403 || apiRes.status === 409 || apiRes.status === 400) {
          apiRejected = true;
          const serverMsg = resData?.message || resData?.error || 'Payment confirmation failed.';
          setUpiQrError(serverMsg);
          showError(serverMsg);
          return;
        }
      } catch (apiErr) {
        console.warn('UPI payment API confirm notice:', apiErr);
      }

      if (!apiRejected && !apiSuccess) {
        await databaseService.update('meetings', selectedMeeting.id, {
          updated_at: new Date().toISOString(),
          attendance: persistencePayload.attendance,
          amount_collected: persistencePayload.amountCollected,
          amountCollected: persistencePayload.amountCollected,
          payment_status: persistencePayload.paymentStatus,
          paymentStatus: persistencePayload.paymentStatus,
          payment_methods: persistencePayload.paymentMethods,
          paymentMethods: persistencePayload.paymentMethods,
          meeting_amount: persistencePayload.meetingAmount,
          meetingAmount: persistencePayload.meetingAmount,
          member_notes: persistencePayload.memberNotes
        });
      }

      setTempPaymentOptions(prev => ({ ...prev, [memberId]: 'Paid UPI' }));
      setTempAmount(prev => ({ ...prev, [memberId]: confirmedAmount }));
      setTempMemberNotes(prev => ({
        ...prev,
        ...persistencePayload.memberNotes
      }));
      setSelectedMeeting(prev => prev && String(prev.id) === String(selectedMeeting.id) ? {
        ...prev,
        attendance: persistencePayload.attendance,
        paymentStatus: persistencePayload.paymentStatus,
        paymentMethods: persistencePayload.paymentMethods,
        amountCollected: persistencePayload.amountCollected,
        meetingAmount: persistencePayload.meetingAmount,
        memberNotes: persistencePayload.memberNotes
      } : prev);
      setMeetings(prev => prev.map(m => String(m.id) === String(selectedMeeting.id) ? {
        ...m,
        attendance: persistencePayload.attendance,
        paymentStatus: persistencePayload.paymentStatus,
        paymentMethods: persistencePayload.paymentMethods,
        amountCollected: persistencePayload.amountCollected,
        meetingAmount: persistencePayload.meetingAmount,
        memberNotes: persistencePayload.memberNotes
      } : m));

      setError(null);
      setUpiQrModal(null);
      triggerSuccessToast(
        upsertRes.isDuplicateSameRecord
          ? `UPI payment details updated for ${memberName}.`
          : `UPI payment confirmed for ${memberName}!`
      );
    } catch (err: any) {
      const msg = err?.message || 'Failed to confirm UPI payment. Please try again.';
      setUpiQrError(msg);
      showError(msg);
    } finally {
      setIsConfirmingUpiPayment(false);
    }
  }, [
    upiQrModal,
    selectedMeeting,
    isConfirmingUpiPayment,
    configuredModalMeetingAmt,
    tempAmount,
    tempMemberNotes,
    tempAttendance,
    profile,
    canUserUpdateMeeting
  ]);

  const handleModalMemberAttendanceChange = useCallback((mId: string, newStatus: string) => {
    setTempAttendance(prev => ({ ...prev, [mId]: newStatus as any }));
    if (newStatus === 'Present' || newStatus === 'Substitute' || newStatus === 'Late') {
      setTempPaymentOptions(prevOpts => {
        const opt = prevOpts[mId] || '';
        if (opt && (opt.startsWith('Paid') || opt === 'Wallet' || isUpiPaymentOption(opt))) {
          setTempAmount(prev => ({ ...prev, [mId]: configuredModalMeetingAmt }));
        } else {
          setTempAmount(prev => ({ ...prev, [mId]: 0 }));
        }
        return prevOpts;
      });
    } else {
      setTempPaymentOptions(prev => ({ ...prev, [mId]: '' }));
      setTempAmount(prev => {
        if (!(mId in prev)) return prev;
        const next = { ...prev };
        delete next[mId];
        return next;
      });
    }
  }, [configuredModalMeetingAmt]);

  const handleModalMemberPaymentChange = useCallback((
    mId: string,
    option: string,
    availableBalance: number,
    existingDebitAmount: number
  ) => {
    if (isUpiPaymentOption(option)) {
      // Do NOT mark payment as Paid just because Paid via UPI was selected.
      // Open QR popup and require explicit Confirm Payment workflow.
      openUpiQrModalForMember(mId);
      return;
    }

    setTempPaymentOptions(prev => ({ ...prev, [mId]: option }));
    if (option === 'Paid Cash' || option === 'Wallet') {
      setTempAmount(prev => ({
        ...prev,
        [mId]: configuredModalMeetingAmt > 0 ? configuredModalMeetingAmt : (Number(prev[mId]) || 0)
      }));
    } else {
      setTempAmount(prev => ({ ...prev, [mId]: 0 }));
    }
    if (option === 'Wallet') {
      const effectiveWalletAvailable = availableBalance + existingDebitAmount;
      if (configuredModalMeetingAmt > 0 && effectiveWalletAvailable < configuredModalMeetingAmt) {
        const insufficientMsg = `Insufficient wallet balance. Available balance: ₹${availableBalance}.`;
        setError(insufficientMsg);
        showError(insufficientMsg);
      } else {
        setError(null);
      }
    } else {
      setError(null);
    }
  }, [configuredModalMeetingAmt, openUpiQrModalForMember]);

  const getSavedMeetingPaymentTotals = (meeting: Meeting | null | undefined) => {
    if (!meeting) return { totalUpi: 0, totalCash: 0, totalWallet: 0, totalCollected: 0 };
    const rawNotes: any = meeting.memberNotes || (meeting as any).member_notes || {};
    const savedMeetingAmt = Number(
      meeting.meetingAmount ??
      (meeting as any).meeting_amount ??
      rawNotes.__meetingAmount ??
      rawNotes.__meeting_amount ??
      rawNotes._MeetingAmount ??
      0
    ) || 0;

    const savedPaymentStatus: Record<string, any> =
      meeting.paymentStatus ||
      (meeting as any).payment_status ||
      rawNotes.__paymentStatus ||
      rawNotes.__payment_status ||
      rawNotes._PaymentStatus ||
      {};
    const savedPaymentMethods: Record<string, any> =
      meeting.paymentMethods ||
      (meeting as any).payment_methods ||
      rawNotes.__paymentMethods ||
      rawNotes.__payment_methods ||
      rawNotes._PaymentMethods ||
      {};
    const savedAmountCollected: Record<string, any> =
      meeting.amountCollected ||
      (meeting as any).amount_collected ||
      rawNotes.__amountCollected ||
      rawNotes.__amount_collected ||
      rawNotes._AmountCollected ||
      {};

    let totalUpi = 0;
    let totalCash = 0;
    let totalWallet = 0;

    const allKeys = new Set<string>();
    Object.keys(savedAmountCollected || {}).forEach(k => {
      if (!k.startsWith('_')) allKeys.add(k);
    });
    Object.keys(savedPaymentStatus || {}).forEach(k => {
      if (!k.startsWith('_')) allKeys.add(k);
    });
    Object.keys(savedPaymentMethods || {}).forEach(k => {
      if (!k.startsWith('_')) allKeys.add(k);
    });

    const seenLower = new Set<string>();
    allKeys.forEach(uid => {
      const lowerKey = uid.toLowerCase();
      if (seenLower.has(lowerKey)) return;
      seenLower.add(lowerKey);

      const rawAmt = Number(savedAmountCollected[uid] ?? savedAmountCollected[lowerKey] ?? 0) || 0;
      const pStatus = String(
        savedPaymentStatus[uid] ??
        savedPaymentStatus[lowerKey] ??
        (rawAmt > 0 ? 'PAID' : 'NOT PAID')
      ).toUpperCase();
      const pMethod = String(
        savedPaymentMethods[uid] ??
        savedPaymentMethods[lowerKey] ??
        (rawAmt > 0 ? 'UPI' : '')
      ).toUpperCase();

      if (pStatus === 'PAID') {
        const effectiveAmt = rawAmt > 0 ? rawAmt : savedMeetingAmt;
        if (pMethod === 'CASH') {
          totalCash += effectiveAmt;
        } else if (pMethod === 'WALLET') {
          totalWallet += effectiveAmt;
        } else if (pMethod === 'UPI') {
          totalUpi += effectiveAmt;
        }
      }
    });

    const totalCollected = totalUpi + totalCash + totalWallet;
    return { totalUpi, totalCash, totalWallet, totalCollected };
  };

  const handleOpenUpdateMeetingModal = (meeting: Meeting) => {
    setMemberSearchQuery('');
    setSelectedSearchMemberId(null);
    setIsMemberSearchResultsOpen(false);
    setSelectedMeeting(meeting);
    const normalizedAttendance: Record<string, any> = {};
    if (meeting.attendance) {
      Object.entries(meeting.attendance).forEach(([uid, val]) => {
        if (uid.startsWith('_')) return;
        if (uid.includes('-') && uid !== uid.toLowerCase() && meeting.attendance[uid.toLowerCase()] !== undefined) return;
        const v = String(val);
        if (v === 'PRESENT' || v === 'YES' || v === 'Yes') normalizedAttendance[uid] = 'Present';
        else if (v === 'ABSENT' || v === 'NO' || v === 'No') normalizedAttendance[uid] = 'Absent';
        else if (v === 'SUBSTITUTE' || v === 'Substitute') normalizedAttendance[uid] = 'Substitute';
        else if (v === 'MEDICAL' || v === 'Medical') normalizedAttendance[uid] = 'Medical';
        else if (v === 'LATE' || v === 'Late') normalizedAttendance[uid] = 'Late';
        else if (v === 'PENDING' || v === 'Pending') normalizedAttendance[uid] = 'Pending';
        else normalizedAttendance[uid] = String(val);
      });
    }
    setTempAttendance(normalizedAttendance);

    const rawNotes: any = meeting.memberNotes || (meeting as any).member_notes || {};
    const savedAmountCollected: Record<string, any> =
      meeting.amountCollected ||
      (meeting as any).amount_collected ||
      rawNotes.__amountCollected ||
      rawNotes.__amount_collected ||
      rawNotes._AmountCollected ||
      {};
    const cleanAmountMap: Record<string, number> = {};
    Object.entries(savedAmountCollected || {}).forEach(([uid, val]) => {
      if (uid.startsWith('_')) return;
      if (uid.includes('-') && uid !== uid.toLowerCase() && savedAmountCollected[uid.toLowerCase()] !== undefined) return;
      cleanAmountMap[uid] = Number(val) || 0;
    });

    let mAmt =
      meeting.meetingAmount !== undefined
        ? meeting.meetingAmount
        : (meeting as any).meeting_amount !== undefined
          ? (meeting as any).meeting_amount
          : rawNotes.__meetingAmount ?? rawNotes.__meeting_amount ?? rawNotes._MeetingAmount ?? '';

    if (mAmt === '' || mAmt === null || mAmt === undefined || Number(mAmt) === 0) {
      const positiveSavedAmt = Object.values(cleanAmountMap).find(v => Number(v) > 0);
      if (positiveSavedAmt !== undefined) {
        mAmt = positiveSavedAmt;
      }
    }
    setTempMeetingAmount(mAmt !== undefined && mAmt !== null && mAmt !== '' ? Number(mAmt) : '');

    const savedPaymentStatus: Record<string, any> =
      meeting.paymentStatus ||
      (meeting as any).payment_status ||
      rawNotes.__paymentStatus ||
      rawNotes.__payment_status ||
      rawNotes._PaymentStatus ||
      {};
    const savedPaymentMethods: Record<string, any> =
      meeting.paymentMethods ||
      (meeting as any).payment_methods ||
      rawNotes.__paymentMethods ||
      rawNotes.__payment_methods ||
      rawNotes._PaymentMethods ||
      {};

    const initPaymentOptions: Record<string, string> = {};
    const initAmount: Record<string, number> = { ...cleanAmountMap };

    const allUids = new Set<string>([
      ...Object.keys(normalizedAttendance),
      ...Object.keys(cleanAmountMap),
      ...Object.keys(savedPaymentStatus),
      ...Object.keys(savedPaymentMethods)
    ]);

    allUids.forEach(uid => {
      if (uid.startsWith('_')) return;
      if (uid.includes('-') && uid !== uid.toLowerCase() && allUids.has(uid.toLowerCase())) return;
      
      const rawPStatus = savedPaymentStatus[uid] ?? savedPaymentStatus[uid.toLowerCase()];
      const rawPMethod = savedPaymentMethods[uid] ?? savedPaymentMethods[uid.toLowerCase()];
      const rawAtt = normalizedAttendance[uid] ?? normalizedAttendance[uid.toLowerCase()];
      initPaymentOptions[uid] = mapSavedPaymentToDropdownOption(rawPStatus, rawPMethod, rawAtt);

      if (Number(cleanAmountMap[uid]) > 0) {
        initAmount[uid] = Number(cleanAmountMap[uid]);
      } else {
        initAmount[uid] = 0;
      }
    });

    const initialMeta = extractMeetingPaymentMeta(rawNotes);
    setTempAmount(initAmount);
    setTempPaymentOptions(initPaymentOptions);
    setTempMemberNotes(rawNotes);
    setTempNotes(String(meeting.notes || rawNotes.__meetingRemarks || rawNotes.__meeting_remarks || ''));
    setTempPaymentMeta(initialMeta);
    setTempPaymentDetails(formatMeetingPaymentMeta(initialMeta) || String(rawNotes.__paymentDetails || rawNotes.__payment_details || ''));
    setPendingSaveAction(null);
    countsTouchedRef.current = { member: false, guest: false };
    setTempDate(meeting.date || '');
    setTempTime(meeting.time || '');
    setTempLocation(meeting.location || '');
    if (isMeetingCancelled(meeting)) {
      setTempStatus('CANCELLED');
    } else if (isMeetingCompleted(meeting)) {
      setTempStatus('COMPLETED');
    } else if (isMeetingPending(meeting)) {
      setTempStatus('PENDING');
    } else {
      setTempStatus('UPCOMING');
    }

    const savedM = getSavedMeetingCount(meeting, 'member');
    const savedG = getSavedMeetingCount(meeting, 'guest');
    const fallbackAttCount = Object.keys(normalizedAttendance).filter(k => !k.startsWith('_')).length;
    setTempMemberCount(savedM.value !== undefined ? savedM.value : (fallbackAttCount > 0 ? fallbackAttCount : ''));
    setTempGuestCount(savedG.value !== undefined ? savedG.value : '');
    setMeetingGuests([]);
    setTempGuestAttendance({});
    setIsUpdateModalOpen(true);
  };

  const renderMeetingSummary = (meeting: Meeting, guests: any[]) => {
    const meetingChapId = meeting.chapter_id || (meeting as any).chapterId || (meeting.adminId ? usersMap[meeting.adminId]?.chapter_id : null);
    const allChaptersList = Object.values(chaptersMap);
    const excludedAdminIdSet = new Set<string>(
      allUsers
        .filter(u => isExcludedAdminMember(u, allChaptersList))
        .flatMap(u => [u.id, u.uid].filter(Boolean).map(id => String(id)))
    );
    const chapMembers = allUsers.filter(
      u => !isExcludedAdminMember(u, allChaptersList) && meetingChapId && String(u.chapter_id || '') === String(meetingChapId)
    );
    const nonAdminAttendanceEntries = Object.entries(meeting.attendance || {}).filter(
      ([id]) => !excludedAdminIdSet.has(String(id))
    );
    const totalMembers = chapMembers.length || nonAdminAttendanceEntries.length;
    
    let presentCount = 0;
    let absentCount = 0;
    let substituteCount = 0;
    let medicalCount = 0;
    
    chapMembers.forEach(m => {
      const rawAtt = (m.id ? meeting.attendance?.[m.id] : undefined) ?? (m.uid ? meeting.attendance?.[m.uid] : undefined) ?? '';
      const st = String(rawAtt).toUpperCase();
      if (st === 'PRESENT' || st === 'YES') {
        presentCount++;
      } else if (st === 'SUBSTITUTE') {
        substituteCount++;
        presentCount++;
      } else if (st === 'LATE') {
        presentCount++;
      } else if (st === 'ABSENT' || st === 'NO') {
        absentCount++;
      } else if (st === 'MEDICAL') {
        medicalCount++;
      }
    });
    
    if (chapMembers.length === 0 && nonAdminAttendanceEntries.length > 0) {
       nonAdminAttendanceEntries.forEach(([, st]) => {
          const uSt = String(st).toUpperCase();
          if (uSt === 'PRESENT' || uSt === 'YES') presentCount++;
          else if (uSt === 'SUBSTITUTE') { substituteCount++; presentCount++; }
          else if (uSt === 'LATE') presentCount++;
          else if (uSt === 'ABSENT' || uSt === 'NO') absentCount++;
          else if (uSt === 'MEDICAL') medicalCount++;
       });
    }

    const guestsInvited = guests.length;
    let guestsPresent = 0;
    let guestsAbsent = 0;
    
    guests.forEach(g => {
      const gSt = (g.attendance_status || g.status || '').toUpperCase();
      if (gSt === 'PRESENT' || gSt === 'YES') guestsPresent++;
      else if (gSt === 'ABSENT' || gSt === 'NO') guestsAbsent++;
    });

    const { totalUpi: summaryUpi, totalCash: summaryCash, totalWallet: summaryWallet, totalCollected } = getSavedMeetingPaymentTotals(meeting);

    return (
      <div className="bg-[#151C2E] p-4 rounded-[16px] border border-white/5 space-y-4 mb-6">
        <h3 className="text-sm font-bold text-white uppercase tracking-wider">Meeting Summary</h3>
        
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="bg-[#111827] p-3 rounded-[12px] border border-white/5 text-center">
            <p className="text-[9px] font-bold text-neutral-400 uppercase tracking-wider">Total Members</p>
            <p className="text-lg font-bold text-white mt-1">{totalMembers}</p>
          </div>
          <div className="bg-emerald-500/10 p-3 rounded-[12px] border border-emerald-500/20 text-center">
            <p className="text-[9px] font-bold text-emerald-400 uppercase tracking-wider">Present</p>
            <p className="text-lg font-bold text-emerald-400 mt-1">{presentCount}</p>
          </div>
          <div className="bg-red-500/10 p-3 rounded-[12px] border border-red-500/20 text-center">
            <p className="text-[9px] font-bold text-red-400 uppercase tracking-wider">Absent</p>
            <p className="text-lg font-bold text-red-400 mt-1">{absentCount}</p>
          </div>
          <div className="bg-blue-500/10 p-3 rounded-[12px] border border-blue-500/20 text-center">
            <p className="text-[9px] font-bold text-blue-400 uppercase tracking-wider">Substitute</p>
            <p className="text-lg font-bold text-blue-400 mt-1">{substituteCount}</p>
          </div>
          <div className="bg-purple-500/10 p-3 rounded-[12px] border border-purple-500/20 text-center">
            <p className="text-[9px] font-bold text-purple-400 uppercase tracking-wider">Medical</p>
            <p className="text-lg font-bold text-purple-400 mt-1">{medicalCount}</p>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="bg-[#111827] p-3 rounded-[12px] border border-white/5 text-center">
            <p className="text-[9px] font-bold text-neutral-400 uppercase tracking-wider">Guests Invited</p>
            <p className="text-lg font-bold text-white mt-1">{guestsInvited}</p>
          </div>
          <div className="bg-emerald-500/10 p-3 rounded-[12px] border border-emerald-500/20 text-center">
            <p className="text-[9px] font-bold text-emerald-400 uppercase tracking-wider">Guest Present</p>
            <p className="text-lg font-bold text-emerald-400 mt-1">{guestsPresent}</p>
          </div>
          <div className="bg-red-500/10 p-3 rounded-[12px] border border-red-500/20 text-center">
            <p className="text-[9px] font-bold text-red-400 uppercase tracking-wider">Guest Absent</p>
            <p className="text-lg font-bold text-red-400 mt-1">{guestsAbsent}</p>
          </div>
        </div>

        <div className="bg-primary/10 p-4 rounded-[12px] border border-primary/20 flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-primary uppercase tracking-wider block">Total Collected</span>
            <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider mt-0.5 block">
              Total UPI Payment: ₹{summaryUpi.toLocaleString()} &bull; Total Cash Payment: ₹{summaryCash.toLocaleString()} &bull; Total Wallet Payment: ₹{summaryWallet.toLocaleString()}
            </span>
          </div>
          <span className="text-xl font-bold text-primary">₹{totalCollected.toLocaleString()}</span>
        </div>
      </div>
    );
  };

  const buildMeetingsExportPayload = (): ReportExportPayload => {
    const allChaptersList = Object.values(chaptersMap);
    const excludedAdminIdSet = new Set<string>(
      allUsers
        .filter(u => isExcludedAdminMember(u, allChaptersList))
        .flatMap(u => [u.id, u.uid].filter(Boolean).map(id => String(id)))
    );
    const scopedMeetings = isMasterAdmin && !selectedAdminId ? meetings : filteredMeetings;
    return {
      title: 'Meetings & Attendance Report',
      subtitle: 'Chapter schedule and meeting attendance roster',
      fileName: 'meetings_attendance_report',
      generatedBy: profile?.name || profile?.displayName || 'Member',
      orientation: 'landscape',
      summary: [
        { label: 'Total Meetings', value: isMemberUpcomingView ? scopedMeetings.length : (adminUpcomingTotal + adminHistoryTotal) },
        { label: 'Upcoming / Pending', value: isMemberUpcomingView ? upcomingTableMeetings.length : adminUpcomingTotal },
        { label: 'Completed', value: isMemberUpcomingView ? completedMeetings.length : adminHistoryTotal }
      ],
      sections: [
        {
          title: 'Meeting Schedule & Attendance',
          columns: [
            { key: 'title', header: 'Meeting Title' },
            { key: 'date', header: 'Date' },
            { key: 'time', header: 'Time' },
            { key: 'location', header: 'Location' },
            { key: 'status', header: 'Status', align: 'center' },
            { key: 'attendees', header: 'Attendees Count', align: 'center' }
          ],
          rows: scopedMeetings.map(m => {
            const validAttendeeCount = Object.keys(m.attendance || {}).filter(
              id => !excludedAdminIdSet.has(String(id))
            ).length;
            return {
              title: m.title || m.topic || 'Chapter Meeting',
              date: m.date || '',
              time: m.time || '',
              location: m.location || '',
              status: isMeetingDone(m) ? 'Completed' : m.isCancelled ? 'Cancelled' : isMeetingPending(m) ? 'Pending' : 'Upcoming',
              attendees: validAttendeeCount
            };
          }),
          emptyMessage: 'No meetings found.'
        }
      ]
    };
  };

  const buildAttendanceReportExportPayload = (): ReportExportPayload => {
    if (!reportMeeting) return { title: 'Attendance Report', sections: [] };
    const meetingChapId = reportMeeting.chapter_id || (reportMeeting as any).chapterId || (reportMeeting.adminId ? usersMap[reportMeeting.adminId]?.chapter_id : null);
    const allChaptersList = Object.values(chaptersMap);
    const members = allUsers.filter(
      u => !isExcludedAdminMember(u, allChaptersList) && meetingChapId && String(u.chapter_id || '') === String(meetingChapId)
    );
    
    const chapterName = getChapterName(reportMeeting);
    const meetingDate = reportMeeting.date ? formatMeetingDateDisplay(reportMeeting.date, reportMeeting.time, 'full') : 'N/A';

    const memberRows = members.map(m => {
      const rawStatus = (m.id ? reportMeeting.attendance?.[m.id] : undefined) ?? (m.uid ? reportMeeting.attendance?.[m.uid] : undefined);
      const displayStatus = getAttendanceDisplay(rawStatus);
      const fee = (m.id ? reportMeeting.amountCollected?.[m.id] : undefined) ?? (m.uid ? reportMeeting.amountCollected?.[m.uid] : undefined) ?? 0;
      const { companyName, businessCategory } = resolveMemberCompanyAndCategory(m);
      const roleLabel = getMemberPositionLabel(m) || 'Member';

      return {
        memberName: m.name || m.displayName || 'Unnamed Member',
        companyName,
        businessCategory,
        chapterName,
        meetingDate,
        role: roleLabel,
        attendanceStatus: displayStatus.label,
        amountCollected: `₹${Number(fee).toLocaleString()}`
      };
    });

    const guestRows = (reportGuests || []).map(g => ({
      memberName: g.guest_name || g.name || 'Guest',
      companyName: g.company_name || g.companyName || 'Not Available',
      businessCategory: g.business_category || g.category || 'Not Available',
      chapterName,
      meetingDate,
      role: 'Guest',
      attendanceStatus: g.attendance_status || g.status || 'Pending',
      amountCollected: `₹${Number(g.amount || 0).toLocaleString()}`
    }));

    return {
      title: 'Meeting Attendance Report',
      subtitle: `${chapterName} • Date: ${meetingDate}`,
      fileName: `attendance_report_${reportMeeting.date || 'meeting'}`,
      generatedBy: profile?.name || profile?.displayName || 'Admin',
      orientation: 'landscape',
      summary: [
        { label: 'Chapter', value: chapterName },
        { label: 'Meeting Date', value: meetingDate },
        { label: 'Total Members', value: members.length },
        { label: 'Total Guests', value: (reportGuests || []).length }
      ],
      sections: [
        {
          title: 'Member Attendance Roster',
          columns: [
            { key: 'memberName', header: 'Member Name' },
            { key: 'companyName', header: 'Company Name' },
            { key: 'businessCategory', header: 'Business Category' },
            { key: 'chapterName', header: 'Chapter Name' },
            { key: 'meetingDate', header: 'Meeting Date' },
            { key: 'role', header: 'Role' },
            { key: 'attendanceStatus', header: 'Attendance Status', align: 'center' as const },
            { key: 'amountCollected', header: 'Amount Collected', align: 'right' as const }
          ],
          rows: memberRows,
          emptyMessage: 'No member records found for this chapter.'
        },
        ...(guestRows.length > 0 ? [{
          title: `Guest Attendees (${guestRows.length})`,
          columns: [
            { key: 'memberName', header: 'Guest Name' },
            { key: 'companyName', header: 'Company Name' },
            { key: 'businessCategory', header: 'Business Category' },
            { key: 'chapterName', header: 'Chapter Name' },
            { key: 'meetingDate', header: 'Meeting Date' },
            { key: 'role', header: 'Role' },
            { key: 'attendanceStatus', header: 'Attendance Status', align: 'center' as const },
            { key: 'amountCollected', header: 'Amount Collected', align: 'right' as const }
          ],
          rows: guestRows,
          emptyMessage: 'No guest records found.'
        }] : [])
      ]
    };
  };

  return (
    <div className="space-y-8 max-w-7xl mx-auto px-4 sm:px-6 lg:px-6 py-6 md:py-8">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-6 border-b border-white/5 pb-6">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 bg-primary/10 text-primary rounded-[16px] flex items-center justify-center shrink-0 shadow-sm shadow-primary/5">
            <Calendar size={24} />
          </div>
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-white tracking-tight uppercase">
              Meetings & Attendance
            </h1>
            <p className="text-[10px] text-neutral-400 font-bold uppercase tracking-[0.15em] mt-0.5">
              Chapter schedule and attendance roster
            </p>
          </div>
        </div>

        {profile?.role === 'MASTER_ADMIN' && (
          <div className="flex items-center gap-2 bg-[#151C2E] px-4 py-2 rounded-[12px] border border-white/5 w-full md:w-auto focus-within:ring-2 focus-within:ring-primary/10 focus-within:border-primary transition-all">
            <Filter size={14} className="text-neutral-400" />
            <select
              value={selectedAdminId}
              onChange={(e) => setSelectedAdminId(e.target.value)}
              className="bg-transparent text-xs font-bold text-white outline-none flex-1 md:min-w-[150px] appearance-none cursor-pointer uppercase tracking-wider"
            >
              <option value="" className="bg-[#111827]">All Chapters</option>
              {chaptersList.map(chap => (
                <option key={chap.id} value={chap.id} className="bg-[#111827]">{chap.chapter_name}</option>
              ))}
              {adminAdmins.filter(a => !chaptersList.some(c => c.id === a.uid || c.id === a.chapter_id)).map(admin => (
                <option key={admin.uid} value={admin.chapter_id || admin.uid} className="bg-[#111827]">{admin.chapterName || admin.name}</option>
              ))}
            </select>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
          <ReportExportMenu getPayload={buildMeetingsExportPayload} variant="dark" />
          {isChapterAdmin && (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full md:w-auto">
              <button
                onClick={handleOpenDefaultSetupModal}
                className="flex items-center justify-center gap-2 h-11 px-5 bg-[#151C2E] text-white border border-white/5 rounded-[12px] text-xs font-bold uppercase tracking-wider hover:bg-[#1C2538] transition-all active:scale-95 shadow-sm cursor-pointer"
              >
                <Settings size={14} />
                <span>Default Setup</span>
              </button>
              <button
                onClick={async () => {
                  const targetChapterId = isMasterAdmin ? selectedAdminId : profile?.chapter_id;
                  const venue = await fetchChapterMeetingVenue(targetChapterId);
                  const defaultAmtStr = defaultSetupData.meetingAmount !== '' && defaultSetupData.meetingAmount !== undefined && defaultSetupData.meetingAmount !== null
                    ? String(defaultSetupData.meetingAmount)
                    : '';
                  setScheduleData(prev => ({ 
                    ...prev, 
                    adminId: targetChapterId || profile?.chapter_id || '',
                    location: venue,
                    meetingAmount: defaultAmtStr
                  }));
                  setIsScheduleModalOpen(true);
                }}
                className="flex items-center justify-center gap-2 h-11 px-5 bg-primary text-white rounded-[12px] text-xs font-bold uppercase tracking-wider hover:bg-primary/90 transition-all active:scale-95 shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-primary/10"
              >
                <Calendar size={14} />
                <span>Schedule Meeting</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {fetchError && (
        <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-[16px] flex items-center justify-between text-red-400">
          <div className="flex items-center gap-3">
            <AlertCircle className="shrink-0" size={20} />
            <p className="text-sm font-medium">{fetchError}</p>
          </div>
          <button 
            type="button" 
            onClick={() => window.location.reload()} 
            className="px-3 py-1 bg-red-500/20 hover:bg-red-500/30 text-xs font-bold rounded-lg transition-all"
          >
            Retry
          </button>
        </div>
      )}

      {isPending && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/20 rounded-[16px] flex items-center gap-3 text-amber-400">
          <AlertCircle className="shrink-0" size={20} />
          <p className="text-sm font-medium">
            Your membership is currently <strong>PENDING</strong>. You can view meeting details, but attendance tracking may be limited until approval.
          </p>
        </div>
      )}

      {/* Main Content Area */}
      <div className="space-y-12">
        {/* PRIMARY FOCUS MEETING DETAILS CARD - Chapter Admin Only */}
        {false && primaryFocusMeeting && (
          <div className="bg-[#151C2E] p-6 sm:p-8 rounded-[24px] border border-primary/30 shadow-2xl shadow-primary/5 space-y-6 relative overflow-hidden">
            <div className="absolute -top-24 -right-24 w-72 h-72 bg-primary/10 rounded-full blur-3xl pointer-events-none" />

            {/* Top Header Row */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/5">
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 flex items-center gap-1.5">
                  <Building size={12} />
                  {getChapterName(primaryFocusMeeting)}
                </span>
                <span className="px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-primary/10 text-primary border border-primary/20">
                  {(primaryFocusMeeting.location || '').toLowerCase().includes('zoom') || (primaryFocusMeeting.location || '').toLowerCase().includes('http') ? 'Online Meeting' : 'In-Person / Offline'}
                </span>
              </div>
              <span className={cn(
                "px-3 py-1 rounded-full text-[10px] font-extrabold uppercase tracking-widest border",
                isMeetingDone(primaryFocusMeeting) ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20" :
                primaryFocusMeeting.isCancelled ? "bg-red-500/10 text-red-400 border-red-500/20" :
                isMeetingPending(primaryFocusMeeting) ? "bg-amber-500/10 text-amber-400 border-amber-500/20 font-black" :
                "bg-blue-500/10 text-blue-400 border-blue-500/20"
              )}>
                {isMeetingDone(primaryFocusMeeting) ? 'Completed' : primaryFocusMeeting.isCancelled ? 'Cancelled' : isMeetingPending(primaryFocusMeeting) ? 'Pending' : 'Upcoming Scheduled'}
              </span>
            </div>

            {/* Title & Host */}
            <div>
              <h2 className="text-xl sm:text-2xl md:text-3xl font-black text-white uppercase tracking-tight font-display leading-tight">
                {primaryFocusMeeting.title || primaryFocusMeeting.topic || `${getChapterName(primaryFocusMeeting)} Chapter Meeting`}
              </h2>
              <p className="text-xs text-neutral-400 font-bold uppercase tracking-wider mt-1.5 flex items-center gap-2">
                <Users size={14} className="text-primary" />
                Hosted By: <span className="text-white font-extrabold">{getScheduledByName(primaryFocusMeeting)}</span>
              </p>
            </div>

            {/* Primary Metadata Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 bg-[#111827]/80 p-4 sm:p-5 rounded-[18px] border border-white/5">
              <div className="space-y-1">
                <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Calendar size={13} className="text-primary" /> Meeting Date
                </p>
                <p className="text-sm font-bold text-white">
                  {primaryFocusMeeting.date ? formatMeetingDateDisplay(primaryFocusMeeting.date, primaryFocusMeeting.time, 'full') : 'N/A'}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Clock size={13} className="text-primary" /> Meeting Time
                </p>
                <p className="text-sm font-bold text-white">
                  {primaryFocusMeeting.time ? formatTime12h(primaryFocusMeeting.time) : '10:00 AM'}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest flex items-center gap-1.5">
                  <MapPin size={13} className="text-primary" /> Location
                </p>
                <p className="text-sm font-bold text-white truncate">
                  {primaryFocusMeeting.location || 'SSK Chapter Venue'}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Shield size={13} className="text-primary" /> Meeting Type
                </p>
                <p className="text-sm font-bold text-white">
                  {(primaryFocusMeeting.location || '').toLowerCase().includes('zoom') || (primaryFocusMeeting.location || '').toLowerCase().includes('http') ? 'Online (Virtual)' : 'Offline (In-Person)'}
                </p>
              </div>
            </div>

            {/* Attendance & Management Section */}
            <div className="pt-2 border-t border-white/5">
              <div className="bg-[#111827] p-5 rounded-[18px] border border-white/5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h4 className="text-xs font-black text-white uppercase tracking-wider flex items-center gap-2">
                    <Shield size={16} className="text-primary" />
                    Chapter Meeting Management
                  </h4>
                  <p className="text-[11px] text-neutral-400">
                    As Chapter Admin, you can update attendance, status, and collection amounts for chapter members.
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleOpenUpdateMeetingModal(primaryFocusMeeting)}
                    className="px-5 py-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-[14px] font-black text-xs uppercase tracking-wider flex items-center gap-2 shadow-lg shadow-emerald-600/20 transition-all cursor-pointer"
                  >
                    <Settings size={16} />
                    Update Meeting
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenAttendanceReport(primaryFocusMeeting)}
                    className="px-5 py-3 bg-[#151C2E] hover:bg-[#1C2538] text-white border border-white/10 rounded-[14px] font-bold text-xs uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer"
                  >
                    <Users size={16} className="text-primary" />
                    View Attendance Roster
                  </button>
                  {canUserUpdateMeeting(primaryFocusMeeting) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMeeting(primaryFocusMeeting);
                        setIsCancelConfirmOpen(true);
                      }}
                      className="px-5 py-3 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 rounded-[14px] font-bold text-xs uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer"
                    >
                      <XCircle size={16} />
                      Cancel Meeting
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* SECONDARY MICRO CARDS GRID - Chapter Admin Only */}
        {false && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 px-1">
              <div className="w-1.5 h-4 bg-primary/60 rounded-full" />
              <h3 className="text-xs font-bold text-neutral-400 uppercase tracking-widest font-display">
                Meeting Overview & Secondary Details
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {/* Micro Card 1: Attendees */}
              <div 
                onClick={() => {
                  if (primaryFocusMeeting) {
                    handleOpenAttendanceReport(primaryFocusMeeting);
                  }
                }}
                className="p-3.5 bg-[#111827] rounded-[14px] border border-white/5 hover:border-white/20 transition-all cursor-pointer flex flex-col justify-between h-24"
              >
                <div className="flex items-center justify-between text-neutral-400">
                  <span className="text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5">
                    <Users size={12} className="text-primary" /> Attendees
                  </span>
                  <ChevronRight size={12} />
                </div>
                <div>
                  <p className="text-base font-black text-white">
                    {primaryFocusMeeting ? Object.keys(primaryFocusMeeting.attendance || {}).length : 0} Members Marked
                  </p>
                  <p className="text-[10px] text-neutral-400 font-medium">Click to view full roster report</p>
                </div>
              </div>

              {/* Micro Card 2: Agenda & Notes */}
              <div 
                onClick={() => {
                  if (primaryFocusMeeting) {
                    setSelectedMeeting(primaryFocusMeeting);
                    setNotes(primaryFocusMeeting.notes || primaryFocusMeeting.description || '');
                    setIsNotesModalOpen(true);
                  }
                }}
                className="p-3.5 bg-[#111827] rounded-[14px] border border-white/5 hover:border-white/20 transition-all cursor-pointer flex flex-col justify-between h-24"
              >
                <div className="flex items-center justify-between text-neutral-400">
                  <span className="text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5">
                    <FileText size={12} className="text-primary" /> Agenda & Notes
                  </span>
                  <ChevronRight size={12} />
                </div>
                <div>
                  <p className="text-xs font-bold text-white line-clamp-1">
                    {primaryFocusMeeting?.description || primaryFocusMeeting?.notes || 'Weekly Chapter Agenda'}
                  </p>
                  <p className="text-[10px] text-neutral-400 font-medium mt-0.5">Click to view notes</p>
                </div>
              </div>

              {/* Micro Card 3: Guests */}
              <div className="p-3.5 bg-[#111827] rounded-[14px] border border-white/5 flex flex-col justify-between h-24">
                <div className="flex items-center justify-between text-neutral-400">
                  <span className="text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5">
                    <UserPlus size={12} className="text-primary" /> Guests
                  </span>
                </div>
                <div>
                  <p className="text-base font-black text-white">
                    {meetingGuests.length} Guests Invited
                  </p>
                  <p className="text-[10px] text-neutral-400 font-medium">Chapter guest invitations</p>
                </div>
              </div>

              {/* Micro Card 4: Documents & Fee */}
              <div className="p-3.5 bg-[#111827] rounded-[14px] border border-white/5 flex flex-col justify-between h-24">
                <div className="flex items-center justify-between text-neutral-400">
                  <span className="text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5">
                    <Shield size={12} className="text-primary" /> Meeting Fee
                  </span>
                </div>
                <div>
                  <p className="text-base font-black text-emerald-400">
                    ₹{primaryFocusMeeting?.fee || 0}
                  </p>
                  <p className="text-[10px] text-neutral-400 font-medium">Fee configuration</p>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 1. Upcoming Meetings */}
        <div className="space-y-4">
          <div className="flex items-center justify-between px-1 flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-6 bg-primary rounded-full" />
              <h2 className="text-sm font-bold text-white uppercase tracking-widest font-display">
                Upcoming &amp; Pending Meetings {(isMemberUpcomingView ? upcomingTableMeetings.length : adminUpcomingTotal) > 0 ? `(${isMemberUpcomingView ? upcomingTableMeetings.length : adminUpcomingTotal})` : ''}
              </h2>
            </div>
            {!isMemberUpcomingView && adminUpcomingLoading && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-neutral-400">
                <Loader2 size={13} className="animate-spin text-primary" />
                Loading...
              </span>
            )}
          </div>

          {!isMemberUpcomingView && adminUpcomingError ? (
            <div className="p-6 text-center bg-[#111827] rounded-[20px] border border-red-500/20 space-y-3">
              <p className="text-xs font-semibold text-red-400">{adminUpcomingError}</p>
              <button
                type="button"
                onClick={() => fetchAdminPaginatedMeetings('upcoming', adminUpcomingPage, adminUpcomingExpanded)}
                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-white text-xs font-bold uppercase tracking-wider border border-white/10 transition-colors cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : !isMemberUpcomingView && adminUpcomingLoading && displayedUpcomingMeetings.length === 0 ? (
            <div className="p-8 text-center bg-[#111827] rounded-[20px] border border-white/5 flex items-center justify-center gap-2 text-xs text-neutral-400 font-medium">
              <Loader2 size={16} className="animate-spin text-primary" />
              Loading upcoming meetings...
            </div>
          ) : displayedUpcomingMeetings.length > 0 ? (
            <div className="w-full space-y-4">
              <div className="flex flex-col gap-3 sm:gap-4 w-full">
              {displayedUpcomingMeetings.map((meeting) => {
                const dateFormatted = meeting.date ? formatMeetingDateDisplay(meeting.date, meeting.time, 'standard') : 'N/A';
                const timeFormatted = formatTime12h(meeting.time || '07:30');
                const canUpdate = canUserUpdateMeeting(meeting);
                const mStatus = getMeetingStatus(meeting);

                return (
                  <div
                    key={meeting.id}
                    onClick={() => handleOpenAttendanceReport(meeting)}
                    className="group bg-[#111827] border border-white/5 hover:border-white/10 rounded-xl sm:rounded-[18px] p-4 sm:p-5 shadow-sm hover:shadow-xl transition-colors duration-200 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex flex-col gap-2 sm:gap-3 flex-1 min-w-0">
                      {/* Top: Status & Title */}
                      <div className="flex items-start justify-between sm:justify-start gap-3">
                        <h3 className="text-[14px] sm:text-[16px] font-black text-white uppercase tracking-wide truncate leading-tight">
                          {meeting.title || meeting.topic || `${getChapterName(meeting)} MEETING`}
                        </h3>
                        <span className={cn("inline-flex px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border shrink-0", mStatus.color)}>
                          {mStatus.label}
                        </span>
                      </div>
                      
                      {/* Info: Date & Location */}
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-5">
                        <div className="flex items-center gap-2 text-neutral-300 text-[11px] sm:text-xs font-bold">
                          <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <Calendar size={12} className="text-primary" />
                          </div>
                          <span>{dateFormatted} &middot; {timeFormatted}</span>
                        </div>
                        <div className="flex items-start sm:items-center gap-2 text-neutral-400 text-[11px] sm:text-xs font-semibold">
                          <div className="w-6 h-6 rounded-full bg-white/5 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                            <MapPin size={12} />
                          </div>
                          <span className="truncate max-w-[200px] sm:max-w-[250px]">{meeting.location || 'N/A'}</span>
                        </div>
                      </div>

                      {/* Future Presentation matched by meeting date */}
                      {(() => {
                        const matchedPresentations = futurePresentations.filter(p => {
                          const st = String(p.status || 'Scheduled').toUpperCase();
                          if (st === 'CANCELLED') return false;
                          const pDate = p.presentationDate || p.presentation_date;
                          if (!isSameMeetingDate(pDate, meeting.date)) return false;
                          const mChap = meeting.chapter_id || (meeting as any).chapterId;
                          const mId = p.memberId || p.member_id;
                          const pChap = p.chapter_id || p.chapterId || (mId ? usersMap[mId]?.chapter_id : null);
                          if (mChap && pChap && String(mChap) !== String(pChap)) return false;
                          return true;
                        });

                        if (matchedPresentations.length === 0) return null;

                        return (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {matchedPresentations.map((p) => {
                              const mId = p.memberId || p.member_id;
                              const matchedMember =
                                (mId && usersMap[mId]) ||
                                members.find(m => String(m.uid || m.id) === String(mId) || String(m.id) === String(mId) || String(m.uid) === String(mId)) ||
                                allUsers.find(m => String(m.uid || m.id) === String(mId) || String(m.id) === String(mId) || String(m.uid) === String(mId)) ||
                                (profile && (String(profile.uid || profile.id) === String(mId) || String(profile.id) === String(mId) || String(profile.uid) === String(mId)) ? profile : null);
                              const memberName = p.memberName || p.member_name || (matchedMember ? getCleanFullName(matchedMember.name) : 'Member');
                              const memberCategory =
                                matchedMember?.category ||
                                (matchedMember as any)?.business_category ||
                                (matchedMember as any)?.businessCategory ||
                                p.memberCategory ||
                                p.member_category ||
                                p.category ||
                                'N/A';

                              return (
                                <div
                                  key={p.id}
                                  className="inline-flex flex-col items-start gap-0.5 px-3 py-1.5 rounded-lg bg-primary/10 border border-primary/20 text-[11px] sm:text-xs font-bold text-white"
                                >
                                  <span className="text-primary font-extrabold">Feature Presentation by {memberName}</span>
                                  <span className="text-neutral-300 font-bold">Category: {memberCategory}</span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>
                    
                    {/* Actions */}
                    <div className="flex items-center gap-2 mt-2 sm:mt-0 shrink-0 w-full sm:w-auto">
                      {canUpdate ? (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenUpdateMeetingModal(meeting);
                            }}
                            className="flex-1 sm:flex-none text-center px-4 py-2 sm:py-2.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 rounded-xl text-[10px] sm:text-xs font-bold uppercase tracking-widest transition-colors"
                          >
                            Update
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedMeeting(meeting);
                              setIsCancelConfirmOpen(true);
                            }}
                            className="flex-1 sm:flex-none text-center px-4 py-2 sm:py-2.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 rounded-xl text-[10px] sm:text-xs font-bold uppercase tracking-widest transition-colors"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <div className="w-full text-right sm:text-left">
                          <span className="text-[10px] text-neutral-500 italic block py-2 sm:py-0">No actions</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

              {/* Member View More / View Less toggle */}
              {isMemberUpcomingView && memberUpcomingMeetings.length > 1 && (
                <div className="flex justify-center sm:justify-start pt-1">
                  <button
                    type="button"
                    onClick={() => setIsMemberUpcomingExpanded(prev => !prev)}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#151C2E] hover:bg-[#1C2538] text-white border border-white/10 hover:border-primary/40 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shadow-sm"
                  >
                    {isMemberUpcomingExpanded ? (
                      <>
                        <ChevronUp size={15} className="text-primary" />
                        <span>View Less</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown size={15} className="text-primary" />
                        <span>View More</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* View More / Pagination (Chapter Admin & Master Admin Only) */}
              {!isMemberUpcomingView && !adminUpcomingExpanded && adminUpcomingTotal > 1 && (
                <div className="flex justify-center sm:justify-start pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAdminUpcomingPage(1);
                      setAdminUpcomingExpanded(true);
                    }}
                    disabled={adminUpcomingLoading}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#151C2E] hover:bg-[#1C2538] text-white border border-white/10 hover:border-primary/40 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shadow-sm disabled:opacity-50"
                  >
                    <ChevronDown size={15} className="text-primary" />
                    <span>View More ({adminUpcomingTotal - 1} more)</span>
                  </button>
                </div>
              )}

              {!isMemberUpcomingView && adminUpcomingExpanded && (
                <div className="border-t border-white/5 px-3 sm:px-4 py-3 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#151C2E]/40">
                  <div className="flex items-center justify-between sm:justify-start gap-3">
                    <span className="text-[11px] text-neutral-400">
                      Showing {adminUpcomingTotal > 0 ? (adminUpcomingPage - 1) * ADMIN_PAGE_SIZE + 1 : 0} to {Math.min(adminUpcomingPage * ADMIN_PAGE_SIZE, adminUpcomingTotal)} of {adminUpcomingTotal} meetings
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAdminUpcomingExpanded(false);
                        setAdminUpcomingPage(1);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-neutral-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg transition-colors cursor-pointer"
                    >
                      <ChevronUp size={13} className="text-primary" />
                      View Less
                    </button>
                  </div>

                  {adminUpcomingTotalPages > 1 && (
                    <div className="flex items-center justify-center sm:justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setAdminUpcomingPage(p => Math.max(1, p - 1))}
                        disabled={adminUpcomingPage <= 1 || adminUpcomingLoading}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-[#151C2E] border border-white/10 rounded-lg hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <ChevronLeft size={14} />
                        Previous
                      </button>

                      <span className="px-3 py-1.5 text-[11px] font-bold text-white bg-primary/20 border border-primary/30 rounded-lg whitespace-nowrap">
                        Page {adminUpcomingPage} of {adminUpcomingTotalPages}
                      </span>

                      <button
                        type="button"
                        onClick={() => setAdminUpcomingPage(p => Math.min(adminUpcomingTotalPages, p + 1))}
                        disabled={adminUpcomingPage >= adminUpcomingTotalPages || adminUpcomingLoading}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-[#151C2E] border border-white/10 rounded-lg hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        Next
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="p-8 text-center bg-[#111827] rounded-[20px] border border-dashed border-white/5">
              <div className="w-10 h-10 bg-[#151C2E] rounded-full flex items-center justify-center mx-auto mb-2 text-neutral-400">
                <Calendar size={20} />
              </div>
              <h3 className="text-sm font-bold text-white">No upcoming meetings scheduled.</h3>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                {(isMasterAdmin || isChapterAdmin) && primaryFocusMeeting 
                  ? "The primary focus meeting is displayed above. No additional upcoming meetings are scheduled." 
                  : isChapterAdmin 
                    ? "Click the button above to schedule a new meeting." 
                    : "No upcoming meetings scheduled for this chapter."}
              </p>
            </div>
          )}
        </div>

        {/* 2. Meeting History */}
        <div className="space-y-4">
          <div className="flex items-center justify-between px-1 flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <div className="w-1.5 h-6 bg-secondary rounded-full" />
              <h2 className="text-sm font-bold text-white uppercase tracking-widest font-display">
                Meeting History {!isMemberUpcomingView && adminHistoryTotal > 0 ? `(${adminHistoryTotal})` : ''}
              </h2>
            </div>
            {!isMemberUpcomingView && adminHistoryLoading && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-neutral-400">
                <Loader2 size={13} className="animate-spin text-primary" />
                Loading...
              </span>
            )}
          </div>

          {!isMasterAdmin && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Total Meetings Card */}
              <div className="bg-[#111827] p-5 rounded-[16px] border border-white/5 flex items-center gap-4">
                <div className="w-12 h-12 bg-[#151C2E] rounded-[12px] flex items-center justify-center text-neutral-400">
                  <Calendar size={24} />
                </div>
                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest mb-1">Total Meetings</p>
                  <p className="text-2xl font-bold text-white tracking-tight">
                    {isMemberUpcomingView ? completedMeetings.length : adminHistoryTotal}
                  </p>
                  <p className="text-[9px] text-neutral-400 font-medium mt-1 uppercase tracking-wider">Completed / Cancelled</p>
                </div>
              </div>

              {/* Attendance Count Card */}
              <div 
                onClick={() => setIsMemberHistoryModalOpen(true)}
                className="bg-[#111827] p-5 rounded-[16px] border border-white/5 flex items-center justify-between cursor-pointer group hover:border-primary transition-all"
              >
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 bg-emerald-500/10 rounded-[12px] flex items-center justify-center text-emerald-400 border border-emerald-500/20 group-hover:bg-primary group-hover:text-white transition-colors">
                    <CheckCircle2 size={24} />
                  </div>
                  <div>
                    <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest mb-1">Attendance Count</p>
                    <p className="text-2xl font-bold text-white tracking-tight">
                      {isMemberUpcomingView
                        ? completedMeetings.filter(m => {
                            if (isMeetingCancelled(m)) return false;
                            const status = m.attendance?.[profile?.uid || ''];
                            if (!status) return false;
                            const uStatus = status.toUpperCase();
                            return uStatus === 'PRESENT' || uStatus === 'YES' || uStatus === 'SUBSTITUTE' || uStatus === 'LATE';
                          }).length
                        : adminHistoryAttendedCount}
                    </p>
                    <p className="text-[9px] text-neutral-400 font-medium mt-1 uppercase tracking-wider">Meetings Attended</p>
                  </div>
                </div>
                <div className="w-8 h-8 rounded-full bg-[#151C2E] flex items-center justify-center text-neutral-400 group-hover:bg-primary group-hover:text-white transition-all">
                  <ChevronRight size={16} />
                </div>
              </div>
            </div>
          )}

          {/* Meeting History List */}
          {!isMemberUpcomingView && adminHistoryError ? (
            <div className="p-6 text-center bg-[#111827] rounded-[20px] border border-red-500/20 space-y-3">
              <p className="text-xs font-semibold text-red-400">{adminHistoryError}</p>
              <button
                type="button"
                onClick={() => fetchAdminPaginatedMeetings('history', adminHistoryPage, adminHistoryExpanded)}
                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-white text-xs font-bold uppercase tracking-wider border border-white/10 transition-colors cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : !isMemberUpcomingView && adminHistoryLoading && adminHistoryItems.length === 0 ? (
            <div className="p-8 text-center bg-[#111827] rounded-[20px] border border-white/5 flex items-center justify-center gap-2 text-xs text-neutral-400 font-medium">
              <Loader2 size={16} className="animate-spin text-primary" />
              Loading meeting history...
            </div>
          ) : (isMemberUpcomingView ? completedMeetings : adminHistoryItems).length > 0 ? (
            <div className="space-y-4">
              <div className="bg-[#111827] rounded-[18px] border border-white/5 divide-y divide-white/5 overflow-hidden shadow-sm">
                {(isMemberUpcomingView ? completedMeetings : adminHistoryItems).map((meeting) => {
                const chapterName = getChapterName(meeting);
                const meetingTitle = meeting.title || meeting.topic || `${chapterName} Meeting`;
                const badge = getUserAttendanceBadge(meeting, profile?.uid || profile?.id);

                const meetingDateStr = meeting.date ? formatMeetingDateDisplay(meeting.date, meeting.time, 'short') : '';
                const meetingTimeStr = meeting.time ? formatTime12h(meeting.time) : '';
                const dateTimeCombined = [meetingDateStr, meetingTimeStr].filter(Boolean).join(' · ');

                const canEditMeeting = canUserUpdateMeeting(meeting);

                return (
                  <div
                    key={meeting.id}
                    onClick={() => handleOpenAttendanceReport(meeting)}
                    className="px-4 py-3.5 flex flex-col justify-between gap-1.5 hover:bg-[#151C2E] transition-colors cursor-pointer group"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="text-[13px] sm:text-sm font-bold text-white uppercase tracking-tight break-words sm:truncate group-hover:text-primary transition-colors leading-tight flex-1 min-w-0">
                        {meetingTitle}
                      </h4>
                      {canEditMeeting && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenUpdateMeetingModal(meeting);
                          }}
                          title="Edit Meeting"
                          aria-label={`Edit ${meetingTitle}`}
                          className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[30px] rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/25 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider transition-colors cursor-pointer"
                        >
                          <Pencil size={12} />
                          <span>Edit</span>
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mt-0.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-neutral-400 font-medium min-w-0">
                        <span className="truncate">{dateTimeCombined}</span>
                        {(() => {
                          const savedM = getSavedMeetingCount(meeting, 'member');
                          const savedG = getSavedMeetingCount(meeting, 'guest');
                          const attFallback = Object.keys(meeting.attendance || {}).filter(k => !k.startsWith('_')).length;
                          const displayM = savedM.value !== undefined ? savedM.value : (attFallback > 0 ? attFallback : undefined);
                          const displayG = savedG.value;
                          if (displayM === undefined && displayG === undefined) return null;
                          return (
                            <span className="text-[10px] font-bold text-neutral-300/90 whitespace-nowrap">
                              &bull; {displayM !== undefined ? `${displayM} Members` : ''}{displayM !== undefined && displayG !== undefined ? ' · ' : ''}{displayG !== undefined ? `${displayG} Guests` : ''}
                            </span>
                          );
                        })()}
                      </div>
                      <span className={cn("px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-black uppercase tracking-wider border shrink-0", badge.color)}>
                        {badge.label}
                      </span>
                    </div>
                  </div>
                );
              })}
              </div>

              {/* View More / Pagination for Meeting History (Chapter Admin & Master Admin Only) */}
              {!isMemberUpcomingView && !adminHistoryExpanded && adminHistoryTotal > 1 && (
                <div className="flex justify-center sm:justify-start pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAdminHistoryPage(1);
                      setAdminHistoryExpanded(true);
                    }}
                    disabled={adminHistoryLoading}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#151C2E] hover:bg-[#1C2538] text-white border border-white/10 hover:border-primary/40 text-xs font-bold uppercase tracking-wider transition-all cursor-pointer shadow-sm disabled:opacity-50"
                  >
                    <ChevronDown size={15} className="text-primary" />
                    <span>View More ({adminHistoryTotal - 1} older)</span>
                  </button>
                </div>
              )}

              {!isMemberUpcomingView && adminHistoryExpanded && (
                <div className="border-t border-white/5 px-3 sm:px-4 py-3 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#151C2E]/40">
                  <div className="flex items-center justify-between sm:justify-start gap-3">
                    <span className="text-[11px] text-neutral-400">
                      Showing {adminHistoryTotal > 0 ? (adminHistoryPage - 1) * ADMIN_PAGE_SIZE + 1 : 0} to {Math.min(adminHistoryPage * ADMIN_PAGE_SIZE, adminHistoryTotal)} of {adminHistoryTotal} meetings
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAdminHistoryExpanded(false);
                        setAdminHistoryPage(1);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-neutral-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg transition-colors cursor-pointer"
                    >
                      <ChevronUp size={13} className="text-primary" />
                      View Less
                    </button>
                  </div>

                  {adminHistoryTotalPages > 1 && (
                    <div className="flex items-center justify-center sm:justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setAdminHistoryPage(p => Math.max(1, p - 1))}
                        disabled={adminHistoryPage <= 1 || adminHistoryLoading}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-[#151C2E] border border-white/10 rounded-lg hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        <ChevronLeft size={14} />
                        Previous
                      </button>

                      <span className="px-3 py-1.5 text-[11px] font-bold text-white bg-primary/20 border border-primary/30 rounded-lg whitespace-nowrap">
                        Page {adminHistoryPage} of {adminHistoryTotalPages}
                      </span>

                      <button
                        type="button"
                        onClick={() => setAdminHistoryPage(p => Math.min(adminHistoryTotalPages, p + 1))}
                        disabled={adminHistoryPage >= adminHistoryTotalPages || adminHistoryLoading}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-[11px] font-semibold text-white bg-[#151C2E] border border-white/10 rounded-lg hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        Next
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="p-8 text-center bg-[#111827] rounded-[20px] border border-dashed border-white/5 text-neutral-400 text-xs font-medium">
              No meeting history available for the selected view.
            </div>
          )}
        </div>
      </div>

      {/* Update Meeting Modal */}
      <Modal
        isOpen={isUpdateModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsUpdateModalOpen(false);
            setError(null);
            setSuccess(null);
          }
        }}
        title="Update Meeting Data"
      >
        <div className="space-y-6">
          {error && (
            <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
              <AlertCircle size={18} />
              {error}
            </div>
          )}
          {success && (
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
              <CheckCircle2 size={18} />
              {success}
            </div>
          )}
          <div className="p-4 bg-emerald-500/10 rounded-[16px] border border-emerald-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Meeting Update</p>
              <p className="text-sm font-bold text-white">Update meeting details, attendance, and amounts</p>
            </div>
            <div className="flex items-center gap-2 text-xs font-bold">
              <span className="px-3 py-1.5 rounded-lg bg-[#111827] border border-white/5 text-neutral-300">
                Total Members: <strong className="text-white">{preparedModalMembers.length}</strong>
              </span>
              <span className="px-3 py-1.5 rounded-lg bg-[#111827] border border-white/5 text-neutral-300">
                Total Guests: <strong className="text-white">{meetingGuests.length}</strong>
              </span>
            </div>
          </div>

          <div className="bg-[#111827] rounded-[16px] border border-white/5 overflow-hidden p-4 space-y-4">
            <h3 className="text-sm font-bold text-white mb-2">Meeting Details</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Date</label>
                <input
                  type="date"
                  value={tempDate}
                  onChange={(e) => setTempDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-white/5 bg-[#151C2E] text-white text-sm focus:ring-1 focus:ring-emerald-500 outline-none"
                />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Time</label>
                {(() => {
                  const { time: timePart, ampm: ampmPart } = parseTo12hParts(tempTime || '07:30 AM');
                  const [selectedHour, selectedMinute] = timePart.split(':');
                  const hoursList = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
                  const minutesList = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
                  
                  const handleTimeUpdate = (hour: string, minute: string, ampm: 'AM' | 'PM') => {
                    setTempTime(`${hour}:${minute} ${ampm}`);
                  };
                  return (
                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={selectedHour}
                        onChange={(e) => handleTimeUpdate(e.target.value, selectedMinute || '00', (ampmPart as 'AM' | 'PM') || 'AM')}
                        className="w-full px-2 py-2 rounded-xl border border-white/5 outline-none focus:ring-1 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-[11px]"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">HH</option>
                        {hoursList.map(h => (
                          <option key={h} value={h} className="bg-[#111827] text-white">{h}</option>
                        ))}
                      </select>
                      <select
                        value={selectedMinute}
                        onChange={(e) => handleTimeUpdate(selectedHour || '07', e.target.value, (ampmPart as 'AM' | 'PM') || 'AM')}
                        className="w-full px-2 py-2 rounded-xl border border-white/5 outline-none focus:ring-1 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-[11px]"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">MM</option>
                        {minutesList.map(m => (
                          <option key={m} value={m} className="bg-[#111827] text-white">{m}</option>
                        ))}
                      </select>
                      <select
                        value={ampmPart}
                        onChange={(e) => handleTimeUpdate(selectedHour || '07', selectedMinute || '00', e.target.value as 'AM' | 'PM')}
                        className="w-full px-2 py-2 rounded-xl border border-white/5 outline-none focus:ring-1 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-[11px]"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">--</option>
                        <option value="AM" className="bg-[#111827] text-white">AM</option>
                        <option value="PM" className="bg-[#111827] text-white">PM</option>
                      </select>
                    </div>
                  );
                })()}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Location</label>
                <div className="relative">
                  <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" size={14} />
                  <input
                    type="text"
                    placeholder="Enter meeting venue"
                    value={tempLocation}
                    onChange={(e) => setTempLocation(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-white/5 bg-[#151C2E] text-white text-sm placeholder-neutral-500 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Meeting Status</label>
                <select
                  value={tempStatus}
                  onChange={(e) => setTempStatus(e.target.value as 'UPCOMING' | 'PENDING' | 'COMPLETED' | 'CANCELLED')}
                  className={cn(
                    "w-full px-3 py-2 rounded-xl border text-xs font-bold uppercase tracking-wider outline-none cursor-pointer transition-colors",
                    tempStatus === 'COMPLETED'
                      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                      : tempStatus === 'CANCELLED'
                        ? "bg-red-500/10 text-red-400 border-red-500/30"
                        : tempStatus === 'PENDING'
                          ? "bg-amber-500/10 text-amber-400 border-amber-500/30"
                          : "bg-[#151C2E] text-blue-400 border-white/10"
                  )}
                >
                  <option value="UPCOMING" className="bg-[#111827] text-white">Upcoming</option>
                  <option value="PENDING" className="bg-[#111827] text-white">Pending</option>
                  <option value="COMPLETED" className="bg-[#111827] text-white">Completed</option>
                  <option value="CANCELLED" className="bg-[#111827] text-white">Cancelled</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Meeting Amount (₹)</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 font-bold text-xs">₹</span>
                  <input
                    type="number"
                    min="0"
                    placeholder="0"
                    value={tempMeetingAmount}
                    onChange={(e) => {
                      const val = e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value, 10) || 0);
                      setTempMeetingAmount(val);
                      setTempAmount(prev => {
                        const updated = { ...prev };
                        Object.keys(tempPaymentOptions).forEach(uid => {
                          const opt = tempPaymentOptions[uid];
                          if (opt && (opt.startsWith('Paid') || opt === 'Wallet')) {
                            updated[uid] = Number(val) || 0;
                          }
                        });
                        return updated;
                      });
                    }}
                    className="w-full pl-7 pr-3 py-2 rounded-xl border border-white/5 bg-[#151C2E] text-white text-sm placeholder-neutral-500 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider flex items-center justify-between gap-2">
                  <span>Member Count</span>
                  {tempMemberCount !== '' && Number(tempMemberCount) !== preparedModalMembers.length && preparedModalMembers.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        countsTouchedRef.current.member = true;
                        setTempMemberCount(preparedModalMembers.length);
                      }}
                      className="inline-flex items-center gap-1 text-[9px] font-bold text-emerald-400 hover:text-emerald-300 uppercase tracking-wider cursor-pointer"
                    >
                      <RefreshCw size={10} />
                      <span>Use {preparedModalMembers.length}</span>
                    </button>
                  )}
                </label>
                <div className="relative">
                  <Users className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" size={14} />
                  <input
                    type="number"
                    min="0"
                    placeholder={`Actual: ${preparedModalMembers.length}`}
                    value={tempMemberCount}
                    onChange={(e) => {
                      countsTouchedRef.current.member = true;
                      const val = e.target.value;
                      setTempMemberCount(val === '' ? '' : Math.max(0, parseInt(val, 10) || 0));
                    }}
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-white/5 bg-[#151C2E] text-white text-sm placeholder-neutral-500 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                </div>
                <p className="text-[10px] text-neutral-400 font-medium">
                  Member list: <span className="text-neutral-200 font-bold">{preparedModalMembers.length}</span> ({modalPaymentSummary.presentMembersCount} present)
                </p>
              </div>
              <div className="space-y-1.5">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider flex items-center justify-between gap-2">
                  <span>Guest Count</span>
                  {tempGuestCount !== '' && Number(tempGuestCount) !== meetingGuests.length && (
                    <button
                      type="button"
                      onClick={() => {
                        countsTouchedRef.current.guest = true;
                        setTempGuestCount(meetingGuests.length);
                      }}
                      className="inline-flex items-center gap-1 text-[9px] font-bold text-emerald-400 hover:text-emerald-300 uppercase tracking-wider cursor-pointer"
                    >
                      <RefreshCw size={10} />
                      <span>Use {meetingGuests.length}</span>
                    </button>
                  )}
                </label>
                <div className="relative">
                  <UserPlus className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" size={14} />
                  <input
                    type="number"
                    min="0"
                    placeholder={`Actual: ${meetingGuests.length}`}
                    value={tempGuestCount}
                    onChange={(e) => {
                      countsTouchedRef.current.guest = true;
                      const val = e.target.value;
                      setTempGuestCount(val === '' ? '' : Math.max(0, parseInt(val, 10) || 0));
                    }}
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-white/5 bg-[#151C2E] text-white text-sm placeholder-neutral-500 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                </div>
                <p className="text-[10px] text-neutral-400 font-medium">
                  Invited guests: <span className="text-neutral-200 font-bold">{meetingGuests.length}</span> ({modalPaymentSummary.presentGuestsCount} present)
                </p>
              </div>
            </div>

            {/* Meeting Remarks / Notes */}
            <div className="space-y-1.5 pt-1">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider flex items-center gap-1.5">
                <FileText size={12} className="text-emerald-400" />
                <span>Meeting Remarks / Notes</span>
              </label>
              <textarea
                rows={3}
                placeholder="Enter meeting remarks, decisions, attendance notes, or corrections..."
                value={tempNotes}
                onChange={(e) => setTempNotes(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-white/5 bg-[#151C2E] text-white text-sm placeholder-neutral-500 focus:ring-1 focus:ring-emerald-500 outline-none resize-y leading-relaxed"
              />
            </div>
          </div>
          
          {/* Members Section */}
          <div className="bg-[#111827] rounded-[16px] border border-white/5 overflow-hidden">
            <div className="p-4 border-b border-white/5 bg-[#151C2E] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">Members</h3>
                {(memberSearchQuery.trim() !== '' || selectedSearchMemberId) && (
                  <span className="text-[11px] font-semibold text-neutral-400">
                    Showing {displayedModalMembers.length} of {preparedModalMembers.length}
                  </span>
                )}
              </div>

              {/* Member Search Box */}
              <div className="relative">
                <Search
                  size={15}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none"
                />
                <input
                  type="text"
                  value={memberSearchQuery}
                  onFocus={() => {
                    if (memberSearchQuery.trim()) {
                      setIsMemberSearchResultsOpen(true);
                    }
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setMemberSearchQuery(nextVal);
                    setSelectedSearchMemberId(null);
                    setIsMemberSearchResultsOpen(nextVal.trim().length > 0);
                  }}
                  placeholder="Search member by name or mobile number..."
                  aria-label="Search member by name or mobile number"
                  className="w-full pl-9 pr-9 py-2.5 rounded-xl border border-white/10 bg-[#111827] text-white text-xs sm:text-sm placeholder-neutral-400 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all"
                />
                {(memberSearchQuery || selectedSearchMemberId) && (
                  <button
                    type="button"
                    onClick={() => {
                      setMemberSearchQuery('');
                      setSelectedSearchMemberId(null);
                      setIsMemberSearchResultsOpen(false);
                    }}
                    aria-label="Clear member search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                )}

                {/* Instant Search Results Dropdown */}
                {isMemberSearchResultsOpen && memberSearchQuery.trim() !== '' && (
                  <div className="mt-2 rounded-xl border border-white/10 bg-[#0D1322] shadow-xl divide-y divide-white/5 max-h-56 overflow-y-auto custom-scrollbar">
                    {searchMatchedModalMembers.length === 0 ? (
                      <div className="px-4 py-3 text-xs text-neutral-400 font-medium text-center">
                        No members found
                      </div>
                    ) : (
                      searchMatchedModalMembers.map((match) => {
                        const attVal = tempAttendance[match.mId] || 'Pending';
                        return (
                          <button
                            key={match.mId}
                            type="button"
                            onClick={() => {
                              setSelectedSearchMemberId(match.mId);
                              setMemberSearchQuery(match.memberName);
                              setIsMemberSearchResultsOpen(false);
                            }}
                            className="w-full px-3.5 py-2.5 text-left hover:bg-[#151C2E] transition-colors flex items-center justify-between gap-3 cursor-pointer"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs sm:text-sm font-bold text-white truncate">
                                  {match.memberName}
                                </span>
                                {match.memberCode && (
                                  <span className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] font-semibold text-neutral-300">
                                    {match.memberCode}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-neutral-400 mt-0.5 truncate">
                                {match.mobileNumber ? match.mobileNumber : 'Mobile not available'}
                                {match.roleLabel ? ` • ${match.roleLabel}` : ''}
                              </p>
                            </div>
                            <span
                              className={cn(
                                "px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border shrink-0",
                                getAttendanceStatusColor(attVal)
                              )}
                            >
                              {attVal}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {selectedSearchMemberId && (
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-300">
                  <span className="font-semibold truncate">
                    Selected member loaded below for editing
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setMemberSearchQuery('');
                      setSelectedSearchMemberId(null);
                      setIsMemberSearchResultsOpen(false);
                    }}
                    className="font-bold text-emerald-400 hover:text-white uppercase tracking-wider shrink-0 cursor-pointer"
                  >
                    Show All
                  </button>
                </div>
              )}
            </div>
            <div className="flex flex-col divide-y divide-white/5">
              {preparedModalMembers.length === 0 ? (
                <div className="py-6 text-center text-xs text-neutral-400 font-medium">
                  No members found for this chapter.
                </div>
              ) : displayedModalMembers.length === 0 ? (
                <div className="py-6 text-center text-xs text-neutral-400 font-medium">
                  No members found
                </div>
              ) : (
                displayedModalMembers.map((row) => {
                  const rowUpiRecord =
                    ((tempMemberNotes as any)?.__upiPaymentRecords?.[row.mId] as MeetingUpiPaymentRecord | undefined) ||
                    (((selectedMeeting?.memberNotes || (selectedMeeting as any)?.member_notes || {}).__upiPaymentRecords?.[row.mId]) as MeetingUpiPaymentRecord | undefined) ||
                    null;
                  return (
                    <ModalMemberAttendanceRow
                      key={row.mId}
                      mId={row.mId}
                      memberName={row.memberName}
                      companyName={row.companyName}
                      businessCategory={row.businessCategory}
                      roleLabel={row.roleLabel}
                      availableBalance={row.availableBalance}
                      existingDebitAmount={row.existingDebitAmount}
                      attendanceVal={tempAttendance[row.mId] || ''}
                      memberPayOption={tempPaymentOptions[row.mId] || ''}
                      configuredMeetingAmt={configuredModalMeetingAmt}
                      upiPaymentRecord={rowUpiRecord}
                      isHighlighted={selectedSearchMemberId === row.mId}
                      onAttendanceChange={handleModalMemberAttendanceChange}
                      onPaymentChange={handleModalMemberPaymentChange}
                      onOpenUpiQr={openUpiQrModalForMember}
                    />
                  );
                })
              )}
            </div>
          </div>
          
          {/* Guests Section */}
          <div className="bg-[#111827] rounded-[16px] border border-white/5 overflow-hidden">
            <div className="p-4 border-b border-white/5 bg-[#151C2E]">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Guest List</h3>
            </div>
            {meetingGuests.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/5 bg-[#151C2E]/60 text-[10px] font-bold text-neutral-400 uppercase tracking-wider">
                      <th className="py-3 px-4">Guest Name</th>
                      <th className="py-3 px-4">Guest Phone Number</th>
                      <th className="py-3 px-4">Inviter Name</th>
                      <th className="py-3 px-4">Attendance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {meetingGuests.map((guest) => {
                      const guestName = guest.guest_name || guest.name || 'Guest';
                      const guestPhone = guest.guest_phone || guest.guest_whatsapp || guest.mobile || guest.phone || 'N/A';
                      const inviterUser = guest.invited_by ? usersMap[guest.invited_by] : null;
                      const inviterName =
                        inviterUser?.name ||
                        inviterUser?.displayName ||
                        guest.invited_by_name ||
                        (guest as any).inviterName ||
                        '—';
                      const guestAttStatus = tempGuestAttendance[guest.id] || 'Pending';

                      return (
                        <tr key={guest.id} className="hover:bg-[#151C2E]/70 transition-colors">
                          <td className="py-3 px-4 text-xs font-bold text-white whitespace-nowrap">
                            {guestName}
                          </td>
                          <td className="py-3 px-4 text-xs font-medium text-neutral-300 whitespace-nowrap">
                            {guestPhone}
                          </td>
                          <td className="py-3 px-4 text-xs font-bold text-emerald-300 whitespace-nowrap">
                            {inviterName}
                          </td>
                          <td className="py-2.5 px-4">
                            <select
                              value={guestAttStatus}
                              onChange={(e) => {
                                const val = e.target.value;
                                setTempGuestAttendance(prev => ({ ...prev, [guest.id]: val }));
                              }}
                              aria-label={`Attendance for guest ${guestName}`}
                              className={cn(
                                "px-2.5 py-1.5 rounded-lg border text-[11px] font-bold uppercase tracking-wider outline-none cursor-pointer transition-colors min-w-[104px]",
                                guestAttStatus === 'Present'
                                  ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                                  : guestAttStatus === 'Absent'
                                    ? "bg-red-500/10 text-red-400 border-red-500/30"
                                    : "bg-amber-500/10 text-amber-400 border-amber-500/30"
                              )}
                            >
                              <option value="Pending" className="bg-[#111827] text-white">Pending</option>
                              <option value="Present" className="bg-[#111827] text-white">Present</option>
                              <option value="Absent" className="bg-[#111827] text-white">Absent</option>
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-8 text-center text-xs font-medium text-neutral-400">
                No guests invited for this meeting.
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 bg-emerald-500/10 rounded-[16px] border border-emerald-500/20">
              <p className="text-[10px] font-bold text-emerald-400 uppercase tracking-widest mb-1">Total Present</p>
              <p className="text-xl font-bold text-emerald-400 flex items-end gap-2">
                {modalPaymentSummary.presentMembersCount}
                {modalPaymentSummary.presentGuestsCount > 0 && (
                  <span className="text-xs text-emerald-400/70 font-medium mb-1">
                    (+{modalPaymentSummary.presentGuestsCount} Guests)
                  </span>
                )}
              </p>
            </div>
            <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 text-right">
              <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest mb-1">Total Collected</p>
              <p className="text-xl font-bold text-white">
                ₹{modalPaymentSummary.totalCollected.toLocaleString()}
              </p>
              <div className="flex flex-wrap items-center justify-end gap-2 mt-1.5 text-[10px] font-bold uppercase tracking-wider">
                <span className="text-blue-400">UPI: ₹{modalPaymentSummary.totalUpiPayment.toLocaleString()}</span>
                <span className="text-neutral-600">+</span>
                <span className="text-amber-400">Cash: ₹{modalPaymentSummary.totalCashPayment.toLocaleString()}</span>
                <span className="text-neutral-600">+</span>
                <span className="text-emerald-400">Wallet: ₹{modalPaymentSummary.totalWalletPayment.toLocaleString()}</span>
              </div>
            </div>
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:flex-nowrap gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                if (!isSubmitting) {
                  setPendingSaveAction(null);
                  setIsUpdateModalOpen(false);
                  setError(null);
                }
              }}
              disabled={isSubmitting}
              className="px-4 py-3.5 sm:py-4 bg-[#151C2E] hover:bg-[#1C2538] text-neutral-300 border border-white/10 rounded-[12px] font-bold transition-all disabled:opacity-50 uppercase tracking-widest text-xs shrink-0 cursor-pointer"
            >
              Cancel
            </button>
            {selectedMeeting && !isMeetingDone(selectedMeeting) && (
              <button
                type="button"
                onClick={() => setIsCancelConfirmOpen(true)}
                disabled={isSubmitting}
                className="px-4 py-3.5 sm:py-4 bg-red-500/10 text-red-400 border border-red-500/20 rounded-[12px] font-bold hover:bg-red-500/20 transition-all disabled:opacity-50 uppercase tracking-widest text-xs shrink-0 cursor-pointer"
              >
                Cancel Meeting
              </button>
            )}
            {selectedMeeting && isMeetingCompleted(selectedMeeting) ? (
              <button
                type="button"
                onClick={() => setPendingSaveAction({ completeRequested: tempStatus === 'COMPLETED' })}
                disabled={isSubmitting}
                className="flex-1 py-3.5 sm:py-4 bg-emerald-600 hover:bg-emerald-500 text-white rounded-[12px] font-bold transition-all disabled:opacity-50 flex items-center justify-center gap-2 uppercase tracking-widest text-xs cursor-pointer shadow-lg shadow-emerald-600/20"
              >
                {isSubmitting ? <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : (
                  <>
                    <Save size={14} />
                    <span>Save Changes</span>
                  </>
                )}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setPendingSaveAction({ completeRequested: false })}
                  disabled={isSubmitting}
                  className="flex-1 py-3.5 sm:py-4 bg-[#151C2E] hover:bg-[#1C2538] text-white border border-white/10 rounded-[12px] font-bold transition-all disabled:opacity-50 flex items-center justify-center gap-2 uppercase tracking-widest text-xs cursor-pointer"
                >
                  {isSubmitting ? <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : 'Save Progress'}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingSaveAction({ completeRequested: true })}
                  disabled={isSubmitting}
                  className="flex-1 py-3.5 sm:py-4 bg-primary text-white rounded-[12px] font-bold hover:bg-primary/90 transition-all disabled:opacity-50 flex items-center justify-center gap-2 uppercase tracking-widest text-xs cursor-pointer shadow-lg shadow-primary/20"
                >
                  {isSubmitting ? <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : 'Submit & Complete'}
                </button>
              </>
            )}
          </div>
        </div>
      </Modal>

      {/* Master Admin Meeting Details Modal */}
      <Modal
        isOpen={isMeetingDetailsModalOpen}
        onClose={() => setIsMeetingDetailsModalOpen(false)}
        title="Meeting Member Details"
      >
        <div className="space-y-6">
          <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 flex items-center justify-between">
            <div>
              <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Chapter</p>
              <p className="text-sm font-bold text-white">
                {detailsMeeting ? getChapterName(detailsMeeting) : 'Unknown Chapter'}
              </p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Meeting Date</p>
              <p className="text-sm font-bold text-white">
                {detailsMeeting && format(new Date(detailsMeeting.date), 'dd MMM yyyy')}
              </p>
            </div>
          </div>

          <div className="flex flex-col divide-y divide-white/5 bg-[#111827] rounded-[16px] border border-white/5 overflow-hidden">
            {members
              .filter(m => !isExcludedAdminMember(m, Object.values(chaptersMap)) && (m.adminId === detailsMeeting?.adminId || (detailsMeeting?.chapter_id && String(m.chapter_id || '') === String(detailsMeeting.chapter_id))))
              .map((member) => {
              const status = (member.id ? detailsMeeting?.attendance?.[member.id] : undefined) ?? detailsMeeting?.attendance?.[member.uid];
              const amount = (member.id ? detailsMeeting?.amountCollected?.[member.id] : undefined) ?? detailsMeeting?.amountCollected?.[member.uid] ?? 0;
              const displayObj = getAttendanceDisplay(status);
              const { companyName, businessCategory } = resolveMemberCompanyAndCategory(member);
              
              return (
                <div key={member.id || member.uid} className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 sm:p-4 gap-3 hover:bg-[#1C2538] transition-colors group">
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar src={member.photoURL} name={member.name || member.displayName || 'Member'} size="w-8 h-8" className="rounded-xl" fallbackClassName="rounded-xl text-xs" />
                    <div className="flex-1 min-w-0">
                      <p className="text-[13px] sm:text-sm font-bold text-white truncate">{member.name || member.displayName || 'Unnamed Member'}</p>
                      <p className="text-[11px] text-neutral-300 font-medium truncate mt-0.5">
                        <strong className="text-white">Company:</strong> {companyName} &bull; <strong className="text-neutral-400">Category:</strong> {businessCategory}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between sm:justify-end gap-3 sm:gap-4 w-full sm:w-auto ml-11 sm:ml-0">
                    <span className={cn("px-2 py-0.5 rounded-lg text-[9px] font-bold uppercase tracking-widest border shrink-0", displayObj.color)}>
                      {displayObj.label}
                    </span>
                    <p className="text-xs font-bold text-white whitespace-nowrap">₹{amount.toLocaleString()}</p>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="p-4 bg-emerald-500/10 rounded-[16px] border border-emerald-500/20 flex items-center justify-between">
            <div>
              <span className="text-sm font-bold text-emerald-400 block">Total Collected</span>
              <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider mt-0.5 block">
                UPI: ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalUpi.toLocaleString()} &bull; Cash: ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalCash.toLocaleString()} &bull; Wallet: ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalWallet.toLocaleString()}
              </span>
            </div>
            <span className="text-lg font-bold text-emerald-400">
              ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalCollected.toLocaleString()}
            </span>
          </div>
        </div>
      </Modal>

      {/* Attendance Details Modal */}
      <Modal
        isOpen={isAttendanceDetailsOpen}
        onClose={() => setIsAttendanceDetailsOpen(false)}
        title="Attendance Details"
      >
        <div className="space-y-4">
          <div className="divide-y divide-white/5">
            {members
              .filter(m => !isExcludedAdminMember(m, Object.values(chaptersMap)) && (m.adminId === detailsMeeting?.adminId || (detailsMeeting?.chapter_id && String(m.chapter_id || '') === String(detailsMeeting.chapter_id))))
              .map((member) => {
              const status = (member.id ? detailsMeeting?.attendance?.[member.id] : undefined) ?? detailsMeeting?.attendance?.[member.uid];
              return (
                <div key={member.id || member.uid} className="py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Avatar src={member.photoURL} name={member.name || member.displayName || 'Member'} size="w-8 h-8" className="rounded-lg" fallbackClassName="rounded-lg text-xs" />
                    <p className="text-sm font-bold text-white">{member.name || member.displayName || 'Unnamed Member'}</p>
                  </div>
                  {(() => {
                    const displayObj = getAttendanceDisplay(status);
                    return (
                      <span className={cn("px-2 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest border", displayObj.color)}>
                        {displayObj.label}
                      </span>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        </div>
      </Modal>

      {/* Amount Details Modal */}
      <Modal
        isOpen={isAmountDetailsOpen}
        onClose={() => setIsAmountDetailsOpen(false)}
        title="Amount Collection Details"
      >
        <div className="space-y-4">
          <div className="divide-y divide-white/5">
            {members
              .filter(m => !isExcludedAdminMember(m, Object.values(chaptersMap)) && (m.adminId === detailsMeeting?.adminId || (detailsMeeting?.chapter_id && String(m.chapter_id || '') === String(detailsMeeting.chapter_id))))
              .map((member) => {
              const amount = (member.id ? detailsMeeting?.amountCollected?.[member.id] : undefined) ?? detailsMeeting?.amountCollected?.[member.uid] ?? 0;
              return (
                <div key={member.id || member.uid} className="py-3 flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Avatar src={member.photoURL} name={member.name || member.displayName || 'Member'} size="w-8 h-8" className="rounded-lg" fallbackClassName="rounded-lg text-xs" />
                    <p className="text-sm font-bold text-white">{member.name || member.displayName || 'Unnamed Member'}</p>
                  </div>
                  <span className="text-sm font-bold text-white">₹{Number(amount).toLocaleString()}</span>
                </div>
              );
            })}
          </div>
          <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 flex items-center justify-between">
            <div>
              <span className="text-sm font-bold text-neutral-400 block">Total Collected</span>
              <span className="text-[10px] font-bold text-neutral-500 uppercase tracking-wider mt-0.5 block">
                UPI: ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalUpi.toLocaleString()} &bull; Cash: ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalCash.toLocaleString()} &bull; Wallet: ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalWallet.toLocaleString()}
              </span>
            </div>
            <span className="text-lg font-bold text-white">
              ₹{getSavedMeetingPaymentTotals(detailsMeeting).totalCollected.toLocaleString()}
            </span>
          </div>
        </div>
      </Modal>

      {/* Notes Modal */}
      <Modal
        isOpen={isNotesModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsNotesModalOpen(false);
            setError(null);
            setSuccess(null);
          }
        }}
        title="Meeting Notes"
      >
        <div className="space-y-6">
          {error && (
            <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
              <AlertCircle size={18} />
              {error}
            </div>
          )}
          {success && (
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
              <CheckCircle2 size={18} />
              {success}
            </div>
          )}
          <div className="space-y-2">
            <label className="text-sm font-bold text-neutral-400">Notes & Key Points</label>
            <textarea
              value={tempNotes}
              onChange={(e) => setTempNotes(e.target.value)}
              placeholder="Enter meeting notes, discussion points, takeaways..."
              rows={8}
              className="w-full px-4 py-3 rounded-[16px] border border-white/5 bg-[#151C2E] text-white placeholder-neutral-500 focus:ring-2 focus:ring-indigo-500 outline-none transition-all resize-none text-sm"
            />
          </div>

          <div className="flex gap-3 pt-4">
            <button
              onClick={() => setIsNotesModalOpen(false)}
              className="flex-1 px-6 py-3 bg-[#151C2E] text-white border border-white/5 rounded-[12px] font-bold hover:bg-[#1C2538] transition-all"
            >
              Cancel
            </button>
            <button
              onClick={handleSaveNotes}
              disabled={isSubmitting}
              className="flex-1 px-6 py-3 bg-primary text-white rounded-[12px] font-bold hover:bg-primary/90 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isSubmitting ? <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-b-2 border-white"></div> : <Save size={20} />}
              Save Notes
            </button>
          </div>
        </div>
      </Modal>

      {/* Default Meeting Setup Modal */}
      <Modal
        isOpen={isDefaultSetupOpen}
        onClose={() => {
          setIsDefaultSetupOpen(false);
          setError(null);
          setSuccess(null);
        }}
        title="Default Meeting Setup"
      >
        <form onSubmit={handleUpdateDefaultSetup} className="space-y-6">
          {error && (
            <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-[12px] flex items-center gap-3 text-red-400 text-sm">
              <AlertCircle size={18} className="shrink-0" />
              <p>{error}</p>
            </div>
          )}

          {success && (
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-[12px] flex items-center gap-3 text-emerald-400 text-sm">
              <CheckCircle2 size={18} className="shrink-0" />
              <p>{success}</p>
            </div>
          )}

          {/* Admin Info Header */}
          {(isChapterAdmin) && (
            <div className="p-4 bg-emerald-500/10 rounded-[16px] border border-emerald-500/20 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-[#151C2E] rounded-[12px] flex items-center justify-center text-emerald-400 border border-emerald-500/20 shadow-sm">
                  <Shield size={20} />
                </div>
                <div>
                  <p className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Admin</p>
                  <p className="text-sm font-bold text-white">
                    {isChapterAdmin ? profile?.name : (adminAdmins.find(a => a.uid === defaultSetupData.adminId)?.name || 'Assigned Admin')}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-4">
            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Meeting Frequency</label>
              <div className="grid grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => setDefaultSetupData({ ...defaultSetupData, frequency: 'Weekly' })}
                  className={cn(
                    "py-3 rounded-[12px] border font-bold transition-all",
                    defaultSetupData.frequency === 'Weekly' 
                      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400" 
                      : "bg-[#151C2E] border-white/5 text-neutral-400 hover:bg-[#1C2538]"
                  )}
                >
                  Weekly
                </button>
                <button
                  type="button"
                  onClick={() => setDefaultSetupData({ ...defaultSetupData, frequency: 'Monthly' })}
                  className={cn(
                    "py-3 rounded-[12px] border font-bold transition-all",
                    defaultSetupData.frequency === 'Monthly' 
                      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400" 
                      : "bg-[#151C2E] border-white/5 text-neutral-400 hover:bg-[#1C2538]"
                  )}
                >
                  Monthly
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {defaultSetupData.frequency === 'Weekly' ? (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Meeting Day</label>
                  <select
                    required
                    value={defaultSetupData.day}
                    onChange={(e) => setDefaultSetupData({ ...defaultSetupData, day: e.target.value })}
                    className="w-full px-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                  >
                    {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(day => (
                      <option key={day} value={day} className="bg-[#111827] text-white">{day}</option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Date of Month</label>
                  <select
                    required
                    value={defaultSetupData.date}
                    onChange={(e) => setDefaultSetupData({ ...defaultSetupData, date: parseInt(e.target.value) })}
                    className="w-full px-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                  >
                    {Array.from({ length: 31 }, (_, i) => i + 1).map(date => (
                      <option key={date} value={date} className="bg-[#111827] text-white">{date}{date === 1 ? 'st' : date === 2 ? 'nd' : date === 3 ? 'rd' : 'th'}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="space-y-2">
                <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Meeting Time</label>
                {(() => {
                  const { time: timePart, ampm: ampmPart } = parseTo12hParts(defaultSetupData.time);
                  const [selectedHour, selectedMinute] = timePart.split(':');
                  const hoursList = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
                  const minutesList = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
                  
                  const handleTimeUpdate = (hour: string, minute: string, ampm: 'AM' | 'PM') => {
                    setDefaultSetupData({ ...defaultSetupData, time: `${hour}:${minute} ${ampm}` });
                  };

                  return (
                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={selectedHour}
                        onChange={(e) => handleTimeUpdate(e.target.value, selectedMinute || '00', ampmPart || 'AM')}
                        className="w-full px-3 py-3 rounded-[12px] border border-white/5 outline-none focus:ring-2 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-sm"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">HH</option>
                        {hoursList.map(h => (
                          <option key={h} value={h} className="bg-[#111827] text-white">{h}</option>
                        ))}
                      </select>
                      <select
                        value={selectedMinute}
                        onChange={(e) => handleTimeUpdate(selectedHour || '07', e.target.value, ampmPart || 'AM')}
                        className="w-full px-3 py-3 rounded-[12px] border border-white/5 outline-none focus:ring-2 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-sm"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">MM</option>
                        {minutesList.map(m => (
                          <option key={m} value={m} className="bg-[#111827] text-white">{m}</option>
                        ))}
                      </select>
                      <select
                        value={ampmPart}
                        onChange={(e) => handleTimeUpdate(selectedHour || '07', selectedMinute || '00', e.target.value as 'AM' | 'PM')}
                        className="w-full px-3 py-3 rounded-[12px] border border-white/5 outline-none focus:ring-2 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-sm"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">--</option>
                        <option value="AM" className="bg-[#111827] text-white">AM</option>
                        <option value="PM" className="bg-[#111827] text-white">PM</option>
                      </select>
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Venue / Location</label>
              <div className="relative">
                <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-500" size={18} />
                <input
                  required
                  type="text"
                  placeholder="Enter meeting venue"
                  value={defaultSetupData.location}
                  onChange={(e) => setDefaultSetupData({ ...defaultSetupData, location: e.target.value })}
                  className="w-full pl-12 pr-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white placeholder-neutral-500 focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Meeting Amount (₹)</label>
              <div className="relative">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-500 font-bold text-sm">₹</span>
                <input
                  type="number"
                  min="0"
                  placeholder="Enter default meeting amount (e.g. 500)"
                  value={defaultSetupData.meetingAmount}
                  onChange={(e) => setDefaultSetupData({ ...defaultSetupData, meetingAmount: e.target.value })}
                  className="w-full pl-10 pr-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white placeholder-neutral-500 focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>
            </div>
          </div>

          <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-[#111827] border border-white/5 rounded-[12px] flex items-center justify-center text-emerald-400 shadow-sm">
                <Calendar size={20} />
              </div>
              <div>
                <p className="text-sm font-bold text-white">Enable Recurring Meetings</p>
                <p className="text-xs text-neutral-400">Automatically schedule meetings {defaultSetupData.frequency.toLowerCase()}</p>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input 
                type="checkbox" 
                className="sr-only peer"
                checked={defaultSetupData.enabled}
                onChange={(e) => setDefaultSetupData({ ...defaultSetupData, enabled: e.target.checked })}
              />
              <div className="w-11 h-6 bg-[#111827] border border-white/5 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
            </label>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-4 bg-emerald-600 text-white rounded-[12px] font-bold hover:bg-emerald-700 transition-all shadow-lg shadow-emerald-500/10 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {isSubmitting ? (
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <>
                <Save size={20} />
                Save Default Setup
              </>
            )}
          </button>
        </form>
      </Modal>

      {/* Schedule Meeting Modal */}
      <Modal
        isOpen={isScheduleModalOpen}
        onClose={() => {
          setIsScheduleModalOpen(false);
          setError(null);
          setSuccess(null);
        }}
        title="Schedule New Meeting"
      >
        <form onSubmit={handleScheduleMeeting} className="space-y-6">
          {error && (
            <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-[12px] flex items-center gap-3 text-red-400 text-sm">
              <AlertCircle size={18} className="shrink-0" />
              <p>{error}</p>
            </div>
          )}

          {success && (
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-[12px] flex items-center gap-3 text-emerald-400 text-sm">
              <CheckCircle2 size={18} className="shrink-0" />
              <p>{success}</p>
            </div>
          )}

          {/* Admin Info Header */}
          {(isChapterAdmin) && (
            <div className="p-4 bg-emerald-500/10 rounded-[16px] border border-emerald-500/20 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-[#151C2E] rounded-[12px] flex items-center justify-center text-emerald-400 border border-emerald-500/20 shadow-sm">
                  <Shield size={20} />
                </div>
                <div>
                  <p className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Admin</p>
                  <p className="text-sm font-bold text-white">
                    {isChapterAdmin ? profile?.name : (adminAdmins.find(a => a.uid === scheduleData.adminId)?.name || 'Assigned Admin')}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Date</label>
              <input
                required
                type="date"
                value={scheduleData.date}
                onChange={(e) => setScheduleData({ ...scheduleData, date: e.target.value })}
                className="w-full px-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white focus:ring-2 focus:ring-emerald-500 outline-none"
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Time</label>
              {(() => {
                const { time: timePart, ampm: ampmPart } = parseTo12hParts(scheduleData.time);
                const [selectedHour, selectedMinute] = timePart.split(':');
                const hoursList = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
                const minutesList = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
                
                const handleTimeUpdate = (hour: string, minute: string, ampm: 'AM' | 'PM') => {
                  setScheduleData({ ...scheduleData, time: `${hour}:${minute} ${ampm}` });
                };

                return (
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={selectedHour}
                      onChange={(e) => handleTimeUpdate(e.target.value, selectedMinute || '00', (ampmPart as 'AM' | 'PM') || 'AM')}
                      className="w-full px-3 py-3 rounded-[12px] border border-white/5 outline-none focus:ring-2 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-sm"
                    >
                      <option value="" disabled className="bg-[#111827] text-white">HH</option>
                      {hoursList.map(h => (
                        <option key={h} value={h} className="bg-[#111827] text-white">{h}</option>
                      ))}
                    </select>
                    <select
                      value={selectedMinute}
                      onChange={(e) => handleTimeUpdate(selectedHour || '07', e.target.value, (ampmPart as 'AM' | 'PM') || 'AM')}
                      className="w-full px-3 py-3 rounded-[12px] border border-white/5 outline-none focus:ring-2 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-sm"
                    >
                      <option value="" disabled className="bg-[#111827] text-white">MM</option>
                      {minutesList.map(m => (
                        <option key={m} value={m} className="bg-[#111827] text-white">{m}</option>
                      ))}
                    </select>
                    <select
                      value={ampmPart}
                      onChange={(e) => handleTimeUpdate(selectedHour || '07', selectedMinute || '00', e.target.value as 'AM' | 'PM')}
                      className="w-full px-3 py-3 rounded-[12px] border border-white/5 outline-none focus:ring-2 focus:ring-emerald-500 font-bold bg-[#151C2E] text-white text-sm"
                    >
                      <option value="" disabled className="bg-[#111827] text-white">--</option>
                      <option value="AM" className="bg-[#111827] text-white">AM</option>
                      <option value="PM" className="bg-[#111827] text-white">PM</option>
                    </select>
                  </div>
                );
              })()}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Location</label>
            <div className="relative">
              <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-500" size={18} />
              <input
                required
                type="text"
                placeholder="Enter meeting venue"
                value={scheduleData.location}
                onChange={(e) => setScheduleData({ ...scheduleData, location: e.target.value })}
                className="w-full pl-12 pr-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white placeholder-neutral-500 focus:ring-2 focus:ring-emerald-500 outline-none"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Meeting Amount (₹)</label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-500 font-bold text-sm">₹</span>
              <input
                type="number"
                min="0"
                placeholder="Enter meeting amount (e.g. 500)"
                value={scheduleData.meetingAmount}
                onChange={(e) => setScheduleData({ ...scheduleData, meetingAmount: e.target.value })}
                className="w-full pl-10 pr-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white placeholder-neutral-500 focus:ring-2 focus:ring-emerald-500 outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-4 bg-emerald-600 text-white rounded-[12px] font-bold hover:bg-emerald-700 transition-all shadow-lg shadow-emerald-500/10 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {isSubmitting ? (
              <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <>
                <Calendar size={20} />
                Schedule Meeting
              </>
            )}
          </button>
        </form>
      </Modal>

      {/* My Attendance History Modal */}
      <Modal
        isOpen={isMemberHistoryModalOpen}
        onClose={() => setIsMemberHistoryModalOpen(false)}
        title="My Attendance History"
      >
        <div className="space-y-6">
          <div className="bg-emerald-500/10 rounded-[12px] p-4 border border-emerald-500/20">
            <p className="text-xs text-emerald-400 font-medium leading-relaxed">
              Detailed attendance data for <strong>{profile?.name || profile?.displayName}</strong>.
            </p>
          </div>

          <div className="flex flex-col divide-y divide-white/5 border border-white/5 rounded-[16px] bg-[#111827] overflow-hidden">
            {completedMeetings.length > 0 ? (
              completedMeetings.map((meeting) => {
                const amount = (profile?.id ? meeting.amountCollected?.[profile.id] : undefined) ?? (profile?.uid ? meeting.amountCollected?.[profile.uid] : undefined) ?? 0;
                const chapterName = getChapterName(meeting);
                
                return (
                  <div key={meeting.id} className="flex flex-col p-4 gap-3 hover:bg-[#1C2538] transition-colors group">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-[13px] sm:text-sm font-bold text-white truncate">
                          {formatMeetingDateDisplay(meeting.date, meeting.time, 'standard')} &middot; {formatTime12h(meeting.time || '07:30')}
                        </p>
                        <p className="text-[10px] sm:text-[11px] font-semibold text-neutral-400 mt-0.5 truncate uppercase tracking-wider">
                          {chapterName}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        {(() => {
                          const displayObj = getUserAttendanceBadge(meeting, profile?.uid || profile?.id);
                          return (
                            <span className={cn(
                              "inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border",
                              displayObj.color
                            )}>
                              {displayObj.label}
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                    
                    <div className="flex items-center justify-between text-[11px] sm:text-xs">
                      <div className="flex items-center gap-1.5 text-neutral-400 font-medium truncate max-w-[200px]" title={meeting.location}>
                        <MapPin size={12} className="shrink-0" />
                        <span className="truncate">{meeting.location || 'Meeting Venue'}</span>
                      </div>
                      <div className="font-bold text-white bg-white/5 px-2.5 py-1 rounded-lg">
                        ₹{amount.toLocaleString()}
                      </div>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="py-12 text-center">
                <div className="w-12 h-12 bg-[#151C2E] rounded-full flex items-center justify-center text-neutral-400 border border-white/5 mx-auto mb-3">
                  <Calendar size={24} />
                </div>
                <p className="text-sm font-bold text-neutral-400">No records found</p>
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* Attendance Report Modal (Master Admin & View-Only Report) */}
      <Modal
        isOpen={isAttendanceReportOpen}
        onClose={() => {
          setIsAttendanceReportOpen(false);
          setReportMeeting(null);
        }}
        title="Meeting Attendance Report"
      >
        {reportMeeting ? (
          !canUserViewReport(reportMeeting) ? (
            <div className="p-6 text-center bg-red-500/10 border border-red-500/20 rounded-[16px] text-red-400 font-bold text-sm">
              Access Denied: Only the Chapter Admin for this chapter or Master Admin can view the meeting report.
            </div>
          ) : (
          <div className="space-y-6 max-h-[80vh] overflow-y-auto pr-1">
            {/* Meeting Header Details */}
            <div className="bg-[#151C2E] p-4 rounded-[16px] border border-white/5 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-3 py-1 bg-primary/10 text-primary border border-primary/20 rounded-full text-xs font-bold uppercase tracking-wider flex items-center gap-1.5">
                    <Building size={14} />
                    {getChapterName(reportMeeting)}
                  </span>
                  {(() => {
                    const statusObj = getMeetingStatus(reportMeeting);
                    return (
                      <span className={cn("px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border", statusObj.color)}>
                        {statusObj.label}
                      </span>
                    );
                  })()}
                </div>
                <ReportExportMenu getPayload={buildAttendanceReportExportPayload} variant="dark" mode="buttons" />
              </div>

              <h2 className="text-lg font-bold text-white uppercase tracking-tight">
                {getChapterName(reportMeeting)} Meeting
              </h2>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-neutral-300">
                <div className="flex items-center gap-2">
                  <Calendar size={14} className="text-primary shrink-0" />
                  <span>Date: <strong className="text-white">{formatMeetingDateDisplay(reportMeeting.date, reportMeeting.time, 'full')}</strong></span>
                </div>
                <div className="flex items-center gap-2">
                  <Clock size={14} className="text-primary shrink-0" />
                  <span>Time: <strong className="text-white">{formatTime12h(reportMeeting.time || '07:30')}</strong></span>
                </div>
                <div className="flex items-center gap-2">
                  <MapPin size={14} className="text-primary shrink-0" />
                  <span>Venue: <strong className="text-white">{reportMeeting.location || 'N/A'}</strong></span>
                </div>
                <div className="flex items-center gap-2">
                  <Users size={14} className="text-primary shrink-0" />
                  <span>Scheduled By: <strong className="text-white">{getScheduledByName(reportMeeting)}</strong></span>
                </div>
              </div>
            </div>

            {/* Attendance Summary Stat Cards */}
            {renderMeetingSummary(reportMeeting, reportGuests)}

            {/* Member Roster Table */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                <Users size={14} className="text-primary" />
                Member Attendance Roster
              </h3>
              <div className="flex flex-col divide-y divide-white/5 border border-white/5 rounded-[12px] bg-[#151C2E] overflow-hidden">
                {(() => {
                  const meetingChapId = reportMeeting.chapter_id || (reportMeeting as any).chapterId || (reportMeeting.adminId ? usersMap[reportMeeting.adminId]?.chapter_id : null);
                  const allChaptersList = Object.values(chaptersMap);
                  const members = allUsers.filter(
                    u => !isExcludedAdminMember(u, allChaptersList) && meetingChapId && String(u.chapter_id || '') === String(meetingChapId)
                  );
                  
                  if (members.length === 0) {
                    return (
                      <div className="py-6 text-center text-xs text-neutral-400 font-medium">
                        No member records found for this chapter.
                      </div>
                    );
                  }
                  
                  return members.map(m => {
                    const rawStatus = (m.id ? reportMeeting.attendance?.[m.id] : undefined) ?? (m.uid ? reportMeeting.attendance?.[m.uid] : undefined);
                    const displayStatus = getAttendanceDisplay(rawStatus);
                    const fee = (m.id ? reportMeeting.amountCollected?.[m.id] : undefined) ?? (m.uid ? reportMeeting.amountCollected?.[m.uid] : undefined) ?? 0;
                    const { companyName, businessCategory } = resolveMemberCompanyAndCategory(m);
                    
                    const roleLabel = getMemberPositionLabel(m);
                    
                    return (
                      <div key={m.id || m.uid} className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 sm:p-4 gap-3 hover:bg-[#1C2538] transition-colors group">
                        <div className="flex-1 min-w-0">
                          <h4 className="text-[13px] sm:text-sm font-bold text-white truncate group-hover:text-primary transition-colors">
                            {m.name || m.displayName || 'Unnamed Member'}
                          </h4>
                          <div className="flex items-center gap-2 flex-wrap text-[11px] text-neutral-300 font-medium mt-0.5">
                            {roleLabel && (
                              <>
                                <span className="text-primary font-bold uppercase tracking-wider">{roleLabel}</span>
                                <span>&bull;</span>
                              </>
                            )}
                            <span className="text-white font-semibold">Company: {companyName}</span>
                            <span>&bull;</span>
                            <span className="text-neutral-400">Category: {businessCategory}</span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between sm:justify-end gap-3 sm:gap-5 w-full sm:w-auto">
                          <span className={cn("px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider border inline-flex shrink-0", displayStatus.color)}>
                            {displayStatus.label}
                          </span>
                          <span className="text-[13px] font-bold text-white whitespace-nowrap">
                            ₹{Number(fee).toLocaleString()}
                          </span>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>

            {/* Guest Attendees Section */}
            {reportGuests.length > 0 && (
              <div className="space-y-2 pt-2">
                <h3 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                  <UserPlus size={14} className="text-secondary" />
                  Guest Attendees ({reportGuests.length})
                </h3>
                <div className="flex flex-col divide-y divide-white/5 border border-white/5 rounded-[12px] bg-[#151C2E] overflow-hidden">
                  {reportGuests.map(g => (
                    <div key={g.id || g.uid} className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 sm:p-4 gap-3 hover:bg-[#1C2538] transition-colors group">
                      <div className="flex-1 min-w-0">
                        <h4 className="text-[13px] sm:text-sm font-bold text-white truncate group-hover:text-secondary transition-colors">
                          {g.guest_name || g.name || 'Guest'}
                        </h4>
                        <p className="text-[10px] sm:text-[11px] text-neutral-400 font-semibold mt-0.5 truncate uppercase tracking-wider">
                          Guest &bull; {g.attendance_status || g.status || 'Pending'}
                        </p>
                      </div>
                      <div className="flex items-center justify-start sm:justify-end gap-2 w-full sm:w-auto mt-1 sm:mt-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-neutral-300 font-medium whitespace-nowrap">
                            {g.guest_phone || g.guest_whatsapp || g.mobile || g.phone || 'N/A'}
                          </span>
                          {(g.guest_phone || g.guest_whatsapp || g.mobile || g.phone) && (
                            <a href={`tel:${g.guest_phone || g.guest_whatsapp || g.mobile || g.phone}`} className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center hover:bg-primary hover:text-white transition-colors" title="Call Guest">
                              <PhoneCall size={12} />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(() => {
              const rNotes = (reportMeeting as any)?.memberNotes || (reportMeeting as any)?.member_notes || {};
              const rMeta = extractMeetingPaymentMeta(rNotes);
              const hasStructured = hasAnyPaymentMeta(rMeta);
              const legacyPd = String(rNotes.__paymentDetails || rNotes.__payment_details || '').trim();
              if (!hasStructured && !legacyPd) return null;
              return (
                <div className="p-4 bg-[#151C2E] rounded-[12px] border border-white/5 space-y-2">
                  <h4 className="text-xs font-bold text-neutral-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Receipt size={13} className="text-emerald-400" />
                    <span>Payment Details / Reference</span>
                  </h4>
                  {hasStructured ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {rMeta.receiptNumber && (
                        <div>
                          <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">Receipt Number</span>
                          <span className="text-neutral-100 font-semibold break-words">{rMeta.receiptNumber}</span>
                        </div>
                      )}
                      {rMeta.upiTransactionId && (
                        <div>
                          <span className="text-[10px] font-bold text-blue-400 uppercase tracking-wider block">UPI Transaction ID / Ref</span>
                          <span className="text-neutral-100 font-semibold break-words">{rMeta.upiTransactionId}</span>
                        </div>
                      )}
                      {rMeta.upiPaymentNote && (
                        <div>
                          <span className="text-[10px] font-bold text-blue-400 uppercase tracking-wider block">UPI Payment Note</span>
                          <span className="text-neutral-200 break-words">{rMeta.upiPaymentNote}</span>
                        </div>
                      )}
                      {rMeta.cashHandoverDetails && (
                        <div>
                          <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider block">Cash Handover Details</span>
                          <span className="text-neutral-200 break-words">{rMeta.cashHandoverDetails}</span>
                        </div>
                      )}
                      {rMeta.otherPaymentReferences && (
                        <div className="sm:col-span-2">
                          <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">Other Payment References</span>
                          <span className="text-neutral-200 break-words">{rMeta.otherPaymentReferences}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-neutral-200 whitespace-pre-wrap leading-relaxed">{legacyPd}</p>
                  )}
                </div>
              );
            })()}

            {(reportMeeting.notes || (reportMeeting as any)?.memberNotes?.__meetingRemarks || (reportMeeting as any)?.member_notes?.__meetingRemarks) && (
              <div className="p-4 bg-[#151C2E] rounded-[12px] border border-white/5 space-y-1">
                <h4 className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Meeting Notes / Remarks</h4>
                <p className="text-xs text-neutral-200 whitespace-pre-wrap leading-relaxed break-words">
                  {reportMeeting.notes || String((reportMeeting as any)?.memberNotes?.__meetingRemarks || (reportMeeting as any)?.member_notes?.__meetingRemarks || '')}
                </p>
              </div>
            )}

            {canUserUpdateMeeting(reportMeeting) && (
              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setIsAttendanceReportOpen(false);
                    handleOpenUpdateMeetingModal(reportMeeting);
                  }}
                  className="w-full sm:w-auto px-5 py-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-[12px] font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer"
                >
                  <Pencil size={14} />
                  Edit Meeting
                </button>
              </div>
            )}
          </div>
          )
        ) : (
          <div className="p-8 text-center text-neutral-400 text-xs font-medium">
            Loading attendance report data...
          </div>
        )}
      </Modal>

      {/* Read-Only Meeting Details Modal for Members */}
      <Modal
        isOpen={isReadOnlyModalOpen}
        onClose={() => {
          setIsReadOnlyModalOpen(false);
          setReadOnlyMeeting(null);
        }}
        title="MEETING DETAILS"
      >
        {readOnlyMeeting && (() => {
          const meetingChapId = readOnlyMeeting.chapter_id || (readOnlyMeeting as any).chapterId || (readOnlyMeeting.adminId ? usersMap[readOnlyMeeting.adminId]?.chapter_id : null);
          const chapterObj = meetingChapId ? chaptersMap[meetingChapId] : null;
          const scheduledBy = chapterObj?.name || chapterObj?.chapter_name || chapterObj?.title || getChapterName(readOnlyMeeting);
          const chapterMembers = allUsers.filter(u => !isExcludedAdminMember(u, Object.values(chaptersMap)) && meetingChapId && String(u.chapter_id || (u as any)?.chapterId).trim() === String(meetingChapId).trim());

          return (
            <div className="space-y-5">
              <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Meeting Title:</span>
                  <span className="font-bold text-white text-sm">{readOnlyMeeting.title || readOnlyMeeting.topic || 'Weekly Chapter Meeting'}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Scheduled By:</span>
                  <span className="font-bold text-primary text-xs">{scheduledBy}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Meeting Date:</span>
                  <span className="font-bold text-white text-xs">{readOnlyMeeting.date ? formatMeetingDateDisplay(readOnlyMeeting.date, readOnlyMeeting.time, 'full') : 'N/A'}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Meeting Time:</span>
                  <span className="font-bold text-white text-xs">{readOnlyMeeting.time ? formatTime12h(readOnlyMeeting.time) : 'N/A'}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Meeting Location:</span>
                  <span className="font-bold text-white text-xs">{readOnlyMeeting.location || 'Meeting Venue'}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Status:</span>
                  <span className={cn(
                    "px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider border",
                    isMeetingDone(readOnlyMeeting) ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20" :
                    readOnlyMeeting.isCancelled ? "bg-red-500/10 text-red-400 border-red-500/20" :
                    isMeetingPending(readOnlyMeeting) ? "bg-amber-500/10 text-amber-400 border-amber-500/20 font-black" :
                    "bg-blue-500/10 text-blue-400 border-blue-500/20"
                  )}>
                    {isMeetingDone(readOnlyMeeting) ? 'Completed' : readOnlyMeeting.isCancelled ? 'Cancelled' : isMeetingPending(readOnlyMeeting) ? 'Pending' : 'Upcoming'}
                  </span>
                </div>
              </div>

              {isMeetingDone(readOnlyMeeting) && renderMeetingSummary(readOnlyMeeting, readOnlyGuests)}



              {(readOnlyMeeting.description || readOnlyMeeting.notes || (readOnlyMeeting as any)?.memberNotes?.__meetingRemarks || (readOnlyMeeting as any)?.member_notes?.__meetingRemarks) && (
                <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 space-y-1.5">
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Description / Remarks</p>
                  <p className="text-xs text-neutral-300 font-medium leading-relaxed whitespace-pre-wrap break-words">
                    {readOnlyMeeting.description || readOnlyMeeting.notes || String((readOnlyMeeting as any)?.memberNotes?.__meetingRemarks || (readOnlyMeeting as any)?.member_notes?.__meetingRemarks || '')}
                  </p>
                </div>
              )}

              {readOnlyMeeting.fee && (
                <div className="p-4 bg-emerald-500/10 rounded-[16px] border border-emerald-500/20 flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Meeting Fee</span>
                  <span className="text-base font-extrabold text-white">₹{readOnlyMeeting.fee}</span>
                </div>
              )}

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsReadOnlyModalOpen(false);
                    setReadOnlyMeeting(null);
                  }}
                  className="w-full py-3 bg-[#151C2E] hover:bg-[#1C2538] text-white border border-white/10 rounded-[12px] font-bold text-xs uppercase tracking-wider transition-all cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Cancel Meeting Confirmation Modal */}
      <Modal
        isOpen={isCancelConfirmOpen}
        onClose={() => {
          if (!isSubmitting) setIsCancelConfirmOpen(false);
        }}
        title="Cancel Meeting"
      >
        <div className="space-y-6">
          <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-[14px] flex items-center gap-3 text-red-400">
            <AlertCircle size={20} className="shrink-0" />
            <p className="text-sm font-semibold">
              Are you sure you want to cancel this meeting?
            </p>
          </div>

          <p className="text-xs text-neutral-400">
            This meeting will be marked as CANCELLED and moved to Meeting History. This record will remain preserved in the system.
          </p>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setIsCancelConfirmOpen(false)}
              className="px-4 py-2.5 rounded-[12px] bg-[#151C2E] hover:bg-[#1C2538] text-neutral-300 font-bold text-xs uppercase tracking-wider transition-colors cursor-pointer"
            >
              CANCEL
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={executeCancelMeeting}
              className="px-4 py-2.5 rounded-[12px] bg-red-600 hover:bg-red-500 text-white font-bold text-xs uppercase tracking-wider transition-colors flex items-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                'CONFIRM CANCELLATION'
              )}
            </button>
          </div>
        </div>
      </Modal>

      {/* Confirm Save Meeting Changes Modal */}
      <Modal
        isOpen={pendingSaveAction !== null}
        onClose={() => {
          if (!isSubmitting) setPendingSaveAction(null);
        }}
        title={pendingSaveAction?.completeRequested && selectedMeeting && !isMeetingCompleted(selectedMeeting) ? 'Confirm Complete Meeting' : 'Confirm Save Changes'}
      >
        <div className="space-y-5">
          <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-[14px] flex items-start gap-3 text-emerald-300">
            <Info size={18} className="shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm font-medium leading-relaxed">
              This will update the existing meeting record and automatically recalculate attendance, payments, wallet balances, and reports. No duplicate meeting will be created.
            </div>
          </div>

          <div className="bg-[#151C2E] rounded-[14px] border border-white/5 p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">Date</span>
              <span className="text-white font-bold text-right">{tempDate ? formatMeetingDateDisplay(tempDate, tempTime, 'short') : '—'}</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">Location</span>
              <span className="text-white font-bold text-right break-words max-w-[65%]">{tempLocation || '—'}</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">Status</span>
              <span className="text-emerald-400 font-bold uppercase tracking-wider">
                {pendingSaveAction?.completeRequested ? 'COMPLETED' : tempStatus}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">Member Count</span>
              <span className="text-white font-bold">
                {tempMemberCount === '' ? preparedModalMembers.length : Number(tempMemberCount)} Members
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">Guest Count</span>
              <span className="text-white font-bold">
                {tempGuestCount === '' ? meetingGuests.length : Number(tempGuestCount)} Guests
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">Present</span>
              <span className="text-white font-bold">
                {modalPaymentSummary.presentMembersCount} Members
                {modalPaymentSummary.presentGuestsCount > 0 ? ` (+${modalPaymentSummary.presentGuestsCount} Guests)` : ''}
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px]">Total Collected</span>
              <span className="text-white font-bold">₹{modalPaymentSummary.totalCollected.toLocaleString()}</span>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 text-[10px] font-bold uppercase tracking-wider pt-0.5 border-t border-white/5">
              <span className="text-blue-400">UPI: ₹{modalPaymentSummary.totalUpiPayment.toLocaleString()}</span>
              <span className="text-neutral-600">+</span>
              <span className="text-amber-400">Cash: ₹{modalPaymentSummary.totalCashPayment.toLocaleString()}</span>
              <span className="text-neutral-600">+</span>
              <span className="text-emerald-400">Wallet: ₹{modalPaymentSummary.totalWalletPayment.toLocaleString()}</span>
            </div>
            {(hasAnyPaymentMeta(tempPaymentMeta) || tempPaymentDetails.trim()) && (
              <div className="flex items-start justify-between gap-4 pt-1 border-t border-white/5">
                <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px] shrink-0">Payment Details</span>
                <span className="text-neutral-200 font-medium text-right break-words max-w-[65%]">
                  {formatMeetingPaymentMeta(tempPaymentMeta) || tempPaymentDetails}
                </span>
              </div>
            )}
            {tempNotes.trim() && (
              <div className="flex items-start justify-between gap-4 pt-1 border-t border-white/5">
                <span className="text-neutral-400 font-semibold uppercase tracking-wider text-[10px] shrink-0">Remarks / Notes</span>
                <span className="text-neutral-200 font-medium text-right whitespace-pre-wrap break-words max-w-[65%]">
                  {tempNotes}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setPendingSaveAction(null)}
              className="px-4 py-2.5 rounded-[12px] bg-[#151C2E] hover:bg-[#1C2538] text-neutral-300 border border-white/10 font-bold text-xs uppercase tracking-wider transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                const action = pendingSaveAction;
                setPendingSaveAction(null);
                if (action) {
                  void handleSaveUpdate(action.completeRequested);
                }
              }}
              className="px-5 py-2.5 rounded-[12px] bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                <>
                  <Save size={14} />
                  <span>Confirm &amp; Save</span>
                </>
              )}
            </button>
          </div>
        </div>
      </Modal>

      {/* UPI QR Code Payment Popup (Meeting -> Update Payment -> Paid via UPI) */}
      {upiQrModal?.isOpen && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4 pb-[calc(88px+env(safe-area-inset-bottom,12px))] sm:pb-4 overflow-hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="upi-qr-popup-heading"
        >
          <div
            onClick={handleCloseUpiQrModal}
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm"
          />
          <div className="relative w-full max-w-[400px] bg-white text-slate-900 rounded-2xl border border-slate-200 shadow-xl flex flex-col max-h-[calc(100dvh-104px)] sm:max-h-[92vh] overflow-hidden my-auto">
            {/* Header */}
            <div className="px-4 py-3 border-b border-slate-100 flex items-start justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2
                  id="upi-qr-popup-heading"
                  className="text-base font-bold text-[#0F172A] leading-tight"
                >
                  UPI Payment
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Scan QR code to complete payment.
                </p>
              </div>
              <button
                type="button"
                onClick={handleCloseUpiQrModal}
                disabled={isConfirmingUpiPayment}
                aria-label="Close QR payment popup"
                className="p-1.5 -mr-1 -mt-0.5 rounded-lg text-slate-400 hover:text-[#0F172A] hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              >
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="overflow-y-auto px-4 py-3 space-y-3">
              {/* Compact Horizontal Payment Details */}
              <div className="px-3.5 py-2.5 rounded-xl bg-teal-50/40 border border-teal-100 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
                    Member Name
                  </p>
                  <p className="text-sm font-bold text-[#0F172A] truncate mt-0.5">
                    {upiQrModal.memberName}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
                    Amount
                  </p>
                  <p className="text-lg font-extrabold text-[#0D9488] leading-tight mt-0.5">
                    ₹{activeUpiQrAmount.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>

              {/* QR Code Container */}
              <div className="bg-white border border-slate-200 rounded-xl p-2 flex items-center justify-center">
                <div className="relative w-full flex items-center justify-center min-h-[220px]">
                  {!upiQrImageLoaded && !upiQrImageError && (
                    <div className="absolute inset-0 flex items-center justify-center bg-white">
                      <div className="w-6 h-6 border-2 border-[#0D9488]/25 border-t-[#0D9488] rounded-full animate-spin" />
                    </div>
                  )}
                  {upiQrImageError ? (
                    <div className="text-center px-3 py-8 space-y-1.5">
                      <QrCode size={36} className="mx-auto text-slate-400" />
                      <p className="text-xs font-medium text-slate-600">
                        Unable to load QR image. Please check internet connection.
                      </p>
                    </div>
                  ) : (
                    <img
                      src={MEETING_UPI_QR_IMAGE_URL}
                      alt="UPI QR Code"
                      onLoad={() => setUpiQrImageLoaded(true)}
                      onError={() => setUpiQrImageError(true)}
                      className="w-full max-w-[270px] h-auto max-h-[260px] object-contain mx-auto block select-none"
                    />
                  )}
                </div>
              </div>

              {/* Compact Optional Transaction Reference */}
              <input
                id="upi-transaction-ref"
                type="text"
                maxLength={80}
                aria-label="Transaction Reference (Optional)"
                value={upiQrModal.transactionReference}
                onChange={(e) => {
                  setUpiQrError(null);
                  const nextVal = e.target.value;
                  setUpiQrModal(prev => prev ? { ...prev, transactionReference: nextVal } : prev);
                }}
                placeholder="Transaction Reference / UTR (Optional)"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 text-xs placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0D9488]/20 focus:border-[#0D9488]"
              />

              {upiQrError && (
                <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
                  <AlertCircle size={14} className="shrink-0 mt-0.5" />
                  <span>{upiQrError}</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/60 space-y-2.5 shrink-0">
              <p className="text-[11px] font-medium text-slate-500 text-center">
                Open any UPI app and scan this QR code.
              </p>
              <div className="flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={handleCloseUpiQrModal}
                  disabled={isConfirmingUpiPayment}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmUpiPayment}
                  disabled={isConfirmingUpiPayment}
                  className="flex-1 sm:flex-none px-4 py-2 rounded-lg bg-[#0D9488] hover:bg-[#0F766E] text-white text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 shadow-sm"
                >
                  {isConfirmingUpiPayment ? (
                    <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <>
                      <Check size={14} />
                      <span>Confirm Payment</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
