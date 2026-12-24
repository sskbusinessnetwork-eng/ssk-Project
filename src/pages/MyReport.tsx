import React, { useState, useEffect, useMemo } from 'react';
import { motion } from 'motion/react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Activity, Trophy, Users, UserCheck, Building2, Filter, FileText, Download, FileSpreadsheet, FileIcon, MessageCircle } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { supabase } from '../lib/supabaseClient';
import StatGrid from '../components/StatGrid';
import { calculateChapterGrowthScoreData, isDateInRange, getISTDayBounds } from '../utils/growthScore';
import { cn } from '../lib/utils';
import { isMemberActive } from '../utils/memberStatus';
import { Modal } from '../components/Modal';
import { deduplicateSlips } from '../utils/deduplicateSlips';
import {
  deduplicateById,
  deduplicateGuests,
  deduplicateReferrals,
  resolveSlipAmount,
  buildBusinessTransactions,
} from '../utils/referralAnalytics';
import { ChapterReportDrilldownModal } from '../components/modals/ChapterReportDrilldownModal';
import {
  buildChapterReportDrilldownDataset,
  ChapterDrilldownCategoryKey,
  mapCardLabelToDrilldownKey,
} from '../utils/chapterReportDrilldown';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { isNormalReferral } from '../types';
import { getDirectorySnapshot, withTimeout } from '../utils/directoryCache';
import { parseSafeDate } from '../utils/dateUtils';
import { getMeetingTimestampInIST, isMeetingCancelled, isMeetingDone } from '../utils/recurringMeetingUtils';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { exportReportToCSV, normalizeTextForPDF, ReportExportPayload } from '../utils/reportExport';
import { isExcludedAdminMember } from '../utils/adminExclusion';
declare var jsPDF: any;
declare var autoTable: any;
declare var XLSX: any;
declare var Document: any;
declare var Packer: any;
declare var Paragraph: any;
declare var TextRun: any;
declare var HeadingLevel: any;
declare var Table: any;
declare var TableRow: any;
declare var TableCell: any;
declare var WidthType: any;
declare var BorderStyle: any;

