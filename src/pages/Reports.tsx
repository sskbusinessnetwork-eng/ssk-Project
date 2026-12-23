import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useAuth } from '../hooks/useAuth';
import { supabase } from '../lib/supabaseClient';
import { databaseService } from '../services/databaseService';
import {
  UserProfile,
  Meeting,
  Referral,
  GuestInvitation,
  Chapter,
  isNormalReferral
} from '../types';
import { getISTDayBounds, calculateMemberGrowthScoreData } from '../utils/growthScore';
import { getISTNow, isSameMeetingDate, isMeetingCancelled } from '../utils/recurringMeetingUtils';
import { isMemberActive } from '../utils/memberStatus';
import { deduplicateSlips } from '../utils/deduplicateSlips';
import { deduplicateById, deduplicateGuests, deduplicateReferrals } from '../utils/referralAnalytics';
import { getCleanFullName, getDisplayPosition } from '../utils/authUtils';
import {
  isExcludedAdminMember,
  resolveMemberCompanyAndCategory,
  assignCompetitionRanks,
} from '../utils/adminExclusion';
import { safeFormat as format, parseSafeDate } from '../utils/dateUtils';
import { startOfWeek, endOfWeek, startOfMonth, endOfMonth, subWeeks, subMonths } from 'date-fns';
import {
  Calendar,
  CheckCircle2,
  XCircle,
  Users,
  Share2,
  Handshake,
  UserPlus,
  AlertCircle,
  RefreshCw,
  Trophy,
  Globe,
  Filter,
  ChevronDown,
  BarChart3,
  TrendingUp,
  Star,
  ChevronRight,
  X
} from 'lucide-react';
import { cn } from '../lib/utils';
import { getDirectorySnapshot, invalidateDirectoryCache, withTimeout } from '../utils/directoryCache';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ExportSection, ReportExportPayload } from '../utils/reportExport';
import { InlinePerformanceDrilldown } from '../components/InlinePerformanceDrilldown';
import {
  computeContributorsWithRecords,
  computeEntireChapterPerformanceWithRecords,
  computeMeetingSummaryWithRecords,
  computeTopPerformanceOfWeekWithRecords,
  computeWeeklyChapterWithRecords,
  ContributorHelpersContext,
  PerformanceDetailDataset,
  PerformanceMetricTabKey,
  TopPerformerDetailItem,
} from '../utils/reportsDrilldown';

type MeetingDateFilterType = 'last_week' | 'this_month' | 'last_month' | 'custom';
type PeriodDateFilterType = 'this_month' | 'last_month' | 'last_3_months' | 'custom';
type WeeklyChapterFilterType = 'this_week' | 'last_week' | 'this_month' | 'last_month' | 'custom';

interface ComputedDateRange {
  start: Date | null;
  end: Date | null;
  label: string;
  monthsCount: number;
  isInvalid: boolean;
  errorMessage: string | null;
}

function calculateCalendarMonthsCovered(startYMD: string, endYMD: string): number {
  const startParts = startYMD.split('-').map(Number);
  const endParts = endYMD.split('-').map(Number);
  if (startParts.length < 2 || endParts.length < 2) return 1;
  const [startYear, startMonth] = startParts;
  const [endYear, endMonth] = endParts;
  if (isNaN(startYear) || isNaN(startMonth) || isNaN(endYear) || isNaN(endMonth)) return 1;
  const diff = (endYear - startYear) * 12 + (endMonth - startMonth) + 1;
  return Math.max(1, diff);
}

function computeDateRangeForFilter(
  filter: MeetingDateFilterType | PeriodDateFilterType | WeeklyChapterFilterType,
  customStart: string,
  customEnd: string
): ComputedDateRange {
  const istNow = getISTNow();
  const todayLocal = new Date(istNow.year, istNow.month - 1, istNow.day, 12, 0, 0);

  if (filter === 'this_week') {
    const startLocal = startOfWeek(todayLocal, { weekStartsOn: 0 });
    const endLocal = endOfWeek(todayLocal, { weekStartsOn: 0 });
    const startYMD = format(startLocal, 'yyyy-MM-dd');
    const endYMD = format(endLocal, 'yyyy-MM-dd');
    return {
      start: getISTDayBounds(startYMD).start,
      end: getISTDayBounds(endYMD).end,
      label: `${format(startLocal, 'dd MMM yyyy')} – ${format(endLocal, 'dd MMM yyyy')}`,
      monthsCount: 1,
      isInvalid: false,
      errorMessage: null
    };
  }

  if (filter === 'last_week') {
    const prevWeek = subWeeks(todayLocal, 1);
    const startLocal = startOfWeek(prevWeek, { weekStartsOn: 0 });
    const endLocal = endOfWeek(prevWeek, { weekStartsOn: 0 });
    const startYMD = format(startLocal, 'yyyy-MM-dd');
    const endYMD = format(endLocal, 'yyyy-MM-dd');
    return {
      start: getISTDayBounds(startYMD).start,
      end: getISTDayBounds(endYMD).end,
      label: `${format(startLocal, 'dd MMM yyyy')} – ${format(endLocal, 'dd MMM yyyy')}`,
      monthsCount: 1,
      isInvalid: false,
      errorMessage: null
    };
  }

  if (filter === 'this_month') {
    const startLocal = startOfMonth(todayLocal);
    const endLocal = endOfMonth(todayLocal);
    const startYMD = format(startLocal, 'yyyy-MM-dd');
    const endYMD = format(endLocal, 'yyyy-MM-dd');
    return {
      start: getISTDayBounds(startYMD).start,
      end: getISTDayBounds(endYMD).end,
      label: `${format(startLocal, 'MMMM d, yyyy')} → ${format(endLocal, 'MMMM d, yyyy')}`,
      monthsCount: 1,
      isInvalid: false,
      errorMessage: null
    };
  }

  if (filter === 'last_month') {
    const prevMonth = subMonths(todayLocal, 1);
    const startLocal = startOfMonth(prevMonth);
    const endLocal = endOfMonth(prevMonth);
    const startYMD = format(startLocal, 'yyyy-MM-dd');
    const endYMD = format(endLocal, 'yyyy-MM-dd');
    return {
      start: getISTDayBounds(startYMD).start,
      end: getISTDayBounds(endYMD).end,
      label: `${format(startLocal, 'MMMM d, yyyy')} → ${format(endLocal, 'MMMM d, yyyy')}`,
      monthsCount: 1,
      isInvalid: false,
      errorMessage: null
    };
  }

  if (filter === 'last_3_months') {
    // Previous 3 complete calendar months (do NOT include the incomplete current month)
    // Example: If current month is September 2026 -> June 1, 2026 to August 31, 2026
    const firstMonth = subMonths(todayLocal, 3);
    const lastCompleteMonth = subMonths(todayLocal, 1);
    const startLocal = startOfMonth(firstMonth);
    const endLocal = endOfMonth(lastCompleteMonth);
    const startYMD = format(startLocal, 'yyyy-MM-dd');
    const endYMD = format(endLocal, 'yyyy-MM-dd');
    return {
      start: getISTDayBounds(startYMD).start,
      end: getISTDayBounds(endYMD).end,
      label: `${format(startLocal, 'MMMM d, yyyy')} → ${format(endLocal, 'MMMM d, yyyy')}`,
      monthsCount: 3,
      isInvalid: false,
      errorMessage: null
    };
  }

  // Custom Date Range
  if (!customStart || !customEnd) {
    return {
      start: null,
      end: null,
      label: 'Select Start Date and End Date',
      monthsCount: 1,
      isInvalid: true,
      errorMessage: 'Please select both Start Date and End Date.'
    };
  }

  if (customStart > customEnd) {
    return {
      start: null,
      end: null,
      label: 'Invalid Date Range',
      monthsCount: 1,
      isInvalid: true,
      errorMessage: 'Start Date cannot be after End Date. Please select a valid date range.'
    };
  }

  const startBounds = getISTDayBounds(customStart);
  const endBounds = getISTDayBounds(customEnd);
  const monthsCovered = calculateCalendarMonthsCovered(customStart, customEnd);

  return {
    start: startBounds.start,
    end: endBounds.end,
    label: `${format(startBounds.start, 'dd MMM yyyy')} – ${format(endBounds.end, 'dd MMM yyyy')}`,
    monthsCount: monthsCovered,
    isInvalid: false,
    errorMessage: null
  };
}

