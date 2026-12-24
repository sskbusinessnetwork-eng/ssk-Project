import React, { useState, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { 
  Share2, Handshake, UserPlus, Users, Clock, Calendar, MapPin,
  Target, Shield, Award, ChevronRight, FileText, BarChart3, TrendingUp, CheckSquare, ChevronDown, Star, ArrowRight, Crown,
  Loader2, CheckCircle2, Filter, MessageSquare
} from 'lucide-react';
import { Meeting, UserProfile, isNormalReferral } from '../types';
import { cn } from '../lib/utils';
import { useTheme } from '../contexts/ThemeContext';
import { calculateSubscriptionDetails } from '../utils/timeUtils';
import { getSubscriptionStatus, getSubscriptionDates } from '../utils/memberStatus';
import { useAuth } from '../hooks/useAuth';
import { databaseService } from '../services/databaseService';
import { notificationService } from '../services/notificationService';
import { supabase } from '../lib/supabaseClient';
import { isValid, parseISO } from 'date-fns';
import { safeFormat as format, parseSafeDate } from '../utils/dateUtils';
import { parseMeetingDateParts } from '../utils/recurringMeetingUtils';
import { PassReferralModal } from './modals/PassReferralModal';
import { ScheduleOneToOneModal } from './modals/ScheduleOneToOneModal';
import { InviteGuestModal } from './modals/InviteGuestModal';
import { GiveTestimonialModal } from './modals/GiveTestimonialModal';
import { SubmitThankYouSlipModal } from './modals/SubmitThankYouSlipModal';
import { deduplicateSlips } from '../utils/deduplicateSlips';
import {
  buildCandidateIdSet,
  computeBusinessSummary,
  deduplicateReferrals,
  getReferralParticipantIds,
  resolveSlipAmount,
} from '../utils/referralAnalytics';

interface MemberCompanionViewProps {
  profile: UserProfile | null;
  dynamicContext: any;
  completedFocusCount: number;
  focusProgressPercent: number;
  activeFocusTasks: any;
  handleToggleTask: (taskKey: any) => void;
  nextMeeting: Meeting | null;
  countdown: any;
  finalRecentActivities: any[];
  businessGrowthScore: number;
  daysAnalysedText?: string;
  scoreText?: string;
  onOpenFilterModal?: () => void;
  currentMonthMetrics: any;
  hasLoggedOneToOne: boolean;
  hasSentThankYouSlip: boolean;
  recommendation: any;
  isHighlightActive?: boolean;
  chapterName?: string;
  todayTasks?: any[];

  // Real dynamic statistics from the database
  memberRevenue?: number;
  memberReferrals?: number;
  memberDeals?: number;
  memberAttendance?: number;
  allSlips?: any[];
  allReferrals?: any[];
  onOpenBusinessDetails?: (direction: 'all' | 'given' | 'received') => void;
}

export const MemberCompanionView = React.memo(function MemberCompanionView({
  profile,
  completedFocusCount,
  focusProgressPercent,
  activeFocusTasks,
  handleToggleTask,
  nextMeeting,
  businessGrowthScore,
  daysAnalysedText,
  scoreText,
  onOpenFilterModal,
  isHighlightActive,
  chapterName,
  todayTasks = [],
  finalRecentActivities = [],

  // Dynamic metrics defaults
  memberRevenue = 0,
  memberReferrals = 0,
  memberDeals = 0,
  memberAttendance = 100,
  allSlips = [],
  allReferrals = [],
  onOpenBusinessDetails,
}: MemberCompanionViewProps) {
  const navigate = useNavigate();
  const { theme } = useTheme();
  const { refreshProfile } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [showAllTasks, setShowAllTasks] = useState(false);

  // Core Operations Modal States
  const [isPassReferralOpen, setIsPassReferralOpen] = useState(false);
  const [isScheduleOneToOneOpen, setIsScheduleOneToOneOpen] = useState(false);
  const [isInviteGuestOpen, setIsInviteGuestOpen] = useState(false);
  const [isGiveTestimonialOpen, setIsGiveTestimonialOpen] = useState(false);
  const [isSubmitSlipOpen, setIsSubmitSlipOpen] = useState(false);
  const [overviewPeriod, setOverviewPeriod] = useState<'this_month' | 'last_3_months' | 'all_time'>('this_month');
  const [isPeriodMenuOpen, setIsPeriodMenuOpen] = useState(false);

  const periodLabels: Record<'this_month' | 'last_3_months' | 'all_time', string> = {
    this_month: 'This Month',
    last_3_months: 'Last 3 Months',
    all_time: 'All Time',
  };

  const formatRevenueLabel = (val: number) => {
    if (val >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
    if (val >= 1000) return `₹${(val / 1000).toFixed(1)}K`;
    return `₹${Math.round(val)}`;
  };

  const { revenuePoints, referralsPoints, areaPoints, maxRevenue, maxReferrals, latestRevenue, userBusinessStats, xAxisLabels, tooltipDateLabel } = React.useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();

    const userCandidateSet = buildCandidateIdSet(profile);
    const dedupedSlips = deduplicateSlips(allSlips || []);
    const dedupedRefs = deduplicateReferrals(allReferrals || []);

    const referralById = new Map<string, any>();
    for (let i = 0; i < dedupedRefs.length; i++) {
      const r = dedupedRefs[i];
      if (r && r.id != null) referralById.set(String(r.id), r);
    }

    const userSlips = dedupedSlips.filter((s) => {
      const from = String(s.fromUserId || s.from_user_id || s.submitted_by || s.sender_id || '').trim().toLowerCase();
      const to = String(s.toUserId || s.to_user_id || s.receiver_id || '').trim().toLowerCase();
      return userCandidateSet.has(from) || userCandidateSet.has(to);
    });
    const userRefs = dedupedRefs.filter((r) => {
      if (!isNormalReferral(r)) return false;
      const { senderId, receiverId } = getReferralParticipantIds(r);
      return userCandidateSet.has(senderId.toLowerCase()) || userCandidateSet.has(receiverId.toLowerCase());
    });

    const summary = computeBusinessSummary({
      slips: dedupedSlips,
      referrals: dedupedRefs,
      targetUserIds: userCandidateSet,
      referenceNow: now,
    });

    const userBusinessStats = {
      businessSent: summary.businessSentTotal,
      businessGenerated: summary.businessGeneratedTotal,
      businessReceived: summary.businessReceivedTotal,
      totalBusiness: summary.totalBusiness,
      thisMonthBusiness: summary.thisMonthBusiness,
      todayBusiness: summary.todayBusiness,
    };

    let revenueVals: number[] = [];
    let referralVals: number[] = [];
    let axisLabels: string[] = [];
    let tipLabel = format(now, 'dd MMM');

    if (overviewPeriod === 'this_month') {
      const monthlySlips = userSlips.filter(s => {
        const d = parseSafeDate(s.createdAt || s.created_at || s.date);
        return d ? (d.getFullYear() === year && d.getMonth() === month) : false;
      });
      const monthlyRefs = userRefs.filter(r => {
        const d = parseSafeDate(r.createdAt || r.created_at || r.date);
        return d ? (d.getFullYear() === year && d.getMonth() === month) : false;
      });
      const targetDays = [1, 7, 14, 21, 28, 31];
      revenueVals = targetDays.map(day => {
        const itemsUpToDay = monthlySlips.filter(s => {
          const d = parseSafeDate(s.createdAt || s.created_at || s.date);
          return d ? d.getDate() <= day : false;
        });
        return itemsUpToDay.reduce((sum, s) => {
          const refId = String(s.referralId || s.referral_id || '').trim();
          const ref = refId ? referralById.get(refId) : undefined;
          return sum + resolveSlipAmount(s, ref);
        }, 0);
      });
      referralVals = targetDays.map(day => {
        const itemsUpToDay = monthlyRefs.filter(r => {
          const d = parseSafeDate(r.createdAt || r.created_at || r.date);
          return d ? d.getDate() <= day : false;
        });
        return itemsUpToDay.length;
      });
      const mStr = format(now, 'MMM');
      axisLabels = [`01 ${mStr}`, `07 ${mStr}`, `14 ${mStr}`, `21 ${mStr}`, `28 ${mStr}`, `31 ${mStr}`];
    } else if (overviewPeriod === 'last_3_months') {
      const windowStart = new Date(year, month - 2, 1);
      const totalSpanMs = Math.max(now.getTime() - windowStart.getTime(), 1);
      const buckets = Array.from({ length: 6 }, (_, idx) => new Date(windowStart.getTime() + ((totalSpanMs * idx) / 5)));
      revenueVals = buckets.map(bucketEnd => {
        return userSlips.filter(s => {
          const d = parseSafeDate(s.createdAt || s.created_at || s.date);
          return d ? (d >= windowStart && d <= bucketEnd) : false;
        }).reduce((sum, s) => {
          const refId = String(s.referralId || s.referral_id || '').trim();
          const ref = refId ? referralById.get(refId) : undefined;
          return sum + resolveSlipAmount(s, ref);
        }, 0);
      });
      referralVals = buckets.map(bucketEnd => {
        return userRefs.filter(r => {
          const d = parseSafeDate(r.createdAt || r.created_at || r.date);
          return d ? (d >= windowStart && d <= bucketEnd) : false;
        }).length;
      });
      axisLabels = buckets.map(d => format(d, 'dd MMM'));
      tipLabel = '3M Total';
    } else {
      const allDates = [
        ...userSlips.map(s => parseSafeDate(s.createdAt || s.created_at || s.date)),
        ...userRefs.map(r => parseSafeDate(r.createdAt || r.created_at || r.date)),
      ].filter((d): d is Date => Boolean(d));
      const earliest = allDates.length > 0 ? new Date(Math.min(...allDates.map(d => d.getTime()))) : new Date(year, month, 1);
      const totalSpanMs = Math.max(now.getTime() - earliest.getTime(), 1);
      const buckets = Array.from({ length: 6 }, (_, idx) => new Date(earliest.getTime() + ((totalSpanMs * idx) / 5)));
      revenueVals = buckets.map(bucketEnd => {
        return userSlips.filter(s => {
          const d = parseSafeDate(s.createdAt || s.created_at || s.date);
          return d ? d <= bucketEnd : true;
        }).reduce((sum, s) => {
          const refId = String(s.referralId || s.referral_id || '').trim();
          const ref = refId ? referralById.get(refId) : undefined;
          return sum + resolveSlipAmount(s, ref);
        }, 0);
      });
      referralVals = buckets.map(bucketEnd => {
        return userRefs.filter(r => {
          const d = parseSafeDate(r.createdAt || r.created_at || r.date);
          return d ? d <= bucketEnd : true;
        }).length;
      });
      axisLabels = buckets.map(d => format(d, 'MMM yy'));
      tipLabel = 'All Time';
    }

    const maxRev = Math.max(...revenueVals, 0);
    const maxRef = Math.max(...referralVals, 0);

    const xCoords = [60, 200, 340, 480, 620, 760];
    
    const scaleY = (val: number, max: number) => {
      const minY = 200;
      const maxY = 40;
      if (max === 0) return 200;
      return minY - ((val / max) * (minY - maxY));
    };

    const revY = revenueVals.map(val => scaleY(val, maxRev));
    const refY = referralVals.map(val => scaleY(val, maxRef));

    const revPath = revY.map((y, idx) => `${idx === 0 ? 'M' : 'L'} ${xCoords[idx]} ${y}`).join(' ');
    const refPath = refY.map((y, idx) => `${idx === 0 ? 'M' : 'L'} ${xCoords[idx]} ${y}`).join(' ');

    const areaPath = revY.length > 0
      ? `${revY.map((y, idx) => `${idx === 0 ? 'M' : 'L'} ${xCoords[idx]} ${y}`).join(' ')} L 760 220 L 60 220 Z`
      : '';

    return {
      revenuePoints: revPath,
      referralsPoints: refPath,
      areaPoints: areaPath,
      maxRevenue: maxRev,
      maxReferrals: maxRef,
      latestRevenue: revenueVals[revenueVals.length - 1] || 0,
      userBusinessStats,
      xAxisLabels: axisLabels,
      tooltipDateLabel: tipLabel,
    };
  }, [allSlips, allReferrals, profile, overviewPeriod]);

  const topLabel = maxRevenue > 0 ? formatRevenueLabel(maxRevenue) : '0';
  const midLabel = maxRevenue > 0 ? formatRevenueLabel(maxRevenue * 2 / 3) : '0';
  const lowLabel = maxRevenue > 0 ? formatRevenueLabel(maxRevenue * 1 / 3) : '0';

  const handleRequestRenewal = async () => {
    if (!profile || isSubmittingRef.current) return;
    isSubmittingRef.current = true;

    setIsSubmitting(true);
    setSuccessMsg('');

    try {
      const memberId = profile.uid || profile.id;
      const chapterId = (profile as any).chapterId || (profile as any).chapter_id;
      
      let chapterAdminId = null;
      if (chapterId) {
        const { data: admins } = await supabase
          .from('users')
          .select('id, uid')
          .eq('chapter_id', chapterId)
          .in('role', ['CHAPTER_ADMIN']);
        
        if (admins && admins.length > 0) {
          chapterAdminId = admins[0].id || admins[0].uid;
        }
      }

      const { endDisplay } = getSubscriptionDates(profile);
      const endDate = endDisplay || profile.subscriptionEndDate || profile.subscriptionEnd || (profile as any).subscription_end || null;
      try {
        await supabase.from('subscription_requests').insert({
          member_id: memberId,
          chapter_id: chapterId,
          chapter_admin_id: chapterAdminId,
          current_subscription_end_date: endDate,
          status: 'PENDING'
        });
      } catch {}

      await databaseService.update('users', memberId, {
        renewalRequested: true,
        renewalRequestedAt: new Date().toISOString()
      });

      try {
        await notificationService.notifyMasterAdmins(
          'UPGRADE_REQUEST',
          `${profile.name || 'Member'} requested membership subscription renewal.`
        );
        if (chapterAdminId && chapterAdminId !== memberId) {
          await notificationService.sendNotification({
            userId: chapterAdminId,
            type: 'UPGRADE_REQUEST',
            title: 'Subscription Renewal Request',
            message: `${profile.name || 'Member'} has requested a subscription renewal.`,
            relatedUserId: memberId,
            link: '/subscriptions'
          });
        }
      } catch {}

      if (refreshProfile) {
        await refreshProfile().catch(() => {});
      }
      setSuccessMsg('Request Sent');
    } catch (err: any) {
      console.error('Error submitting renewal request:', err);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };
  
  const { displayTasks, completedCount, progressPercent } = React.useMemo(() => {
    const filtered = (todayTasks || []).filter((t: any) => !t.isHidden);
    const doneCount = filtered.filter(t => t.isDone).length;
    const pct = filtered.length > 0 ? Math.round((doneCount / filtered.length) * 100) : 0;
    return { displayTasks: filtered, completedCount: doneCount, progressPercent: pct };
  }, [todayTasks]);

  const isChapterLeader = profile?.role === 'CHAPTER_ADMIN' || ['president', 'vice_president', 'treasurer', 'chapter_admin'].includes(profile?.position?.toLowerCase() || '');

  const operations = [
    { 
      icon: Share2, 
      label: 'Pass Referral', 
      desc: 'Generate leads', 
      action: () => setIsPassReferralOpen(true), 
      color: 'text-red-500', 
      bg: 'bg-red-500/10' 
    },
    { 
      icon: Calendar, 
      label: 'Schedule 1-to-1', 
      desc: 'Book member sync', 
      action: () => setIsScheduleOneToOneOpen(true), 
      color: 'text-blue-500', 
      bg: 'bg-blue-500/10' 
    },
    { 
      icon: UserPlus, 
      label: 'Invite Guest', 
      desc: 'Grow your network', 
      action: () => setIsInviteGuestOpen(true), 
      color: 'text-emerald-400', 
      bg: 'bg-emerald-500/10' 
    },
    { 
      icon: Star, 
      label: 'Give Testimonial', 
      desc: 'Commend a peer', 
      action: () => setIsGiveTestimonialOpen(true), 
      color: 'text-amber-400', 
      bg: 'bg-amber-500/10' 
    },
    { 
      icon: Award, 
      label: 'Thank You Slip', 
      desc: 'Report closed deal', 
      action: () => setIsSubmitSlipOpen(true), 
      color: 'text-purple-400', 
      bg: 'bg-purple-500/10' 
    },
    { 
      icon: Users, 
      label: 'Find Members', 
      desc: 'Explore members', 
      action: () => navigate('/directory'), 
      color: 'text-orange-400', 
      bg: 'bg-orange-500/10' 
    }
  ];

  if (isChapterLeader) {
    operations.push(
      { 
        icon: Calendar, 
        label: 'Start Meeting', 
        desc: 'Organize logs', 
        action: () => navigate('/meetings'), 
        color: 'text-indigo-400', 
        bg: 'bg-indigo-500/10' 
      },
      { 
        icon: CheckCircle2, 
        label: 'Attendance', 
        desc: 'Verify rosters', 
        action: () => navigate('/meetings'), 
        color: 'text-emerald-500', 
        bg: 'bg-emerald-500/10' 
      }
    );
  }

  const handleTaskClick = (task: any) => {
    const key = String(task.key || '').toLowerCase();
    const label = String(task.label || '').toLowerCase();
    const link = String(task.link || '').toLowerCase();

    if (key.includes('refer') || label.includes('refer') || link.includes('refer')) {
      setIsPassReferralOpen(true);
      return;
    }
    if (key.includes('one_to_one') || key.includes('onetoone') || label.includes('1-to-1') || label.includes('one-to-one') || link.includes('one-to-one')) {
      setIsScheduleOneToOneOpen(true);
      return;
    }
    if (key.includes('guest') || label.includes('guest') || link.includes('guest')) {
      setIsInviteGuestOpen(true);
      return;
    }
    if (key.includes('testimonial') || label.includes('testimonial') || link.includes('testimonial')) {
      setIsGiveTestimonialOpen(true);
      return;
    }
    if (key.includes('slip') || label.includes('thank you') || label.includes('slip') || link.includes('thank-you')) {
      setIsSubmitSlipOpen(true);
      return;
    }
    if (task.link) {
      navigate(task.link);
    }
  };

  return (
    <div className="space-y-8 sm:space-y-10">
      
      {/* 2. Workspace Checklist */}
      <motion.div 
        id="workspace-checklist"
        variants={{
          hidden: { opacity: 0, y: 20 },
          show: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.16, 1, 0.3, 1] } }
        }}
        initial="hidden"
        animate="show"
        className={cn(
          "w-full rounded-[20px] p-5 md:p-6 shadow-[0_8px_30px_rgba(0,0,0,0.5)] border flex flex-col relative overflow-hidden transition-all duration-700",
          theme === 'day' 
            ? "bg-white border-[#E2E8F0]" 
            : isHighlightActive 
              ? "bg-gradient-to-b from-[#2B1C4C] to-[#111827] border-purple-500/50 shadow-[0_0_35px_rgba(168,85,247,0.55)] scale-[1.01]" 
              : "bg-gradient-to-b from-[#1B122C] to-[#111827] border-white/5"
        )}
      >
        <div className={cn("absolute top-0 right-0 w-32 h-32 rounded-full blur-2xl pointer-events-none", theme === 'day' ? "bg-purple-100" : "bg-purple-500/10")} />
        
        <div className="flex items-center justify-between mb-5">
          <h3 className={cn("text-[17px] font-bold tracking-tight flex items-center gap-2", theme === 'day' ? "text-gray-900" : "text-white")}>
            <motion.div 
              animate={isHighlightActive ? { rotate: [0, 15, -15, 10, -10, 0] } : { rotate: [0, 5, -5, 0] }}
              transition={isHighlightActive ? { duration: 0.8 } : { duration: 4, repeat: Infinity, ease: "easeInOut" }}
              className={cn("w-8 h-8 rounded-[12px] flex items-center justify-center border", theme === 'day' ? "bg-purple-100 text-purple-600 border-purple-200" : "bg-purple-500/20 text-purple-400 border-purple-500/20")}
            >
              <CheckSquare size={16} />
            </motion.div>
            Workspace Checklist
          </h3>
          <span className={cn("text-[11px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider border shadow-sm", theme === 'day' ? "bg-purple-50 text-purple-600 border-purple-200" : "text-purple-400 bg-purple-500/10 border-purple-500/20 shadow-[0_0_10px_rgba(168,85,247,0.15)]")}>
            {completedCount} / {displayTasks.length} COMPLETE
          </span>
        </div>

        {businessGrowthScore !== undefined && (
          <div className={cn("mb-4 px-3.5 py-2 border rounded-xl text-xs flex flex-wrap items-center justify-between gap-2 font-medium shadow-sm", theme === 'day' ? "bg-gray-50 text-gray-700 border-gray-200" : "bg-[#0B1220]/80 border-white/10 text-neutral-300")}>
            <span><strong className={cn("font-bold", theme === 'day' ? "text-emerald-600" : "text-emerald-400")}>Growth Score:</strong> <span className={cn("font-extrabold", theme === 'day' ? "text-gray-900" : "text-white")}>{businessGrowthScore}%</span></span>
          </div>
        )}

        <div className="flex flex-col gap-3.5 w-full">
          {displayTasks.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center bg-[#0B1220]/40 border border-white/5 rounded-[20px] px-4">
              <CheckSquare size={28} className="text-emerald-500 mb-2 opacity-60" />
              <p className="text-white text-[13px] font-bold">All Caught Up!</p>
              <p className="text-[#9CA3AF] text-[11px] mt-1 leading-snug">No scheduled workspace tasks or meetings for today.</p>
            </div>
          ) : (
            <>
            {(showAllTasks ? displayTasks : displayTasks.slice(0, 6)).map((task: any) => (
              <div 
                key={task.key} 
                className={cn(
                  "px-4 sm:px-5 py-3.5 rounded-[20px] flex items-center justify-between gap-4 transition-colors duration-200 group w-full min-h-[84px] cursor-pointer border",
                  theme === 'day' 
                    ? "bg-white border-gray-100 hover:bg-gray-50 hover:border-gray-200 shadow-sm"
                    : "bg-[#0B1220]/60 border-white/5 hover:bg-[#172033] hover:border-red-500/20 shadow-md"
                )}
                onClick={() => handleTaskClick(task)}
              >
                {/* Left Column: Title only */}
                <div className="flex flex-col flex-1 min-w-0 pr-2">
                    <h4 className={cn(
                      "text-[12px] sm:text-[14px] font-bold tracking-tight leading-snug transition-colors duration-200 line-clamp-2 break-words flex items-center gap-1.5 flex-wrap",
                      task.isDone ? "text-gray-500 line-through opacity-70" : theme === 'day' ? "text-gray-900" : "text-white"
                    )}>
                      {task.label}
                    </h4>
                    {task.isDone && task.pointsVal ? (
                       <span className={cn("text-[11px] font-extrabold tracking-tight block mt-0.5", theme === 'day' ? "text-amber-600" : "text-amber-400")}>+{task.pointsVal} Points Earned</span>
                    ) : null}
                </div>

                {/* Right Column: CTA Button */}
                <div className="shrink-0 w-[95px] sm:w-[105px]">
                  <button 
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTaskClick(task);
                    }}
                    className="h-9 sm:h-10 w-full flex items-center justify-center text-center bg-[#DC143C] hover:bg-[#B22222] text-white font-semibold text-[11px] sm:text-[13px] tracking-wider uppercase rounded-[12px] transition-colors duration-200 shadow-[0_8px_24px_rgba(220,20,60,0.35)] hover:shadow-[0_12px_30px_rgba(220,20,60,0.5)] active:scale-95 border border-transparent shrink-0 cursor-pointer"
                  >
                    {task.linkText}
                  </button>
                </div>
              </div>
            ))}
            {displayTasks.length > 6 && (
               <button onClick={() => setShowAllTasks(!showAllTasks)} className="w-full mt-2 py-3 rounded-xl bg-purple-500/10 hover:bg-purple-500/20 text-purple-300 font-bold text-xs uppercase tracking-wider border border-purple-500/20 transition-colors">
                  {showAllTasks ? "Show Less" : "View All"}
               </button>
            )}
            </>
          )}
        </div>
        <div className="mt-5 pt-4 border-t border-white/5">
          <div className="flex justify-between text-[11px] font-bold uppercase tracking-widest mb-2">
            <span className="text-[#9CA3AF]">Progress Indicator</span>
            <span className="text-white">{progressPercent}%</span>
          </div>
          <div className={cn("w-full h-2 rounded-full overflow-hidden border", theme === 'day' ? "bg-gray-100 border-gray-200" : "bg-[#1F2937] border-white/5")}>
            <motion.div 
              initial={{ width: 0 }}
              animate={{ width: `${progressPercent}%` }}
              transition={{ duration: 1, ease: "easeOut" }}
              className={cn("h-full rounded-full", theme === 'day' ? "bg-gradient-to-r from-purple-600 to-red-600 shadow-[0_0_12px_rgba(168,85,247,0.3)]" : "bg-gradient-to-r from-purple-500 to-red-500 shadow-[0_0_12px_rgba(168,85,247,0.5)]")}
            />
          </div>
        </div>
      </motion.div>

      {/* 3. Recent Activity */}
      <motion.div 
        variants={{
          hidden: { opacity: 0, y: 20 },
          show: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.16, 1, 0.3, 1] } }
        }}
        initial="hidden"
        animate="show"
        className="w-full bg-[#111827] rounded-[20px] p-5 md:p-6 shadow-[0_8px_30px_rgba(0,0,0,0.5)] border border-white/5 flex flex-col relative overflow-hidden"
      >
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-[17px] font-bold text-white tracking-tight">Recent Activity</h3>
          <button
            type="button"
            onClick={() => navigate('/activity')}
            className="text-[11px] font-bold text-red-500 hover:text-red-400 uppercase tracking-wider cursor-pointer transition-all hover:tracking-widest"
          >
            View All
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 relative w-full">
          {finalRecentActivities && finalRecentActivities.length > 0 ? (
            finalRecentActivities.slice(0, 5).map((act, idx) => {
              const IconComponent = act.icon || Target;
              const currentUid = profile ? String(profile.id || profile.uid || '').toLowerCase() : '';

              let displayTitle = act.title || act.activity || 'Activity Logged';
              let displayDesc = act.desc || '';

              if (act.type === 'onetoone') {
                const isCreator = currentUid && String(act.fromUserId || '').toLowerCase() === currentUid;
                const isParticipant = currentUid && String(act.toUserId || '').toLowerCase() === currentUid;
                const isCompleted = act.status === 'COMPLETED' || act.status === 'completed' || act.isCompleted;
                const partnerName = isCreator 
                  ? (act.partnerName || act.participantName) 
                  : isParticipant 
                    ? (act.creatorName || act.memberName) 
                    : (act.partnerName || act.participantName || act.creatorName);

                if (partnerName) {
                  displayTitle = isCompleted 
                    ? `1-to-1 meeting completed with ${partnerName}`
                    : `1-to-1 meeting with ${partnerName}`;
                  displayDesc = isCompleted
                    ? `1-to-1 meeting completed with ${partnerName}`
                    : `1-to-1 session scheduled with ${partnerName}`;
                }
              } else if (act.type === 'referral') {
                const isSender = currentUid && String(act.fromUserId || '').toLowerCase() === currentUid;
                const isReceiver = currentUid && String(act.toUserId || '').toLowerCase() === currentUid;

                if (isSender && act.receiverName) {
                  displayTitle = `Referral Given to ${act.receiverName}`;
                  displayDesc = `Referred By: ${act.senderName || 'You'} • Referred To: ${act.receiverName}`;
                } else if (isReceiver && act.senderName) {
                  displayTitle = `Referral Received from ${act.senderName}`;
                  displayDesc = `Referred By: ${act.senderName} • Referred To: ${act.receiverName || 'You'}`;
                } else if (act.senderName && act.receiverName) {
                  displayTitle = `${act.senderName} ➔ ${act.receiverName}`;
                  displayDesc = `Referred By: ${act.senderName} • Referred To: ${act.receiverName}`;
                }
              } else if (act.type === 'business') {
                const isSender = currentUid && String(act.fromUserId || '').toLowerCase() === currentUid;
                const isReceiver = currentUid && String(act.toUserId || '').toLowerCase() === currentUid;
                const val = Number(act.amount || 0);
                const formattedVal = val > 0 ? `₹${val.toLocaleString('en-IN')}` : '';

                if (isSender && act.receiverName) {
                  displayTitle = formattedVal
                    ? `${formattedVal} Business Received`
                    : `Thank You Slip Sent to ${act.receiverName}`;
                  displayDesc = `Given By: ${act.senderName || 'You'} • Received By: ${act.receiverName}`;
                } else if (isReceiver && act.senderName) {
                  displayTitle = formattedVal
                    ? `${formattedVal} Business Given`
                    : `Thank You Slip from ${act.senderName}`;
                  displayDesc = `Given By: ${act.senderName} • Received By: ${act.receiverName || 'You'}`;
                } else if (act.senderName && act.receiverName) {
                  displayTitle = formattedVal
                    ? `${formattedVal} • ${act.senderName} ➔ ${act.receiverName}`
                    : `Thank You Slip: ${act.senderName} ➔ ${act.receiverName}`;
                  displayDesc = `Given By: ${act.senderName} • Received By: ${act.receiverName}`;
                }
              } else if (act.type === 'testimonial') {
                const isSender = currentUid && String(act.fromUserId || '').toLowerCase() === currentUid;
                const isReceiver = currentUid && String(act.toUserId || '').toLowerCase() === currentUid;
                const label = isReceiver && !isSender ? 'Testimonial Received' : 'Testimonial Sent';
                const relevantMember = isSender
                  ? (act.recipientName || act.memberName || 'Member')
                  : isReceiver
                  ? (act.authorName || act.memberName || 'Member')
                  : `${act.authorName || 'Member'} ➔ ${act.recipientName || 'Member'}`;
                const content = act.testimonialContent || act.desc || '';
                displayTitle = `${label} • ${relevantMember}`;
                displayDesc = content ? `${relevantMember}: "${content}"` : `${label} (${relevantMember})`;
              }

              return (
                <div 
                  key={act.id || idx} 
                  role="button"
                  tabIndex={0}
                  onClick={() => navigate('/activity')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate('/activity');
                    }
                  }}
                  className="flex flex-col justify-between gap-3 relative z-10 bg-[#0B1220]/40 border border-white/5 p-4 rounded-[18px] min-h-[120px] hover:bg-[#172033] hover:border-white/10 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between w-full">
                    <div className={cn(
                      "w-9 h-9 rounded-[12px] flex items-center justify-center shrink-0 border border-white/5",
                      act.bg || "bg-red-500/10 text-red-500 border-red-500/20"
                    )}>
                      <IconComponent size={16} />
                    </div>
                    <span className="text-[10px] font-semibold text-[#6B7280]">
                      {act.time ? format(act.time, 'MMM dd') : 'Just now'}
                    </span>
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-[12px] font-bold text-white truncate leading-tight" title={displayTitle}>{displayTitle}</h4>
                    <p className="text-[11px] text-[#9CA3AF] font-medium mt-1 leading-snug line-clamp-2" title={displayDesc}>{displayDesc}</p>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="col-span-5 text-center py-8 text-neutral-400 text-[13px] font-semibold uppercase tracking-[0.2em] w-full">
              No recent activity
            </div>
          )}
        </div>
      </motion.div>

      {/* 4. Business Overview */}
      <motion.div 
        variants={{
          hidden: { opacity: 0, y: 20 },
          show: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.16, 1, 0.3, 1] } }
        }}
        initial="hidden"
        animate="show"
        className="w-full bg-[#111827] rounded-[20px] p-5 md:p-6 shadow-[0_8px_30px_rgba(0,0,0,0.5)] border border-white/5 flex flex-col relative overflow-hidden"
      >
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-[17px] font-bold text-white tracking-tight">
            Business Overview
          </h3>
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsPeriodMenuOpen(prev => !prev)}
              className="flex items-center gap-1.5 bg-[#0B1220] border border-white/10 px-3 py-1 rounded-full text-[11px] font-bold text-white shadow-sm hover:bg-[#1F2937] transition-colors cursor-pointer"
            >
              {periodLabels[overviewPeriod]} <ChevronDown size={12} />
            </button>
            {isPeriodMenuOpen && (
              <div className="absolute right-0 mt-1.5 w-36 bg-[#0B1220] border border-white/10 rounded-xl shadow-xl z-30 py-1 overflow-hidden">
                {(['this_month', 'last_3_months', 'all_time'] as const).map(key => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setOverviewPeriod(key);
                      setIsPeriodMenuOpen(false);
                    }}
                    className={cn(
                      "w-full text-left px-3 py-1.5 text-[11px] font-bold transition-colors cursor-pointer",
                      overviewPeriod === key ? "bg-red-500/15 text-red-400" : "text-neutral-300 hover:bg-white/5"
                    )}
                  >
                    {periodLabels[key]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        
        <div className="flex items-center gap-4 mb-4">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.7)] animate-pulse" />
            <span className="text-[11px] font-bold text-[#D1D5DB]">Revenue</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#8B5CF6] shadow-[0_0_8px_rgba(139,92,246,0.7)] animate-pulse" />
            <span className="text-[11px] font-bold text-[#D1D5DB]">Referrals</span>
          </div>
        </div>

        <div className="flex-1 w-full relative min-h-[220px] mb-4">
          <svg viewBox="0 0 800 220" className="w-full h-full" preserveAspectRatio="none">
            <defs>
              <linearGradient id="purple-area-member" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.25"/>
                <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0"/>
              </linearGradient>
            </defs>
            <line x1="0" y1="40" x2="800" y2="40" stroke="rgba(255,255,255,0.04)" strokeWidth="1" strokeDasharray="3 3" />
            <line x1="0" y1="100" x2="800" y2="100" stroke="rgba(255,255,255,0.04)" strokeWidth="1" strokeDasharray="3 3" />
            <line x1="0" y1="160" x2="800" y2="160" stroke="rgba(255,255,255,0.04)" strokeWidth="1" strokeDasharray="3 3" />
            
            <text x="0" y="45" fill="#4B5563" fontSize="9" fontWeight="bold">{topLabel}</text>
            <text x="0" y="105" fill="#4B5563" fontSize="9" fontWeight="bold">{midLabel}</text>
            <text x="0" y="165" fill="#4B5563" fontSize="9" fontWeight="bold">{lowLabel}</text>

            {maxRevenue === 0 && maxReferrals === 0 && (
              <text x="400" y="120" fill="#4B5563" fontSize="14" fontWeight="bold" textAnchor="middle">
                No data available for {periodLabels[overviewPeriod].toLowerCase()}
              </text>
            )}

            {/* Red line with drawing animation (Revenue) */}
            {maxRevenue > 0 && revenuePoints && (
              <motion.path 
                d={revenuePoints} 
                fill="none" 
                stroke="#E53935" 
                strokeWidth="3.5" 
                strokeLinecap="round" 
                strokeLinejoin="round" 
                className="drop-shadow-[0_2px_8px_rgba(229,57,53,0.5)]" 
                initial={{ strokeDashoffset: 850, strokeDasharray: 850 }}
                animate={{ strokeDashoffset: 0 }}
                transition={{ duration: 1.8, ease: "easeOut", delay: 0.2 }}
              />
            )}
            
            {/* Purple area and line with drawing animation (Referrals) */}
            {maxReferrals > 0 && areaPoints && (
              <motion.path 
                d={areaPoints} 
                fill="url(#purple-area-member)" 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 1, delay: 0.8 }}
              />
            )}
            
            {maxReferrals > 0 && referralsPoints && (
              <motion.path 
                d={referralsPoints} 
                fill="none" 
                stroke="#8B5CF6" 
                strokeWidth="3.5" 
                strokeLinecap="round" 
                strokeLinejoin="round" 
                className="drop-shadow-[0_2px_8px_rgba(139,92,246,0.5)]" 
                initial={{ strokeDashoffset: 850, strokeDasharray: 850 }}
                animate={{ strokeDashoffset: 0 }}
                transition={{ duration: 1.8, ease: "easeOut", delay: 0.4 }}
              />
            )}
            
            {maxReferrals > 0 && (
              <motion.circle 
                cx="760" 
                cy="100" 
                r="5" 
                fill="#8B5CF6" 
                stroke="#111827" 
                strokeWidth="2.5" 
                animate={{ scale: [1, 1.3, 1] }}
                transition={{ duration: 2, repeat: Infinity, ease: "easeInOut" }}
              />
            )}
            
            {/* Tooltip with fade-in and slide up */}
            {maxRevenue > 0 && (
              <motion.g 
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 1.5, duration: 0.5, type: "spring", stiffness: 100 }}
              >
                <rect x="525" y="90" width="70" height="32" rx="8" fill="#0B1220" stroke="rgba(255,255,255,0.15)" strokeWidth="1" filter="drop-shadow(0 4px 12px rgba(0,0,0,0.5))" />
                <text x="560" y="103" fill="#FFFFFF" fontSize="10" fontWeight="bold" textAnchor="middle">{formatRevenueLabel(latestRevenue)}</text>
                <text x="560" y="115" fill="#9CA3AF" fontSize="8" fontWeight="medium" textAnchor="middle">{tooltipDateLabel}</text>
              </motion.g>
            )}
          </svg>
          <div className="flex justify-between px-6 text-[9px] font-bold text-[#4B5563] mt-1">
            {xAxisLabels.map((lbl, i) => <span key={i}>{lbl}</span>)}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 pt-4 border-t border-white/5 text-center md:text-left">
          <button
            type="button"
            onClick={() => onOpenBusinessDetails?.('given')}
            className={cn(
              "text-center md:text-left rounded-lg p-1.5 -m-1.5 transition-colors",
              onOpenBusinessDetails ? "cursor-pointer hover:bg-white/[0.04]" : "cursor-default"
            )}
          >
            <span className="text-[10px] font-bold text-[#9CA3AF] block mb-0.5">Business Sent</span>
            <div className="text-[15px] font-extrabold text-white leading-tight">
              {userBusinessStats.businessSent >= 100000 ? `₹${(userBusinessStats.businessSent / 100000).toFixed(2)}L` : `₹${Math.round(userBusinessStats.businessSent).toLocaleString('en-IN')}`}
            </div>
          </button>
          <button
            type="button"
            onClick={() => onOpenBusinessDetails?.('received')}
            className={cn(
              "text-center md:text-left rounded-lg p-1.5 -m-1.5 transition-colors",
              onOpenBusinessDetails ? "cursor-pointer hover:bg-white/[0.04]" : "cursor-default"
            )}
          >
            <span className="text-[10px] font-bold text-[#9CA3AF] block mb-0.5">Business Received</span>
            <div className="text-[15px] font-extrabold text-white leading-tight">
              {userBusinessStats.businessReceived >= 100000 ? `₹${(userBusinessStats.businessReceived / 100000).toFixed(2)}L` : `₹${Math.round(userBusinessStats.businessReceived).toLocaleString('en-IN')}`}
            </div>
          </button>
          <button
            type="button"
            onClick={() => onOpenBusinessDetails?.('all')}
            className={cn(
              "text-center md:text-left rounded-lg p-1.5 -m-1.5 transition-colors",
              onOpenBusinessDetails ? "cursor-pointer hover:bg-white/[0.04]" : "cursor-default"
            )}
          >
            <span className="text-[10px] font-bold text-[#9CA3AF] block mb-0.5">Total Business</span>
            <div className="text-[15px] font-extrabold text-white leading-tight">
              {userBusinessStats.totalBusiness >= 100000 ? `₹${(userBusinessStats.totalBusiness / 100000).toFixed(2)}L` : `₹${Math.round(userBusinessStats.totalBusiness).toLocaleString('en-IN')}`}
            </div>
          </button>
          <button
            type="button"
            onClick={() => onOpenBusinessDetails?.('all')}
            className={cn(
              "text-center md:text-left rounded-lg p-1.5 -m-1.5 transition-colors",
              onOpenBusinessDetails ? "cursor-pointer hover:bg-white/[0.04]" : "cursor-default"
            )}
          >
            <span className="text-[10px] font-bold text-[#9CA3AF] block mb-0.5">This Month</span>
            <div className="text-[15px] font-extrabold text-white leading-tight">
              {userBusinessStats.thisMonthBusiness >= 100000 ? `₹${(userBusinessStats.thisMonthBusiness / 100000).toFixed(2)}L` : `₹${Math.round(userBusinessStats.thisMonthBusiness).toLocaleString('en-IN')}`}
            </div>
          </button>
          {userBusinessStats.todayBusiness > 0 && (
            <button
              type="button"
              onClick={() => onOpenBusinessDetails?.('all')}
              className={cn(
                "text-center md:text-left rounded-lg p-1.5 -m-1.5 transition-colors",
                onOpenBusinessDetails ? "cursor-pointer hover:bg-white/[0.04]" : "cursor-default"
              )}
            >
              <span className="text-[10px] font-bold text-[#9CA3AF] block mb-0.5">Today's Business</span>
              <div className="text-[15px] font-extrabold text-white leading-tight">
                {userBusinessStats.todayBusiness >= 100000 ? `₹${(userBusinessStats.todayBusiness / 100000).toFixed(2)}L` : `₹${Math.round(userBusinessStats.todayBusiness).toLocaleString('en-IN')}`}
              </div>
            </button>
          )}
        </div>
      </motion.div>

      {/* 5. Membership Subscription Status Card */}
      {(() => {
        const { startDisplay, endDisplay, endDateStr } = getSubscriptionDates(profile);
        const hasEndDate = Boolean(endDateStr);
        const { daysRemaining, monthsRemaining } = hasEndDate
          ? calculateSubscriptionDetails(endDateStr)
          : { daysRemaining: 0, monthsRemaining: 0 };
        
        const subStatus = getSubscriptionStatus(profile);
        const isEligibleForRenewal = !hasEndDate || daysRemaining <= 30 || subStatus === 'Inactive / Expired';
        const isAlreadyRequested = profile?.renewalRequested || false;

        return (
          <motion.div 
            id="subscription-card"
            initial={{ opacity: 0, y: 15 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6 }}
            className={cn(
              "w-full rounded-[20px] p-6 shadow-[0_8px_32px_rgba(0,0,0,0.5)] border relative overflow-hidden flex flex-col md:flex-row items-center justify-between gap-6",
              theme === 'day' 
                ? "bg-white border-gray-100" 
                : "bg-gradient-to-br from-[#1E123B] via-[#0E071A] to-[#111827] border-purple-500/10"
            )}
          >
            <div className={cn("absolute top-0 right-0 w-48 h-48 rounded-full blur-3xl pointer-events-none", theme === 'day' ? "bg-purple-100" : "bg-purple-500/10")} />
            
            <div className="relative z-10 flex-1 text-center md:text-left space-y-3">
              <div className="flex flex-col sm:flex-row items-center justify-center md:justify-start gap-2">
                <h2 className={cn("text-[17px] font-bold flex items-center gap-1.5", theme === 'day' ? "text-gray-900" : "text-white")}>
                  Membership Subscription Status <Crown size={16} className={cn("animate-pulse", theme === 'day' ? "text-amber-500" : "text-[#FBBF24]")} />
                </h2>
                <span className={cn(
                  "text-[10px] font-extrabold uppercase tracking-widest px-2.5 py-0.5 rounded-full border shrink-0",
                  isAlreadyRequested 
                    ? "bg-amber-500/20 text-amber-600 border-amber-500/10" 
                    : subStatus === 'Inactive / Expired'
                      ? "bg-red-500/20 text-red-600 border-red-500/10"
                      : subStatus === 'Pending'
                        ? "bg-blue-500/20 text-blue-600 border-blue-500/10"
                        : "bg-emerald-500/20 text-emerald-600 border-emerald-500/10"
                )}>
                  {isAlreadyRequested ? "Pending Approval" : subStatus}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-lg pt-1">
                <div className={cn("border rounded-xl px-4 py-3 text-left", theme === 'day' ? "bg-gray-50 border-gray-100" : "bg-white/5 border-white/5")}>
                  <span className="text-[10px] font-bold text-[#6B7280] block uppercase tracking-wider mb-0.5">Expires In:</span>
                  <div className={cn("text-[16px] font-extrabold", theme === 'day' ? "text-gray-900" : "text-white")}>
                    {!hasEndDate ? "Not Set" : daysRemaining < 0 ? "0 Days" : `${daysRemaining} Days`}
                    {hasEndDate && (
                      <span className="text-xs font-medium text-[#6B7280] ml-1.5">({monthsRemaining} Months)</span>
                    )}
                  </div>
                </div>
                
                <div className={cn("border rounded-xl px-4 py-3 text-left", theme === 'day' ? "bg-gray-50 border-gray-100" : "bg-white/5 border-white/5")}>
                  <span className="text-[10px] font-bold text-[#6B7280] block uppercase tracking-wider mb-0.5">Renew Before:</span>
                  <div className={cn("text-[15px] font-extrabold", theme === 'day' ? "text-gray-900" : "text-white")}>
                    {endDisplay || 'Not Set'}
                  </div>
                  <div className="text-[11px] font-medium text-[#6B7280] mt-0.5">
                    Start: {startDisplay || 'Not Set'}
                  </div>
                </div>
              </div>
            </div>

            <div className="relative z-10 flex flex-col items-center md:items-end shrink-0 w-full md:w-auto pt-2 md:pt-0">
              {successMsg ? (
                <div className="text-emerald-400 text-xs font-bold flex items-center gap-1.5 bg-emerald-500/15 border border-emerald-500/25 px-4 py-2.5 rounded-xl">
                  <CheckCircle2 size={16} />
                  Renewal Request Sent!
                </div>
              ) : isAlreadyRequested ? (
                <div className="text-amber-400 text-xs font-bold flex items-center gap-1.5 bg-amber-500/15 border border-amber-500/25 px-4 py-2.5 rounded-xl">
                  <Loader2 size={16} className="animate-spin" />
                  Approval Pending
                </div>
              ) : (
                <div className="flex flex-col items-center md:items-end gap-1.5 w-full">
                  <motion.button 
                    type="button"
                    onClick={isEligibleForRenewal ? handleRequestRenewal : undefined}
                    disabled={!isEligibleForRenewal || isSubmitting}
                    whileHover={isEligibleForRenewal ? { scale: 1.03, boxShadow: "0 0 15px rgba(229,57,53,0.3)" } : {}}
                    whileTap={isEligibleForRenewal ? { scale: 0.97 } : {}}
                    className={cn(
                      "w-full md:w-auto text-white px-5 py-2.5 rounded-[16px] font-bold text-[12px] flex items-center justify-center gap-1.5 shadow-lg transition-all",
                      isEligibleForRenewal 
                        ? "bg-gradient-to-r from-red-600 to-[#E53935] hover:opacity-90 shadow-red-900/30 cursor-pointer" 
                        : "bg-[#1F2937]/50 text-[#6B7280] border border-white/5 cursor-not-allowed shadow-none"
                    )}
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 size={14} className="animate-spin" />
                        Submitting...
                      </>
                    ) : (
                      <>
                        Upgrade / Renew Membership
                        <ChevronRight size={14} />
                      </>
                    )}
                  </motion.button>
                  {!isEligibleForRenewal && (
                    <span className="text-[10px] text-[#6B7280] font-medium text-center md:text-right">
                      Enabled only within 30 days of expiry.
                    </span>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        );
      })()}

      {/* Core Operations Modals */}
      <PassReferralModal
        isOpen={isPassReferralOpen}
        onClose={() => setIsPassReferralOpen(false)}
      />

      <ScheduleOneToOneModal
        isOpen={isScheduleOneToOneOpen}
        onClose={() => setIsScheduleOneToOneOpen(false)}
      />

      <InviteGuestModal
        isOpen={isInviteGuestOpen}
        onClose={() => setIsInviteGuestOpen(false)}
      />

      <GiveTestimonialModal
        isOpen={isGiveTestimonialOpen}
        onClose={() => setIsGiveTestimonialOpen(false)}
      />

      <SubmitThankYouSlipModal
        isOpen={isSubmitSlipOpen}
        onClose={() => setIsSubmitSlipOpen(false)}
      />

    </div>
  );
});