export function MyReport() {
  const { profile } = useAuth();
  
  const [loading, setLoading] = useState(true);
  const [allUsersList, setAllUsersList] = useState<any[]>([]);
  const [allDirectoryUsers, setAllDirectoryUsers] = useState<any[]>([]);
  const [chaptersList, setChaptersList] = useState<any[]>([]);
  const [allReferrals, setAllReferrals] = useState<any[]>([]);
  const [allSlips, setAllSlips] = useState<any[]>([]);
  const [oneToOnes, setOneToOnes] = useState<any[]>([]);
  const [meetings, setMeetings] = useState<any[]>([]);
  const [guestInvitations, setGuestInvitations] = useState<any[]>([]);
  const [testimonials, setTestimonials] = useState<any[]>([]);

  // Filter state
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
  const [filterStartDate, setFilterStartDate] = useState<string>('');
  const [filterEndDate, setFilterEndDate] = useState<string>('');
  const [activeDateRange, setActiveDateRange] = useState<{ start: Date; end: Date } | null>(null);

  // Report generation state
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [reportStartDate, setReportStartDate] = useState<string>('');
  const [reportEndDate, setReportEndDate] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [reportData, setReportData] = useState<any>(null);
  const [drilldownCategory, setDrilldownCategory] = useState<ChapterDrilldownCategoryKey | null>(null);



  useEffect(() => {
    let isMounted = true;
    const loadData = async () => {
      try {
        const [snapshot, refsRes, slipsRes, o2oRes, meetRes, guestsRes, testRes] = await withTimeout(
          Promise.all([
            getDirectorySnapshot({ timeoutMs: 12_000 }),
            supabase.from('referrals').select('*'),
            supabase.from('thank_you_slips').select('*'),
            supabase.from('one_to_one_meetings').select('*'),
            supabase.from('meetings').select('*'),
            supabase.from('guest_invitations').select('*'),
            supabase.from('testimonials').select('*')
          ]),
          15_000,
          'Loading chapter report'
        );

        if (isMounted) {
          setAllUsersList(snapshot.users || []);
          setAllDirectoryUsers(
            snapshot.allUsers && snapshot.allUsers.length > 0
              ? snapshot.allUsers
              : (snapshot.users || [])
          );
          setChaptersList(snapshot.chapters || []);
          setAllReferrals(refsRes.data || []);
          const mappedSlips = (slipsRes.data || []).map((s: any) => {
            const from = String(s.from_user_id || s.fromUserId || s.submitted_by || s.sender_id || '');
            const to = String(s.to_user_id || s.toUserId || (s.receiver_id && String(s.receiver_id) !== from ? s.receiver_id : (s.sender_id && String(s.sender_id) !== from ? s.sender_id : '')) || '');
            return {
              ...s,
              id: String(s.id),
              fromUserId: from,
              toUserId: to,
              businessValue: Number(s.business_value ?? s.businessValue ?? s.amount ?? 0)
            };
          });
          setAllSlips(deduplicateSlips(mappedSlips));
          setOneToOnes(deduplicateById(o2oRes.data || []));
          setMeetings(deduplicateById(meetRes.data || []));
          setGuestInvitations(deduplicateGuests(guestsRes.data || []));
          setTestimonials(deduplicateById(testRes.data || []));
          setLoading(false);
        }
      } catch (err) {
        console.error(err);
        if (isMounted) setLoading(false);
      }
    };
    loadData();
    return () => { isMounted = false; };
  }, []);

  const handleApplyFilter = () => {
    if (!filterStartDate && !filterEndDate) {
      setActiveDateRange(null);
      setIsFilterModalOpen(false);
      return;
    }
    if (!filterStartDate || !filterEndDate) {
      showError('Please select both Start Date and End Date.');
      return;
    }
    if (filterStartDate > filterEndDate) {
      showError('Start Date cannot be after End Date.');
      return;
    }
    setActiveDateRange({
      start: getISTDayBounds(filterStartDate).start,
      end: getISTDayBounds(filterEndDate).end,
    });
    setIsFilterModalOpen(false);
  };

  const handleClearFilter = () => {
    setFilterStartDate('');
    setFilterEndDate('');
    setActiveDateRange(null);
    setIsFilterModalOpen(false);
  };

  // Chapter Logic
  const userChapterId = profile?.chapter_id || profile?.chapterId || profile?.adminId;
  const rawChapterName = profile?.chapterName || profile?.chapter_name || 'My Chapter';

  const formattedChapterTitle = useMemo(() => {
    if (!rawChapterName) return 'CHAPTER REPORT';
    const cleanName = rawChapterName.trim();
    if (cleanName.toLowerCase() === 'my chapter') {
      return 'CHAPTER REPORT';
    }
    const upper = cleanName.toUpperCase();
    if (upper.endsWith('CHAPTER')) {
      return `${upper} REPORT`;
    }
    return `${upper} CHAPTER REPORT`;
  }, [rawChapterName]);

  const formattedChapterCardName = useMemo(() => {
    if (!rawChapterName) return 'MY CHAPTER';
    const cleanName = rawChapterName.trim();
    const upper = cleanName.toUpperCase();
    if (upper.endsWith('CHAPTER')) {
      return upper;
    }
    return `${upper} CHAPTER`;
  }, [rawChapterName]);

  const chapterUsers = useMemo(() => {
    const targetChap = String(userChapterId || '').trim().toLowerCase();
    return allUsersList.filter(u => {
      if (isExcludedAdminMember(u, chaptersList)) return false;
      return String(u.chapter_id || u.chapterId || u.adminId || '').trim().toLowerCase() === targetChap;
    });
  }, [allUsersList, userChapterId, chaptersList]);

  const chapterGrowthScoreData = useMemo(() => {
    return calculateChapterGrowthScoreData({
      chapterMembers: chapterUsers,
      activeDateRange,
      allReferrals,
      oneToOnes,
      meetings,
      guestInvitations,
      allSlips,
      testimonials,
      currentProfile: profile,
      todayTasks: []
    });
  }, [chapterUsers, allReferrals, oneToOnes, meetings, guestInvitations, allSlips, testimonials, profile, activeDateRange]);

  const totalMembersCount = chapterUsers.length;
  const activePartnersCount = chapterUsers.filter(u => isMemberActive(u)).length;
  const inactiveMembersCount = chapterUsers.filter(u => !isMemberActive(u)).length;

  // Deduplicate source lists and filter by date
  const dedupedAllReferrals = useMemo(() => deduplicateReferrals(allReferrals), [allReferrals]);
  const dedupedAllSlips = useMemo(() => deduplicateSlips(allSlips), [allSlips]);
  const dedupedAllGuests = useMemo(() => deduplicateGuests(guestInvitations), [guestInvitations]);
  const dedupedAllTestimonials = useMemo(() => deduplicateById(testimonials), [testimonials]);

  const effectiveReferrals = useMemo(() => {
    if (!activeDateRange) return dedupedAllReferrals;
    return dedupedAllReferrals.filter(r => isDateInRange(r.created_at || r.createdAt, activeDateRange.start, activeDateRange.end));
  }, [dedupedAllReferrals, activeDateRange]);

  const effectiveSlips = useMemo(() => {
    if (!activeDateRange) return dedupedAllSlips;
    return dedupedAllSlips.filter(s => isDateInRange(s.created_at || s.createdAt, activeDateRange.start, activeDateRange.end));
  }, [dedupedAllSlips, activeDateRange]);
  
  const effectiveOneToOnes = useMemo(() => {
    const deduped = deduplicateById(oneToOnes);
    if (!activeDateRange) return deduped;
    return deduped.filter(m => isDateInRange(m.date || m.meeting_date || (m as any).scheduled_date || m.created_at || m.createdAt, activeDateRange.start, activeDateRange.end));
  }, [oneToOnes, activeDateRange]);
  
  const effectiveMeetings = useMemo(() => {
    const deduped = deduplicateById(meetings);
    if (!activeDateRange) return deduped;
    return deduped.filter(m => isDateInRange(m.date || m.meeting_date || m.createdAt, activeDateRange.start, activeDateRange.end));
  }, [meetings, activeDateRange]);
  
  const effectiveGuests = useMemo(() => {
    if (!activeDateRange) return dedupedAllGuests;
    return dedupedAllGuests.filter(g => isDateInRange(g.created_at || g.createdAt, activeDateRange.start, activeDateRange.end));
  }, [dedupedAllGuests, activeDateRange]);

  const effectiveTestimonials = useMemo(() => {
    if (!activeDateRange) return dedupedAllTestimonials;
    return dedupedAllTestimonials.filter(t => isDateInRange(t.created_at || t.createdAt, activeDateRange.start, activeDateRange.end));
  }, [dedupedAllTestimonials, activeDateRange]);


  const chapterUserIdSet = useMemo(() => {
    const set = new Set<string>();
    chapterUsers.forEach((u) => {
      if (u.id) set.add(String(u.id).trim().toLowerCase());
      if (u.uid) set.add(String(u.uid).trim().toLowerCase());
    });
    return set;
  }, [chapterUsers]);

  // Index ALL raw referrals so slips referencing collapsed duplicate referral IDs still join properly
  const chapterReferralById = useMemo(() => {
    const map = new Map<string, any>();
    allReferrals.forEach((r) => {
      if (r.id) map.set(String(r.id).trim().toLowerCase(), r);
    });
    return map;
  }, [allReferrals]);

  const chapterReferrals = useMemo(() => effectiveReferrals.filter(r => {
    if (!isNormalReferral(r)) return false;
    const fromId = String(r.fromUserId || r.from_user_id || r.sender_id || '').trim().toLowerCase();
    const toId = String(r.toUserId || r.to_user_id || r.receiver_id || '').trim().toLowerCase();
    return chapterUserIdSet.has(fromId) || chapterUserIdSet.has(toId);
  }), [effectiveReferrals, chapterUserIdSet]);

  const chapterSlips = useMemo(() => effectiveSlips.filter(s => {
    const fromId = String(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || '').trim().toLowerCase();
    const toId = String(s.toUserId || s.to_user_id || s.receiver_id || '').trim().toLowerCase();
    const ref = chapterReferralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
    const refFromId = ref ? String(ref.fromUserId || ref.from_user_id || ref.sender_id || '').trim().toLowerCase() : '';
    const refToId = ref ? String(ref.toUserId || ref.to_user_id || ref.receiver_id || '').trim().toLowerCase() : '';
    return chapterUserIdSet.has(fromId) || chapterUserIdSet.has(toId) || (refFromId !== '' && chapterUserIdSet.has(refFromId)) || (refToId !== '' && chapterUserIdSet.has(refToId));
  }), [effectiveSlips, chapterUserIdSet, chapterReferralById]);

  const referralsSentCount = useMemo(() => chapterReferrals.filter(r =>
    chapterUserIdSet.has(String(r.fromUserId || r.from_user_id || r.sender_id || '').trim().toLowerCase())
  ).length, [chapterReferrals, chapterUserIdSet]);

  const referralsReceivedCount = useMemo(() => chapterReferrals.filter(r =>
    chapterUserIdSet.has(String(r.toUserId || r.to_user_id || r.receiver_id || '').trim().toLowerCase())
  ).length, [chapterReferrals, chapterUserIdSet]);

  const businessSentTotal = useMemo(() => chapterSlips.reduce((acc, s) => {
    const ref = chapterReferralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
    const senderId = ref
      ? String(ref.fromUserId || ref.from_user_id || ref.sender_id || '').trim().toLowerCase()
      : String(s.toUserId || s.to_user_id || s.receiver_id || '').trim().toLowerCase();
    if (chapterUserIdSet.has(senderId)) {
      return acc + resolveSlipAmount(s, ref);
    }
    return acc;
  }, 0), [chapterSlips, chapterReferralById, chapterUserIdSet]);

  const businessReceivedTotal = useMemo(() => chapterSlips.reduce((acc, s) => {
    const ref = chapterReferralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
    const receiverId = ref
      ? String(ref.toUserId || ref.to_user_id || ref.receiver_id || '').trim().toLowerCase()
      : String(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || '').trim().toLowerCase();
    if (chapterUserIdSet.has(receiverId)) {
      return acc + resolveSlipAmount(s, ref);
    }
    return acc;
  }, 0), [chapterSlips, chapterReferralById, chapterUserIdSet]);

  const businessSentCount = useMemo(() => chapterSlips.filter(s => {
    const ref = chapterReferralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
    const senderId = ref
      ? String(ref.fromUserId || ref.from_user_id || ref.sender_id || '').trim().toLowerCase()
      : String(s.toUserId || s.to_user_id || s.receiver_id || '').trim().toLowerCase();
    return chapterUserIdSet.has(senderId);
  }).length, [chapterSlips, chapterReferralById, chapterUserIdSet]);

  const businessReceivedCount = useMemo(() => chapterSlips.filter(s => {
    const ref = chapterReferralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
    const receiverId = ref
      ? String(ref.toUserId || ref.to_user_id || ref.receiver_id || '').trim().toLowerCase()
      : String(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || '').trim().toLowerCase();
    return chapterUserIdSet.has(receiverId);
  }).length, [chapterSlips, chapterReferralById, chapterUserIdSet]);

  const chapterO2O = useMemo(() => effectiveOneToOnes.filter(m => {
    const st = String(m.status || '').toUpperCase();
    if (st === 'CANCELLED' || st === 'CANCELED') return false;
    return [m.organizer_id, m.creatorId, m.creator_id, m.sender_id, m.member_id, m.receiver_id]
      .some(id => id && chapterUserIdSet.has(String(id).trim().toLowerCase())) ||
      (Array.isArray(m.participantIds) && m.participantIds.some((pid: any) => chapterUserIdSet.has(String(pid).trim().toLowerCase())));
  }), [effectiveOneToOnes, chapterUserIdSet]);
  
  const oneToOneScheduledCount = chapterO2O.length;
  const oneToOneMeetingsCount = useMemo(() => chapterO2O.filter(m => String(m.status || '').toUpperCase() === 'COMPLETED').length, [chapterO2O]);

  const chapterMeetings = useMemo(() => effectiveMeetings.filter(m => String(m.chapter_id || m.chapterId || '').trim().toLowerCase() === String(userChapterId || '').trim().toLowerCase() && !isMeetingCancelled(m)), [effectiveMeetings, userChapterId]);
  const meetingsCount = chapterMeetings.length;
  const meetingsAttendedCount = useMemo(() => chapterMeetings.filter(m => m.status === 'COMPLETED' || m.isCompleted === true || (m.isCompleted as any) === 'true').length, [chapterMeetings]);
  const upcomingSyncsCount = useMemo(() => {
    const nowMs = Date.now();
    return chapterMeetings.filter(m => {
      if (isMeetingDone(m)) return false;
      const mTs = getMeetingTimestampInIST(m.date || m.meeting_date || m.createdAt, m.time);
      return mTs !== null && mTs >= nowMs;
    }).length;
  }, [chapterMeetings]);

  const chapterGuests = useMemo(() => effectiveGuests.filter(g => {
    const gChap = String(g.chapter_id || (g as any).invited_by_chapter || (g as any).invitedByChapter || (g as any).chapterId || '').trim().toLowerCase();
    const targetChap = String(userChapterId || '').trim().toLowerCase();
    if (gChap && targetChap && gChap === targetChap) return true;
    
    const inviterId = String(g.invited_by_user_id || (g as any).invitedByUserId || g.invited_by || (g as any).invitedBy || g.createdBy || (g as any).created_by || g.inviterId || (g as any).inviter_id || g.user_id || (g as any).memberId || '').trim().toLowerCase();
    return Boolean(inviterId && chapterUserIdSet.has(inviterId));
  }), [effectiveGuests, userChapterId, chapterUserIdSet]);
  const guestsInvitedCount = chapterGuests.length;
  
  const visitorsAttendedCount = useMemo(() => dedupedAllGuests.filter(g => {
    const st = String(g.status || g.attendance_status || '').toLowerCase();
    if (st !== 'present' && st !== 'attended') return false;
    
    if (activeDateRange) {
      const d = parseSafeDate(g.attendance_updated_at || g.updated_at || g.meeting_date || g.createdAt || g.created_at || g.date);
      if (!d || !isDateInRange(d, activeDateRange.start, activeDateRange.end)) return false;
    }
    
    const gChap = String(g.chapter_id || (g as any).invited_by_chapter || (g as any).invitedByChapter || (g as any).chapterId || '').trim().toLowerCase();
    const targetChap = String(userChapterId || '').trim().toLowerCase();
    if (gChap && targetChap && gChap === targetChap) return true;
    
    const inviterId = String(g.invited_by_user_id || (g as any).invitedByUserId || g.invited_by || (g as any).invitedBy || g.createdBy || (g as any).created_by || g.inviterId || (g as any).inviter_id || g.user_id || (g as any).memberId || '').trim().toLowerCase();
    return Boolean(inviterId && chapterUserIdSet.has(inviterId));
  }).length, [dedupedAllGuests, activeDateRange, userChapterId, chapterUserIdSet]);
  
  const thankYouSlipsSentCount = businessReceivedCount;
  const thankYouSlipsReceivedCount = businessSentCount;

  const chapterTestimonials = useMemo(() => effectiveTestimonials.filter(t =>
    chapterUserIdSet.has(String(t.authorMemberId || t.author_id || t.sender_id || t.from_user_id || t.fromUserId || '').trim().toLowerCase())
  ), [effectiveTestimonials, chapterUserIdSet]);
  const testimonialsGivenCount = chapterTestimonials.length;
  
  const testimonialsReceivedCount = useMemo(() => effectiveTestimonials.filter(t =>
    chapterUserIdSet.has(String(t.receiverMemberId || t.receiver_id || t.recipient_id || t.to_user_id || t.toUserId || '').trim().toLowerCase())
  ).length, [effectiveTestimonials, chapterUserIdSet]);

  const handleGenerateReportData = () => {
    if (!reportStartDate || !reportEndDate) {
      showError("Please select both Start Date and End Date.");
      scrollToError();
      return;
    }
    if (reportStartDate > reportEndDate) {
      showError("Start Date cannot be after End Date.");
      scrollToError();
      return;
    }
    
    setIsGenerating(true);
    setTimeout(() => {
      const { start } = getISTDayBounds(reportStartDate);
      const { end } = getISTDayBounds(reportEndDate);
      const targetChap = String(userChapterId || '').trim().toLowerCase();

      const isInChapter = (id: any) => {
        if (!id) return false;
        return chapterUserIdSet.has(String(id).trim().toLowerCase());
      };

      const isGuestInChapter = (g: any) => {
        const gChap = String(g.chapter_id || (g as any).invited_by_chapter || (g as any).invitedByChapter || (g as any).chapterId || '').trim().toLowerCase();
        if (gChap && targetChap && gChap === targetChap) return true;
        const inviterId = String(g.invited_by_user_id || (g as any).invitedByUserId || g.invited_by || (g as any).invitedBy || g.createdBy || (g as any).created_by || g.inviterId || (g as any).inviter_id || g.user_id || (g as any).memberId || '').trim().toLowerCase();
        return isInChapter(inviterId);
      };

      const calcSlipsValue = (slips: any[]) => {
        return slips.reduce((sum, s) => {
          const ref = chapterReferralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
          return sum + resolveSlipAmount(s, ref);
        }, 0);
      };

      const isO2OInChapter = (m: any) => {
        const st = String(m.status || '').toUpperCase();
        if (st === 'CANCELLED' || st === 'CANCELED') return false;
        return [m.organizer_id, m.creatorId, m.creator_id, m.sender_id, m.member_id, m.receiver_id]
          .some(id => isInChapter(id)) ||
          (Array.isArray(m.participantIds) && m.participantIds.some((pid: any) => isInChapter(pid)));
      };

      const getSlipSender = (s: any) => {
        const ref = chapterReferralById.get(String(s.referralId || s.referral_id || '').trim().toLowerCase());
        return ref
          ? (ref.fromUserId || ref.from_user_id || ref.sender_id)
          : (s.toUserId || s.to_user_id || s.receiver_id);
      };

      // Period Data (using deduplicated source arrays)
      const pReferrals = dedupedAllReferrals.filter(r => isNormalReferral(r) && isDateInRange(r.created_at || r.createdAt, start, end) && isInChapter(r.fromUserId || r.from_user_id || r.sender_id));
      const pTestimonials = dedupedAllTestimonials.filter(t => isDateInRange(t.created_at || t.createdAt, start, end) && isInChapter(t.authorMemberId || t.author_id || t.sender_id || t.from_user_id || t.fromUserId));
      const pOneToOnes = deduplicateById(oneToOnes).filter(m => isDateInRange(m.date || m.meeting_date || (m as any).scheduled_date || m.created_at || m.createdAt, start, end) && isO2OInChapter(m));
      const pMeetings = deduplicateById(meetings).filter(m => !isMeetingCancelled(m) && isDateInRange(m.date || m.meeting_date || m.createdAt, start, end) && String(m.chapter_id || m.chapterId || '').trim().toLowerCase() === targetChap);
      
      let pMembersAttended = 0;
      pMeetings.forEach(m => {
        if (m.attendance) {
          pMembersAttended += Object.values(m.attendance || {}).filter(status => ['PRESENT', 'Yes', 'Substitute', 'Late', 'YES', 'SUBSTITUTE', 'Present'].includes(String(status))).length;
        }
      });

      const pGuestInvitations = dedupedAllGuests.filter(g => {
        const d = parseSafeDate(g.meeting_date || g.attendance_updated_at || g.created_at || g.createdAt);
        return d && isDateInRange(d, start, end) && isGuestInChapter(g) && (String(g.status || g.attendance_status || '').toLowerCase() === 'present' || String(g.status || g.attendance_status || '').toLowerCase() === 'attended');
      });

      const pSlips = dedupedAllSlips.filter(s => isDateInRange(s.created_at || s.createdAt, start, end) && (isInChapter(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id) || isInChapter(s.toUserId || s.to_user_id || s.receiver_id)));
      const pBusinessSlips = pSlips.filter(s => isInChapter(getSlipSender(s)));
      const pBusinessGenerated = calcSlipsValue(pBusinessSlips);

      const pGrowthScoreData = calculateChapterGrowthScoreData({
        chapterMembers: chapterUsers,
        activeDateRange: { start, end },
        allReferrals: dedupedAllReferrals,
        oneToOnes,
        meetings,
        guestInvitations: dedupedAllGuests,
        testimonials: dedupedAllTestimonials,
        allSlips: dedupedAllSlips
      });
      const pScoreVal = Math.min(100, Math.max(0, Math.round(pGrowthScoreData.score)));

      // Cumulative Data
      const endMs = end.getTime();
      const cReferrals = dedupedAllReferrals.filter(r => {
        if (!isNormalReferral(r)) return false;
        const d = parseSafeDate(r.created_at || r.createdAt);
        return d && d.getTime() <= endMs && isInChapter(r.fromUserId || r.from_user_id || r.sender_id);
      });
      const cTestimonials = dedupedAllTestimonials.filter(t => {
        const d = parseSafeDate(t.created_at || t.createdAt);
        return d && d.getTime() <= endMs && isInChapter(t.authorMemberId || t.author_id || t.sender_id || t.from_user_id || t.fromUserId);
      });
      const cOneToOnes = deduplicateById(oneToOnes).filter(m => {
        const d = parseSafeDate(m.date || m.meeting_date || (m as any).scheduled_date || m.created_at || m.createdAt);
        return d && d.getTime() <= endMs && isO2OInChapter(m);
      });
      
      const cGuestInvitations = dedupedAllGuests.filter(g => {
        const d = parseSafeDate(g.meeting_date || g.attendance_updated_at || g.created_at || g.createdAt);
        return d && d.getTime() <= endMs && isGuestInChapter(g) && (String(g.status || g.attendance_status || '').toLowerCase() === 'present' || String(g.status || g.attendance_status || '').toLowerCase() === 'attended');
      });

      const cSlips = dedupedAllSlips.filter(s => {
        const d = parseSafeDate(s.created_at || s.createdAt);
        return d && d.getTime() <= endMs && (isInChapter(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id) || isInChapter(s.toUserId || s.to_user_id || s.receiver_id));
      });
      const cBusinessSlips = cSlips.filter(s => isInChapter(getSlipSender(s)));
      const cBusinessGenerated = calcSlipsValue(cBusinessSlips);

      setReportData({
        chapterName: formattedChapterTitle,
        startDate: start.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-'),
        endDate: end.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-'),
        generatedDate: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-'),
        
        pMembersAttended: pMembersAttended.toString().padStart(2, '0'),
        pVisitorsInvited: pGuestInvitations.length.toString().padStart(2, '0'),
        pReferralsShared: pReferrals.length.toString().padStart(2, '0'),
        pBusinessGenerated: `₹${pBusinessGenerated.toLocaleString('en-IN')}/-`,
        pOneToOnes: pOneToOnes.filter(m => m.status === 'COMPLETED').length.toString().padStart(2, '0'),
        pTestimonialsPassed: pTestimonials.length.toString().padStart(2, '0'),
        pThankYouSlips: pSlips.length.toString().padStart(2, '0'),
        pGrowthScore: pScoreVal,

        cBusinessGenerated: `₹${cBusinessGenerated.toLocaleString('en-IN')}/-`,
        cReferralsShared: cReferrals.length,
        cVisitorsHosted: cGuestInvitations.length,
        cOneToOnes: cOneToOnes.filter(m => m.status === 'COMPLETED').length,
        cTestimonialsPassed: cTestimonials.length,
        cThankYouSlips: cSlips.length,
      });
      setIsGenerating(false);
    }, 800);
  };

  const handleDownloadPDF = async () => {
    // @ts-ignore
    if (!reportData) return;
    const { jsPDF } = await import("jspdf");
    const { default: autoTable } = await import("jspdf-autotable");
    // @ts-ignore
    const doc = new jsPDF();
    
    doc.setFontSize(20);
    doc.setTextColor(229, 57, 53);
    doc.text("SSK BUSINESS NETWORK", 105, 20, { align: "center" });
    doc.setFontSize(14);
    doc.setTextColor(40, 40, 40);
    doc.text("CHAPTER IMPACT REPORT", 105, 28, { align: "center" });
    
    doc.setFontSize(11);
    doc.text(normalizeTextForPDF(`Chapter: ${reportData.chapterName}`), 20, 40);
    doc.text(normalizeTextForPDF(`Report Period: ${reportData.startDate} - ${reportData.endDate}`), 20, 47);
    doc.text(normalizeTextForPDF(`Generated On: ${reportData.generatedDate}`), 20, 54);
    
    doc.setFontSize(14);
    doc.setTextColor(229, 57, 53);
    doc.text(`CHAPTER GROWTH SCORE: ${reportData.pGrowthScore}%`, 105, 70, { align: "center" });
    
    doc.setFontSize(14);
    doc.setTextColor(40, 40, 40);
    doc.text("MEETING / PERIOD HIGHLIGHTS", 20, 90);
    
    // @ts-ignore
    autoTable(doc, {
      startY: 95,
      head: [['Metric', 'Value']],
      body: [
        ['Members Attended', reportData.pMembersAttended],
        ['Visitors Hosted (Attended)', reportData.pVisitorsInvited],
        ['Referrals Shared', reportData.pReferralsShared],
        ['Business Generated', normalizeTextForPDF(reportData.pBusinessGenerated)],
        ['One-to-One Meetings', reportData.pOneToOnes],
        ['Testimonials Passed', reportData.pTestimonialsPassed],
        ['Thank You Slips', reportData.pThankYouSlips]
      ],
      theme: 'grid',
      headStyles: { fillColor: [229, 57, 53] },
      styles: { fontSize: 11, cellPadding: 5 }
    });

    const finalY = (doc as any).lastAutoTable?.finalY || 160;

    doc.setFontSize(14);
    doc.setTextColor(40, 40, 40);
    doc.text("CUMULATIVE ACHIEVEMENTS", 20, finalY + 15);

    // @ts-ignore
    autoTable(doc, {
      startY: finalY + 20,
      head: [['Metric', 'Value']],
      body: [
        ['Total Business Generated', normalizeTextForPDF(reportData.cBusinessGenerated)],
        ['Total Referrals Shared', reportData.cReferralsShared],
        ['Total Visitors Hosted', reportData.cVisitorsHosted],
        ['Total One-to-One Meetings', reportData.cOneToOnes],
        ['Total Testimonials Passed', reportData.cTestimonialsPassed],
        ['Total Thank You Slips', reportData.cThankYouSlips]
      ],
      theme: 'grid',
      headStyles: { fillColor: [229, 57, 53] },
      styles: { fontSize: 11, cellPadding: 5 }
    });
    
    doc.save(`SSK_${reportData.chapterName.replace(/\s+/g, '_')}_Impact_Report_${reportData.startDate}_${reportData.endDate}.pdf`);
  };

  const handleDownloadExcel = async () => {
    if (!reportData) return;
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    
    const wsData = [
      ["SSK BUSINESS NETWORK"],
      ["CHAPTER IMPACT REPORT"],
      [],
      ["Chapter", reportData.chapterName],
      ["Report Period", `${reportData.startDate} - ${reportData.endDate}`],
      ["Generated On", reportData.generatedDate],
      ["Chapter Growth Score", `${reportData.pGrowthScore}%`],
      [],
      ["MEETING / PERIOD HIGHLIGHTS"],
      ["Metric", "Value"],
      ["Members Attended", reportData.pMembersAttended],
      ["Visitors Hosted (Attended)", reportData.pVisitorsInvited],
      ["Referrals Shared", reportData.pReferralsShared],
      ["Business Generated", reportData.pBusinessGenerated],
      ["One-to-One Meetings", reportData.pOneToOnes],
      ["Testimonials Passed", reportData.pTestimonialsPassed],
      ["Thank You Slips", reportData.pThankYouSlips],
      [],
      ["CUMULATIVE ACHIEVEMENTS"],
      ["Metric", "Value"],
      ["Total Business Generated", reportData.cBusinessGenerated],
      ["Total Referrals Shared", reportData.cReferralsShared],
      ["Total Visitors Hosted", reportData.cVisitorsHosted],
      ["Total One-to-One Meetings", reportData.cOneToOnes],
      ["Total Testimonials Passed", reportData.cTestimonialsPassed],
      ["Total Thank You Slips", reportData.cThankYouSlips]
    ];
    
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    XLSX.utils.book_append_sheet(wb, ws, "Impact Report");
    XLSX.writeFile(wb, `SSK_${reportData.chapterName.replace(/\s+/g, '_')}_Impact_Report_${reportData.startDate}_${reportData.endDate}.xlsx`);
  };

  const handleDownloadWord = async () => {
    if (!reportData) return;
    const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, BorderStyle } = await import("docx");
    // @ts-ignore
    const doc = new Document({
      sections: [{
        properties: {},
        children: [
          new Paragraph({ text: "SSK BUSINESS NETWORK", heading: HeadingLevel.TITLE, alignment: "center" }),
          new Paragraph({ text: "CHAPTER IMPACT REPORT", heading: HeadingLevel.HEADING_1, alignment: "center" }),
          new Paragraph({ text: "" }),
          new Paragraph({ text: `Chapter: ${reportData.chapterName}` }),
          new Paragraph({ text: `Report Period: ${reportData.startDate} - ${reportData.endDate}` }),
          new Paragraph({ text: `Generated On: ${reportData.generatedDate}` }),
          new Paragraph({ text: "" }),
          new Paragraph({ text: `CHAPTER GROWTH SCORE: ${reportData.pGrowthScore}%`, heading: HeadingLevel.HEADING_2 }),
          new Paragraph({ text: "" }),
          new Paragraph({ text: "MEETING / PERIOD HIGHLIGHTS", heading: HeadingLevel.HEADING_2 }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Members Attended")] }), new TableCell({ children: [new Paragraph(String(reportData.pMembersAttended))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Visitors Hosted (Attended)")] }), new TableCell({ children: [new Paragraph(String(reportData.pVisitorsInvited))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Referrals Shared")] }), new TableCell({ children: [new Paragraph(String(reportData.pReferralsShared))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Business Generated")] }), new TableCell({ children: [new Paragraph(String(reportData.pBusinessGenerated))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("One-to-One Meetings")] }), new TableCell({ children: [new Paragraph(String(reportData.pOneToOnes))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Testimonials Passed")] }), new TableCell({ children: [new Paragraph(String(reportData.pTestimonialsPassed))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Thank You Slips")] }), new TableCell({ children: [new Paragraph(String(reportData.pThankYouSlips))] })] }),
            ]
          }),
          new Paragraph({ text: "" }),
          new Paragraph({ text: "CUMULATIVE ACHIEVEMENTS", heading: HeadingLevel.HEADING_2 }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Total Business Generated")] }), new TableCell({ children: [new Paragraph(String(reportData.cBusinessGenerated))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Total Referrals Shared")] }), new TableCell({ children: [new Paragraph(String(reportData.cReferralsShared))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Total Visitors Hosted")] }), new TableCell({ children: [new Paragraph(String(reportData.cVisitorsHosted))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Total One-to-One Meetings")] }), new TableCell({ children: [new Paragraph(String(reportData.cOneToOnes))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Total Testimonials Passed")] }), new TableCell({ children: [new Paragraph(String(reportData.cTestimonialsPassed))] })] }),
              new TableRow({ children: [new TableCell({ children: [new Paragraph("Total Thank You Slips")] }), new TableCell({ children: [new Paragraph(String(reportData.cThankYouSlips))] })] }),
            ]
          })
        ]
      }]
    });
    
    Packer.toBlob(doc).then((blob) => {
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `SSK_${reportData.chapterName.replace(/\s+/g, '_')}_Impact_Report_${reportData.startDate}_${reportData.endDate}.docx`;
      a.click();
      window.URL.revokeObjectURL(url);
    });
  };

  const handleDownloadCSV = async () => {
    if (!reportData) return;
    await exportReportToCSV({
      title: `${reportData.chapterName} - Impact Report`,
      subtitle: `Report Period: ${reportData.startDate} to ${reportData.endDate}`,
      fileName: `SSK_${reportData.chapterName.replace(/\s+/g, '_')}_Impact_Report_${reportData.startDate}_${reportData.endDate}`,
      generatedBy: profile?.name || 'Chapter Admin',
      summary: [{ label: 'Chapter Growth Score', value: `${reportData.pGrowthScore}%` }],
      sections: [
        {
          title: 'Meeting / Period Highlights',
          columns: [
            { key: 'metric', header: 'Metric' },
            { key: 'value', header: 'Value', align: 'right' },
          ],
          rows: [
            { metric: 'Members Attended', value: reportData.pMembersAttended },
            { metric: 'Visitors Hosted (Attended)', value: reportData.pVisitorsInvited },
            { metric: 'Referrals Shared', value: reportData.pReferralsShared },
            { metric: 'Business Generated', value: reportData.pBusinessGenerated },
            { metric: 'One-to-One Meetings', value: reportData.pOneToOnes },
            { metric: 'Testimonials Passed', value: reportData.pTestimonialsPassed },
            { metric: 'Thank You Slips', value: reportData.pThankYouSlips },
          ],
        },
        {
          title: 'Cumulative Achievements',
          columns: [
            { key: 'metric', header: 'Metric' },
            { key: 'value', header: 'Value', align: 'right' },
          ],
          rows: [
            { metric: 'Total Business Generated', value: reportData.cBusinessGenerated },
            { metric: 'Total Referrals Shared', value: reportData.cReferralsShared },
            { metric: 'Total Visitors Hosted', value: reportData.cVisitorsHosted },
            { metric: 'Total One-to-One Meetings', value: reportData.cOneToOnes },
            { metric: 'Total Testimonials Passed', value: reportData.cTestimonialsPassed },
            { metric: 'Total Thank You Slips', value: reportData.cThankYouSlips },
          ],
        },
      ],
    });
    triggerSuccessToast('Impact Report CSV downloaded.');
  };

  const handleShareWhatsApp = () => {
    if (!reportData) return;
    const text = `*𝐒𝐒𝐊 𝐁𝐔𝐒𝐈𝐍𝐄𝐒𝐒 𝐍𝐄𝐓𝐖𝐎𝐑𝐊 | 𝐂𝐇𝐀𝐏𝐓𝐄𝐑 𝐈𝐌𝐏𝐀𝐂𝐓 𝐑𝐄𝐏𝐎𝐑𝐓* 🌟\n\n📅 Report Period:\n${reportData.startDate} – ${reportData.endDate}\n\n*𝐌𝐄𝐄𝐓𝐈𝐍𝐆 / 𝐏𝐄𝐑𝐈𝐎𝐃 𝐇𝐈𝐆𝐇𝐋𝐈𝐆𝐇𝐓𝐒*\n\n👥 Members Attended: *${reportData.pMembersAttended}*\n🙋 Visitors Hosted: *${reportData.pVisitorsInvited}*\n🤝 Referrals Shared: *${reportData.pReferralsShared}*\n💰 Business Generated: *${reportData.pBusinessGenerated}*\n☕ One-to-One Meetings: *${reportData.pOneToOnes}*\n🌟 Testimonials Passed: *${reportData.pTestimonialsPassed}*\n📄 Thank You Slips: *${reportData.pThankYouSlips}*\n\n*𝐂𝐔𝐌𝐔𝐋𝐀𝐓𝐈𝐕𝐄 𝐀𝐂𝐇𝐈𝐄𝐕𝐄𝐌𝐄𝐍𝐓𝐒*\n\n💼 Total Business Generated: *${reportData.cBusinessGenerated}*\n🤝 Total Referrals Shared: *${reportData.cReferralsShared}*\n👥 Total Visitors Hosted: *${reportData.cVisitorsHosted}*\n☕ Total One-to-One Meetings: *${reportData.cOneToOnes}*\n🌟 Total Testimonials Passed: *${reportData.cTestimonialsPassed}*\n📄 Total Thank You Slips: *${reportData.cThankYouSlips}*\n\n📊 *Chapter Growth Score: ${reportData.pGrowthScore}%*\n\n📎 Detailed report attached/shared separately.`;
    const encoded = encodeURIComponent(text);
    const waLink = document.createElement('a');
    waLink.href = `https://wa.me/?text=${encoded}`;
    waLink.target = '_blank';
    waLink.rel = 'noopener noreferrer';
    waLink.click();
  };

  const buildChapterOverviewExportPayload = (): ReportExportPayload => {
    const periodText = activeDateRange
      ? `${filterStartDate} to ${filterEndDate}`
      : 'All Time';
    const scorePercent = Math.min(100, Math.max(0, Math.round(chapterGrowthScoreData.score)));
    const businessTxRows = buildBusinessTransactions({
      slips: chapterSlips,
      referrals: allReferrals,
      users: allDirectoryUsers.length > 0 ? allDirectoryUsers : allUsersList,
      viewerProfile: profile,
      scopedChapterId: userChapterId ? String(userChapterId) : undefined,
    });

    return {
      title: formattedChapterTitle,
      subtitle: `${formattedChapterCardName} - Chapter Analytics & Performance Summary`,
      fileName: `${formattedChapterCardName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_report`,
      generatedBy: profile?.name || 'Member',
      filters: [{ label: 'Date Range', value: periodText }],
      summary: [
        { label: 'Chapter Growth Score', value: `${scorePercent}% (${chapterGrowthScoreData.status})` },
        { label: 'Active Members', value: `${activePartnersCount} / ${totalMembersCount}` },
        { label: 'Total Business Given', value: `₹${Math.round(businessSentTotal).toLocaleString('en-IN')}` },
        { label: 'Total Business Received', value: `₹${Math.round(businessReceivedTotal).toLocaleString('en-IN')}` },
      ],
      sections: [
        {
          title: 'Chapter Overview & Analytics Metrics',
          columns: [
            { key: 'metric', header: 'Performance Metric' },
            { key: 'value', header: 'Value', align: 'right' },
          ],
          rows: [
            { metric: 'Chapter Growth Score', value: `${scorePercent}% (${chapterGrowthScoreData.status})` },
            { metric: 'Members Analysed', value: chapterGrowthScoreData.membersAnalysed },
            { metric: 'Completed Workspace Tasks', value: `${chapterGrowthScoreData.completed_tasks} / ${chapterGrowthScoreData.total_tasks}` },
            { metric: 'Active Members', value: activePartnersCount },
            { metric: 'Inactive Members', value: inactiveMembersCount },
            { metric: 'Total Members', value: totalMembersCount },
            { metric: 'Referrals Sent', value: referralsSentCount },
            { metric: 'Referrals Received', value: referralsReceivedCount },
            { metric: 'Business Given (Total)', value: `₹${Math.round(businessSentTotal).toLocaleString('en-IN')}` },
            { metric: 'Business Given (Slips)', value: businessSentCount },
            { metric: 'Business Received (Total)', value: `₹${Math.round(businessReceivedTotal).toLocaleString('en-IN')}` },
            { metric: 'Business Received (Slips)', value: businessReceivedCount },
            { metric: '1-to-1 Meetings Scheduled', value: oneToOneScheduledCount },
            { metric: '1-to-1 Meetings Completed', value: oneToOneMeetingsCount },
            { metric: 'Chapter Meetings Held', value: meetingsCount },
            { metric: 'Chapter Meetings Completed', value: meetingsAttendedCount },
            { metric: 'Upcoming Meetings', value: upcomingSyncsCount },
            { metric: 'Guests Invited', value: guestsInvitedCount },
            { metric: 'Visitors Attended', value: visitorsAttendedCount },
            { metric: 'Thank You Slips Sent', value: thankYouSlipsSentCount },
            { metric: 'Thank You Slips Received', value: thankYouSlipsReceivedCount },
            { metric: 'Testimonials Given', value: testimonialsGivenCount },
            { metric: 'Testimonials Received', value: testimonialsReceivedCount },
          ],
        },
        {
          title: 'Business Value Transactions',
          columns: [
            { key: 'date', header: 'Date' },
            { key: 'referralId', header: 'Referral ID' },
            { key: 'givenBy', header: 'Given By' },
            { key: 'receivedBy', header: 'Received By' },
            { key: 'customerName', header: 'Customer / Business' },
            { key: 'businessValue', header: 'Business Value (INR)', align: 'right' },
            { key: 'slipAmount', header: 'Thank You Slip Amount (INR)', align: 'right' },
            { key: 'status', header: 'Status', align: 'center' },
          ],
          rows: businessTxRows.map((row) => ({
            date: row.date || 'N/A',
            referralId: row.displayReferralId || row.referralId || 'N/A',
            givenBy: row.givenByName || '',
            receivedBy: row.receivedByName || '',
            customerName: row.customerName || '',
            businessValue: `₹${Math.round(row.businessValue || 0).toLocaleString('en-IN')}`,
            slipAmount: `₹${Math.round(row.thankYouSlipAmount || 0).toLocaleString('en-IN')}`,
            status: row.status || '',
          })),
          emptyMessage: 'No business transactions recorded for this chapter/period.',
        },
      ],
    };
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center p-20 bg-[#111827] rounded-[20px] border border-white/5 space-y-4">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-[#E53935]"></div>
        <p className="text-[10px] font-bold text-[#9CA3AF] uppercase tracking-[0.3em] animate-pulse">Syncing Chapter Telemetry...</p>
      </div>
    );
  }

  const scoreVal = Math.min(100, Math.max(0, Math.round(chapterGrowthScoreData.score)));

  return (
    <div className="w-full max-w-[1400px] mx-auto space-y-8 pb-20 relative px-4 sm:px-6">
      {/* Top Header Section */}
      <div className="flex flex-col items-center text-center space-y-2 border-b border-white/5 pb-6">
        <div className="w-full flex flex-wrap justify-between items-center gap-2 mb-2">
          <Link to="/" className="inline-flex items-center gap-1.5 text-xs font-bold text-neutral-400 hover:text-white uppercase tracking-widest transition-colors">
            <ChevronLeft size={14} /> Back To Dashboard
          </Link>
          <div className="flex items-center gap-2">
            <ReportExportMenu
              getPayload={buildChapterOverviewExportPayload}
              label="Export Report"
              size="sm"
            />
            {profile?.role === 'CHAPTER_ADMIN' && (
              <button
                onClick={() => {
                  setReportData(null);
                  setReportStartDate('');
                  setReportEndDate('');
                  setIsReportModalOpen(true);
                }}
                className="bg-[#1F2937]/80 hover:bg-[#1F2937] text-white px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 border border-white/10 transition-colors"
              >
                <FileText size={14} />
                REPORT
              </button>
            )}
          </div>
        </div>

        <h1 className="text-lg sm:text-2xl md:text-3xl font-black text-white tracking-tight uppercase flex items-center justify-center gap-2 sm:gap-3 flex-wrap text-center leading-tight">
          <Activity className="text-[#E53935] h-6 w-6 sm:h-7 sm:w-7 shrink-0" />
          <span className="max-w-full break-words">{formattedChapterTitle}</span>
        </h1>
        <p className="text-xs sm:text-sm font-semibold text-[#9CA3AF] max-w-lg">
          Real-time performance and growth analytics for your chapter.
        </p>
      </div>

      {/* Growth Score & Filter Section */}
      <motion.div 
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="flex flex-col items-center justify-center space-y-4 py-2"
      >
        <div className="relative z-10 flex items-center justify-center shrink-0 w-[140px] h-[140px] sm:w-[160px] sm:h-[160px]">
          {/* Circular Gauge Outer Track */}
          <div className="absolute inset-0 rounded-full border-[6px] border-[#111827] shadow-[0_0_20px_rgba(0,0,0,0.4)]" />
          
          {/* Spinning/pulsing subtle gradient circle glow */}
          <motion.div 
            animate={{ rotate: 360 }}
            transition={{ duration: 12, repeat: Infinity, ease: "linear" }}
            className="absolute inset-[-4px] rounded-full opacity-40 blur-[8px] border-2 border-dashed border-[#E53935]"
          />

          <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90 relative z-10">
            <defs>
              <linearGradient id="chapter-score-grad-ring" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#E53935" />
                <stop offset="50%" stopColor="#8B5CF6" />
                <stop offset="100%" stopColor="#10B981" />
              </linearGradient>
            </defs>
            {/* Background Track */}
            <circle cx="50" cy="50" r="44" stroke="#1a2233" strokeWidth="6" fill="none" />
            {/* Progress Ring */}
            <circle 
              cx="50" 
              cy="50" 
              r="44" 
              stroke="url(#chapter-score-grad-ring)" 
              strokeWidth="6" 
              fill="none" 
              strokeDasharray="276" 
              strokeDashoffset={276 - (276 * Math.min(100, Math.max(0, scoreVal))) / 100}
              strokeLinecap="round" 
              className="transition-all duration-300 drop-shadow-[0_0_8px_rgba(229,57,53,0.6)]" 
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center m-2.5 rounded-full bg-[#0B1220]/90 backdrop-blur-sm shadow-inner z-20">
            <span className="text-[28px] sm:text-[34px] font-extrabold text-white leading-none tracking-tighter">
              {scoreVal}%
            </span>
            <span className="text-[8px] sm:text-[9px] font-bold text-[#9CA3AF] uppercase tracking-widest mt-1">
              CHAPTER GROWTH SCORE
            </span>
            <div className={cn("mt-1 px-2.5 py-0.5 rounded-full text-[9px] sm:text-[10px] font-bold tracking-wider border", chapterGrowthScoreData.statusColor)}>
              {chapterGrowthScoreData.status}
            </div>
          </div>
        </div>

        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-[#D1D5DB] font-semibold bg-[#111827]/80 border border-white/10 rounded-xl px-4 py-2 shadow-sm w-fit">
            <span className="text-purple-400 font-bold">Members Analysed: <span className="text-white font-extrabold">{chapterGrowthScoreData.membersAnalysed}</span></span>
            <span className="text-neutral-500">•</span>
            <span className="text-emerald-400 font-bold">Completed: <span className="text-white font-extrabold">{chapterGrowthScoreData.completed_tasks}</span></span>
            <span className="text-neutral-500">•</span>
            <span className="text-amber-400 font-bold">Total: <span className="text-white font-extrabold">{chapterGrowthScoreData.total_tasks}</span></span>
            <span className="text-neutral-500">•</span>
            <span className="text-blue-400 font-bold">Score: <span className="text-white font-extrabold">{scoreVal}%</span></span>
          </div>
        </div>
      </motion.div>

      {/* Chapter Information Card (Simplified) */}
      <motion.div 
        initial={{ opacity: 0, y: 15 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="w-full max-w-2xl mx-auto bg-gradient-to-b from-[#111827]/90 to-[#0B1220]/90 border border-white/10 rounded-[24px] p-6 sm:p-8 shadow-[0_12px_40px_rgba(0,0,0,0.5)] backdrop-blur-md relative overflow-hidden"
      >
        {/* Ambient background glow */}
        <div className="absolute -top-10 -right-10 w-40 h-40 bg-[#E53935]/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-purple-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-white/10 pb-5 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[#E53935]/10 border border-[#E53935]/20 flex items-center justify-center text-[#E53935] shrink-0">
              <Building2 size={24} />
            </div>
            <div>
              <span className="text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-[0.2em]">Chapter Details</span>
              <h2 className="text-xl sm:text-2xl font-black text-white uppercase tracking-tight">
                {formattedChapterCardName}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2 bg-[#1F2937]/80 border border-white/10 px-3.5 py-1.5 rounded-full">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Active Chapter</span>
          </div>
        </div>

        <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() => setDrilldownCategory('active_members')}
            className="bg-[#0B1220]/80 hover:bg-[#0B1220] border border-white/5 hover:border-indigo-400/40 rounded-2xl p-4 flex flex-col justify-center text-left transition-all cursor-pointer group active:scale-[0.99]"
          >
            <div className="flex items-center justify-between w-full mb-1">
              <span className="text-[10px] font-bold text-[#9CA3AF] uppercase tracking-wider flex items-center gap-1.5">
                <Users size={12} className="text-indigo-400" />
                Active Members
              </span>
              <ChevronRight size={14} className="text-neutral-500 group-hover:text-indigo-400 group-hover:translate-x-0.5 transition-all" />
            </div>
            <div className="text-2xl font-black text-white">{activePartnersCount}</div>
            <span className="text-[10px] text-[#9CA3AF] font-semibold mt-0.5">out of {totalMembersCount} total • Click to view</span>
          </button>
          <button
            type="button"
            onClick={() => setDrilldownCategory('inactive_members')}
            className="bg-[#0B1220]/80 hover:bg-[#0B1220] border border-white/5 hover:border-red-400/40 rounded-2xl p-4 flex flex-col justify-center text-left transition-all cursor-pointer group active:scale-[0.99]"
          >
            <div className="flex items-center justify-between w-full mb-1">
              <span className="text-[10px] font-bold text-[#9CA3AF] uppercase tracking-wider flex items-center gap-1.5">
                <Users size={12} className="text-red-400" />
                Inactive Members
              </span>
              <ChevronRight size={14} className="text-neutral-500 group-hover:text-red-400 group-hover:translate-x-0.5 transition-all" />
            </div>
            <div className="text-2xl font-black text-white">{inactiveMembersCount}</div>
            <span className="text-[10px] text-[#9CA3AF] font-semibold mt-0.5">out of {totalMembersCount} total • Click to view</span>
          </button>
        </div>
      </motion.div>

      {/* Analytics Section - Redesigned to use 'MEMBER' role for Merged Cards UI */}
      <div className="space-y-4 pt-2">
        <h2 className="text-lg font-bold text-white uppercase tracking-wider flex items-center gap-2 border-b border-white/5 pb-3">
          <Activity className="text-[#E53935] h-5 w-5" />
          Chapter Analytics
        </h2>
        <StatGrid
          role="MEMBER" // Passed "MEMBER" to get the EXACT "My Analytics" UI style (merged cards)
          position=""
          totalMembersCount={totalMembersCount}
          activePartnersCount={activePartnersCount}
          inactiveMembersCount={inactiveMembersCount}
          referralsSentCount={referralsSentCount}
          referralsReceivedCount={referralsReceivedCount}
          businessGeneratedTotal={businessSentTotal}
          businessSentTotal={businessSentTotal}
          businessReceivedTotal={businessReceivedTotal}
          businessSentCount={businessSentCount}
          businessReceivedCount={businessReceivedCount}
          oneToOneScheduledCount={oneToOneScheduledCount}
          oneToOneCompletedCount={oneToOneMeetingsCount}
          meetingsScheduledCount={upcomingSyncsCount}
          meetingsAttendedCount={meetingsAttendedCount}
          meetingsCount={meetingsCount}
          upcomingSyncsCount={upcomingSyncsCount}
          guestsInvitedCount={guestsInvitedCount}
          visitorsAttendedCount={visitorsAttendedCount}
          thankYouSlipsSentCount={thankYouSlipsSentCount}
          thankYouSlipsReceivedCount={thankYouSlipsReceivedCount}
          testimonialsGivenCount={testimonialsGivenCount}
          testimonialsReceivedCount={testimonialsReceivedCount}
          onCardClick={(label) => {
            const key = mapCardLabelToDrilldownKey(label);
            if (key) {
              setDrilldownCategory(key);
            }
          }}
        />
      </div>

      {/* Report Generation Modal */}
      <Modal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        title="Generate Impact Report"
      >
        <div className="space-y-6">
          {!reportData ? (
            <>
              <p className="text-sm text-neutral-400">
                Select a date range to generate the Chapter Impact Report.
              </p>
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                      Start Date
                    </label>
                    <input
                      type="date"
                      value={reportStartDate}
                      onChange={(e) => setReportStartDate(e.target.value)}
                      className="w-full bg-[#111827] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none transition-all"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                      End Date
                    </label>
                    <input
                      type="date"
                      value={reportEndDate}
                      onChange={(e) => setReportEndDate(e.target.value)}
                      className="w-full bg-[#111827] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none transition-all"
                    />
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3 pt-4 border-t border-white/10 flex-col sm:flex-row">
                <button
                  onClick={() => setIsReportModalOpen(false)}
                  className="w-full sm:w-1/2 bg-[#111827] hover:bg-neutral-800 text-white font-bold py-3 rounded-xl transition-all text-sm border border-white/10"
                >
                  Cancel
                </button>
                <button
                  onClick={handleGenerateReportData}
                  disabled={isGenerating}
                  className="w-full sm:w-1/2 bg-gradient-to-r from-red-600 to-red-500 hover:from-red-500 hover:to-red-400 text-white font-bold py-3 rounded-xl transition-all text-sm shadow-lg shadow-red-900/20 disabled:opacity-50"
                >
                  {isGenerating ? 'Generating...' : 'Generate Report'}
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div className="bg-emerald-500/10 border border-emerald-500/30 p-4 rounded-xl text-center">
                <FileText className="h-10 w-10 text-emerald-400 mx-auto mb-2" />
                <h3 className="text-emerald-400 font-bold text-lg mb-1">Report Generated</h3>
                <p className="text-emerald-400/80 text-xs">
                  Your report for {reportData.startDate} to {reportData.endDate} is ready.
                </p>
              </div>
              
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <button onClick={handleDownloadCSV} className="flex flex-col items-center justify-center gap-2 bg-[#1F2937]/80 hover:bg-[#1F2937] text-white p-4 rounded-xl border border-white/10 transition-all group cursor-pointer">
                  <FileText className="h-6 w-6 text-sky-400 group-hover:scale-110 transition-transform" />
                  <span className="text-xs font-bold">CSV</span>
                </button>
                <button onClick={handleDownloadPDF} className="flex flex-col items-center justify-center gap-2 bg-[#1F2937]/80 hover:bg-[#1F2937] text-white p-4 rounded-xl border border-white/10 transition-all group cursor-pointer">
                  <FileIcon className="h-6 w-6 text-red-400 group-hover:scale-110 transition-transform" />
                  <span className="text-xs font-bold">PDF</span>
                </button>
                <button onClick={handleDownloadExcel} className="flex flex-col items-center justify-center gap-2 bg-[#1F2937]/80 hover:bg-[#1F2937] text-white p-4 rounded-xl border border-white/10 transition-all group cursor-pointer">
                  <FileSpreadsheet className="h-6 w-6 text-emerald-400 group-hover:scale-110 transition-transform" />
                  <span className="text-xs font-bold">Excel</span>
                </button>
                <button onClick={handleDownloadWord} className="flex flex-col items-center justify-center gap-2 bg-[#1F2937]/80 hover:bg-[#1F2937] text-white p-4 rounded-xl border border-white/10 transition-all group cursor-pointer">
                  <FileText className="h-6 w-6 text-blue-400 group-hover:scale-110 transition-transform" />
                  <span className="text-xs font-bold">Word</span>
                </button>
              </div>

              <div className="pt-2">
                <button onClick={handleShareWhatsApp} className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white font-bold py-3 rounded-xl transition-all text-sm shadow-lg shadow-emerald-900/20">
                  <MessageCircle size={18} />
                  SHARE ON WHATSAPP
                </button>
              </div>

              <button
                onClick={() => setReportData(null)}
                className="w-full mt-2 bg-[#111827] hover:bg-neutral-800 text-neutral-400 hover:text-white font-bold py-3 rounded-xl transition-all text-sm border border-white/10"
              >
                Back to Date Selection
              </button>
            </div>
          )}
        </div>
      </Modal>

      {/* Filter Modal */}
      <Modal
        isOpen={isFilterModalOpen}
        onClose={() => setIsFilterModalOpen(false)}
        title="Filter Chapter Analytics"
      >
        <div className="space-y-6">
          <p className="text-sm text-neutral-400">
            Select a date range to filter the entire My Chapter Report, including Growth Score and Analytics.
          </p>

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                  Start Date
                </label>
                <input
                  type="date"
                  value={filterStartDate}
                  onChange={(e) => setFilterStartDate(e.target.value)}
                  className="w-full bg-[#111827] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none transition-all"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                  End Date
                </label>
                <input
                  type="date"
                  value={filterEndDate}
                  onChange={(e) => setFilterEndDate(e.target.value)}
                  className="w-full bg-[#111827] border border-white/10 rounded-xl px-4 py-3 text-white text-sm focus:border-red-500 focus:ring-1 focus:ring-red-500 outline-none transition-all"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-4 border-t border-white/10">
            <button
              onClick={handleClearFilter}
              className="flex-1 bg-[#111827] hover:bg-neutral-800 text-white font-bold py-3 rounded-xl transition-all text-sm border border-white/10"
            >
              Reset
            </button>
            <button
              onClick={handleApplyFilter}
              className="flex-1 bg-gradient-to-r from-red-600 to-red-500 hover:from-red-500 hover:to-red-400 text-white font-bold py-3 rounded-xl transition-all text-sm shadow-lg shadow-red-900/20"
            >
              Apply Filter
            </button>
          </div>
        </div>
      </Modal>

      <ChapterReportDrilldownModal
        isOpen={Boolean(drilldownCategory)}
        onClose={() => setDrilldownCategory(null)}
        dataset={
          drilldownCategory
            ? buildChapterReportDrilldownDataset({
                category: drilldownCategory,
                userChapterId,
                chapterNameFallback: formattedChapterCardName,
                allUsersList,
                lookupUsers: allDirectoryUsers,
                chapters: chaptersList,
                allReferrals,
                allSlips,
                oneToOnes,
                meetings,
                guestInvitations,
                activeDateRange,
              })
            : null
        }
        onSelectCategory={setDrilldownCategory}
        activeDateLabel={
          activeDateRange && filterStartDate && filterEndDate
            ? `${filterStartDate} to ${filterEndDate}`
            : 'All Time'
        }
      />

    </div>
  );
}