function formatAverageMetric(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  const rounded = Math.round(val * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(1).replace(/\.0$/, '');
}

function formatAverageCurrency(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '₹0';
  const rounded = Math.round(val);
  return `₹${rounded.toLocaleString('en-IN')}`;
}

export function Reports() {
  const { profile } = useAuth();

  // Loading & Error States
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Supabase Data States
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [referrals, setReferrals] = useState<Referral[]>([]);
  const [thankYouSlips, setThankYouSlips] = useState<any[]>([]);
  const [guestInvitations, setGuestInvitations] = useState<GuestInvitation[]>([]);
  const [oneToOnes, setOneToOnes] = useState<any[]>([]);
  const [testimonials, setTestimonials] = useState<any[]>([]);

  // ====================================================
  // 1. MEETING SUMMARY REPORT FILTER STATE (Default: "Last Week")
  // ====================================================
  const [meetingDateFilter, setMeetingDateFilter] = useState<MeetingDateFilterType>('last_week');
  const [meetingCustomStart, setMeetingCustomStart] = useState<string>('');
  const [meetingCustomEnd, setMeetingCustomEnd] = useState<string>('');
  const [meetingFilterOpen, setMeetingFilterOpen] = useState<boolean>(false);
  const meetingFilterRef = useRef<HTMLDivElement>(null);

  // ====================================================
  // 2. LAST MONTH CONTRIBUTORS FILTER STATE (Default: "Last Month")
  // ====================================================
  const [contributorsDateFilter, setContributorsDateFilter] =
    useState<PeriodDateFilterType>('last_month');
  const [contributorsCustomStart, setContributorsCustomStart] = useState<string>('');
  const [contributorsCustomEnd, setContributorsCustomEnd] = useState<string>('');
  const [selectedAssociateId, setSelectedAssociateId] = useState<string>('ALL');
  const [contributorsFilterOpen, setContributorsFilterOpen] = useState<boolean>(false);
  const contributorsFilterRef = useRef<HTMLDivElement>(null);

  // ====================================================
  // 3. ENTIRE BUSINESS PERFORMANCE FILTER STATE (Default: "Last 3 Months")
  // ====================================================
  const [entireBizDateFilter, setEntireBizDateFilter] =
    useState<PeriodDateFilterType>('last_3_months');
  const [entireBizCustomStart, setEntireBizCustomStart] = useState<string>('');
  const [entireBizCustomEnd, setEntireBizCustomEnd] = useState<string>('');
  const [entireBizDropdownOpen, setEntireBizDropdownOpen] = useState<boolean>(false);
  const entireBizFilterRef = useRef<HTMLDivElement>(null);

  // ====================================================
  // 4. WEEKLY PERFORMANCE OF CHAPTER FILTER STATE (Default: "This Week")
  // ====================================================
  const [weeklyChapterFilter, setWeeklyChapterFilter] = useState<WeeklyChapterFilterType>('this_week');
  const [weeklyChapterCustomStart, setWeeklyChapterCustomStart] = useState<string>('');
  const [weeklyChapterCustomEnd, setWeeklyChapterCustomEnd] = useState<string>('');
  const [weeklyChapterFilterOpen, setWeeklyChapterFilterOpen] = useState<boolean>(false);
  const weeklyChapterFilterRef = useRef<HTMLDivElement>(null);

  // ====================================================
  // 5. TOP PERFORMANCE OF THE WEEK & CLICKABLE DRILLDOWN STATES
  // ====================================================
  const [selectedTopPerformerId, setSelectedTopPerformerId] = useState<string | null>(null);
  const [selectedTopPerformerTab, setSelectedTopPerformerTab] = useState<
    'referrals' | 'business_given' | 'one_to_ones' | 'visitors' | 'tasks'
  >('referrals');
  const [selectedAttendanceDrilldown, setSelectedAttendanceDrilldown] = useState<{
    type: 'present' | 'absent' | 'guests' | 'meetings';
    memberId?: string | null;
    memberName?: string | null;
  } | null>(null);
  // Single selectedMemberId state for Last Month Contribution expand/collapse
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [selectedContributorSlot, setSelectedContributorSlot] = useState<
    'referrals' | 'business_given' | 'visitors' | 'list' | null
  >(null);
  const [selectedContributorTab, setSelectedContributorTab] = useState<
    'referrals' | 'business_given' | 'visitors'
  >('referrals');
  const [selectedContributorCategoryAll, setSelectedContributorCategoryAll] = useState<
    'referrals' | 'business_given' | 'visitors' | null
  >(null);
  const [selectedEntireBizTab, setSelectedEntireBizTab] = useState<
    'referrals' | 'business_given' | 'visitors' | null
  >(null);
  const [selectedWeeklyChapterTab, setSelectedWeeklyChapterTab] = useState<
    'referrals' | 'business_given' | 'one_to_ones' | 'visitors' | 'testimonials' | null
  >(null);

  useEffect(() => {
    if (!meetingFilterOpen && !contributorsFilterOpen && !entireBizDropdownOpen && !weeklyChapterFilterOpen) {
      return;
    }
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (meetingFilterRef.current && !meetingFilterRef.current.contains(target)) {
        setMeetingFilterOpen(false);
      }
      if (contributorsFilterRef.current && !contributorsFilterRef.current.contains(target)) {
        setContributorsFilterOpen(false);
      }
      if (entireBizFilterRef.current && !entireBizFilterRef.current.contains(target)) {
        setEntireBizDropdownOpen(false);
      }
      if (weeklyChapterFilterRef.current && !weeklyChapterFilterRef.current.contains(target)) {
        setWeeklyChapterFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [meetingFilterOpen, contributorsFilterOpen, entireBizDropdownOpen, weeklyChapterFilterOpen]);

  // Initialize default custom date ranges based on IST
  useEffect(() => {
    const istNow = getISTNow();
    const todayLocal = new Date(istNow.year, istNow.month - 1, istNow.day, 12, 0, 0);

    // Section 1 default custom range: Last Week
    const prevWeek = subWeeks(todayLocal, 1);
    const wStart = startOfWeek(prevWeek, { weekStartsOn: 0 });
    const wEnd = endOfWeek(prevWeek, { weekStartsOn: 0 });
    setMeetingCustomStart(format(wStart, 'yyyy-MM-dd'));
    setMeetingCustomEnd(format(wEnd, 'yyyy-MM-dd'));

    // Weekly chapter performance default custom range: Last Week
    setWeeklyChapterCustomStart(format(wStart, 'yyyy-MM-dd'));
    setWeeklyChapterCustomEnd(format(wEnd, 'yyyy-MM-dd'));

    // Section 2 default custom range: Last Month
    const prevMonth = subMonths(todayLocal, 1);
    const mStart = startOfMonth(prevMonth);
    const mEnd = endOfMonth(prevMonth);
    setContributorsCustomStart(format(mStart, 'yyyy-MM-dd'));
    setContributorsCustomEnd(format(mEnd, 'yyyy-MM-dd'));

    // Section 3 default custom range: Last 3 Complete Months
    const threeMonthsAgo = subMonths(todayLocal, 3);
    const m3Start = startOfMonth(threeMonthsAgo);
    const m3End = endOfMonth(prevMonth);
    setEntireBizCustomStart(format(m3Start, 'yyyy-MM-dd'));
    setEntireBizCustomEnd(format(m3End, 'yyyy-MM-dd'));
  }, []);

  // Load real existing data from Supabase across all chapters
  const userIdKey = profile?.uid || profile?.id;
  const fetchReportData = useCallback(async (silent = false, forceRefresh = false) => {
    if (!userIdKey) {
      setLoading(false);
      return;
    }

    if (!silent) setLoading(true);
    setError(null);

    try {
      const [
        snapshot,
        chaptersRes,
        meetingsRes,
        referralsRes,
        slipsRes,
        guestsRes,
        oneToOnesRes,
        testimonialsRes
      ] = await withTimeout(
        Promise.all([
          getDirectorySnapshot({ forceRefresh, timeoutMs: 14_000 }),
          supabase.from('chapters').select('*'),
          supabase.from('meetings').select('*'),
          supabase.from('referrals').select('*'),
          supabase.from('thank_you_slips').select('*'),
          supabase.from('guest_invitations').select('*'),
          supabase.from('one_to_one_meetings').select('*'),
          supabase.from('testimonials').select('*')
        ]),
        15_000,
        'Loading performance reports'
      );

      const queryError =
        chaptersRes.error ||
        meetingsRes.error ||
        referralsRes.error ||
        slipsRes.error ||
        guestsRes.error ||
        oneToOnesRes.error ||
        testimonialsRes.error;

      if (queryError) {
        console.warn('Supabase query notice in Reports, falling back where needed:', queryError);
      }

      // 1. Users (unpacking any serialized profile_photo metadata)
      let loadedUsers: UserProfile[] = [];
      if (snapshot.users && snapshot.users.length > 0) {
        loadedUsers = snapshot.users.map((u: any) => {
          let photo = u.photoURL || u.photo_url || u.profile_photo || '';
          let extraData: any = {};
          if (typeof photo === 'string') {
            const trimmedPhoto = photo.trim();
            if (trimmedPhoto.includes('|||')) {
              const parts = trimmedPhoto.split('|||');
              photo = parts[0];
              try {
                extraData = JSON.parse(parts[1] || '{}');
              } catch {}
            } else if (trimmedPhoto.startsWith('{')) {
              try {
                const parsed = JSON.parse(trimmedPhoto);
                photo = parsed.url || parsed.photoURL || parsed.profile_photo || '';
                extraData = parsed.extra && typeof parsed.extra === 'object' ? parsed.extra : parsed;
              } catch {}
            }
          }
          return {
            ...u,
            ...extraData,
            uid: String(u.uid || u.id || ''),
            id: String(u.id || u.uid || ''),
            name: u.name || u.full_name || u.displayName || 'Member',
            role: u.role || 'MEMBER',
            position: u.position || u.chapter_position || '',
            chapter_id: u.chapter_id || u.chapterId || '',
            adminId: u.admin_id || u.adminId || '',
            photoURL: photo,
            profile_photo: photo,
            businessName:
              u.businessName ||
              u.business_name ||
              extraData.businessName ||
              extraData.business_name ||
              '',
            category:
              u.category ||
              u.business_category ||
              extraData.category ||
              extraData.business_category ||
              '',
            professionDesignation:
              u.professionDesignation ||
              u.profession_designation ||
              extraData.professionDesignation ||
              extraData.profession_designation ||
              '',
            bio: u.bio || extraData.bio || '',
            address: u.address || extraData.address || '',
            city: u.city || extraData.city || '',
            state: u.state || extraData.state || '',
            pincode: u.pincode || extraData.pincode || '',
            membershipStatus: u.membership_status || u.membershipStatus || u.status || 'ACTIVE',
            status: u.status || u.membership_status || u.membershipStatus || 'ACTIVE'
          };
        });
      } else {
        loadedUsers = await databaseService.list<UserProfile>('users');
      }
      setUsers(loadedUsers || []);

      // 2. Chapters
      let loadedChapters: Chapter[] = [];
      if (chaptersRes.data && chaptersRes.data.length > 0) {
        loadedChapters = chaptersRes.data.map((c: any) => ({
          ...c,
          id: String(c.id),
          name: c.name || c.chapter_name || c.chapterName || ''
        })) as Chapter[];
      } else {
        loadedChapters = await databaseService.list<Chapter>('chapters');
      }
      setChapters(loadedChapters || []);

      // 3. Meetings
      let loadedMeetings: Meeting[] = [];
      if (meetingsRes.data && meetingsRes.data.length > 0) {
        loadedMeetings = meetingsRes.data.map((m: any) => ({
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
          adminId: m.admin_id ?? m.adminId ?? '',
          attendance: m.attendance || {}
        }));
      } else {
        loadedMeetings = await databaseService.list<Meeting>('meetings');
      }
      setMeetings(loadedMeetings || []);

      // 4. Referrals
      let loadedReferrals: Referral[] = [];
      if (referralsRes.data && referralsRes.data.length > 0) {
        loadedReferrals = referralsRes.data.map((r: any) => ({
          ...r,
          id: String(r.id),
          fromUserId: String(r.from_user_id || r.fromUserId || r.sender_id || ''),
          toUserId: String(r.to_user_id || r.toUserId || r.receiver_id || ''),
          createdAt: r.created_at || r.createdAt || r.date || ''
        }));
      } else {
        loadedReferrals = await databaseService.list<Referral>('referrals');
      }
      setReferrals(deduplicateReferrals(loadedReferrals || []));

      // 5. Thank You Slips (Business Given)
      let loadedSlips: any[] = [];
      if (slipsRes.data && slipsRes.data.length > 0) {
        loadedSlips = slipsRes.data.map((s: any) => ({
          ...s,
          id: String(s.id),
          referralId: String(s.referral_id || s.referralId || ''),
          fromUserId: String(
            s.from_user_id || s.fromUserId || s.submitted_by || s.sender_id || ''
          ),
          toUserId: String(s.to_user_id || s.toUserId || s.receiver_id || ''),
          businessValue: Number(
            s.business_value ?? s.businessValue ?? s.amount ?? s.transactionValue ?? 0
          ),
          createdAt: s.created_at || s.createdAt || s.date || ''
        }));
      } else {
        loadedSlips = await databaseService.list<any>('thank_you_slips');
      }
      setThankYouSlips(deduplicateSlips(loadedSlips || []));

      // 6. Guest Invitations (Visitors)
      let loadedGuests: GuestInvitation[] = [];
      if (guestsRes.data && guestsRes.data.length > 0) {
        loadedGuests = guestsRes.data as GuestInvitation[];
      } else {
        loadedGuests = await databaseService.list<GuestInvitation>('guest_invitations');
      }
      setGuestInvitations(deduplicateGuests(loadedGuests || []));

      // 7. One-to-One Meetings
      let loadedOneToOnes: any[] = [];
      if (oneToOnesRes.data && oneToOnesRes.data.length > 0) {
        loadedOneToOnes = oneToOnesRes.data.map((m: any) => {
          let parsedAtt = m.attendance || {};
          if (typeof parsedAtt === 'string') {
            try {
              parsedAtt = JSON.parse(parsedAtt);
            } catch {
              parsedAtt = {};
            }
          }
          const senderId = String(m.sender_id || m.organizer_id || m.creator_id || m.creatorId || '').trim();
          const receiverId = String(
            m.receiver_id ||
              m.member_id ||
              (Array.isArray(m.participant_ids) && m.participant_ids[0]) ||
              (Array.isArray(m.participantIds) && m.participantIds[0]) ||
              ''
          ).trim();
          return {
            ...m,
            id: String(m.id),
            organizer_id: senderId,
            creatorId: senderId,
            creator_id: senderId,
            sender_id: senderId,
            member_id: receiverId,
            receiver_id: receiverId,
            participantIds: [receiverId].filter(Boolean),
            chapter_id: m.chapter_id || m.chapterId || '',
            date: m.scheduled_date || m.date || m.meeting_date || m.created_at || m.createdAt || '',
            scheduled_date: m.scheduled_date || m.date || '',
            createdAt: m.created_at || m.createdAt || '',
            attendance: parsedAtt
          };
        });
      } else {
        loadedOneToOnes = await databaseService.list<any>('one_to_one_meetings');
      }
      setOneToOnes(deduplicateById(loadedOneToOnes || []));

      // 8. Testimonials
      let loadedTestimonials: any[] = [];
      if (testimonialsRes.data && testimonialsRes.data.length > 0) {
        loadedTestimonials = testimonialsRes.data.map((t: any) => ({
          ...t,
          id: String(t.id),
          authorMemberId: String(
            t.authorMemberId || t.author_id || t.fromUserId || t.from_user_id || t.sender_id || ''
          ),
          receiverMemberId: String(
            t.receiverMemberId || t.receiver_id || t.toUserId || t.to_user_id || ''
          ),
          createdAt: t.created_at || t.createdAt || t.date || ''
        }));
      } else {
        loadedTestimonials = await databaseService.list<any>('testimonials');
      }
      setTestimonials(deduplicateById(loadedTestimonials || []));
    } catch (err: any) {
      console.error('Error loading report data:', err);
      setError(err?.message || 'Failed to load report data from Supabase.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [userIdKey]);

  useEffect(() => {
    fetchReportData(false, false);
  }, [fetchReportData]);

  // Real-time subscriptions so report stays synchronized with live database changes
  useEffect(() => {
    if (!userIdKey) return;

    let isMounted = true;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (!isMounted) return;
      invalidateDirectoryCache();
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (isMounted) fetchReportData(true, true);
      }, 300);
    };

    const channel = supabase
      .channel('reports-live-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meetings' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'referrals' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'thank_you_slips' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'guest_invitations' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chapters' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'one_to_one_meetings' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'testimonials' }, scheduleRefresh)
      .subscribe();

    return () => {
      isMounted = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [userIdKey, fetchReportData]);

  // Map all users by ID / UID for O(1) lookup
  const usersByIdMap = useMemo(() => {
    const map = new Map<string, UserProfile>();
    users.forEach(u => {
      if (u.id) map.set(String(u.id).trim(), u);
      if (u.uid) map.set(String(u.uid).trim(), u);
    });
    return map;
  }, [users]);

  const chaptersByIdMap = useMemo(() => {
    const map = new Map<string, Chapter>();
    chapters.forEach(c => {
      if (c && c.id) map.set(String(c.id).trim(), c);
    });
    return map;
  }, [chapters]);

  // Helper: Resolve which chapter ID any user/member belongs to using existing relationships
  const resolveUserChapterId = useCallback(
    (u?: UserProfile | null): string => {
      if (!u) return '';
      const directChap = String(u.chapter_id || (u as any).chapterId || '').trim();
      if (directChap) {
        if (chaptersByIdMap.has(directChap)) return directChap;
        // Check if directChap is actually a chapter_admin_id on a chapter
        const byAdminId = chapters.find(
          c => String(c.chapter_admin_id || '').trim() === directChap
        );
        if (byAdminId) return String(byAdminId.id).trim();
        return directChap;
      }

      const uid = String(u.uid || u.id || '').trim();
      if (uid) {
        const ledChapter = chapters.find(
          c =>
            String(c.chapter_admin_id || '').trim() === uid ||
            String(c.president_id || '').trim() === uid ||
            String(c.vice_president_id || '').trim() === uid ||
            String(c.treasurer_id || '').trim() === uid
        );
        if (ledChapter) return String(ledChapter.id).trim();
      }

      const adminId = String(u.adminId || (u as any).admin_id || '').trim();
      if (adminId) {
        if (chaptersByIdMap.has(adminId)) return adminId;
        const chapByAdmin = chapters.find(
          c => String(c.chapter_admin_id || '').trim() === adminId
        );
        if (chapByAdmin) return String(chapByAdmin.id).trim();
        const adminUser = usersByIdMap.get(adminId);
        if (adminUser) {
          const adminUserChap = String(
            adminUser.chapter_id || (adminUser as any).chapterId || ''
          ).trim();
          if (adminUserChap) return adminUserChap;
        }
      }

      const rawChapName = String((u as any).chapterName || (u as any).chapter_name || '')
        .trim()
        .toLowerCase();
      if (rawChapName) {
        const chapByName = chapters.find(c => {
          const cName = String(c.name || (c as any).chapter_name || (c as any).chapterName || '')
            .trim()
            .toLowerCase();
          return cName && cName === rawChapName;
        });
        if (chapByName) return String(chapByName.id).trim();
      }

      return '';
    },
    [chapters, chaptersByIdMap, usersByIdMap]
  );

  // Detect the LOGGED-IN USER'S CHAPTER from authentication/profile/member/chapter relationship
  const loggedInChapterId = useMemo(() => {
    if (!profile) return '';
    const uid = String(profile.uid || profile.id || '').trim();
    const freshUser = uid ? usersByIdMap.get(uid) : undefined;

    // 1. Resolve from fresh DB user or auth profile
    const fromProfile = resolveUserChapterId(profile);
    if (fromProfile) return fromProfile;

    if (freshUser) {
      const fromFreshUser = resolveUserChapterId(freshUser);
      if (fromFreshUser) return fromFreshUser;
    }

    // 2. If user is matched by email or phone in users table
    const profEmail = String(profile.email || '').trim().toLowerCase();
    const profPhone = String(profile.phone || (profile as any).mobile || '').trim();
    if (profEmail || profPhone) {
      const matchedUser = users.find(u => {
        const uEmail = String(u.email || '').trim().toLowerCase();
        const uPhone = String(u.phone || (u as any).mobile || '').trim();
        return (profEmail && uEmail === profEmail) || (profPhone && uPhone === profPhone);
      });
      if (matchedUser) {
        const resolved = resolveUserChapterId(matchedUser);
        if (resolved) return resolved;
      }
    }

    // 3. Fallback if Master Admin is logged in (has no personal chapter_id) and chapters exist
    if (profile.role === 'MASTER_ADMIN' && chapters.length > 0) {
      return String(chapters[0].id).trim();
    }

    return '';
  }, [profile, usersByIdMap, users, chapters, resolveUserChapterId]);

  const loggedInChapterObj = useMemo(() => {
    if (!loggedInChapterId) return undefined;
    return chaptersByIdMap.get(loggedInChapterId);
  }, [loggedInChapterId, chaptersByIdMap]);

  // Check if a member belongs to the LOGGED-IN USER'S CHAPTER (Strictly for Sections 1 & 2)
  const isMemberInLoggedInChapter = useCallback(
    (u: UserProfile): boolean => {
      if (!u || !loggedInChapterId) return false;
      if (isExcludedAdminMember(u, chapters)) return false;
      const rawStatus = String((u as any).status || u.membershipStatus || '')
        .trim()
        .toUpperCase();
      if (rawStatus === 'DELETED' || (u as any).is_deleted === true || (u as any).deleted === true || (u as any).deleted === 'true') return false;

      const memberChapterId = resolveUserChapterId(u);
      return memberChapterId !== '' && memberChapterId === loggedInChapterId;
    },
    [loggedInChapterId, resolveUserChapterId, chapters]
  );

  // Scoped members & active associates for LOGGED-IN CHAPTER ONLY (Sections 1 & 2)
  const scopedChapterMembers = useMemo(() => {
    return users.filter(isMemberInLoggedInChapter);
  }, [users, isMemberInLoggedInChapter]);

  const activeChapterAssociates = useMemo(() => {
    return scopedChapterMembers
      .filter(u => isMemberActive(u))
      .sort((a, b) => {
        const nameA = getCleanFullName(a.name || (a as any).full_name || '');
        const nameB = getCleanFullName(b.name || (b as any).full_name || '');
        return nameA.localeCompare(nameB);
      });
  }, [scopedChapterMembers]);

  const scopedChapterMemberIdsSet = useMemo(() => {
    const set = new Set<string>();
    scopedChapterMembers.forEach(u => {
      if (u.id) set.add(String(u.id).trim());
      if (u.uid) set.add(String(u.uid).trim());
    });
    return set;
  }, [scopedChapterMembers]);

  // Reset selectedAssociateId to 'ALL' if the logged-in chapter changes and selected member isn't in it
  useEffect(() => {
    if (
      selectedAssociateId !== 'ALL' &&
      !scopedChapterMemberIdsSet.has(String(selectedAssociateId).trim())
    ) {
      setSelectedAssociateId('ALL');
    }
  }, [selectedAssociateId, scopedChapterMemberIdsSet]);

  // Clear stale expanded member details when switching contributor period or member filter
  useEffect(() => {
    setSelectedMemberId(null);
    setSelectedContributorSlot(null);
    setSelectedContributorCategoryAll(null);
  }, [contributorsDateFilter, contributorsCustomStart, contributorsCustomEnd, selectedAssociateId]);

  const resolveMemberName = useCallback(
    (id?: string | null, fallback?: string): string => {
      if (!id) return fallback ? getCleanFullName(fallback) : 'Member';
      const u = usersByIdMap.get(String(id).trim());
      if (u) {
        return getCleanFullName(
          u.name || (u as any).full_name || (u as any).displayName || fallback || 'Member'
        );
      }
      return fallback ? getCleanFullName(fallback) : 'Member';
    },
    [usersByIdMap]
  );

  // Helper: Resolve which chapter ID a meeting belongs to
  const resolveMeetingChapterId = useCallback(
    (m: Meeting): string => {
      if (!m) return '';
      const mChap = String(m.chapter_id || (m as any).chapterId || '').trim();
      if (mChap) {
        if (chaptersByIdMap.has(mChap)) return mChap;
        const byAdmin = chapters.find(c => String(c.chapter_admin_id || '').trim() === mChap);
        if (byAdmin) return String(byAdmin.id).trim();
        return mChap;
      }

      const mAdmin = String(m.adminId || (m as any).admin_id || '').trim();
      if (mAdmin) {
        if (chaptersByIdMap.has(mAdmin)) return mAdmin;
        const byAdmin = chapters.find(c => String(c.chapter_admin_id || '').trim() === mAdmin);
        if (byAdmin) return String(byAdmin.id).trim();
        const adminUser = usersByIdMap.get(mAdmin);
        if (adminUser) {
          const resolved = resolveUserChapterId(adminUser);
          if (resolved) return resolved;
        }
      }

      return '';
    },
    [chapters, chaptersByIdMap, usersByIdMap, resolveUserChapterId]
  );

  // Shared helper to check if a visitor was confirmed PRESENT in a meeting
  const isVisitorConfirmedPresent = useCallback((g: any, meeting?: Meeting): boolean => {
    if (!g) return false;
    if (meeting && isMeetingCancelled(meeting)) return false;

    const PRESENT_STATUSES = new Set(['PRESENT', 'YES', 'ATTENDED']);
    const NON_PRESENT_STATUSES = new Set([
      'ABSENT',
      'NO',
      'NOT ATTENDED',
      'NOT_ATTENDED',
      'PENDING',
      'INVITED',
      'UPCOMING',
      'CANCELLED',
      'CANCELED',
      'INVALID'
    ]);

    const gId = String(g.id || g.uid || '').trim();

    if (meeting) {
      const meetingGuestRawStatus =
        (gId && meeting.attendance && meeting.attendance[gId]) ??
        (gId && (meeting as any).guest_attendance && (meeting as any).guest_attendance[gId]) ??
        (gId && (meeting as any).guestAttendance && (meeting as any).guestAttendance[gId]) ??
        (gId &&
          (meeting.memberNotes as any)?.__guestAttendance &&
          (meeting.memberNotes as any).__guestAttendance[gId]) ??
        (gId &&
          (meeting as any).member_notes?.__guestAttendance &&
          (meeting as any).member_notes.__guestAttendance[gId]);

      if (
        meetingGuestRawStatus !== undefined &&
        meetingGuestRawStatus !== null &&
        String(meetingGuestRawStatus).trim() !== ''
      ) {
        const normalizedMeetingStatus = String(meetingGuestRawStatus).trim().toUpperCase();
        if (NON_PRESENT_STATUSES.has(normalizedMeetingStatus)) return false;
        if (PRESENT_STATUSES.has(normalizedMeetingStatus)) return true;
      }
    }

    const rawAttendanceStatus = String(g.attendance_status ?? g.attendanceStatus ?? '')
      .trim()
      .toUpperCase();
    if (rawAttendanceStatus) {
      if (NON_PRESENT_STATUSES.has(rawAttendanceStatus)) return false;
      return PRESENT_STATUSES.has(rawAttendanceStatus);
    }

    const rawRecordStatus = String(g.status ?? '').trim().toUpperCase();
    if (rawRecordStatus) {
      if (NON_PRESENT_STATUSES.has(rawRecordStatus)) return false;
      return PRESENT_STATUSES.has(rawRecordStatus);
    }

    return false;
  }, []);

  const contributorHelpersCtx = useMemo<ContributorHelpersContext>(
    () => ({
      loggedInChapterId,
      loggedInChapterObj,
      chapters,
      usersByIdMap,
      chaptersByIdMap,
      scopedChapterMembers,
      scopedChapterMemberIdsSet,
      resolveUserChapterId,
      resolveMeetingChapterId,
      resolveMemberName,
      isVisitorConfirmedPresent,
    }),
    [
      loggedInChapterId,
      loggedInChapterObj,
      chapters,
      usersByIdMap,
      chaptersByIdMap,
      scopedChapterMembers,
      scopedChapterMemberIdsSet,
      resolveUserChapterId,
      resolveMeetingChapterId,
      resolveMemberName,
      isVisitorConfirmedPresent,
    ]
  );

  // ====================================================
  // 1. MEETING SUMMARY REPORT — LOGGED-IN CHAPTER ONLY
  // ====================================================
  const meetingDateRangeInfo = useMemo(
    () => computeDateRangeForFilter(meetingDateFilter, meetingCustomStart, meetingCustomEnd),
    [meetingDateFilter, meetingCustomStart, meetingCustomEnd]
  );

  const meetingSummaryStats = useMemo(
    () =>
      computeMeetingSummaryWithRecords({
        ctx: contributorHelpersCtx,
        meetings,
        guestInvitations,
        rangeStart: meetingDateRangeInfo.start,
        rangeEnd: meetingDateRangeInfo.end,
        rangeLabel: meetingDateRangeInfo.label,
        isInvalid: meetingDateRangeInfo.isInvalid,
      }),
    [contributorHelpersCtx, meetings, guestInvitations, meetingDateRangeInfo]
  );

  // Detailed Attendance Report Dataset: Complete member x meeting records + per-member totals + Top 5 Members
  const attendanceReportDetails = useMemo(() => {
    const empty = {
      attendanceRecords: [] as Array<{
        recordKey: string;
        memberId: string;
        memberName: string;
        companyName: string;
        businessCategory: string;
        chapterName: string;
        role: string;
        meetingId: string;
        meetingTitle: string;
        meetingDate: string;
        attendanceStatus: string;
        amountCollected: number;
      }>,
      memberSummaries: [] as Array<{
        rank: number;
        memberId: string;
        memberName: string;
        companyName: string;
        businessCategory: string;
        chapterName: string;
        role: string;
        presentCount: number;
        absentCount: number;
        substituteCount: number;
        medicalCount: number;
        lateCount: number;
        pendingCount: number;
        totalMeetings: number;
        attendanceRate: number;
        totalAmountCollected: number;
      }>,
      top5Attendance: [] as Array<{
        rank: number;
        memberId: string;
        memberName: string;
        companyName: string;
        businessCategory: string;
        chapterName: string;
        role: string;
        presentCount: number;
        absentCount: number;
        substituteCount: number;
        medicalCount: number;
        lateCount: number;
        pendingCount: number;
        totalMeetings: number;
        attendanceRate: number;
        totalAmountCollected: number;
      }>,
    };

    if (
      !loggedInChapterId ||
      meetingDateRangeInfo.isInvalid ||
      !meetingDateRangeInfo.start ||
      !meetingDateRangeInfo.end
    ) {
      return empty;
    }

    const rangeStartMs = meetingDateRangeInfo.start.getTime();
    const rangeEndMs = meetingDateRangeInfo.end.getTime();

    const filteredMeetings = meetings
      .filter(m => {
        if (isMeetingCancelled(m)) return false;
        const meetingChapId = resolveMeetingChapterId(m);
        if (!meetingChapId || meetingChapId !== loggedInChapterId) return false;
        const rawDateVal = m.date || (m as any).meeting_date || m.createdAt || (m as any).created_at;
        const parsedDate = parseSafeDate(rawDateVal);
        if (!parsedDate) return false;
        const dMs = parsedDate.getTime();
        return dMs >= rangeStartMs && dMs <= rangeEndMs;
      })
      .sort((a, b) => {
        const da = parseSafeDate(a.date || (a as any).meeting_date || a.createdAt)?.getTime() || 0;
        const db = parseSafeDate(b.date || (b as any).meeting_date || b.createdAt)?.getTime() || 0;
        return db - da;
      });

    if (filteredMeetings.length === 0) {
      return empty;
    }

    const chapterLabel =
      loggedInChapterObj?.name ||
      (loggedInChapterObj as any)?.chapter_name ||
      'Chapter';

    // Deduplicate eligible chapter members (excluding Admin Member)
    const uniqueEligibleMembersMap = new Map<string, UserProfile>();
    scopedChapterMembers.forEach(m => {
      if (isExcludedAdminMember(m, chapters)) return;
      const canonicalId = String(m.uid || m.id || '').trim();
      if (canonicalId && !uniqueEligibleMembersMap.has(canonicalId)) {
        uniqueEligibleMembersMap.set(canonicalId, m);
      }
    });

    const eligibleMembers = Array.from(uniqueEligibleMembersMap.values()).sort((a, b) =>
      getCleanFullName(a.name || (a as any).full_name || '').localeCompare(
        getCleanFullName(b.name || (b as any).full_name || '')
      )
    );

    const normalizeStatusLabel = (raw: unknown): {
      label: string;
      bucket: 'present' | 'absent' | 'substitute' | 'medical' | 'late' | 'pending';
    } => {
      const upper = String(raw || '').trim().toUpperCase();
      if (!upper || upper === 'PENDING' || upper === 'NOT MARKED') {
        return { label: 'Pending', bucket: 'pending' };
      }
      if (upper === 'PRESENT' || upper === 'YES') {
        return { label: 'Present', bucket: 'present' };
      }
      if (upper === 'SUBSTITUTE') {
        return { label: 'Substitute', bucket: 'substitute' };
      }
      if (upper === 'LATE') {
        return { label: 'Late', bucket: 'late' };
      }
      if (upper === 'MEDICAL') {
        return { label: 'Medical', bucket: 'medical' };
      }
      if (upper === 'ABSENT' || upper === 'NO') {
        return { label: 'Absent', bucket: 'absent' };
      }
      return { label: String(raw), bucket: 'pending' };
    };

    const memberStatsMap = new Map<
      string,
      {
        memberId: string;
        memberName: string;
        companyName: string;
        businessCategory: string;
        chapterName: string;
        role: string;
        presentCount: number;
        absentCount: number;
        substituteCount: number;
        medicalCount: number;
        lateCount: number;
        pendingCount: number;
        totalMeetings: number;
        totalAmountCollected: number;
      }
    >();

    eligibleMembers.forEach(m => {
      const memberId = String(m.uid || m.id || '').trim();
      const { companyName, businessCategory } = resolveMemberCompanyAndCategory(m);
      const role = getDisplayPosition(m.position || (m as any).chapter_position, m.role);
      memberStatsMap.set(memberId, {
        memberId,
        memberName: getCleanFullName(m.name || (m as any).full_name || (m as any).displayName || 'Member'),
        companyName,
        businessCategory,
        chapterName: String((m as any).chapterName || (m as any).chapter_name || chapterLabel),
        role,
        presentCount: 0,
        absentCount: 0,
        substituteCount: 0,
        medicalCount: 0,
        lateCount: 0,
        pendingCount: 0,
        totalMeetings: filteredMeetings.length,
        totalAmountCollected: 0,
      });
    });

    const attendanceRecords: typeof empty.attendanceRecords = [];

    filteredMeetings.forEach(meeting => {
      const rawDateVal = meeting.date || (meeting as any).meeting_date || meeting.createdAt || (meeting as any).created_at;
      const parsedDate = parseSafeDate(rawDateVal);
      const meetingDateFormatted = parsedDate ? format(parsedDate, 'dd MMM yyyy') : String(rawDateVal || 'N/A');
      const meetingTitle = meeting.title || meeting.topic || `${chapterLabel} Meeting`;

      eligibleMembers.forEach(m => {
        const canonicalId = String(m.uid || m.id || '').trim();
        const altId = String(m.id || m.uid || '').trim();
        const summaryItem = memberStatsMap.get(canonicalId)!;

        const rawStatus =
          meeting.attendance?.[canonicalId] ??
          meeting.attendance?.[altId] ??
          'Pending';
        const { label, bucket } = normalizeStatusLabel(rawStatus);

        const rawFee =
          meeting.amountCollected?.[canonicalId] ??
          meeting.amountCollected?.[altId] ??
          (meeting as any).amount_collected?.[canonicalId] ??
          (meeting as any).amount_collected?.[altId] ??
          0;
        const amountCollected = Number(rawFee) || 0;

        if (bucket === 'present') {
          summaryItem.presentCount += 1;
        } else if (bucket === 'substitute') {
          summaryItem.substituteCount += 1;
          summaryItem.presentCount += 1;
        } else if (bucket === 'late') {
          summaryItem.lateCount += 1;
          summaryItem.presentCount += 1;
        } else if (bucket === 'medical') {
          summaryItem.medicalCount += 1;
          summaryItem.absentCount += 1;
        } else if (bucket === 'absent') {
          summaryItem.absentCount += 1;
        } else {
          summaryItem.pendingCount += 1;
        }
        summaryItem.totalAmountCollected += amountCollected;

        attendanceRecords.push({
          recordKey: `${meeting.id}_${canonicalId}`,
          memberId: canonicalId,
          memberName: summaryItem.memberName,
          companyName: summaryItem.companyName,
          businessCategory: summaryItem.businessCategory,
          chapterName: summaryItem.chapterName,
          role: summaryItem.role,
          meetingId: String(meeting.id),
          meetingTitle,
          meetingDate: meetingDateFormatted,
          attendanceStatus: label,
          amountCollected,
        });
      });
    });

    const summariesUnsorted = Array.from(memberStatsMap.values()).map(item => ({
      ...item,
      attendanceRate:
        item.totalMeetings > 0
          ? Math.round((item.presentCount / item.totalMeetings) * 100)
          : 0,
    }));

    const summariesSorted = [...summariesUnsorted].sort((a, b) => {
      if (b.attendanceRate !== a.attendanceRate) return b.attendanceRate - a.attendanceRate;
      if (b.presentCount !== a.presentCount) return b.presentCount - a.presentCount;
      if (a.absentCount !== b.absentCount) return a.absentCount - b.absentCount;
      return a.memberName.localeCompare(b.memberName);
    });

    const memberSummaries = assignCompetitionRanks(
      summariesSorted,
      item => `${item.attendanceRate}_${item.presentCount}`
    );

    const top5Attendance = memberSummaries
      .filter(m => m.totalMeetings > 0 && m.presentCount > 0)
      .slice(0, 5);

    return {
      attendanceRecords,
      memberSummaries,
      top5Attendance,
    };
  }, [
    loggedInChapterId,
    loggedInChapterObj,
    meetingDateRangeInfo,
    meetings,
    resolveMeetingChapterId,
    scopedChapterMembers,
    chapters,
  ]);

  // ====================================================
  // 2. LAST MONTH CONTRIBUTORS — LOGGED-IN CHAPTER ONLY + SELECTED DATE RANGE
  // ====================================================
  const contributorsDateRangeInfo = useMemo(
    () =>
      computeDateRangeForFilter(
        contributorsDateFilter,
        contributorsCustomStart,
        contributorsCustomEnd
      ),
    [contributorsDateFilter, contributorsCustomStart, contributorsCustomEnd]
  );

  const lastMonthContributors = useMemo(
    () =>
      computeContributorsWithRecords({
        ctx: contributorHelpersCtx,
        referrals,
        thankYouSlips,
        meetings,
        guestInvitations,
        selectedAssociateId,
        rangeStart: contributorsDateRangeInfo.start,
        rangeEnd: contributorsDateRangeInfo.end,
        rangeLabel: contributorsDateRangeInfo.label,
        isInvalid: contributorsDateRangeInfo.isInvalid,
      }),
    [
      contributorHelpersCtx,
      referrals,
      thankYouSlips,
      meetings,
      guestInvitations,
      selectedAssociateId,
      contributorsDateRangeInfo,
    ]
  );

  // ====================================================
  // 3. ENTIRE BUSINESS PERFORMANCE — ALL CHAPTERS IN PROJECT
  // ====================================================
  const entireBizDateRangeInfo = useMemo(
    () =>
      computeDateRangeForFilter(entireBizDateFilter, entireBizCustomStart, entireBizCustomEnd),
    [entireBizDateFilter, entireBizCustomStart, entireBizCustomEnd]
  );

  const entireBusinessPerformanceStats = useMemo(
    () =>
      computeEntireChapterPerformanceWithRecords({
        ctx: contributorHelpersCtx,
        referrals,
        thankYouSlips,
        meetings,
        guestInvitations,
        rangeStart: entireBizDateRangeInfo.start,
        rangeEnd: entireBizDateRangeInfo.end,
        monthsCount: entireBizDateRangeInfo.monthsCount,
        rangeLabel: entireBizDateRangeInfo.label,
        isInvalid: entireBizDateRangeInfo.isInvalid,
      }),
    [
      contributorHelpersCtx,
      referrals,
      thankYouSlips,
      meetings,
      guestInvitations,
      entireBizDateRangeInfo,
    ]
  );

  // ====================================================
  // 4. WEEKLY PERFORMANCE OF CHAPTER (LOGGED-IN CHAPTER ONLY)
  // ====================================================
  const weeklyChapterDateRangeInfo = useMemo(
    () => computeDateRangeForFilter(weeklyChapterFilter, weeklyChapterCustomStart, weeklyChapterCustomEnd),
    [weeklyChapterFilter, weeklyChapterCustomStart, weeklyChapterCustomEnd]
  );

  const weeklyChapterPerformanceStats = useMemo(
    () =>
      computeWeeklyChapterWithRecords({
        ctx: contributorHelpersCtx,
        referrals,
        thankYouSlips,
        oneToOnes,
        guestInvitations,
        meetings,
        testimonials,
        rangeStart: weeklyChapterDateRangeInfo.start,
        rangeEnd: weeklyChapterDateRangeInfo.end,
        rangeLabel: weeklyChapterDateRangeInfo.label,
        isInvalid: weeklyChapterDateRangeInfo.isInvalid,
      }),
    [
      contributorHelpersCtx,
      referrals,
      thankYouSlips,
      oneToOnes,
      guestInvitations,
      meetings,
      testimonials,
      weeklyChapterDateRangeInfo,
    ]
  );

  // ====================================================
  // 5. TOP PERFORMANCE OF THE WEEK (LAST COMPLETED WEEK ONLY — LOGGED-IN CHAPTER)
  // ====================================================
  const lastCompletedWeekRangeInfo = useMemo(
    () => computeDateRangeForFilter('last_week', '', ''),
    []
  );

  const topPerformanceOfTheWeek = useMemo(
    () =>
      computeTopPerformanceOfWeekWithRecords({
        ctx: contributorHelpersCtx,
        referrals,
        thankYouSlips,
        oneToOnes,
        meetings,
        guestInvitations,
        testimonials,
        rangeStart: lastCompletedWeekRangeInfo.start,
        rangeEnd: lastCompletedWeekRangeInfo.end,
        dateLabel: lastCompletedWeekRangeInfo.label,
      }),
    [
      contributorHelpersCtx,
      referrals,
      thankYouSlips,
      oneToOnes,
      meetings,
      guestInvitations,
      testimonials,
      lastCompletedWeekRangeInfo,
    ]
  );

  const getRankBadgeStyle = (rank: number) => {
    if (rank === 1) return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
    if (rank === 2) return 'bg-slate-400/15 text-slate-300 border-slate-400/30';
    if (rank === 3) return 'bg-orange-500/15 text-orange-400 border-orange-500/30';
    return 'bg-white/5 text-neutral-400 border-white/10';
  };

  const weeklyChapterFilterOptions: { id: WeeklyChapterFilterType; label: string }[] = [
    { id: 'this_week', label: 'This Week' },
    { id: 'last_week', label: 'Last Week' },
    { id: 'this_month', label: 'This Month' },
    { id: 'last_month', label: 'Last Month' },
    { id: 'custom', label: 'Custom Date Range' }
  ];

  const getWeeklyChapterFilterLabel = (f: WeeklyChapterFilterType) => {
    const found = weeklyChapterFilterOptions.find(o => o.id === f);
    return found ? found.label : 'Last Week';
  };

  const meetingFilterOptions: { id: MeetingDateFilterType; label: string }[] = [
    { id: 'last_week', label: 'Last Week' },
    { id: 'this_month', label: 'This Month' },
    { id: 'last_month', label: 'Last Month' },
    { id: 'custom', label: 'Custom Date Range' }
  ];

  const getMeetingFilterLabel = (f: MeetingDateFilterType) => {
    const found = meetingFilterOptions.find(o => o.id === f);
    return found ? found.label : 'Last Week';
  };

  const entireBizFilterOptions: { id: PeriodDateFilterType; label: string }[] = [
    { id: 'this_month', label: 'This Month' },
    { id: 'last_month', label: 'Last Month' },
    { id: 'last_3_months', label: 'Last 3 Months' },
    { id: 'custom', label: 'Custom Date Range' }
  ];

  const getEntireBizFilterLabel = (f: PeriodDateFilterType) => {
    const found = entireBizFilterOptions.find(o => o.id === f);
    return found ? found.label : 'Last 3 Months';
  };

  const chapterDisplayName =
    loggedInChapterObj?.name ||
    (loggedInChapterObj as any)?.chapter_name ||
    'Logged-in Chapter';

  const selectTopPerformerSmart = useCallback((performer: TopPerformerDetailItem, forcedTab?: 'referrals' | 'business_given' | 'one_to_ones' | 'visitors' | 'tasks') => {
    setSelectedTopPerformerId((prev) => {
      if (!forcedTab && prev === performer.memberId) return null;
      return performer.memberId;
    });
    if (forcedTab) {
      setSelectedTopPerformerTab(forcedTab);
    } else if (performer.referralsCount > 0) {
      setSelectedTopPerformerTab('referrals');
    } else if (performer.businessAmount > 0) {
      setSelectedTopPerformerTab('business_given');
    } else if (performer.visitorsCount > 0) {
      setSelectedTopPerformerTab('visitors');
    } else if (performer.oneToOnesCount > 0) {
      setSelectedTopPerformerTab('one_to_ones');
    } else {
      setSelectedTopPerformerTab('tasks');
    }
  }, []);

  const selectContributorMember = useCallback(
    (
      memberId: string,
      slot: 'referrals' | 'business_given' | 'visitors' | 'list',
      defaultTab: 'referrals' | 'business_given' | 'visitors',
      forcedTab?: 'referrals' | 'business_given' | 'visitors'
    ) => {
      setSelectedContributorCategoryAll(null);
      if (!forcedTab && selectedMemberId === memberId && selectedContributorSlot === slot) {
        setSelectedMemberId(null);
        setSelectedContributorSlot(null);
        return;
      }
      setSelectedMemberId(memberId);
      setSelectedContributorSlot(slot);
      setSelectedContributorTab(forcedTab || defaultTab);
    },
    [selectedMemberId, selectedContributorSlot]
  );

  const toggleContributorCategoryAll = useCallback(
    (category: 'referrals' | 'business_given' | 'visitors') => {
      setSelectedMemberId(null);
      setSelectedContributorSlot(null);
      setSelectedContributorCategoryAll((prev) => (prev === category ? null : category));
    },
    []
  );

  // Build inline drilldown datasets matching exact summary counts
  const attendanceDrilldownDataset = useMemo<PerformanceDetailDataset | null>(() => {
    if (!selectedAttendanceDrilldown) return null;
    const { type, memberId, memberName } = selectedAttendanceDrilldown;
    const period = `${getMeetingFilterLabel(meetingDateFilter)} (${meetingDateRangeInfo.label})`;
    const tabs = [
      { key: 'present' as PerformanceMetricTabKey, label: 'Present', count: meetingSummaryStats.presentCount },
      { key: 'absent' as PerformanceMetricTabKey, label: 'Absent', count: meetingSummaryStats.absentCount },
      { key: 'guests' as PerformanceMetricTabKey, label: 'Guests Attended', count: meetingSummaryStats.guestCount },
      { key: 'meetings' as PerformanceMetricTabKey, label: 'Total Meetings', count: meetingSummaryStats.totalMeetings },
    ];

    const filterByMember = (list: typeof meetingSummaryStats.presentRecords) =>
      memberId ? list.filter((r) => r.memberId === memberId) : list;

    if (type === 'present') {
      const records = filterByMember(meetingSummaryStats.presentRecords);
      return {
        key: `att-present-${memberId || 'all'}`,
        activeTab: 'present',
        title: memberName ? `${memberName} — Present Attendance Records` : 'Members Present — Attendance Records',
        subtitle: `Chapter: ${chapterDisplayName} • All confirmed present attendance entries`,
        performancePeriod: period,
        records,
        totalCount: records.length,
        totalAmount: null,
        showAmountColumn: true,
        showTotalAmount: false,
        showDirectionColumn: false,
        memberColumnLabel: 'Member Name',
        detailsColumnLabel: 'Meeting Details',
        selectedMemberFilterName: memberName || null,
        tabs,
      };
    }
    if (type === 'absent') {
      const records = filterByMember(meetingSummaryStats.absentRecords);
      return {
        key: `att-absent-${memberId || 'all'}`,
        activeTab: 'absent',
        title: memberName ? `${memberName} — Absent Attendance Records` : 'Members Absent — Attendance Records',
        subtitle: `Chapter: ${chapterDisplayName} • Absent & medical leave entries`,
        performancePeriod: period,
        records,
        totalCount: records.length,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        showDirectionColumn: false,
        memberColumnLabel: 'Member Name',
        detailsColumnLabel: 'Meeting Details',
        selectedMemberFilterName: memberName || null,
        tabs,
      };
    }
    if (type === 'guests') {
      const records = filterByMember(meetingSummaryStats.guestRecords);
      return {
        key: `att-guests-${memberId || 'all'}`,
        activeTab: 'guests',
        title: 'Guest Count — Confirmed Present Visitors',
        subtitle: `Chapter: ${chapterDisplayName} • Visitors marked present in chapter meetings`,
        performancePeriod: period,
        records,
        totalCount: records.length,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        showDirectionColumn: false,
        memberColumnLabel: 'Invited By (Member)',
        detailsColumnLabel: 'Visitor & Meeting Details',
        selectedMemberFilterName: memberName || null,
        tabs,
      };
    }
    const totalFees = meetingSummaryStats.meetingRecords.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    return {
      key: 'att-meetings',
      activeTab: 'meetings',
      title: 'Total Meetings — Chapter Sessions',
      subtitle: `Chapter: ${chapterDisplayName} • Non-cancelled chapter meetings in period`,
      performancePeriod: period,
      records: meetingSummaryStats.meetingRecords,
      totalCount: meetingSummaryStats.meetingRecords.length,
      totalAmount: totalFees > 0 ? totalFees : null,
      showAmountColumn: totalFees > 0,
      showTotalAmount: totalFees > 0,
      showDirectionColumn: false,
      memberColumnLabel: 'Host / Organizer',
      detailsColumnLabel: 'Meeting & Attendance Summary',
      tabs,
    };
  }, [selectedAttendanceDrilldown, meetingSummaryStats, meetingDateFilter, meetingDateRangeInfo.label, chapterDisplayName]);

  const buildContributorDataset = useCallback(
    (
      type: 'referrals' | 'business_given' | 'visitors',
      memberId: string | null
    ): PerformanceDetailDataset => {
      const period = `${getEntireBizFilterLabel(contributorsDateFilter)} (${contributorsDateRangeInfo.label})`;
      const memberName = memberId ? resolveMemberName(memberId) : null;

      const filterList = (list: typeof lastMonthContributors.referralRecords) =>
        memberId ? list.filter((r) => r.memberId === memberId) : list;

      const scopedRefs = filterList(lastMonthContributors.referralRecords);
      const scopedSlips = filterList(lastMonthContributors.businessSlipRecords);
      const scopedVisitors = filterList(lastMonthContributors.visitorRecords);
      const scopedBizSum = scopedSlips.reduce((s, r) => s + (Number(r.amount) || 0), 0);

      const tabs = [
        { key: 'referrals' as PerformanceMetricTabKey, label: 'Top Referral', count: scopedRefs.length },
        {
          key: 'business_given' as PerformanceMetricTabKey,
          label: 'Top Business Given',
          count: scopedSlips.length,
          totalAmount: scopedBizSum,
        },
        { key: 'visitors' as PerformanceMetricTabKey, label: 'Top Visitor Got In', count: scopedVisitors.length },
      ];

      if (type === 'referrals') {
        return {
          key: `contrib-ref-${memberId || 'all'}`,
          activeTab: 'referrals',
          title: memberName ? `${memberName} — Referral Records` : 'Top Referral — Complete Referral Records',
          subtitle: `Chapter: ${chapterDisplayName} • Normal referrals given (Admin Member excluded)`,
          performancePeriod: period,
          records: scopedRefs,
          totalCount: scopedRefs.length,
          totalAmount: null,
          showAmountColumn: scopedRefs.some((r) => r.amount !== null && r.amount > 0),
          showTotalAmount: false,
          showDirectionColumn: true,
          memberColumnLabel: 'Given By (Member)',
          detailsColumnLabel: 'Referral Details',
          selectedMemberFilterName: memberName,
          tabs,
        };
      }

      if (type === 'business_given') {
        return {
          key: `contrib-biz-${memberId || 'all'}`,
          activeTab: 'business_given',
          title: memberName ? `${memberName} — Business Given Records` : 'Top Business Given — Verified Slips',
          subtitle: `Chapter: ${chapterDisplayName} • Verified Thank You Slips & transaction amounts`,
          performancePeriod: period,
          records: scopedSlips,
          totalCount: scopedSlips.length,
          totalAmount: scopedBizSum,
          showAmountColumn: true,
          showTotalAmount: true,
          showDirectionColumn: true,
          memberColumnLabel: 'Generated By (Member)',
          detailsColumnLabel: 'Business / Slip Details',
          selectedMemberFilterName: memberName,
          tabs,
        };
      }

      return {
        key: `contrib-vis-${memberId || 'all'}`,
        activeTab: 'visitors',
        title: memberName ? `${memberName} — Visitor Records` : 'Top Visitor Got In — Present Visitors',
        subtitle: `Chapter: ${chapterDisplayName} • Confirmed present visitors invited by chapter members`,
        performancePeriod: period,
        records: scopedVisitors,
        totalCount: scopedVisitors.length,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        showDirectionColumn: true,
        memberColumnLabel: 'Invited By (Member)',
        detailsColumnLabel: 'Visitor & Meeting Details',
        selectedMemberFilterName: memberName,
        tabs,
      };
    },
    [lastMonthContributors, contributorsDateFilter, contributorsDateRangeInfo.label, chapterDisplayName, resolveMemberName]
  );

  const selectedContributorSummary = useMemo(() => {
    if (!selectedMemberId) return null;
    const refs = lastMonthContributors.referralRecords.filter((r) => r.memberId === selectedMemberId);
    const slips = lastMonthContributors.businessSlipRecords.filter((r) => r.memberId === selectedMemberId);
    const visitors = lastMonthContributors.visitorRecords.filter((r) => r.memberId === selectedMemberId);
    const bizAmount = slips.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const rowMeta = lastMonthContributors.allMemberContributions.find(
      (r) => r.memberId === selectedMemberId
    );
    return {
      memberId: selectedMemberId,
      name: rowMeta?.name || resolveMemberName(selectedMemberId),
      companyName: rowMeta?.companyName || '',
      businessCategory: rowMeta?.businessCategory || '',
      rank: rowMeta?.rank || 0,
      latestDate: rowMeta?.latestDate || '',
      referralsCount: refs.length,
      slipsCount: slips.length,
      businessAmount: bizAmount,
      visitorsCount: visitors.length,
    };
  }, [selectedMemberId, lastMonthContributors, resolveMemberName]);

  const contributorMemberDataset = useMemo<PerformanceDetailDataset | null>(() => {
    if (!selectedMemberId) return null;
    return buildContributorDataset(selectedContributorTab, selectedMemberId);
  }, [selectedMemberId, selectedContributorTab, buildContributorDataset]);

  const contributorCategoryAllDataset = useMemo<PerformanceDetailDataset | null>(() => {
    if (!selectedContributorCategoryAll || selectedMemberId) return null;
    return buildContributorDataset(selectedContributorCategoryAll, null);
  }, [selectedContributorCategoryAll, selectedMemberId, buildContributorDataset]);

  const renderContributorMemberExpandedPanel = () => {
    if (!selectedMemberId || !selectedContributorSummary || !contributorMemberDataset) {
      return null;
    }
    const accentColor =
      selectedContributorTab === 'business_given'
        ? 'emerald'
        : selectedContributorTab === 'visitors'
          ? 'blue'
          : 'red';
    return (
      <div className="border-t border-white/10 p-3 sm:p-5 space-y-3.5 sm:space-y-4 bg-[#0B1220]">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3.5 border-b border-white/5">
          <div className="flex items-start gap-3 min-w-0">
            {selectedContributorSummary.rank > 0 && (
              <span
                className={cn(
                  'px-2.5 py-1 rounded-lg text-xs font-black border shrink-0 mt-0.5',
                  getRankBadgeStyle(selectedContributorSummary.rank)
                )}
              >
                #{selectedContributorSummary.rank}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-white/5 text-neutral-300 border border-white/10">
                  Member Contribution Details
                </span>
                {selectedContributorSummary.latestDate && (
                  <span className="text-[10px] font-semibold text-[#9CA3AF]">
                    Latest: {selectedContributorSummary.latestDate}
                  </span>
                )}
              </div>
              <h4 className="text-base sm:text-lg font-black text-white mt-1.5 leading-snug break-words">
                {selectedContributorSummary.name}
              </h4>
              <p className="text-[11px] font-semibold text-[#9CA3AF] leading-relaxed mt-0.5 break-words">
                {[
                  selectedContributorSummary.companyName,
                  selectedContributorSummary.businessCategory,
                  `Chapter: ${chapterDisplayName}`,
                ]
                  .filter(Boolean)
                  .join(' • ')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setSelectedMemberId(null);
              setSelectedContributorSlot(null);
            }}
            className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto min-h-[40px] sm:min-h-0 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 hover:text-white transition-colors cursor-pointer shrink-0"
          >
            <X size={14} />
            <span>Close</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={() => setSelectedContributorTab('referrals')}
            className={cn(
              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] transition-all cursor-pointer',
              selectedContributorTab === 'referrals'
                ? 'border-[#E53935]/60 ring-1 ring-[#E53935]/30'
                : 'border-white/5 hover:border-[#E53935]/35'
            )}
          >
            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
              Referrals Given
            </span>
            <span className="text-lg sm:text-xl font-black text-[#E53935] mt-1 block tabular-nums">
              {selectedContributorSummary.referralsCount}
            </span>
            <span className="text-[11px] font-semibold text-[#9CA3AF] block mt-0.5">
              Tap to view referrals
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedContributorTab('business_given')}
            className={cn(
              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] transition-all cursor-pointer',
              selectedContributorTab === 'business_given'
                ? 'border-emerald-500/60 ring-1 ring-emerald-500/30'
                : 'border-white/5 hover:border-emerald-500/35'
            )}
          >
            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
              Business Given
            </span>
            <span className="text-lg sm:text-xl font-black text-emerald-400 mt-1 block tabular-nums break-words">
              ₹{Math.round(selectedContributorSummary.businessAmount).toLocaleString('en-IN')}
            </span>
            <span className="text-[11px] font-semibold text-[#9CA3AF] block mt-0.5">
              {selectedContributorSummary.slipsCount}{' '}
              {selectedContributorSummary.slipsCount === 1 ? 'Slip' : 'Slips'} • Tap to view slips
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedContributorTab('visitors')}
            className={cn(
              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] transition-all cursor-pointer',
              selectedContributorTab === 'visitors'
                ? 'border-blue-500/60 ring-1 ring-blue-500/30'
                : 'border-white/5 hover:border-blue-500/35'
            )}
          >
            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
              Visitors Got In
            </span>
            <span className="text-lg sm:text-xl font-black text-blue-400 mt-1 block tabular-nums">
              {selectedContributorSummary.visitorsCount}
            </span>
            <span className="text-[11px] font-semibold text-[#9CA3AF] block mt-0.5">
              Tap to view visitors
            </span>
          </button>
        </div>

        <InlinePerformanceDrilldown
          embedded
          dataset={contributorMemberDataset}
          onClose={() => {
            setSelectedMemberId(null);
            setSelectedContributorSlot(null);
          }}
          onSelectTab={(tab) => {
            if (tab === 'referrals' || tab === 'business_given' || tab === 'visitors') {
              setSelectedContributorTab(tab);
            }
          }}
          accentColor={accentColor}
          generatedBy={profile?.name || 'Member'}
        />
      </div>
    );
  };

  const entireBizDrilldownDataset = useMemo<PerformanceDetailDataset | null>(() => {
    if (!selectedEntireBizTab) return null;
    const period = `${getEntireBizFilterLabel(entireBizDateFilter)} (${entireBizDateRangeInfo.label})`;
    const tabs = [
      {
        key: 'referrals' as PerformanceMetricTabKey,
        label: 'Referrals Given',
        count: entireBusinessPerformanceStats.referralRecords.length,
      },
      {
        key: 'business_given' as PerformanceMetricTabKey,
        label: 'Business Given',
        count: entireBusinessPerformanceStats.businessSlipRecords.length,
        totalAmount: entireBusinessPerformanceStats.totalBusinessGiven,
      },
      {
        key: 'visitors' as PerformanceMetricTabKey,
        label: 'Visitors Got In',
        count: entireBusinessPerformanceStats.visitorRecords.length,
      },
    ];

    if (selectedEntireBizTab === 'referrals') {
      return {
        key: 'entire-ref',
        activeTab: 'referrals',
        title: 'Entire Chapter Performance — All Referrals Given',
        subtitle: `Cross-chapter referrals (${entireBusinessPerformanceStats.monthsCount} ${entireBusinessPerformanceStats.monthsCount === 1 ? 'Month' : 'Months'}) — Admin Member excluded`,
        performancePeriod: period,
        records: entireBusinessPerformanceStats.referralRecords,
        totalCount: entireBusinessPerformanceStats.totalReferrals,
        totalAmount: null,
        showAmountColumn: entireBusinessPerformanceStats.referralRecords.some((r) => r.amount !== null && r.amount > 0),
        showTotalAmount: false,
        showDirectionColumn: true,
        memberColumnLabel: 'Given By (Member)',
        detailsColumnLabel: 'Referral Details',
        tabs,
      };
    }

    if (selectedEntireBizTab === 'business_given') {
      return {
        key: 'entire-biz',
        activeTab: 'business_given',
        title: 'Entire Chapter Performance — Business Given Transactions',
        subtitle: `Cross-chapter verified Thank You Slips (${entireBusinessPerformanceStats.monthsCount} ${entireBusinessPerformanceStats.monthsCount === 1 ? 'Month' : 'Months'})`,
        performancePeriod: period,
        records: entireBusinessPerformanceStats.businessSlipRecords,
        totalCount: entireBusinessPerformanceStats.businessSlipRecords.length,
        totalAmount: entireBusinessPerformanceStats.totalBusinessGiven,
        showAmountColumn: true,
        showTotalAmount: true,
        showDirectionColumn: true,
        memberColumnLabel: 'Generated By (Member)',
        detailsColumnLabel: 'Business / Slip Details',
        tabs,
      };
    }

    return {
      key: 'entire-vis',
      activeTab: 'visitors',
      title: 'Entire Chapter Performance — Visitors Got In',
      subtitle: `Cross-chapter confirmed present visitors (${entireBusinessPerformanceStats.monthsCount} ${entireBusinessPerformanceStats.monthsCount === 1 ? 'Month' : 'Months'})`,
      performancePeriod: period,
      records: entireBusinessPerformanceStats.visitorRecords,
      totalCount: entireBusinessPerformanceStats.totalVisitorsGotIn,
      totalAmount: null,
      showAmountColumn: false,
      showTotalAmount: false,
      showDirectionColumn: true,
      memberColumnLabel: 'Invited By (Member)',
      detailsColumnLabel: 'Visitor & Meeting Details',
      tabs,
    };
  }, [selectedEntireBizTab, entireBusinessPerformanceStats, entireBizDateFilter, entireBizDateRangeInfo.label]);

  const weeklyChapterDrilldownDataset = useMemo<PerformanceDetailDataset | null>(() => {
    if (!selectedWeeklyChapterTab) return null;
    const period = `${getWeeklyChapterFilterLabel(weeklyChapterFilter)} (${weeklyChapterDateRangeInfo.label})`;
    const tabs = [
      { key: 'referrals' as PerformanceMetricTabKey, label: 'Referrals', count: weeklyChapterPerformanceStats.totalReferrals },
      {
        key: 'business_given' as PerformanceMetricTabKey,
        label: 'Business',
        count: weeklyChapterPerformanceStats.businessRecords.length,
        totalAmount: weeklyChapterPerformanceStats.totalBusiness,
      },
      { key: 'one_to_ones' as PerformanceMetricTabKey, label: '1-to-1 Meetings', count: weeklyChapterPerformanceStats.totalOneToOnes },
      { key: 'visitors' as PerformanceMetricTabKey, label: 'Visitors', count: weeklyChapterPerformanceStats.totalVisitors },
      { key: 'testimonials' as PerformanceMetricTabKey, label: 'Testimonials', count: weeklyChapterPerformanceStats.totalTestimonials },
    ];

    if (selectedWeeklyChapterTab === 'referrals') {
      return {
        key: 'weekly-ref',
        activeTab: 'referrals',
        title: 'Weekly Chapter Performance — Referrals',
        subtitle: `Chapter: ${chapterDisplayName} • Normal referrals in selected period`,
        performancePeriod: period,
        records: weeklyChapterPerformanceStats.referralRecords,
        totalCount: weeklyChapterPerformanceStats.totalReferrals,
        totalAmount: null,
        showAmountColumn: weeklyChapterPerformanceStats.referralRecords.some((r) => r.amount !== null && r.amount > 0),
        showTotalAmount: false,
        showDirectionColumn: true,
        memberColumnLabel: 'Given By (Member)',
        detailsColumnLabel: 'Referral Details',
        tabs,
      };
    }
    if (selectedWeeklyChapterTab === 'business_given') {
      return {
        key: 'weekly-biz',
        activeTab: 'business_given',
        title: 'Weekly Chapter Performance — Business Value',
        subtitle: `Chapter: ${chapterDisplayName} • Verified business slips matching Total Business`,
        performancePeriod: period,
        records: weeklyChapterPerformanceStats.businessRecords,
        totalCount: weeklyChapterPerformanceStats.businessRecords.length,
        totalAmount: weeklyChapterPerformanceStats.totalBusiness,
        showAmountColumn: true,
        showTotalAmount: true,
        showDirectionColumn: true,
        memberColumnLabel: 'Generated By (Member)',
        detailsColumnLabel: 'Business / Slip Details',
        tabs,
      };
    }
    if (selectedWeeklyChapterTab === 'one_to_ones') {
      return {
        key: 'weekly-o2o',
        activeTab: 'one_to_ones',
        title: 'Weekly Chapter Performance — 1-to-1 Meetings',
        subtitle: `Chapter: ${chapterDisplayName} • Non-cancelled member 1-to-1 meetings`,
        performancePeriod: period,
        records: weeklyChapterPerformanceStats.oneToOneRecords,
        totalCount: weeklyChapterPerformanceStats.totalOneToOnes,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        showDirectionColumn: false,
        memberColumnLabel: 'Member',
        detailsColumnLabel: '1-to-1 Meeting Details',
        tabs,
      };
    }
    if (selectedWeeklyChapterTab === 'visitors') {
      return {
        key: 'weekly-vis',
        activeTab: 'visitors',
        title: 'Weekly Chapter Performance — Present Visitors',
        subtitle: `Chapter: ${chapterDisplayName} • Visitors confirmed present in period`,
        performancePeriod: period,
        records: weeklyChapterPerformanceStats.visitorRecords,
        totalCount: weeklyChapterPerformanceStats.totalVisitors,
        totalAmount: null,
        showAmountColumn: false,
        showTotalAmount: false,
        showDirectionColumn: true,
        memberColumnLabel: 'Invited By (Member)',
        detailsColumnLabel: 'Visitor & Meeting Details',
        tabs,
      };
    }
    return {
      key: 'weekly-test',
      activeTab: 'testimonials',
      title: 'Weekly Chapter Performance — Testimonials',
      subtitle: `Chapter: ${chapterDisplayName} • Testimonials exchanged in period`,
      performancePeriod: period,
      records: weeklyChapterPerformanceStats.testimonialRecords,
      totalCount: weeklyChapterPerformanceStats.totalTestimonials,
      totalAmount: null,
      showAmountColumn: false,
      showTotalAmount: false,
      showDirectionColumn: true,
      memberColumnLabel: 'Member Name',
      detailsColumnLabel: 'Testimonial Details',
      tabs,
    };
  }, [selectedWeeklyChapterTab, weeklyChapterPerformanceStats, weeklyChapterFilter, weeklyChapterDateRangeInfo.label, chapterDisplayName]);

  const buildMeetingAttendanceSections = (): ExportSection[] => {
    const sub = `Chapter: ${chapterDisplayName} | Period (${getMeetingFilterLabel(meetingDateFilter)}): ${meetingDateRangeInfo.label}`;
    const totalSummaryFees = attendanceReportDetails.memberSummaries.reduce(
      (sum, m) => sum + m.totalAmountCollected,
      0
    );

    const summarySection: ExportSection = {
      title: '1A. Attendance Summary Overview',
      subtitle: sub,
      columns: [
        { key: 'metric', header: 'Attendance Metric' },
        { key: 'value', header: 'Count', align: 'right' },
      ],
      rows: [
        { metric: 'Total Meetings', value: meetingSummaryStats.totalMeetings },
        { metric: 'Members Present', value: meetingSummaryStats.presentCount },
        { metric: 'Members Absent', value: meetingSummaryStats.absentCount },
        { metric: 'Guests Attended (Present)', value: meetingSummaryStats.guestCount },
        { metric: 'Total Attendance Records', value: attendanceReportDetails.attendanceRecords.length },
      ],
    };

    const top5Section: ExportSection = {
      title: '1B. Top 5 Members (Attendance)',
      subtitle: sub,
      columns: [
        { key: 'rank', header: 'Rank', align: 'center' },
        { key: 'memberName', header: 'Member Name' },
        { key: 'companyName', header: 'Company Name' },
        { key: 'businessCategory', header: 'Business Category' },
        { key: 'attended', header: 'Present / Meetings', align: 'center' },
        { key: 'rate', header: 'Attendance %', align: 'right' },
      ],
      rows: attendanceReportDetails.top5Attendance.map(m => ({
        rank: `#${m.rank}`,
        memberName: m.memberName,
        companyName: m.companyName,
        businessCategory: m.businessCategory,
        attended: `${m.presentCount} / ${m.totalMeetings}`,
        rate: `${m.attendanceRate}%`,
      })),
      emptyMessage: 'No member attendance recorded for selected period.',
    };

    const memberSummaryRows = attendanceReportDetails.memberSummaries.map(m => ({
      rank: `#${m.rank}`,
      memberName: m.memberName,
      companyName: m.companyName,
      businessCategory: m.businessCategory,
      chapterName: m.chapterName,
      present: m.presentCount,
      absent: m.absentCount,
      totalMeetings: m.totalMeetings,
      rate: `${m.attendanceRate}%`,
      amountCollected: `₹${Math.round(m.totalAmountCollected).toLocaleString('en-IN')}`,
    }));

    if (memberSummaryRows.length > 0) {
      memberSummaryRows.push({
        rank: '',
        memberName: `TOTAL (${attendanceReportDetails.memberSummaries.length} Members)`,
        companyName: '',
        businessCategory: '',
        chapterName: chapterDisplayName,
        present: meetingSummaryStats.presentCount,
        absent: meetingSummaryStats.absentCount,
        totalMeetings: meetingSummaryStats.totalMeetings,
        rate: '',
        amountCollected: `₹${Math.round(totalSummaryFees).toLocaleString('en-IN')}`,
      });
    }

    const memberSummarySection: ExportSection = {
      title: '1C. Member Attendance Totals',
      subtitle: sub,
      columns: [
        { key: 'rank', header: 'Rank', align: 'center' },
        { key: 'memberName', header: 'Member Name' },
        { key: 'companyName', header: 'Company Name' },
        { key: 'businessCategory', header: 'Business Category' },
        { key: 'chapterName', header: 'Chapter Name' },
        { key: 'present', header: 'Present', align: 'right' },
        { key: 'absent', header: 'Absent', align: 'right' },
        { key: 'totalMeetings', header: 'Total Meetings', align: 'right' },
        { key: 'rate', header: 'Attendance %', align: 'right' },
        { key: 'amountCollected', header: 'Amount Collected', align: 'right' },
      ],
      rows: memberSummaryRows,
      emptyMessage: 'No eligible members found for this chapter.',
    };

    const fullRecordsSection: ExportSection = {
      title: '1D. Complete Attendance Records',
      subtitle: sub,
      columns: [
        { key: 'memberName', header: 'Member Name' },
        { key: 'companyName', header: 'Company Name' },
        { key: 'businessCategory', header: 'Business Category' },
        { key: 'chapterName', header: 'Chapter Name' },
        { key: 'meetingDate', header: 'Meeting Date' },
        { key: 'meetingTitle', header: 'Meeting' },
        { key: 'role', header: 'Role' },
        { key: 'attendanceStatus', header: 'Attendance Status', align: 'center' },
        { key: 'amountCollected', header: 'Amount Collected', align: 'right' },
      ],
      rows: attendanceReportDetails.attendanceRecords.map(rec => ({
        memberName: rec.memberName,
        companyName: rec.companyName,
        businessCategory: rec.businessCategory,
        chapterName: rec.chapterName,
        meetingDate: rec.meetingDate,
        meetingTitle: rec.meetingTitle,
        role: rec.role,
        attendanceStatus: rec.attendanceStatus,
        amountCollected: `₹${Math.round(rec.amountCollected).toLocaleString('en-IN')}`,
      })),
      emptyMessage: 'No attendance records found for the selected date range.',
    };

    return [summarySection, top5Section, memberSummarySection, fullRecordsSection];
  };

  const buildContributorsSections = (): ExportSection[] => {
    const assocName =
      selectedAssociateId === 'ALL'
        ? 'All Members'
        : activeChapterAssociates.find(
            (m) => String(m.uid || m.id) === String(selectedAssociateId)
          )?.name || selectedAssociateId;
    const sub = `Chapter: ${chapterDisplayName} | Period (${getEntireBizFilterLabel(contributorsDateFilter)}): ${contributorsDateRangeInfo.label} | Associate: ${assocName}`;

    const memberRows = lastMonthContributors.allMemberContributions.map((m) => ({
      rank: m.rank > 0 ? `#${m.rank}` : '—',
      memberName: m.name,
      companyName: m.companyName,
      businessCategory: m.businessCategory,
      referrals: m.referralsCount,
      slips: m.slipsCount,
      amount: `₹${Math.round(m.contributionAmount).toLocaleString('en-IN')}`,
      visitors: m.visitorsCount,
      latestDate: m.latestDate,
    }));

    if (memberRows.length > 0) {
      memberRows.push({
        rank: '',
        memberName: `TOTAL (${lastMonthContributors.totals.totalMembers} Members)`,
        companyName: '',
        businessCategory: '',
        referrals: lastMonthContributors.totals.totalReferrals,
        slips: lastMonthContributors.totals.totalSlips,
        amount: `₹${Math.round(lastMonthContributors.totals.totalAmount).toLocaleString('en-IN')}`,
        visitors: lastMonthContributors.totals.totalVisitors,
        latestDate: '',
      });
    }

    const txRows = lastMonthContributors.contributionTransactions.map((t) => ({
      date: t.date,
      memberName: t.memberName,
      companyName: t.companyName,
      businessCategory: t.businessCategory,
      receivedBy: t.receivedByName,
      referralId: t.referralId,
      amount: `₹${Math.round(t.amount).toLocaleString('en-IN')}`,
    }));

    if (txRows.length > 0) {
      const txSum = lastMonthContributors.contributionTransactions.reduce((s, t) => s + t.amount, 0);
      txRows.push({
        date: 'TOTAL',
        memberName: `${lastMonthContributors.contributionTransactions.length} Contribution Record(s)`,
        companyName: '',
        businessCategory: '',
        receivedBy: '',
        referralId: '',
        amount: `₹${Math.round(txSum).toLocaleString('en-IN')}`,
      });
    }

    return [
      {
        title: '2A. Top 5 Business Given Contributors',
        subtitle: sub,
        columns: [
          { key: 'rank', header: 'Rank', align: 'center' },
          { key: 'memberName', header: 'Member Name' },
          { key: 'companyName', header: 'Company Name' },
          { key: 'businessCategory', header: 'Business Category' },
          { key: 'slips', header: 'Business Slips', align: 'right' },
          { key: 'amount', header: 'Contribution Amount (INR)', align: 'right' },
        ],
        rows: lastMonthContributors.topBusinessGiven.map((b) => ({
          rank: b.rank > 0 ? `#${b.rank}` : '—',
          memberName: b.name,
          companyName: b.companyName,
          businessCategory: b.businessCategory,
          slips: b.count,
          amount: `₹${Math.round(b.amount).toLocaleString('en-IN')}`,
        })),
        emptyMessage: 'No business given recorded for selected period.',
      },
      {
        title: '2B. Top 5 Referral Contributors',
        subtitle: sub,
        columns: [
          { key: 'rank', header: 'Rank', align: 'center' },
          { key: 'memberName', header: 'Member Name' },
          { key: 'companyName', header: 'Company Name' },
          { key: 'businessCategory', header: 'Business Category' },
          { key: 'referrals', header: 'Referrals Given', align: 'right' },
        ],
        rows: lastMonthContributors.topReferrals.map((r) => ({
          rank: r.rank > 0 ? `#${r.rank}` : '—',
          memberName: r.name,
          companyName: r.companyName,
          businessCategory: r.businessCategory,
          referrals: r.count,
        })),
        emptyMessage: 'No referrals recorded for selected period.',
      },
      {
        title: '2C. Top 5 Visitor Contributors',
        subtitle: sub,
        columns: [
          { key: 'rank', header: 'Rank', align: 'center' },
          { key: 'memberName', header: 'Member Name' },
          { key: 'companyName', header: 'Company Name' },
          { key: 'businessCategory', header: 'Business Category' },
          { key: 'visitors', header: 'Visitors Got In', align: 'right' },
        ],
        rows: lastMonthContributors.topVisitors.map((v) => ({
          rank: v.rank > 0 ? `#${v.rank}` : '—',
          memberName: v.name,
          companyName: v.companyName,
          businessCategory: v.businessCategory,
          visitors: v.count,
        })),
        emptyMessage: 'No visitors recorded for selected period.',
      },
      {
        title: '2D. Complete Member Contribution List',
        subtitle: sub,
        columns: [
          { key: 'rank', header: 'Rank', align: 'center' },
          { key: 'memberName', header: 'Member Name' },
          { key: 'companyName', header: 'Company Name' },
          { key: 'businessCategory', header: 'Business Category' },
          { key: 'referrals', header: 'Referrals', align: 'right' },
          { key: 'slips', header: 'Slips', align: 'right' },
          { key: 'amount', header: 'Contribution Amount (INR)', align: 'right' },
          { key: 'visitors', header: 'Visitors', align: 'right' },
          { key: 'latestDate', header: 'Latest Activity Date' },
        ],
        rows: memberRows,
        emptyMessage: 'No member contributions found for selected period.',
      },
      {
        title: '2E. Detailed Contribution Transactions',
        subtitle: sub,
        columns: [
          { key: 'date', header: 'Date' },
          { key: 'memberName', header: 'Member Name' },
          { key: 'companyName', header: 'Company Name' },
          { key: 'businessCategory', header: 'Business Category' },
          { key: 'receivedBy', header: 'Business Given To' },
          { key: 'referralId', header: 'Referral ID' },
          { key: 'amount', header: 'Contribution Amount (INR)', align: 'right' },
        ],
        rows: txRows,
        emptyMessage: 'No contribution transactions recorded for selected period.',
      },
    ];
  };

  const buildEntireChapterPerformanceSection = (): ExportSection => ({
    title: '3. Entire Chapter Performance',
    subtitle: `Period (${getEntireBizFilterLabel(entireBizDateFilter)}): ${entireBizDateRangeInfo.label}`,
    columns: [
      { key: 'metric', header: 'Performance Metric' },
      { key: 'average', header: 'Monthly Average', align: 'right' },
      { key: 'total', header: 'Period Total', align: 'right' },
      { key: 'months', header: 'Months Covered', align: 'center' },
    ],
    rows: [
      {
        metric: 'Referrals Given',
        average: formatAverageMetric(entireBusinessPerformanceStats.avgReferrals),
        total: entireBusinessPerformanceStats.totalReferrals,
        months: entireBusinessPerformanceStats.monthsCount,
      },
      {
        metric: 'Business Given',
        average: formatAverageCurrency(entireBusinessPerformanceStats.avgBusinessGiven),
        total: `₹${entireBusinessPerformanceStats.totalBusinessGiven.toLocaleString('en-IN')}`,
        months: entireBusinessPerformanceStats.monthsCount,
      },
      {
        metric: 'Visitors Got In',
        average: formatAverageMetric(entireBusinessPerformanceStats.avgVisitorsGotIn),
        total: entireBusinessPerformanceStats.totalVisitorsGotIn,
        months: entireBusinessPerformanceStats.monthsCount,
      },
    ],
  });

  const buildWeeklyChapterSection = (): ExportSection => ({
    title: '4. Weekly Performance of Chapter',
    subtitle: `Chapter: ${chapterDisplayName} | Period (${getWeeklyChapterFilterLabel(weeklyChapterFilter)}): ${weeklyChapterDateRangeInfo.label}`,
    columns: [
      { key: 'metric', header: 'Metric' },
      { key: 'value', header: 'Value', align: 'right' },
    ],
    rows: [
      { metric: 'Total Referrals', value: weeklyChapterPerformanceStats.totalReferrals },
      { metric: 'Total Business', value: `₹${weeklyChapterPerformanceStats.totalBusiness.toLocaleString('en-IN')}` },
      { metric: 'Total 1-to-1 Meetings', value: weeklyChapterPerformanceStats.totalOneToOnes },
      { metric: 'Total Visitors (Present)', value: weeklyChapterPerformanceStats.totalVisitors },
      { metric: 'Total Testimonials', value: weeklyChapterPerformanceStats.totalTestimonials },
    ],
  });

  const buildTopPerformersSection = (): ExportSection => ({
    title: '5. Top Performance of the Week',
    subtitle: `Chapter: ${chapterDisplayName} | Last Completed Week: ${topPerformanceOfTheWeek.dateLabel}`,
    columns: [
      { key: 'rank', header: 'Rank', align: 'center' },
      { key: 'name', header: 'Member Name' },
      { key: 'category', header: 'Category' },
      { key: 'growthScore', header: 'Growth Score', align: 'right' },
      { key: 'status', header: 'Status', align: 'center' },
      { key: 'tasks', header: 'Workspace Tasks', align: 'center' },
      { key: 'referrals', header: 'Referrals Given', align: 'right' },
      { key: 'business', header: 'Business Given (INR)', align: 'right' },
      { key: 'oneToOnes', header: '1-to-1s', align: 'right' },
      { key: 'visitors', header: 'Visitors', align: 'right' },
    ],
    rows: topPerformanceOfTheWeek.topPerformers.map((p) => ({
      rank: `#${p.rank}`,
      name: p.name,
      category: p.category || '',
      growthScore: `${p.growthScore}%`,
      status: p.status,
      tasks: `${p.completedTasks}/${p.totalTasks}`,
      referrals: p.referralsCount,
      business: `₹${p.businessAmount.toLocaleString('en-IN')}`,
      oneToOnes: p.oneToOnesCount,
      visitors: p.visitorsCount,
    })),
    emptyMessage: 'No top performer activity recorded for last week.',
  });

  const buildFullReportsPayload = (): ReportExportPayload => ({
    title: 'Chapter Performance & Analytics Reports',
    subtitle: `Chapter: ${chapterDisplayName}`,
    fileName: `${chapterDisplayName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_performance_reports`,
    generatedBy: profile?.name || 'Member',
    orientation: 'landscape',
    sections: [
      ...buildMeetingAttendanceSections(),
      ...buildContributorsSections(),
      buildEntireChapterPerformanceSection(),
      buildWeeklyChapterSection(),
      buildTopPerformersSection(),
    ],
  });

  return (
    <div className="w-full max-w-[1400px] mx-auto space-y-8 pb-20">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#111827] border border-white/5 rounded-[20px] px-5 py-4">
        <div>
          <h1 className="text-lg sm:text-xl font-black text-white tracking-tight">
            Chapter Performance Reports
          </h1>
          <p className="text-xs font-semibold text-[#9CA3AF] mt-0.5">
            {chapterDisplayName} • Export full report or individual sections in CSV, PDF, or Excel
          </p>
        </div>
        <ReportExportMenu
          getPayload={buildFullReportsPayload}
          label="Export Full Report"
          size="md"
        />
      </div>
      {/* Error Banner if Supabase fetch encountered an error */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
            <p className="text-sm font-semibold text-red-300">{error}</p>
          </div>
          <button
            type="button"
            onClick={() => fetchReportData(false, true)}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-200 text-xs font-bold transition-colors"
          >
            <RefreshCw size={14} />
            Retry
          </button>
        </div>
      )}

      {/* ====================================================
          1. MEETING ATTENDANCE SUMMARY (LOGGED-IN USER'S CHAPTER ONLY)
         ==================================================== */}
      <section className="bg-[#111827] border border-white/5 rounded-[24px] p-5 sm:p-7 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/5 pb-5">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#E53935]/15 border border-[#E53935]/30 flex items-center justify-center text-[#E53935]">
                <Calendar size={18} />
              </div>
              <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                Meeting Attendance Summary
              </h1>
            </div>
            <p className="text-xs font-semibold text-[#9CA3AF] mt-1.5">
              Period ({getMeetingFilterLabel(meetingDateFilter)}):{' '}
              <span className="text-white">{meetingDateRangeInfo.label}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
            <ReportExportMenu
              mode="buttons"
              getPayload={() => ({
                title: 'Attendance Report',
                subtitle: `Chapter: ${chapterDisplayName}`,
                fileName: 'attendance_report',
                generatedBy: profile?.name || 'Member',
                orientation: 'landscape',
                filters: [
                  { label: 'Filter', value: getMeetingFilterLabel(meetingDateFilter) },
                  { label: 'Period', value: meetingDateRangeInfo.label },
                ],
                summary: [
                  { label: 'Total Meetings', value: meetingSummaryStats.totalMeetings },
                  { label: 'Members Present', value: meetingSummaryStats.presentCount },
                  { label: 'Members Absent', value: meetingSummaryStats.absentCount },
                  { label: 'Guests Attended (Present)', value: meetingSummaryStats.guestCount },
                  { label: 'Eligible Chapter Members', value: attendanceReportDetails.memberSummaries.length },
                ],
                sections: buildMeetingAttendanceSections(),
              })}
              size="sm"
            />
            {/* Single Filter Button */}
            <div className="relative" ref={meetingFilterRef}>
              <button
                type="button"
                onClick={() => setMeetingFilterOpen(prev => !prev)}
                className="inline-flex items-center gap-2 px-4 py-2.5 h-10 rounded-xl text-xs font-bold bg-[#0B1220] hover:bg-[#151C2E] text-white border border-white/10 transition-all cursor-pointer"
              >
              <Filter size={14} className="text-[#E53935]" />
              <span>Filter</span>
              <span className="text-[#9CA3AF] font-semibold">
                ({getMeetingFilterLabel(meetingDateFilter)})
              </span>
              <ChevronDown
                size={14}
                className={cn(
                  'text-[#9CA3AF] transition-transform',
                  meetingFilterOpen && 'rotate-180'
                )}
              />
            </button>

            {meetingFilterOpen && (
              <div className="absolute right-0 mt-2 w-52 rounded-2xl bg-[#0B1220] border border-white/10 shadow-[0_12px_40px_rgba(0,0,0,0.65)] py-1.5 z-30">
                {meetingFilterOptions.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setMeetingDateFilter(option.id);
                      setMeetingFilterOpen(false);
                    }}
                    className={cn(
                      'w-full text-left px-3.5 py-2.5 text-xs font-bold flex items-center justify-between transition-colors cursor-pointer',
                      meetingDateFilter === option.id
                        ? 'bg-[#E53935]/15 text-[#E53935]'
                        : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                    )}
                  >
                    <span>{option.label}</span>
                    {meetingDateFilter === option.id && (
                      <span className="w-2 h-2 rounded-full bg-[#E53935]" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          </div>
        </div>

        {/* Custom Date Range Inputs */}
        {meetingDateFilter === 'custom' && (
          <div className="bg-[#0B1220] border border-white/5 rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  Start Date
                </label>
                <input
                  type="date"
                  value={meetingCustomStart}
                  onChange={e => setMeetingCustomStart(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  End Date
                </label>
                <input
                  type="date"
                  value={meetingCustomEnd}
                  onChange={e => setMeetingCustomEnd(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
            </div>

            {meetingDateRangeInfo.isInvalid && meetingDateRangeInfo.errorMessage && (
              <div className="flex items-center gap-2 text-xs font-bold text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
                <AlertCircle size={15} className="shrink-0" />
                <span>{meetingDateRangeInfo.errorMessage}</span>
              </div>
            )}
          </div>
        )}

        {/* 4 Summary Cards: PRESENT, ABSENT, GUEST COUNT, TOTAL MEETINGS */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map(i => (
              <div
                key={i}
                className="bg-[#0B1220] border border-white/5 rounded-2xl p-6 h-28 animate-pulse flex flex-col justify-between"
              >
                <div className="w-24 h-3 bg-white/10 rounded" />
                <div className="w-16 h-7 bg-white/10 rounded" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* 1. PRESENT */}
            <button
              type="button"
              onClick={() =>
                setSelectedAttendanceDrilldown(prev =>
                  prev?.type === 'present' && !prev.memberId ? null : { type: 'present', memberId: null }
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedAttendanceDrilldown?.type === 'present'
                  ? 'border-emerald-500/60 ring-1 ring-emerald-500/30 bg-emerald-500/[0.04]'
                  : 'border-white/5 hover:border-emerald-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  PRESENT
                </span>
                <span className="text-3xl sm:text-4xl font-black text-emerald-400 mt-2 block">
                  {meetingSummaryStats.presentCount}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-emerald-300 mt-1 inline-flex items-center gap-1">
                  View records <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                <CheckCircle2 size={24} />
              </div>
            </button>

            {/* 2. ABSENT */}
            <button
              type="button"
              onClick={() =>
                setSelectedAttendanceDrilldown(prev =>
                  prev?.type === 'absent' && !prev.memberId ? null : { type: 'absent', memberId: null }
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedAttendanceDrilldown?.type === 'absent'
                  ? 'border-red-500/60 ring-1 ring-red-500/30 bg-red-500/[0.04]'
                  : 'border-white/5 hover:border-red-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  ABSENT
                </span>
                <span className="text-3xl sm:text-4xl font-black text-red-400 mt-2 block">
                  {meetingSummaryStats.absentCount}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-red-300 mt-1 inline-flex items-center gap-1">
                  View records <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400 shrink-0">
                <XCircle size={24} />
              </div>
            </button>

            {/* 3. GUEST COUNT */}
            <button
              type="button"
              onClick={() =>
                setSelectedAttendanceDrilldown(prev =>
                  prev?.type === 'guests' && !prev.memberId ? null : { type: 'guests', memberId: null }
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedAttendanceDrilldown?.type === 'guests'
                  ? 'border-amber-500/60 ring-1 ring-amber-500/30 bg-amber-500/[0.04]'
                  : 'border-white/5 hover:border-amber-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  GUEST COUNT
                </span>
                <span className="text-3xl sm:text-4xl font-black text-amber-400 mt-2 block">
                  {meetingSummaryStats.guestCount}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-amber-300 mt-1 inline-flex items-center gap-1">
                  View records <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
                <UserPlus size={24} />
              </div>
            </button>

            {/* 4. TOTAL MEETINGS */}
            <button
              type="button"
              onClick={() =>
                setSelectedAttendanceDrilldown(prev =>
                  prev?.type === 'meetings' ? null : { type: 'meetings', memberId: null }
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedAttendanceDrilldown?.type === 'meetings'
                  ? 'border-blue-500/60 ring-1 ring-blue-500/30 bg-blue-500/[0.04]'
                  : 'border-white/5 hover:border-blue-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  TOTAL MEETINGS
                </span>
                <span className="text-3xl sm:text-4xl font-black text-blue-400 mt-2 block">
                  {meetingSummaryStats.totalMeetings}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-blue-300 mt-1 inline-flex items-center gap-1">
                  View records <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shrink-0">
                <Calendar size={24} />
              </div>
            </button>
          </div>
        )}

        {/* Inline Drilldown Table for Meeting Attendance Summary */}
        {!loading && attendanceDrilldownDataset && (
          <InlinePerformanceDrilldown
            dataset={attendanceDrilldownDataset}
            onClose={() => setSelectedAttendanceDrilldown(null)}
            onSelectTab={(tab) => {
              if (tab === 'present' || tab === 'absent' || tab === 'guests' || tab === 'meetings') {
                setSelectedAttendanceDrilldown(prev => ({
                  type: tab,
                  memberId: tab === 'meetings' ? null : prev?.memberId || null,
                  memberName: tab === 'meetings' ? null : prev?.memberName || null,
                }));
              }
            }}
            onClearMemberFilter={() =>
              setSelectedAttendanceDrilldown(prev =>
                prev ? { type: prev.type, memberId: null, memberName: null } : null
              )
            }
            accentColor={
              selectedAttendanceDrilldown?.type === 'absent'
                ? 'red'
                : selectedAttendanceDrilldown?.type === 'guests'
                  ? 'amber'
                  : selectedAttendanceDrilldown?.type === 'meetings'
                    ? 'blue'
                    : 'emerald'
            }
            generatedBy={profile?.name || 'Member'}
          />
        )}

        {/* Top 5 Members — Attendance Performance */}
        {!loading && attendanceReportDetails.top5Attendance.length > 0 && (
          <div className="bg-[#0B1220] border border-white/5 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-3 border-b border-white/5 pb-3">
              <div className="flex items-center gap-2">
                <Trophy size={16} className="text-amber-400" />
                <h3 className="text-sm font-black text-white uppercase tracking-wider">
                  Top 5 Members — Attendance
                </h3>
              </div>
              <span className="text-[10px] font-bold text-[#9CA3AF] uppercase tracking-wider">
                Click any member to inspect attendance
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {attendanceReportDetails.top5Attendance.map((item) => {
                const isMemberActiveSel =
                  selectedAttendanceDrilldown?.memberId === item.memberId;
                return (
                  <button
                    key={item.memberId}
                    type="button"
                    onClick={() =>
                      setSelectedAttendanceDrilldown(prev =>
                        prev?.type === 'present' && prev.memberId === item.memberId
                          ? null
                          : { type: 'present', memberId: item.memberId, memberName: item.memberName }
                      )
                    }
                    className={cn(
                      'w-full text-left flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#111827] border transition-all cursor-pointer',
                      isMemberActiveSel
                        ? 'border-emerald-500/50 ring-1 ring-emerald-500/30'
                        : 'border-white/5 hover:border-emerald-500/30'
                    )}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={cn(
                          'px-2.5 py-1 rounded-lg text-xs font-black border shrink-0',
                          getRankBadgeStyle(item.rank)
                        )}
                      >
                        #{item.rank}
                      </span>
                      <div className="min-w-0">
                        <span className="text-sm font-bold text-white truncate block">
                          {item.memberName}
                        </span>
                        <span className="text-[11px] font-semibold text-[#9CA3AF] truncate block">
                          {item.companyName} • {item.businessCategory}
                        </span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-xs sm:text-sm font-extrabold text-emerald-400 block">
                        {item.attendanceRate}%
                      </span>
                      <span className="text-[10px] font-semibold text-[#9CA3AF] block">
                        {item.presentCount}/{item.totalMeetings} Present
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Complete Attendance List (All Eligible Members) */}
        {!loading && attendanceReportDetails.attendanceRecords.length > 0 && (
          <div className="bg-[#0B1220] border border-white/5 rounded-2xl overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-b border-white/5">
              <div>
                <h3 className="text-xs sm:text-sm font-black text-white uppercase tracking-wider">
                  Complete Attendance List ({attendanceReportDetails.attendanceRecords.length} Records)
                </h3>
                <p className="text-[11px] text-[#9CA3AF] font-medium">
                  Full chapter member attendance across {meetingSummaryStats.totalMeetings} meeting(s) — Admin Member excluded
                </p>
              </div>
              <span className="text-[11px] font-bold text-emerald-400">
                {attendanceReportDetails.memberSummaries.length} Members
              </span>
            </div>
            <div className="max-h-72 overflow-auto custom-scrollbar">
              <table className="w-full text-left border-collapse min-w-[780px]">
                <thead className="bg-[#111827] sticky top-0 z-10">
                  <tr className="border-b border-white/10 text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider">
                    <th className="px-4 py-2.5">Member Name</th>
                    <th className="px-4 py-2.5">Company Name</th>
                    <th className="px-4 py-2.5">Business Category</th>
                    <th className="px-4 py-2.5">Meeting Date</th>
                    <th className="px-4 py-2.5 text-center">Status</th>
                    <th className="px-4 py-2.5 text-right">Fee</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-xs">
                  {attendanceReportDetails.attendanceRecords.map((rec) => (
                    <tr key={rec.recordKey} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5 font-bold text-white">{rec.memberName}</td>
                      <td className="px-4 py-2.5 text-neutral-300">{rec.companyName}</td>
                      <td className="px-4 py-2.5 text-[#9CA3AF]">{rec.businessCategory}</td>
                      <td className="px-4 py-2.5 text-neutral-300 whitespace-nowrap">{rec.meetingDate}</td>
                      <td className="px-4 py-2.5 text-center">
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border',
                            rec.attendanceStatus === 'Present' || rec.attendanceStatus === 'Substitute' || rec.attendanceStatus === 'Late'
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                              : rec.attendanceStatus === 'Absent' || rec.attendanceStatus === 'Medical'
                              ? 'bg-red-500/10 text-red-400 border-red-500/20'
                              : 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                          )}
                        >
                          {rec.attendanceStatus}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-bold text-white">
                        ₹{Math.round(rec.amountCollected).toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* ====================================================
          2. LAST MONTH CONTRIBUTION (LOGGED-IN USER'S CHAPTER ONLY)
         ==================================================== */}
      <section className="bg-[#111827] border border-white/5 rounded-[24px] p-3.5 sm:p-6 lg:p-7 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-5 sm:space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/5 pb-5">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                <Trophy size={18} />
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                Last Month Contribution
              </h2>
            </div>
            <p className="text-xs font-semibold text-[#9CA3AF] mt-1.5">
              Period ({getEntireBizFilterLabel(contributorsDateFilter)}):{' '}
              <span className="text-white">{contributorsDateRangeInfo.label}</span>
            </p>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            {/* Associate Selector (Logged-in Chapter Members Only) */}
            <div className="w-full sm:w-64">
              <label
                htmlFor="associate-selector"
                className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5"
              >
                Associate
              </label>
              <div className="relative">
                <Users
                  size={15}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF] pointer-events-none"
                />
                <select
                  id="associate-selector"
                  value={selectedAssociateId}
                  onChange={e => setSelectedAssociateId(e.target.value)}
                  className="w-full h-10 pl-9 pr-4 rounded-xl bg-[#0B1220] border border-white/10 text-white text-xs sm:text-sm font-bold focus:outline-none focus:border-[#E53935] transition-colors"
                >
                  <option value="ALL">All Members</option>
                  {activeChapterAssociates.map(member => {
                    const mId = String(member.uid || member.id);
                    const mName = getCleanFullName(
                      member.name ||
                        (member as any).full_name ||
                        (member as any).displayName ||
                        'Member'
                    );
                    const mCat = member.category || (member as any).business_category || 'No Category';
                    return (
                      <option key={mId} value={mId}>
                        {mName} — Category: {mCat}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            {/* Single Filter Button */}
            <div className="relative self-start sm:self-auto" ref={contributorsFilterRef}>
              <button
                type="button"
                onClick={() => setContributorsFilterOpen(prev => !prev)}
                className="inline-flex items-center gap-2 px-4 py-2.5 h-10 rounded-xl text-xs font-bold bg-[#0B1220] hover:bg-[#151C2E] text-white border border-white/10 transition-all cursor-pointer"
              >
                <Filter size={14} className="text-[#E53935]" />
                <span>Filter</span>
                <span className="text-[#9CA3AF] font-semibold">
                  ({getEntireBizFilterLabel(contributorsDateFilter)})
                </span>
                <ChevronDown
                  size={14}
                  className={cn(
                    'text-[#9CA3AF] transition-transform',
                    contributorsFilterOpen && 'rotate-180'
                  )}
                />
              </button>

              {contributorsFilterOpen && (
                <div className="absolute right-0 mt-2 w-52 rounded-2xl bg-[#0B1220] border border-white/10 shadow-[0_12px_40px_rgba(0,0,0,0.65)] py-1.5 z-30">
                  {entireBizFilterOptions.map(option => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => {
                        setContributorsDateFilter(option.id);
                        setContributorsFilterOpen(false);
                      }}
                      className={cn(
                        'w-full text-left px-3.5 py-2.5 text-xs font-bold flex items-center justify-between transition-colors cursor-pointer',
                        contributorsDateFilter === option.id
                          ? 'bg-[#E53935]/15 text-[#E53935]'
                          : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                      )}
                    >
                      <span>{option.label}</span>
                      {contributorsDateFilter === option.id && (
                        <span className="w-2 h-2 rounded-full bg-[#E53935]" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <ReportExportMenu
              mode="buttons"
              getPayload={() => ({
                title: 'Contribution Report',
                subtitle: `Chapter: ${chapterDisplayName}`,
                fileName: 'contribution_report',
                generatedBy: profile?.name || 'Member',
                orientation: 'landscape',
                filters: [
                  { label: 'Period', value: `${getEntireBizFilterLabel(contributorsDateFilter)} (${contributorsDateRangeInfo.label})` },
                  {
                    label: 'Associate',
                    value:
                      selectedAssociateId === 'ALL'
                        ? 'All Members'
                        : activeChapterAssociates.find(
                            m => String(m.uid || m.id) === String(selectedAssociateId)
                          )?.name || selectedAssociateId,
                  },
                ],
                summary: [
                  { label: 'Eligible Members', value: lastMonthContributors.totals.totalMembers },
                  { label: 'Total Referrals Given', value: lastMonthContributors.totals.totalReferrals },
                  { label: 'Total Business Slips', value: lastMonthContributors.totals.totalSlips },
                  { label: 'Total Contribution Amount', value: `₹${Math.round(lastMonthContributors.totals.totalAmount).toLocaleString('en-IN')}` },
                  { label: 'Total Visitors Got In', value: lastMonthContributors.totals.totalVisitors },
                ],
                sections: buildContributorsSections(),
              })}
              size="sm"
              className="self-start sm:self-end"
            />
          </div>
        </div>

        {/* Custom Date Range Inputs for Section 2 */}
        {contributorsDateFilter === 'custom' && (
          <div className="bg-[#0B1220] border border-white/5 rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  Start Date
                </label>
                <input
                  type="date"
                  value={contributorsCustomStart}
                  onChange={e => setContributorsCustomStart(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  End Date
                </label>
                <input
                  type="date"
                  value={contributorsCustomEnd}
                  onChange={e => setContributorsCustomEnd(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
            </div>

            {contributorsDateRangeInfo.isInvalid && contributorsDateRangeInfo.errorMessage && (
              <div className="flex items-center gap-2 text-xs font-bold text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
                <AlertCircle size={15} className="shrink-0" />
                <span>{contributorsDateRangeInfo.errorMessage}</span>
              </div>
            )}
          </div>
        )}

        {/* 3 Top Contributor Areas */}
        {loading ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {[1, 2, 3].map(i => (
              <div
                key={i}
                className="bg-[#0B1220] border border-white/5 rounded-2xl p-5 h-60 animate-pulse space-y-4"
              >
                <div className="w-36 h-4 bg-white/10 rounded" />
                <div className="space-y-3">
                  <div className="w-full h-12 bg-white/5 rounded-xl" />
                  <div className="w-full h-12 bg-white/5 rounded-xl" />
                  <div className="w-full h-12 bg-white/5 rounded-xl" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
            {/* A. TOP REFERRAL */}
            {(() => {
              const isCardExpanded =
                selectedContributorCategoryAll === 'referrals' ||
                selectedContributorSlot === 'referrals';
              return (
                <div
                  className={cn(
                    'bg-[#0B1220] border rounded-2xl p-3.5 sm:p-5 flex flex-col transition-all',
                    isCardExpanded
                      ? 'lg:col-span-3 border-[#E53935]/60 ring-1 ring-[#E53935]/30'
                      : 'border-white/5 hover:border-[#E53935]/30'
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={selectedContributorCategoryAll === 'referrals'}
                    onClick={() => toggleContributorCategoryAll('referrals')}
                    className="w-full text-left flex items-center justify-between gap-2.5 pb-3.5 mb-3.5 sm:mb-4 border-b border-white/5 cursor-pointer group min-h-[48px]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-[#E53935]/15 border border-[#E53935]/30 flex items-center justify-center text-[#E53935] shrink-0">
                        <Share2 size={16} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-black text-white uppercase tracking-wider group-hover:text-[#E53935] transition-colors break-words">
                          Top Referral
                        </h3>
                        <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block break-words">
                          Total: {lastMonthContributors.totals.totalReferrals} • Tap to view all
                        </span>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-[#E53935]/10 border border-[#E53935]/25 text-xs sm:text-[10px] font-black text-[#E53935] uppercase tracking-wider shrink-0 tabular-nums">
                      {lastMonthContributors.totals.totalReferrals}
                    </span>
                  </button>

                  {selectedContributorCategoryAll === 'referrals' && contributorCategoryAllDataset && (
                    <div className="mb-4">
                      <InlinePerformanceDrilldown
                        embedded
                        dataset={contributorCategoryAllDataset}
                        onClose={() => setSelectedContributorCategoryAll(null)}
                        onSelectTab={(tab) => {
                          if (tab === 'referrals' || tab === 'business_given' || tab === 'visitors') {
                            setSelectedContributorCategoryAll(tab);
                          }
                        }}
                        accentColor="red"
                        generatedBy={profile?.name || 'Member'}
                      />
                    </div>
                  )}

                  {lastMonthContributors.topReferrals.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
                      <p className="text-xs font-semibold text-[#9CA3AF]">
                        No referrals recorded for selected period
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {lastMonthContributors.topReferrals.map(item => {
                        const isItemSelected =
                          selectedContributorSlot === 'referrals' &&
                          selectedMemberId === item.memberId;
                        return (
                          <div
                            key={item.memberId}
                            className={cn(
                              'w-full rounded-xl bg-[#111827] border overflow-hidden transition-all',
                              isItemSelected
                                ? 'border-[#E53935]/60 ring-1 ring-[#E53935]/30'
                                : 'border-white/5 hover:border-[#E53935]/30'
                            )}
                          >
                            <button
                              type="button"
                              aria-expanded={isItemSelected}
                              onClick={() =>
                                selectContributorMember(item.memberId, 'referrals', 'referrals')
                              }
                              className={cn(
                                'w-full text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 p-3.5 min-h-[56px] transition-colors cursor-pointer',
                                isItemSelected && 'bg-[#E53935]/[0.05]'
                              )}
                            >
                              <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                                <span
                                  className={cn(
                                    'px-2.5 py-1 rounded-lg text-xs font-black border shrink-0',
                                    getRankBadgeStyle(item.rank)
                                  )}
                                >
                                  {item.rank > 0 ? `#${item.rank}` : '—'}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <span className="text-sm font-bold text-white leading-snug break-words block">
                                    {item.name}
                                  </span>
                                  <span className="text-[11px] font-medium text-[#9CA3AF] leading-snug mt-0.5 break-words block">
                                    {item.companyName} • {item.businessCategory}
                                  </span>
                                </div>
                              </div>
                              <span className="text-xs sm:text-sm font-extrabold text-[#E53935] shrink-0 underline decoration-[#E53935]/40 underline-offset-2 self-start sm:self-center pl-[52px] sm:pl-0 tabular-nums whitespace-nowrap">
                                {item.count} {item.count === 1 ? 'Referral' : 'Referrals'}
                              </span>
                            </button>
                            {isItemSelected && renderContributorMemberExpandedPanel()}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* B. TOP BUSINESS GIVEN */}
            {(() => {
              const isCardExpanded =
                selectedContributorCategoryAll === 'business_given' ||
                selectedContributorSlot === 'business_given';
              return (
                <div
                  className={cn(
                    'bg-[#0B1220] border rounded-2xl p-3.5 sm:p-5 flex flex-col transition-all',
                    isCardExpanded
                      ? 'lg:col-span-3 border-emerald-500/60 ring-1 ring-emerald-500/30'
                      : 'border-white/5 hover:border-emerald-500/30'
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={selectedContributorCategoryAll === 'business_given'}
                    onClick={() => toggleContributorCategoryAll('business_given')}
                    className="w-full text-left flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 pb-3.5 mb-3.5 sm:mb-4 border-b border-white/5 cursor-pointer group min-h-[48px]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                        <Handshake size={16} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-black text-white uppercase tracking-wider group-hover:text-emerald-400 transition-colors break-words">
                          Top Business Given
                        </h3>
                        <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block break-words">
                          {lastMonthContributors.totals.totalSlips} Slips • Tap to view all
                        </span>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs sm:text-[10px] font-black text-emerald-400 uppercase tracking-wider shrink-0 tabular-nums whitespace-nowrap">
                      ₹{Math.round(lastMonthContributors.totals.totalAmount).toLocaleString('en-IN')}
                    </span>
                  </button>

                  {selectedContributorCategoryAll === 'business_given' && contributorCategoryAllDataset && (
                    <div className="mb-4">
                      <InlinePerformanceDrilldown
                        embedded
                        dataset={contributorCategoryAllDataset}
                        onClose={() => setSelectedContributorCategoryAll(null)}
                        onSelectTab={(tab) => {
                          if (tab === 'referrals' || tab === 'business_given' || tab === 'visitors') {
                            setSelectedContributorCategoryAll(tab);
                          }
                        }}
                        accentColor="emerald"
                        generatedBy={profile?.name || 'Member'}
                      />
                    </div>
                  )}

                  {lastMonthContributors.topBusinessGiven.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
                      <p className="text-xs font-semibold text-[#9CA3AF]">
                        No business given recorded for selected period
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {lastMonthContributors.topBusinessGiven.map(item => {
                        const isItemSelected =
                          selectedContributorSlot === 'business_given' &&
                          selectedMemberId === item.memberId;
                        return (
                          <div
                            key={item.memberId}
                            className={cn(
                              'w-full rounded-xl bg-[#111827] border overflow-hidden transition-all',
                              isItemSelected
                                ? 'border-emerald-500/60 ring-1 ring-emerald-500/30'
                                : 'border-white/5 hover:border-emerald-500/30'
                            )}
                          >
                            <button
                              type="button"
                              aria-expanded={isItemSelected}
                              onClick={() =>
                                selectContributorMember(item.memberId, 'business_given', 'business_given')
                              }
                              className={cn(
                                'w-full text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 p-3.5 min-h-[56px] transition-colors cursor-pointer',
                                isItemSelected && 'bg-emerald-500/[0.05]'
                              )}
                            >
                              <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                                <span
                                  className={cn(
                                    'px-2.5 py-1 rounded-lg text-xs font-black border shrink-0',
                                    getRankBadgeStyle(item.rank)
                                  )}
                                >
                                  {item.rank > 0 ? `#${item.rank}` : '—'}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <span className="text-sm font-bold text-white leading-snug break-words block">
                                    {item.name}
                                  </span>
                                  <span className="text-[11px] font-medium text-[#9CA3AF] leading-snug mt-0.5 break-words block">
                                    {item.companyName} • {item.businessCategory}
                                  </span>
                                  <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] mt-0.5 block">
                                    {item.count} {item.count === 1 ? 'Business Slip' : 'Business Slips'}
                                  </span>
                                </div>
                              </div>
                              <span className="text-sm font-extrabold text-emerald-400 shrink-0 underline decoration-emerald-400/40 underline-offset-2 self-start sm:self-center pl-[52px] sm:pl-0 tabular-nums whitespace-nowrap">
                                ₹{item.amount.toLocaleString('en-IN')}
                              </span>
                            </button>
                            {isItemSelected && renderContributorMemberExpandedPanel()}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* C. TOP VISITOR GOT IN */}
            {(() => {
              const isCardExpanded =
                selectedContributorCategoryAll === 'visitors' ||
                selectedContributorSlot === 'visitors';
              return (
                <div
                  className={cn(
                    'bg-[#0B1220] border rounded-2xl p-3.5 sm:p-5 flex flex-col transition-all',
                    isCardExpanded
                      ? 'lg:col-span-3 border-blue-500/60 ring-1 ring-blue-500/30'
                      : 'border-white/5 hover:border-blue-500/30'
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={selectedContributorCategoryAll === 'visitors'}
                    onClick={() => toggleContributorCategoryAll('visitors')}
                    className="w-full text-left flex items-center justify-between gap-2.5 pb-3.5 mb-3.5 sm:mb-4 border-b border-white/5 cursor-pointer group min-h-[48px]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
                        <UserPlus size={16} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-sm font-black text-white uppercase tracking-wider group-hover:text-blue-400 transition-colors break-words">
                          Top Visitor Got In
                        </h3>
                        <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block break-words">
                          Total: {lastMonthContributors.totals.totalVisitors} • Tap to view all
                        </span>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-blue-500/10 border border-blue-500/25 text-xs sm:text-[10px] font-black text-blue-400 uppercase tracking-wider shrink-0 tabular-nums">
                      {lastMonthContributors.totals.totalVisitors}
                    </span>
                  </button>

                  {selectedContributorCategoryAll === 'visitors' && contributorCategoryAllDataset && (
                    <div className="mb-4">
                      <InlinePerformanceDrilldown
                        embedded
                        dataset={contributorCategoryAllDataset}
                        onClose={() => setSelectedContributorCategoryAll(null)}
                        onSelectTab={(tab) => {
                          if (tab === 'referrals' || tab === 'business_given' || tab === 'visitors') {
                            setSelectedContributorCategoryAll(tab);
                          }
                        }}
                        accentColor="blue"
                        generatedBy={profile?.name || 'Member'}
                      />
                    </div>
                  )}

                  {lastMonthContributors.topVisitors.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
                      <p className="text-xs font-semibold text-[#9CA3AF]">
                        No visitors recorded for selected period
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {lastMonthContributors.topVisitors.map(item => {
                        const isItemSelected =
                          selectedContributorSlot === 'visitors' &&
                          selectedMemberId === item.memberId;
                        return (
                          <div
                            key={item.memberId}
                            className={cn(
                              'w-full rounded-xl bg-[#111827] border overflow-hidden transition-all',
                              isItemSelected
                                ? 'border-blue-500/60 ring-1 ring-blue-500/30'
                                : 'border-white/5 hover:border-blue-500/30'
                            )}
                          >
                            <button
                              type="button"
                              aria-expanded={isItemSelected}
                              onClick={() =>
                                selectContributorMember(item.memberId, 'visitors', 'visitors')
                              }
                              className={cn(
                                'w-full text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 p-3.5 min-h-[56px] transition-colors cursor-pointer',
                                isItemSelected && 'bg-blue-500/[0.05]'
                              )}
                            >
                              <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                                <span
                                  className={cn(
                                    'px-2.5 py-1 rounded-lg text-xs font-black border shrink-0',
                                    getRankBadgeStyle(item.rank)
                                  )}
                                >
                                  {item.rank > 0 ? `#${item.rank}` : '—'}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <span className="text-sm font-bold text-white leading-snug break-words block">
                                    {item.name}
                                  </span>
                                  <span className="text-[11px] font-medium text-[#9CA3AF] leading-snug mt-0.5 break-words block">
                                    {item.companyName} • {item.businessCategory}
                                  </span>
                                </div>
                              </div>
                              <span className="text-xs sm:text-sm font-extrabold text-blue-400 shrink-0 underline decoration-blue-400/40 underline-offset-2 self-start sm:self-center pl-[52px] sm:pl-0 tabular-nums whitespace-nowrap">
                                {item.count} {item.count === 1 ? 'Visitor' : 'Visitors'}
                              </span>
                            </button>
                            {isItemSelected && renderContributorMemberExpandedPanel()}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Complete Contribution List & Totals */}
          {lastMonthContributors.allMemberContributions.length > 0 && (
            <div className="bg-[#0B1220] border border-white/5 rounded-2xl overflow-hidden">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 sm:px-5 py-3.5 border-b border-white/5">
                <div className="min-w-0">
                  <h3 className="text-xs sm:text-sm font-black text-white uppercase tracking-wider break-words">
                    Complete Member Contribution List ({lastMonthContributors.allMemberContributions.length} Members)
                  </h3>
                  <p className="text-[11px] text-[#9CA3AF] font-medium leading-relaxed mt-0.5 break-words">
                    Tap any member card or count below to expand their details inline • Total Business: ₹{Math.round(lastMonthContributors.totals.totalAmount).toLocaleString('en-IN')}
                  </p>
                </div>
                <span className="text-[11px] font-bold text-emerald-400 shrink-0 tabular-nums">
                  {lastMonthContributors.totals.totalSlips} Slips • {lastMonthContributors.totals.totalReferrals} Referrals • {lastMonthContributors.totals.totalVisitors} Visitors
                </span>
              </div>

              {/* Mobile Single-Column Card List (< 640px) — Zero Horizontal Scroll */}
              <div className="sm:hidden p-3 space-y-2.5">
                {lastMonthContributors.allMemberContributions.map((row) => {
                  const isRowMemberSelected =
                    selectedContributorSlot === 'list' && selectedMemberId === row.memberId;
                  const defaultTab: 'referrals' | 'business_given' | 'visitors' =
                    row.contributionAmount > 0
                      ? 'business_given'
                      : row.referralsCount > 0
                        ? 'referrals'
                        : 'visitors';
                  return (
                    <div
                      key={row.memberId}
                      className={cn(
                        'rounded-xl bg-[#111827] border overflow-hidden transition-all',
                        isRowMemberSelected
                          ? 'border-amber-500/50 ring-1 ring-amber-500/25'
                          : 'border-white/10'
                      )}
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={isRowMemberSelected}
                        onClick={() => selectContributorMember(row.memberId, 'list', defaultTab)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            selectContributorMember(row.memberId, 'list', defaultTab);
                          }
                        }}
                        className={cn(
                          'p-3.5 space-y-3 cursor-pointer transition-colors',
                          isRowMemberSelected && 'bg-white/[0.04]'
                        )}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className={cn(
                              'px-2.5 py-1 rounded-lg text-xs font-black border shrink-0',
                              getRankBadgeStyle(row.rank)
                            )}
                          >
                            #{row.rank}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-bold text-white leading-snug break-words">
                              {row.name}
                            </p>
                            <p className="text-[11px] font-medium text-[#9CA3AF] leading-snug mt-0.5 break-words">
                              {row.companyName} • {row.businessCategory}
                            </p>
                            {row.latestDate && (
                              <p className="text-[10px] font-semibold text-neutral-400 mt-1">
                                Latest: {row.latestDate}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2 pt-2.5 border-t border-white/5">
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                selectContributorMember(row.memberId, 'list', defaultTab, 'referrals');
                              }}
                              className="text-left rounded-lg bg-[#0B1220] border border-white/5 hover:border-[#E53935]/40 px-3 py-2 min-h-[48px] transition-colors cursor-pointer"
                            >
                              <span className="text-[10px] font-bold text-[#9CA3AF] uppercase block">
                                Referrals
                              </span>
                              <span className="text-sm font-extrabold text-[#E53935] tabular-nums block mt-0.5">
                                {row.referralsCount}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                selectContributorMember(row.memberId, 'list', defaultTab, 'visitors');
                              }}
                              className="text-left rounded-lg bg-[#0B1220] border border-white/5 hover:border-blue-500/40 px-3 py-2 min-h-[48px] transition-colors cursor-pointer"
                            >
                              <span className="text-[10px] font-bold text-[#9CA3AF] uppercase block">
                                Visitors
                              </span>
                              <span className="text-sm font-extrabold text-blue-400 tabular-nums block mt-0.5">
                                {row.visitorsCount}
                              </span>
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              selectContributorMember(row.memberId, 'list', defaultTab, 'business_given');
                            }}
                            className="w-full text-left rounded-lg bg-[#0B1220] border border-white/5 hover:border-emerald-500/40 px-3 py-2.5 min-h-[48px] flex items-center justify-between gap-2 transition-colors cursor-pointer"
                          >
                            <div>
                              <span className="text-[10px] font-bold text-[#9CA3AF] uppercase block">
                                Contribution (INR)
                              </span>
                              <span className="text-[11px] font-semibold text-neutral-300 block">
                                {row.slipsCount} {row.slipsCount === 1 ? 'Slip' : 'Slips'}
                              </span>
                            </div>
                            <span className="text-sm font-black text-emerald-400 tabular-nums whitespace-nowrap">
                              ₹{Math.round(row.contributionAmount).toLocaleString('en-IN')}
                            </span>
                          </button>
                        </div>
                      </div>
                      {isRowMemberSelected && renderContributorMemberExpandedPanel()}
                    </div>
                  );
                })}

                {/* Mobile Totals Summary Card */}
                <div className="rounded-xl bg-[#111827] border border-white/10 p-3.5 space-y-2.5">
                  <p className="text-xs font-black text-white uppercase tracking-wider">
                    TOTAL ({lastMonthContributors.totals.totalMembers} Members)
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => toggleContributorCategoryAll('referrals')}
                      className="text-left rounded-lg bg-[#0B1220] border border-white/5 px-3 py-2 min-h-[44px] cursor-pointer"
                    >
                      <span className="text-[10px] font-bold text-[#9CA3AF] uppercase block">
                        Referrals
                      </span>
                      <span className="text-sm font-black text-[#E53935] tabular-nums">
                        {lastMonthContributors.totals.totalReferrals}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleContributorCategoryAll('visitors')}
                      className="text-left rounded-lg bg-[#0B1220] border border-white/5 px-3 py-2 min-h-[44px] cursor-pointer"
                    >
                      <span className="text-[10px] font-bold text-[#9CA3AF] uppercase block">
                        Visitors
                      </span>
                      <span className="text-sm font-black text-blue-400 tabular-nums">
                        {lastMonthContributors.totals.totalVisitors}
                      </span>
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleContributorCategoryAll('business_given')}
                    className="w-full text-left rounded-lg bg-[#0B1220] border border-emerald-500/20 px-3 py-2.5 min-h-[44px] flex items-center justify-between gap-2 cursor-pointer"
                  >
                    <span className="text-[11px] font-bold text-neutral-200">
                      {lastMonthContributors.totals.totalSlips} Business Slips
                    </span>
                    <span className="text-sm font-black text-emerald-400 tabular-nums whitespace-nowrap">
                      ₹{Math.round(lastMonthContributors.totals.totalAmount).toLocaleString('en-IN')}
                    </span>
                  </button>
                </div>
              </div>

              {/* Desktop / Tablet Table View (>= 640px) */}
              <div
                className={cn(
                  'hidden sm:block overflow-auto custom-scrollbar',
                  selectedContributorSlot === 'list' && selectedMemberId ? '' : 'max-h-72'
                )}
              >
                <table className="w-full text-left border-collapse min-w-[820px]">
                  <thead className="bg-[#111827] sticky top-0 z-10">
                    <tr className="border-b border-white/10 text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider">
                      <th className="px-4 py-2.5 text-center">Rank</th>
                      <th className="px-4 py-2.5">Member Name</th>
                      <th className="px-4 py-2.5">Company Name</th>
                      <th className="px-4 py-2.5">Business Category</th>
                      <th className="px-4 py-2.5 text-right">Referrals</th>
                      <th className="px-4 py-2.5 text-right">Slips</th>
                      <th className="px-4 py-2.5 text-right">Contribution (INR)</th>
                      <th className="px-4 py-2.5 text-right">Visitors</th>
                      <th className="px-4 py-2.5">Latest Activity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-xs">
                    {lastMonthContributors.allMemberContributions.map((row) => {
                      const isRowMemberSelected =
                        selectedContributorSlot === 'list' && selectedMemberId === row.memberId;
                      const defaultTab: 'referrals' | 'business_given' | 'visitors' =
                        row.contributionAmount > 0
                          ? 'business_given'
                          : row.referralsCount > 0
                            ? 'referrals'
                            : 'visitors';
                      return (
                        <React.Fragment key={row.memberId}>
                          <tr
                            onClick={() => selectContributorMember(row.memberId, 'list', defaultTab)}
                            className={cn(
                              'transition-colors cursor-pointer',
                              isRowMemberSelected ? 'bg-white/[0.06]' : 'hover:bg-white/[0.02]'
                            )}
                          >
                            <td className="px-4 py-2.5 text-center font-black text-amber-400">#{row.rank}</td>
                            <td className="px-4 py-2.5">
                              <button
                                type="button"
                                aria-expanded={isRowMemberSelected}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectContributorMember(row.memberId, 'list', defaultTab);
                                }}
                                className="font-bold text-white hover:text-amber-300 underline decoration-white/20 underline-offset-2 cursor-pointer text-left"
                              >
                                {row.name}
                              </button>
                            </td>
                            <td className="px-4 py-2.5 text-neutral-300">{row.companyName}</td>
                            <td className="px-4 py-2.5 text-[#9CA3AF]">{row.businessCategory}</td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectContributorMember(row.memberId, 'list', defaultTab, 'referrals');
                                }}
                                className="font-semibold text-[#E53935] hover:underline cursor-pointer"
                              >
                                {row.referralsCount}
                              </button>
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectContributorMember(row.memberId, 'list', defaultTab, 'business_given');
                                }}
                                className="font-semibold text-neutral-200 hover:underline cursor-pointer"
                              >
                                {row.slipsCount}
                              </button>
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectContributorMember(row.memberId, 'list', defaultTab, 'business_given');
                                }}
                                className="font-extrabold text-emerald-400 hover:underline cursor-pointer"
                              >
                                ₹{Math.round(row.contributionAmount).toLocaleString('en-IN')}
                              </button>
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  selectContributorMember(row.memberId, 'list', defaultTab, 'visitors');
                                }}
                                className="font-semibold text-blue-400 hover:underline cursor-pointer"
                              >
                                {row.visitorsCount}
                              </button>
                            </td>
                            <td className="px-4 py-2.5 text-neutral-400 whitespace-nowrap">{row.latestDate}</td>
                          </tr>
                          {isRowMemberSelected && (
                            <tr className="bg-[#0B1220]">
                              <td colSpan={9} className="p-0 border-b border-white/10">
                                {renderContributorMemberExpandedPanel()}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                  <tfoot className="bg-[#111827] border-t border-white/10 text-xs font-black">
                    <tr>
                      <td className="px-4 py-3 text-center text-white">—</td>
                      <td className="px-4 py-3 text-white">TOTAL ({lastMonthContributors.totals.totalMembers} Members)</td>
                      <td className="px-4 py-3" />
                      <td className="px-4 py-3" />
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleContributorCategoryAll('referrals')}
                          className="text-[#E53935] hover:underline cursor-pointer"
                        >
                          {lastMonthContributors.totals.totalReferrals}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleContributorCategoryAll('business_given')}
                          className="text-white hover:underline cursor-pointer"
                        >
                          {lastMonthContributors.totals.totalSlips}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleContributorCategoryAll('business_given')}
                          className="text-emerald-400 hover:underline cursor-pointer"
                        >
                          ₹{Math.round(lastMonthContributors.totals.totalAmount).toLocaleString('en-IN')}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleContributorCategoryAll('visitors')}
                          className="text-blue-400 hover:underline cursor-pointer"
                        >
                          {lastMonthContributors.totals.totalVisitors}
                        </button>
                      </td>
                      <td className="px-4 py-3" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
          </div>
        )}
      </section>

      {/* ====================================================
          3. ENTIRE CHAPTER PERFORMANCE
         ==================================================== */}
      <section
        className={cn(
          'bg-[#111827] border rounded-[24px] p-5 sm:p-7 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-6 transition-colors',
          selectedEntireBizTab ? 'border-emerald-500/35' : 'border-white/5'
        )}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/5 pb-5">
          <button
            type="button"
            onClick={() =>
              setSelectedEntireBizTab(prev => (prev ? null : 'referrals'))
            }
            className="text-left group cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <Globe size={18} />
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight group-hover:text-emerald-400 transition-colors">
                Entire Chapter Performance
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-white/5 border border-white/10 text-[#9CA3AF] group-hover:text-white">
                {selectedEntireBizTab ? 'Hide Details' : 'Click Card to Inspect'}
              </span>
            </div>
            <p className="text-xs font-semibold text-[#9CA3AF] mt-1.5">
              Period ({getEntireBizFilterLabel(entireBizDateFilter)}):{' '}
              <span className="text-white">{entireBizDateRangeInfo.label}</span>
            </p>
          </button>

          <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
            <ReportExportMenu
              getPayload={() => ({
                title: 'Entire Chapter Performance Report',
                subtitle: 'Cross-Chapter Performance Summary',
                fileName: 'entire_chapter_performance_report',
                generatedBy: profile?.name || 'Member',
                filters: [
                  { label: 'Period', value: `${getEntireBizFilterLabel(entireBizDateFilter)} (${entireBizDateRangeInfo.label})` },
                ],
                sections: [buildEntireChapterPerformanceSection()],
              })}
              label="Export"
              size="md"
            />
            {/* Single Filter Button for Entire Chapter Performance */}
            <div className="relative" ref={entireBizFilterRef}>
              <button
                type="button"
                onClick={() => setEntireBizDropdownOpen(prev => !prev)}
                className="inline-flex items-center gap-2 px-4 py-2.5 h-10 rounded-xl text-xs font-bold bg-[#0B1220] hover:bg-[#151C2E] text-white border border-white/10 transition-all cursor-pointer"
                aria-label="Filter Entire Chapter Performance"
              >
              <Filter size={14} className="text-[#E53935]" />
              <span>Filter</span>
              <span className="text-[#9CA3AF] font-semibold">
                ({getEntireBizFilterLabel(entireBizDateFilter)})
              </span>
              <ChevronDown
                size={14}
                className={cn(
                  'text-[#9CA3AF] transition-transform',
                  entireBizDropdownOpen && 'rotate-180'
                )}
              />
            </button>

            {entireBizDropdownOpen && (
              <div className="absolute right-0 mt-2 w-52 rounded-2xl bg-[#0B1220] border border-white/10 shadow-[0_12px_40px_rgba(0,0,0,0.65)] py-1.5 z-30">
                {entireBizFilterOptions.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setEntireBizDateFilter(option.id);
                      setEntireBizDropdownOpen(false);
                    }}
                    className={cn(
                      'w-full text-left px-3.5 py-2.5 text-xs font-bold flex items-center justify-between transition-colors cursor-pointer',
                      entireBizDateFilter === option.id
                        ? 'bg-[#E53935]/15 text-[#E53935]'
                        : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                    )}
                  >
                    <span>{option.label}</span>
                    {entireBizDateFilter === option.id && (
                      <span className="w-2 h-2 rounded-full bg-[#E53935]" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          </div>
        </div>

        {/* Custom Date Range Inputs for Section 3 */}
        {entireBizDateFilter === 'custom' && (
          <div className="bg-[#0B1220] border border-white/5 rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  Start Date
                </label>
                <input
                  type="date"
                  value={entireBizCustomStart}
                  onChange={e => setEntireBizCustomStart(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  End Date
                </label>
                <input
                  type="date"
                  value={entireBizCustomEnd}
                  onChange={e => setEntireBizCustomEnd(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
            </div>

            {entireBizDateRangeInfo.isInvalid && entireBizDateRangeInfo.errorMessage && (
              <div className="flex items-center gap-2 text-xs font-bold text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
                <AlertCircle size={15} className="shrink-0" />
                <span>{entireBizDateRangeInfo.errorMessage}</span>
              </div>
            )}
          </div>
        )}

        {/* 3 Metrics:
            1. AVERAGE 3 MONTH REFERRALS GIVEN
            2. AVERAGE 3 MONTH BUSINESS GIVEN
            3. AVERAGE 3 MONTH VISITORS GOT IN */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[1, 2, 3].map(i => (
              <div
                key={i}
                className="bg-[#0B1220] border border-white/5 rounded-2xl p-6 h-28 animate-pulse flex flex-col justify-between"
              >
                <div className="w-36 h-3 bg-white/10 rounded" />
                <div className="w-20 h-7 bg-white/10 rounded" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {/* 1. AVERAGE 3 MONTH REFERRALS GIVEN */}
            <button
              type="button"
              onClick={() =>
                setSelectedEntireBizTab(prev => (prev === 'referrals' ? null : 'referrals'))
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedEntireBizTab === 'referrals'
                  ? 'border-[#E53935]/60 ring-1 ring-[#E53935]/30 bg-[#E53935]/[0.04]'
                  : 'border-white/5 hover:border-[#E53935]/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  AVERAGE 3 MONTH REFERRALS GIVEN
                </span>
                <span className="text-3xl sm:text-4xl font-black text-[#E53935] mt-2 block">
                  {formatAverageMetric(entireBusinessPerformanceStats.avgReferrals)}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-white mt-1.5 inline-flex items-center gap-1">
                  Total: {entireBusinessPerformanceStats.totalReferrals}{' '}
                  {entireBusinessPerformanceStats.totalReferrals === 1 ? 'Referral' : 'Referrals'}{' '}
                  ({entireBusinessPerformanceStats.monthsCount}{' '}
                  {entireBusinessPerformanceStats.monthsCount === 1 ? 'Month' : 'Months'})
                  <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-[#E53935]/10 border border-[#E53935]/20 flex items-center justify-center text-[#E53935] shrink-0">
                <Share2 size={24} />
              </div>
            </button>

            {/* 2. AVERAGE 3 MONTH BUSINESS GIVEN */}
            <button
              type="button"
              onClick={() =>
                setSelectedEntireBizTab(prev =>
                  prev === 'business_given' ? null : 'business_given'
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedEntireBizTab === 'business_given'
                  ? 'border-emerald-500/60 ring-1 ring-emerald-500/30 bg-emerald-500/[0.04]'
                  : 'border-white/5 hover:border-emerald-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  AVERAGE 3 MONTH BUSINESS GIVEN
                </span>
                <span className="text-3xl sm:text-4xl font-black text-emerald-400 mt-2 block">
                  {formatAverageCurrency(entireBusinessPerformanceStats.avgBusinessGiven)}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-emerald-300 mt-1.5 inline-flex items-center gap-1">
                  Total: ₹{entireBusinessPerformanceStats.totalBusinessGiven.toLocaleString('en-IN')}{' '}
                  ({entireBusinessPerformanceStats.monthsCount}{' '}
                  {entireBusinessPerformanceStats.monthsCount === 1 ? 'Month' : 'Months'})
                  <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                <Handshake size={24} />
              </div>
            </button>

            {/* 3. AVERAGE 3 MONTH VISITORS GOT IN */}
            <button
              type="button"
              onClick={() =>
                setSelectedEntireBizTab(prev => (prev === 'visitors' ? null : 'visitors'))
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedEntireBizTab === 'visitors'
                  ? 'border-blue-500/60 ring-1 ring-blue-500/30 bg-blue-500/[0.04]'
                  : 'border-white/5 hover:border-blue-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  AVERAGE 3 MONTH VISITORS GOT IN
                </span>
                <span className="text-3xl sm:text-4xl font-black text-blue-400 mt-2 block">
                  {formatAverageMetric(entireBusinessPerformanceStats.avgVisitorsGotIn)}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-blue-300 mt-1.5 inline-flex items-center gap-1">
                  Total: {entireBusinessPerformanceStats.totalVisitorsGotIn}{' '}
                  {entireBusinessPerformanceStats.totalVisitorsGotIn === 1 ? 'Visitor' : 'Visitors'}{' '}
                  ({entireBusinessPerformanceStats.monthsCount}{' '}
                  {entireBusinessPerformanceStats.monthsCount === 1 ? 'Month' : 'Months'})
                  <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shrink-0">
                <UserPlus size={24} />
              </div>
            </button>
          </div>
        )}

        {/* Inline Detailed Data Table directly below Entire Chapter Performance */}
        {!loading && entireBizDrilldownDataset && (
          <InlinePerformanceDrilldown
            dataset={entireBizDrilldownDataset}
            onClose={() => setSelectedEntireBizTab(null)}
            onSelectTab={(tab) => {
              if (tab === 'referrals' || tab === 'business_given' || tab === 'visitors') {
                setSelectedEntireBizTab(tab);
              }
            }}
            accentColor={
              selectedEntireBizTab === 'business_given'
                ? 'emerald'
                : selectedEntireBizTab === 'visitors'
                  ? 'blue'
                  : 'red'
            }
            generatedBy={profile?.name || 'Member'}
          />
        )}
      </section>

      {/* ====================================================
          4. WEEKLY PERFORMANCE OF CHAPTER (LOGGED-IN CHAPTER ONLY)
         ==================================================== */}
      <section className="bg-[#111827] border border-white/5 rounded-[24px] p-5 sm:p-7 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/5 pb-5">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                <TrendingUp size={18} />
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                Weekly Performance of Chapter
              </h2>
            </div>
            <p className="text-xs font-semibold text-[#9CA3AF] mt-1.5">
              Chapter:{' '}
              <span className="text-white font-bold">
                {loggedInChapterObj?.name ||
                  (loggedInChapterObj as any)?.chapter_name ||
                  'Logged-in Chapter'}
              </span>{' '}
              • Period ({getWeeklyChapterFilterLabel(weeklyChapterFilter)}):{' '}
              <span className="text-white">{weeklyChapterDateRangeInfo.label}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
            <ReportExportMenu
              getPayload={() => ({
                title: 'Weekly Performance of Chapter',
                subtitle: `Chapter: ${chapterDisplayName}`,
                fileName: 'weekly_chapter_performance_report',
                generatedBy: profile?.name || 'Member',
                filters: [
                  { label: 'Period', value: `${getWeeklyChapterFilterLabel(weeklyChapterFilter)} (${weeklyChapterDateRangeInfo.label})` },
                ],
                sections: [buildWeeklyChapterSection()],
              })}
              label="Export"
              size="md"
            />
            {/* Performance Filter Button */}
            <div className="relative" ref={weeklyChapterFilterRef}>
              <button
                type="button"
                onClick={() => setWeeklyChapterFilterOpen(prev => !prev)}
                className="inline-flex items-center gap-2 px-4 py-2.5 h-10 rounded-xl text-xs font-bold bg-[#0B1220] hover:bg-[#151C2E] text-white border border-white/10 transition-all cursor-pointer"
              >
              <Filter size={14} className="text-[#E53935]" />
              <span>Filter</span>
              <span className="text-[#9CA3AF] font-semibold">
                ({getWeeklyChapterFilterLabel(weeklyChapterFilter)})
              </span>
              <ChevronDown
                size={14}
                className={cn(
                  'text-[#9CA3AF] transition-transform',
                  weeklyChapterFilterOpen && 'rotate-180'
                )}
              />
            </button>

            {weeklyChapterFilterOpen && (
              <div className="absolute right-0 mt-2 w-52 bg-[#0B1220] border border-white/10 rounded-2xl shadow-2xl py-1.5 z-30">
                {weeklyChapterFilterOptions.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setWeeklyChapterFilter(option.id);
                      setWeeklyChapterFilterOpen(false);
                    }}
                    className={cn(
                      'w-full text-left px-4 py-2.5 text-xs font-bold flex items-center justify-between transition-colors cursor-pointer',
                      weeklyChapterFilter === option.id
                        ? 'bg-[#E53935]/15 text-[#E53935]'
                        : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                    )}
                  >
                    <span>{option.label}</span>
                    {weeklyChapterFilter === option.id && (
                      <span className="w-2 h-2 rounded-full bg-[#E53935]" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
          </div>
        </div>

        {/* Custom Date Range Inputs */}
        {weeklyChapterFilter === 'custom' && (
          <div className="bg-[#0B1220] border border-white/5 rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  Start Date
                </label>
                <input
                  type="date"
                  value={weeklyChapterCustomStart}
                  onChange={e => setWeeklyChapterCustomStart(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider mb-1.5">
                  End Date
                </label>
                <input
                  type="date"
                  value={weeklyChapterCustomEnd}
                  onChange={e => setWeeklyChapterCustomEnd(e.target.value)}
                  className="w-full h-11 px-3.5 rounded-xl bg-[#111827] border border-white/10 text-white text-sm font-medium focus:outline-none focus:border-[#E53935] transition-colors"
                />
              </div>
            </div>

            {weeklyChapterDateRangeInfo.isInvalid && weeklyChapterDateRangeInfo.errorMessage && (
              <div className="flex items-center gap-2 text-xs font-bold text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3.5 py-2.5">
                <AlertCircle size={15} className="shrink-0" />
                <span>{weeklyChapterDateRangeInfo.errorMessage}</span>
              </div>
            )}
          </div>
        )}

        {/* 5 Metrics: Total Referrals, Total Business, Total 1-to-1 Meetings, Total Visitors, Total Testimonials */}
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
            {[1, 2, 3, 4, 5].map(i => (
              <div
                key={i}
                className="bg-[#0B1220] border border-white/5 rounded-2xl p-6 h-28 animate-pulse flex flex-col justify-between"
              >
                <div className="w-24 h-3 bg-white/10 rounded" />
                <div className="w-16 h-7 bg-white/10 rounded" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
            {/* 1. Total Referrals */}
            <button
              type="button"
              onClick={() =>
                setSelectedWeeklyChapterTab(prev => (prev === 'referrals' ? null : 'referrals'))
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedWeeklyChapterTab === 'referrals'
                  ? 'border-[#E53935]/60 ring-1 ring-[#E53935]/30 bg-[#E53935]/[0.04]'
                  : 'border-white/5 hover:border-[#E53935]/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  Total Referrals
                </span>
                <span className="text-3xl sm:text-4xl font-black text-[#E53935] mt-2 block">
                  {weeklyChapterPerformanceStats.totalReferrals}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-white mt-1 inline-flex items-center gap-1">
                  View details <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-[#E53935]/10 border border-[#E53935]/20 flex items-center justify-center text-[#E53935] shrink-0">
                <Share2 size={24} />
              </div>
            </button>

            {/* 2. Total Business */}
            <button
              type="button"
              onClick={() =>
                setSelectedWeeklyChapterTab(prev =>
                  prev === 'business_given' ? null : 'business_given'
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedWeeklyChapterTab === 'business_given'
                  ? 'border-emerald-500/60 ring-1 ring-emerald-500/30 bg-emerald-500/[0.04]'
                  : 'border-white/5 hover:border-emerald-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  Total Business
                </span>
                <span className="text-3xl sm:text-4xl font-black text-emerald-400 mt-2 block">
                  ₹{weeklyChapterPerformanceStats.totalBusiness.toLocaleString('en-IN')}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-emerald-300 transition-colors mt-1 inline-flex items-center gap-1">
                  View details <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                <Handshake size={24} />
              </div>
            </button>

            {/* 3. Total 1-to-1 Meetings */}
            <button
              type="button"
              onClick={() =>
                setSelectedWeeklyChapterTab(prev =>
                  prev === 'one_to_ones' ? null : 'one_to_ones'
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedWeeklyChapterTab === 'one_to_ones'
                  ? 'border-purple-500/60 ring-1 ring-purple-500/30 bg-purple-500/[0.04]'
                  : 'border-white/5 hover:border-purple-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  Total 1-to-1 Meetings
                </span>
                <span className="text-3xl sm:text-4xl font-black text-purple-400 mt-2 block">
                  {weeklyChapterPerformanceStats.totalOneToOnes}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-purple-300 mt-1 inline-flex items-center gap-1">
                  View details <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-400 shrink-0">
                <Users size={24} />
              </div>
            </button>

            {/* 4. Total Visitors (ONLY PRESENT) */}
            <button
              type="button"
              onClick={() =>
                setSelectedWeeklyChapterTab(prev => (prev === 'visitors' ? null : 'visitors'))
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedWeeklyChapterTab === 'visitors'
                  ? 'border-blue-500/60 ring-1 ring-blue-500/30 bg-blue-500/[0.04]'
                  : 'border-white/5 hover:border-blue-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  Total Visitors
                </span>
                <span className="text-3xl sm:text-4xl font-black text-blue-400 mt-2 block">
                  {weeklyChapterPerformanceStats.totalVisitors}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-blue-300 mt-1 inline-flex items-center gap-1">
                  Present only • View <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shrink-0">
                <UserPlus size={24} />
              </div>
            </button>

            {/* 5. Total Testimonials (SENT + RECEIVED) */}
            <button
              type="button"
              onClick={() =>
                setSelectedWeeklyChapterTab(prev =>
                  prev === 'testimonials' ? null : 'testimonials'
                )
              }
              className={cn(
                'w-full text-left bg-[#0B1220] border rounded-2xl p-5 sm:p-6 flex items-center justify-between transition-all cursor-pointer group',
                selectedWeeklyChapterTab === 'testimonials'
                  ? 'border-amber-500/60 ring-1 ring-amber-500/30 bg-amber-500/[0.04]'
                  : 'border-white/5 hover:border-amber-500/35'
              )}
            >
              <div>
                <span className="text-xs font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                  Total Testimonials
                </span>
                <span className="text-3xl sm:text-4xl font-black text-amber-400 mt-2 block">
                  {weeklyChapterPerformanceStats.totalTestimonials}
                </span>
                <span className="text-[11px] font-semibold text-[#9CA3AF] group-hover:text-amber-300 mt-1 inline-flex items-center gap-1">
                  View details <ChevronRight size={12} />
                </span>
              </div>
              <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
                <Star size={24} />
              </div>
            </button>
          </div>
        )}

        {/* Inline Detailed Data Table directly below Weekly Performance of Chapter */}
        {!loading && weeklyChapterDrilldownDataset && (
          <InlinePerformanceDrilldown
            dataset={weeklyChapterDrilldownDataset}
            onClose={() => setSelectedWeeklyChapterTab(null)}
            onSelectTab={(tab) => {
              if (
                tab === 'referrals' ||
                tab === 'business_given' ||
                tab === 'one_to_ones' ||
                tab === 'visitors' ||
                tab === 'testimonials'
              ) {
                setSelectedWeeklyChapterTab(tab);
              }
            }}
            accentColor={
              selectedWeeklyChapterTab === 'business_given'
                ? 'emerald'
                : selectedWeeklyChapterTab === 'one_to_ones'
                  ? 'purple'
                  : selectedWeeklyChapterTab === 'visitors'
                    ? 'blue'
                    : selectedWeeklyChapterTab === 'testimonials'
                      ? 'amber'
                      : 'red'
            }
            generatedBy={profile?.name || 'Member'}
          />
        )}
      </section>

      {/* ====================================================
          5. TOP PERFORMANCE OF THE WEEK (LAST COMPLETED WEEK — LOGGED-IN CHAPTER)
         ==================================================== */}
      <section className="bg-[#111827] border border-white/5 rounded-[24px] p-3.5 sm:p-6 lg:p-7 shadow-[0_8px_32px_rgba(0,0,0,0.45)] space-y-5 sm:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/5 pb-5">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
                <Trophy size={18} />
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
                Top Performance of the Week
              </h2>
            </div>
            <p className="text-xs font-semibold text-[#9CA3AF] mt-1.5">
              Chapter:{' '}
              <span className="text-white font-bold">
                {loggedInChapterObj?.name ||
                  (loggedInChapterObj as any)?.chapter_name ||
                  'Logged-in Chapter'}
              </span>{' '}
              • Last Completed Week:{' '}
              <span className="text-white">{topPerformanceOfTheWeek.dateLabel}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
            <ReportExportMenu
              getPayload={() => ({
                title: 'Top Performance of the Week',
                subtitle: `Chapter: ${chapterDisplayName}`,
                fileName: 'top_performance_of_the_week',
                generatedBy: profile?.name || 'Member',
                filters: [
                  { label: 'Last Completed Week', value: topPerformanceOfTheWeek.dateLabel },
                ],
                orientation: 'landscape',
                sections: [buildTopPerformersSection()],
              })}
              label="Export"
              size="md"
            />
            <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#0B1220] border border-white/10 text-xs font-bold text-amber-400">
              <BarChart3 size={14} />
              <span>Ranked by Growth Score (Last Week)</span>
            </div>
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {[1, 2, 3].map(i => (
              <div
                key={i}
                className="bg-[#0B1220] border border-white/5 rounded-2xl p-4 h-20 animate-pulse flex items-center justify-between gap-3"
              >
                <div className="w-36 h-4 bg-white/10 rounded" />
                <div className="w-16 h-6 bg-white/10 rounded" />
              </div>
            ))}
          </div>
        ) : topPerformanceOfTheWeek.topPerformers.length === 0 ? (
          <div className="bg-[#0B1220] border border-white/5 rounded-2xl p-8 text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 mx-auto">
              <Trophy size={22} />
            </div>
            <h3 className="text-sm sm:text-base font-bold text-white">
              No Top Performer Activity Recorded for Last Week
            </h3>
            <p className="text-xs font-semibold text-[#9CA3AF] max-w-md mx-auto">
              No completed workspace tasks or member performance activity were recorded for{' '}
              {topPerformanceOfTheWeek.dateLabel}.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Top Performance Cards with inline per-card expand/collapse */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {topPerformanceOfTheWeek.topPerformers.map(performer => {
                const isSelected = selectedTopPerformerId === performer.memberId;
                const weekPeriodLabel = `Last Week (${topPerformanceOfTheWeek.dateLabel})`;
                const performerTabs = isSelected
                  ? [
                      {
                        key: 'referrals' as PerformanceMetricTabKey,
                        label: 'Referrals Given',
                        count: performer.referralsCount,
                      },
                      {
                        key: 'business_given' as PerformanceMetricTabKey,
                        label: 'Business Given',
                        count: performer.businessSlipsCount,
                        totalAmount: performer.businessAmount,
                      },
                      {
                        key: 'one_to_ones' as PerformanceMetricTabKey,
                        label: '1-to-1 Meetings',
                        count: performer.oneToOnesCount,
                      },
                      {
                        key: 'visitors' as PerformanceMetricTabKey,
                        label: 'Visitors (Present)',
                        count: performer.visitorsCount,
                      },
                      {
                        key: 'tasks' as PerformanceMetricTabKey,
                        label: 'Workspace Tasks',
                        count: performer.completedTasks,
                      },
                    ]
                  : [];

                const performerDataset: PerformanceDetailDataset | null = !isSelected
                  ? null
                  : (() => {
                      if (selectedTopPerformerTab === 'referrals') {
                        return {
                          key: `top-perf-ref-${performer.memberId}`,
                          activeTab: 'referrals',
                          title: `${performer.name} — Weekly Referral Activity`,
                          subtitle: `${performer.businessName} • ${performer.category} • Chapter: ${performer.chapterName}`,
                          performancePeriod: weekPeriodLabel,
                          records: performer.referralRecords,
                          totalCount: performer.referralsCount,
                          totalAmount: null,
                          showAmountColumn: performer.referralRecords.some(
                            r => r.amount !== null && r.amount > 0
                          ),
                          showTotalAmount: false,
                          showDirectionColumn: true,
                          memberColumnLabel: 'Member Name',
                          detailsColumnLabel: 'Referral Details',
                          tabs: performerTabs,
                        };
                      }
                      if (selectedTopPerformerTab === 'business_given') {
                        return {
                          key: `top-perf-biz-${performer.memberId}`,
                          activeTab: 'business_given',
                          title: `${performer.name} — Weekly Business Given`,
                          subtitle: `${performer.businessName} • ${performer.category} • Chapter: ${performer.chapterName}`,
                          performancePeriod: weekPeriodLabel,
                          records: performer.businessRecords,
                          totalCount: performer.businessSlipsCount,
                          totalAmount: performer.businessAmount,
                          showAmountColumn: true,
                          showTotalAmount: true,
                          showDirectionColumn: true,
                          memberColumnLabel: 'Member Name',
                          detailsColumnLabel: 'Business / Slip Details',
                          tabs: performerTabs,
                        };
                      }
                      if (selectedTopPerformerTab === 'one_to_ones') {
                        return {
                          key: `top-perf-o2o-${performer.memberId}`,
                          activeTab: 'one_to_ones',
                          title: `${performer.name} — Weekly 1-to-1 Meetings`,
                          subtitle: `${performer.businessName} • ${performer.category} • Chapter: ${performer.chapterName}`,
                          performancePeriod: weekPeriodLabel,
                          records: performer.oneToOneRecords,
                          totalCount: performer.oneToOnesCount,
                          totalAmount: null,
                          showAmountColumn: false,
                          showTotalAmount: false,
                          showDirectionColumn: false,
                          memberColumnLabel: 'Member Name',
                          detailsColumnLabel: '1-to-1 Meeting Details',
                          tabs: performerTabs,
                        };
                      }
                      if (selectedTopPerformerTab === 'visitors') {
                        return {
                          key: `top-perf-vis-${performer.memberId}`,
                          activeTab: 'visitors',
                          title: `${performer.name} — Weekly Visitors (Present)`,
                          subtitle: `${performer.businessName} • ${performer.category} • Chapter: ${performer.chapterName}`,
                          performancePeriod: weekPeriodLabel,
                          records: performer.visitorRecords,
                          totalCount: performer.visitorsCount,
                          totalAmount: null,
                          showAmountColumn: false,
                          showTotalAmount: false,
                          showDirectionColumn: true,
                          memberColumnLabel: 'Invited By (Member)',
                          detailsColumnLabel: 'Visitor & Meeting Details',
                          tabs: performerTabs,
                        };
                      }
                      return {
                        key: `top-perf-tasks-${performer.memberId}`,
                        activeTab: 'tasks',
                        title: `${performer.name} — Weekly Workspace Tasks (${performer.completedTasks}/${performer.totalTasks} Completed)`,
                        subtitle: `${performer.businessName} • ${performer.category} • Chapter: ${performer.chapterName}`,
                        performancePeriod: weekPeriodLabel,
                        records: performer.taskRecords,
                        totalCount: performer.taskRecords.length,
                        totalAmount: null,
                        showAmountColumn: false,
                        showTotalAmount: false,
                        showDirectionColumn: true,
                        memberColumnLabel: 'Member Name',
                        detailsColumnLabel: 'Workspace Task & Criteria',
                        tabs: performerTabs,
                      };
                    })();

                return (
                  <div
                    key={performer.memberId}
                    className={cn(
                      'w-full bg-[#0B1220] border rounded-2xl transition-all overflow-hidden',
                      isSelected
                        ? 'md:col-span-2 lg:col-span-3 border-amber-500/60 ring-1 ring-amber-500/30'
                        : 'border-white/5 hover:border-amber-500/30'
                    )}
                  >
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={isSelected}
                      onClick={() => selectTopPerformerSmart(performer)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectTopPerformerSmart(performer);
                        }
                      }}
                      className={cn(
                        'w-full text-left p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors cursor-pointer',
                        isSelected && 'bg-amber-500/[0.04]'
                      )}
                    >
                      <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                        <span className={cn('px-2.5 py-1 rounded-lg text-xs font-black border shrink-0', getRankBadgeStyle(performer.rank))}>
                          #{performer.rank}
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="text-sm font-bold text-white hover:text-amber-300 leading-snug break-words block">
                            {performer.name}
                          </span>
                          <span className="text-[11px] font-medium text-[#9CA3AF] leading-snug mt-0.5 break-words block">
                            {performer.businessName} • {performer.category}
                          </span>
                          <div className="flex flex-wrap items-center gap-2 mt-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                selectTopPerformerSmart(performer, 'tasks');
                              }}
                              className="inline-flex items-center min-h-[28px] px-2 py-0.5 rounded-md bg-amber-500/10 border border-amber-500/20 text-[11px] sm:text-[10px] font-bold text-amber-400 hover:underline cursor-pointer tabular-nums"
                            >
                              Tasks: {performer.completedTasks}/{performer.totalTasks}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                selectTopPerformerSmart(performer, 'referrals');
                              }}
                              className="inline-flex items-center min-h-[28px] px-2 py-0.5 rounded-md bg-[#E53935]/10 border border-[#E53935]/20 text-[11px] sm:text-[10px] font-bold text-[#E53935] hover:underline cursor-pointer tabular-nums"
                            >
                              Refs: {performer.referralsCount}
                            </button>
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          selectTopPerformerSmart(performer, 'tasks');
                        }}
                        className="flex sm:block items-center justify-between w-full sm:w-auto pt-2.5 sm:pt-0 border-t sm:border-t-0 border-white/5 text-left sm:text-right shrink-0 cursor-pointer"
                      >
                        <span className="text-[10px] font-semibold text-[#9CA3AF] uppercase sm:hidden">
                          Growth Score
                        </span>
                        <span className="text-sm font-black text-emerald-400 block tabular-nums">
                          {performer.growthScore}%
                        </span>
                        <span className="hidden sm:block text-[10px] font-semibold text-[#9CA3AF] uppercase">
                          Growth Score
                        </span>
                      </button>
                    </div>

                    {isSelected && performerDataset && (
                      <div className="border-t border-amber-500/20 p-3.5 sm:p-5 md:p-6 space-y-4 sm:space-y-5 bg-[#0B1220]">
                        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-4 border-b border-white/5">
                          <div className="flex items-start gap-3 sm:gap-4 min-w-0 flex-1">
                            <div className="relative shrink-0">
                              {performer.photoURL ? (
                                <img
                                  src={performer.photoURL}
                                  alt={performer.name}
                                  className="w-12 h-12 sm:w-16 sm:h-16 rounded-2xl object-cover border-2 border-amber-500/40"
                                  referrerPolicy="no-referrer"
                                />
                              ) : (
                                <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-2xl bg-amber-500/15 border-2 border-amber-500/30 flex items-center justify-center text-amber-400 text-base sm:text-xl font-black">
                                  {performer.name
                                    .split(' ')
                                    .filter(Boolean)
                                    .slice(0, 2)
                                    .map(part => part[0]?.toUpperCase())
                                    .join('')}
                                </div>
                              )}
                              <span className="absolute -top-1.5 -right-1.5 sm:-top-2 sm:-right-2 px-1.5 sm:px-2 py-0.5 rounded-lg bg-amber-500 text-neutral-950 text-[10px] font-black shadow">
                                #{performer.rank}
                              </span>
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-400 border border-amber-500/30">
                                  Top Performer of the Week
                                </span>
                                <span
                                  className={cn(
                                    'px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border',
                                    performer.statusColor
                                  )}
                                >
                                  {performer.status}
                                </span>
                              </div>
                              <h3 className="text-lg sm:text-2xl font-black text-white mt-1.5 leading-snug break-words">
                                {performer.name}
                              </h3>
                              <p className="text-xs font-semibold text-[#9CA3AF] leading-relaxed mt-1 break-words">
                                {performer.businessName
                                  ? `${performer.businessName} • `
                                  : ''}
                                Category: {performer.category} • Chapter: {performer.chapterName}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3 w-full md:w-auto shrink-0">
                            {/* Growth Score Badge */}
                            <div className="bg-[#111827] border border-emerald-500/30 rounded-2xl px-4 sm:px-5 py-3 sm:py-3.5 flex items-center justify-between gap-4 flex-1 sm:flex-none">
                              <div className="min-w-0">
                                <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                                  Growth Score
                                </span>
                                <span className="text-2xl sm:text-3xl font-black text-emerald-400 mt-0.5 block tabular-nums">
                                  {performer.growthScore}%
                                </span>
                                <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block">
                                  Tasks: {performer.completedTasks} /{' '}
                                  {performer.totalTasks} completed
                                </span>
                              </div>
                              <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                                <TrendingUp size={22} />
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => setSelectedTopPerformerId(null)}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-0 px-3.5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 hover:text-white transition-colors cursor-pointer shrink-0"
                            >
                              <X size={14} />
                              <span>Close</span>
                            </button>
                          </div>
                        </div>

                        {/* Clickable Weekly Metric Counts — Single Column on Mobile */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-3">
                          <button
                            type="button"
                            onClick={() => setSelectedTopPerformerTab('tasks')}
                            className={cn(
                              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] transition-all cursor-pointer',
                              selectedTopPerformerTab === 'tasks'
                                ? 'border-amber-500/60 ring-1 ring-amber-500/30'
                                : 'border-white/5 hover:border-amber-500/35'
                            )}
                          >
                            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                              Tasks Completed
                            </span>
                            <span className="text-lg sm:text-xl font-black text-amber-400 mt-1 block tabular-nums">
                              {performer.completedTasks} / {performer.totalTasks}
                            </span>
                            <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block mt-0.5">
                              Tap to view tasks
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setSelectedTopPerformerTab('referrals')}
                            className={cn(
                              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] transition-all cursor-pointer',
                              selectedTopPerformerTab === 'referrals'
                                ? 'border-[#E53935]/60 ring-1 ring-[#E53935]/30'
                                : 'border-white/5 hover:border-[#E53935]/35'
                            )}
                          >
                            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                              Referrals Given
                            </span>
                            <span className="text-lg sm:text-xl font-black text-[#E53935] mt-1 block tabular-nums">
                              {performer.referralsCount}
                            </span>
                            <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block mt-0.5">
                              Tap to view referrals
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setSelectedTopPerformerTab('business_given')}
                            className={cn(
                              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] transition-all cursor-pointer',
                              selectedTopPerformerTab === 'business_given'
                                ? 'border-emerald-500/60 ring-1 ring-emerald-500/30'
                                : 'border-white/5 hover:border-emerald-500/35'
                            )}
                          >
                            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                              Business Given
                            </span>
                            <span className="text-lg sm:text-xl font-black text-emerald-400 mt-1 block tabular-nums break-words">
                              ₹{performer.businessAmount.toLocaleString('en-IN')}
                            </span>
                            <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block mt-0.5">
                              {performer.businessSlipsCount} {performer.businessSlipsCount === 1 ? 'slip' : 'slips'} • Tap to view
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setSelectedTopPerformerTab('one_to_ones')}
                            className={cn(
                              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] transition-all cursor-pointer',
                              selectedTopPerformerTab === 'one_to_ones'
                                ? 'border-purple-500/60 ring-1 ring-purple-500/30'
                                : 'border-white/5 hover:border-purple-500/35'
                            )}
                          >
                            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                              1-to-1 Meetings
                            </span>
                            <span className="text-lg sm:text-xl font-black text-purple-400 mt-1 block tabular-nums">
                              {performer.oneToOnesCount}
                            </span>
                            <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block mt-0.5">
                              Tap to view 1-to-1s
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setSelectedTopPerformerTab('visitors')}
                            className={cn(
                              'text-left bg-[#111827] border rounded-xl p-3.5 min-h-[72px] sm:col-span-2 md:col-span-1 transition-all cursor-pointer',
                              selectedTopPerformerTab === 'visitors'
                                ? 'border-blue-500/60 ring-1 ring-blue-500/30'
                                : 'border-white/5 hover:border-blue-500/35'
                            )}
                          >
                            <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider block">
                              Visitors (Present)
                            </span>
                            <span className="text-lg sm:text-xl font-black text-blue-400 mt-1 block tabular-nums">
                              {performer.visitorsCount}
                            </span>
                            <span className="text-[11px] sm:text-[10px] font-semibold text-[#9CA3AF] block mt-0.5">
                              Tap to view visitors
                            </span>
                          </button>
                        </div>

                        {/* Detailed Weekly Activity Table for Selected Member */}
                        <InlinePerformanceDrilldown
                          embedded
                          dataset={performerDataset}
                          onClose={() => setSelectedTopPerformerId(null)}
                          onSelectTab={(tab) => {
                            if (
                              tab === 'referrals' ||
                              tab === 'business_given' ||
                              tab === 'one_to_ones' ||
                              tab === 'visitors' ||
                              tab === 'tasks'
                            ) {
                              setSelectedTopPerformerTab(tab);
                            }
                          }}
                          accentColor={
                            selectedTopPerformerTab === 'business_given'
                              ? 'emerald'
                              : selectedTopPerformerTab === 'one_to_ones'
                                ? 'purple'
                                : selectedTopPerformerTab === 'visitors'
                                  ? 'blue'
                                  : selectedTopPerformerTab === 'tasks'
                                    ? 'amber'
                                    : 'red'
                          }
                          generatedBy={profile?.name || 'Member'}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
