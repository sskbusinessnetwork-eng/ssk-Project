import React, { useState, useEffect, useMemo, useCallback, useDeferredValue, useRef, memo } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Plus, 
  Handshake, 
  ChevronRight, 
  ChevronLeft,
  HelpCircle, 
  SlidersHorizontal, 
  Search, 
  X, 
  Calendar, 
  User, 
  Users,
  Building2, 
  Phone, 
  MessageCircle, 
  IndianRupee, 
  CheckCircle2, 
  Clock, 
  FileText, 
  ArrowUpRight,
  Filter,
  RotateCcw,
  Sparkles,
  ExternalLink,
  ShieldCheck,
  Award,
  Star,
  Pencil
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { supabase } from '../lib/supabaseClient';
import { databaseService } from '../services/databaseService';
import { notificationService } from '../services/notificationService';
import { Referral, ThankYouSlip, UserProfile, isOfflineReferral, isNormalReferral } from '../types';
import { Modal } from '../components/Modal';
import { PassReferralModal } from '../components/modals/PassReferralModal';
import { SubmitThankYouSlipModal } from '../components/modals/SubmitThankYouSlipModal';
import { GiveTestimonialModal } from '../components/modals/GiveTestimonialModal';
import { ScheduleOneToOneModal } from '../components/modals/ScheduleOneToOneModal';
import { extractMemberExtraData, resolveMemberCategory } from '../components/OfflineReferralMemberSelect';
import { safeFormat as format, parseSafeDate } from '../utils/dateUtils';
import { getISTDayBounds } from '../utils/growthScore';
import { deduplicateSlips } from '../utils/deduplicateSlips';
import {
  buildUsersLookupMap,
  deduplicateById,
  deduplicateReferrals,
  getCandidateUserIds,
  normalizeId,
  resolveSlipAmount,
  resolveUserDisplayName,
} from '../utils/referralAnalytics';
import { invalidateDocsCache } from '../lib/database';
import { cn } from '../lib/utils';
import { showError, showSuccess } from '../services/toastService';
import { getDirectorySnapshot, withTimeout } from '../utils/directoryCache';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';

/**
 * Line-style Referral Icon (Notepad with spiral binding & curved referral arrow)
 * Faithfully matches the mobile app visual reference.
 */
export function ReferralNotepadIcon({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <svg 
      viewBox="0 0 48 48" 
      fill="none" 
      stroke="currentColor" 
      strokeWidth="2.75" 
      strokeLinecap="round" 
      strokeLinejoin="round" 
      className={className}
    >
      {/* Spiral rings at top */}
      <path d="M17 6v6" />
      <path d="M25 6v6" />
      <path d="M33 6v6" />
      <path d="M41 6v6" />
      {/* Notepad body */}
      <rect x="13" y="9" width="31" height="32" rx="4" />
      {/* Horizontal ruled lines */}
      <path d="M21 19h15" />
      <path d="M21 26h15" />
      <path d="M21 33h10" />
      {/* Curved referral arrow on bottom-left */}
      <path d="M6 34c0-7 5-11 11-11" />
      <path d="M13 18l4 5-5 4" />
    </svg>
  );
}

export interface UnifiedActivityItem {
  id: string;
  type: 'referral' | 'thank_you_slip' | 'testimonial';
  activityLabel?: 'Testimonial Sent' | 'Testimonial Received';
  date: string;
  rawDate: Date;
  fromUserId: string;
  toUserId: string;
  personName: string;
  personCategory?: string;
  personPhoto?: string;
  senderName: string;
  receiverName: string;
  amount?: number;
  status?: string;
  requirement?: string;
  notes?: string;
  testimonialContent?: string;
  testimonialTitle?: string;
  testimonialRating?: number;
  contactName?: string;
  contactPhone?: string;
  referralId?: string;
  formattedDate?: string;
  rawData: any;
}

const ActivityRow = memo(function ActivityRow({
  item,
  onSelect,
  canEdit,
  onEdit
}: {
  item: UnifiedActivityItem;
  onSelect: (item: UnifiedActivityItem) => void;
  canEdit?: boolean;
  onEdit?: (item: UnifiedActivityItem) => void;
}) {
  return (
    <div
      onClick={() => onSelect(item)}
      className="flex items-center justify-between py-3.5 px-4 cursor-pointer transition-colors hover:bg-white/[0.03] active:scale-[0.995] group"
    >
      {/* Left Side: Type-Specific Line Icon */}
      <div className="flex items-center gap-3.5 min-w-0 flex-1">
        <div className="w-11 h-11 rounded-xl bg-white/[0.03] border border-white/5 flex items-center justify-center shrink-0 group-hover:border-[#E53935]/30 transition-colors">
          {item.type === 'referral' ? (
            <ReferralNotepadIcon className="w-6 h-6 text-neutral-400 group-hover:text-[#E53935] transition-colors" />
          ) : item.type === 'testimonial' ? (
            <Star className="w-6 h-6 text-amber-400 group-hover:text-amber-300 transition-colors" />
          ) : (
            <Handshake className="w-6 h-6 text-neutral-400 group-hover:text-[#E53935] transition-colors" />
          )}
        </div>

        {/* Middle Content: Date on top, Member name, category, or testimonial content below */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className="text-[12px] font-medium text-neutral-400 leading-tight">
              {item.formattedDate || item.date}
            </span>
            {item.type === 'testimonial' && item.activityLabel && (
              <span className={cn(
                "text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-md border",
                item.activityLabel === 'Testimonial Sent'
                  ? "bg-amber-500/15 text-amber-400 border-amber-500/30"
                  : "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
              )}>
                {item.activityLabel}
              </span>
            )}
          </div>
          <div className="text-[14px] font-bold text-[#E53935] truncate leading-tight flex items-center gap-1.5">
            <span className="truncate">{item.personName}</span>
            {item.type === 'referral' && item.status && (
              <span className="text-[9px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/5 text-neutral-300 border border-white/10 shrink-0">
                {item.status}
              </span>
            )}
          </div>
          {(item.type === 'referral' || item.type === 'thank_you_slip') && (
            <div className="text-[11px] font-medium text-neutral-300 truncate mt-0.5">
              {item.type === 'referral'
                ? `Referred By: ${item.senderName} • Referred To: ${item.receiverName}`
                : `Given By: ${item.senderName} • Received By: ${item.receiverName}`}
            </div>
          )}
          {(item.requirement || item.notes) && (item.type === 'referral' || item.type === 'thank_you_slip') ? (
            <div className="text-[11px] text-neutral-400 truncate mt-0.5">
              {item.requirement || item.notes}
            </div>
          ) : item.personCategory ? (
            <div className="text-[11px] font-semibold text-neutral-400 truncate mt-0.5">
              {item.personCategory}
            </div>
          ) : null}
          {item.type === 'testimonial' && item.testimonialContent && (
            <p className="text-[12px] text-neutral-300 mt-1 line-clamp-2 leading-relaxed break-words">
              {item.testimonialContent}
            </p>
          )}
        </div>
      </div>

      {/* Right Side: Optional Edit Button & Chevron */}
      <div className="pl-2 shrink-0 flex items-center gap-1.5">
        {canEdit && onEdit && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onEdit(item);
            }}
            className="p-2 rounded-lg bg-white/[0.04] hover:bg-[#E53935]/20 border border-white/5 hover:border-[#E53935]/40 text-neutral-300 hover:text-[#E53935] transition-colors active:scale-95"
            title={item.type === 'referral' ? 'Edit Referral' : 'Edit Thank You Slip'}
            aria-label={item.type === 'referral' ? 'Edit Referral' : 'Edit Thank You Slip'}
          >
            <Pencil size={14} />
          </button>
        )}
        <ChevronRight size={18} className="text-[#E53935]/70 group-hover:text-[#E53935] group-hover:translate-x-0.5 transition-transform" />
      </div>
    </div>
  );
});

export function Activity() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { profile } = useAuth();
  const currentUserId = String(profile?.uid || profile?.id || '');
  const userCandidateIds = useMemo(
    () => getCandidateUserIds(profile),
    [profile]
  );
  const userCandidateIdSet = useMemo(
    () => new Set(userCandidateIds.map((id) => id.toLowerCase())),
    [userCandidateIds]
  );

  // Tab State: 'given' | 'received' | 'all'
  const [activeTab, setActiveTab] = useState<'given' | 'received' | 'all'>('given');

  // Core Data
  const [referrals, setReferrals] = useState<Referral[]>([]);
  const [thankYouSlips, setThankYouSlips] = useState<ThankYouSlip[]>([]);
  const [testimonials, setTestimonials] = useState<any[]>([]);
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [usersMap, setUsersMap] = useState<Record<string, UserProfile>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const hasLoadedOnceRef = useRef(false);

  // Modals & Action Sheet
  const [isActionMenuOpen, setIsActionMenuOpen] = useState(false);
  const [isPassReferralOpen, setIsPassReferralOpen] = useState(false);
  const [isSubmitSlipOpen, setIsSubmitSlipOpen] = useState(false);
  const [isGiveTestimonialOpen, setIsGiveTestimonialOpen] = useState(false);
  const [isScheduleOneToOneOpen, setIsScheduleOneToOneOpen] = useState(false);
  const [editingReferral, setEditingReferral] = useState<Referral | null>(null);
  const [editingSlip, setEditingSlip] = useState<ThankYouSlip | null>(null);
  const [prefilledReferralId, setPrefilledReferralId] = useState<string | undefined>(undefined);
  const [selectedReferralForDetails, setSelectedReferralForDetails] = useState<Referral | null>(null);
  const [selectedSlipForDetails, setSelectedSlipForDetails] = useState<ThankYouSlip | null>(null);
  const [selectedTestimonialForDetails, setSelectedTestimonialForDetails] = useState<any | null>(null);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [isFilterOpen, setIsFilterOpen] = useState(false);

  // Referral Status Updating within Details Modal
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const isUpdatingStatusRef = useRef(false);
  const [statusVal, setStatusVal] = useState('');

  // Filters
  const [filterType, setFilterType] = useState<'all' | 'referrals' | 'slips' | 'testimonials'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  // Handle URL Query Params for deep-links
  useEffect(() => {
    const action = searchParams.get('action');
    const type = searchParams.get('type');
    const tab = searchParams.get('tab');
    const refId = searchParams.get('referralId');

    if (tab === 'received') setActiveTab('received');
    if (tab === 'all') setActiveTab('all');

    if (refId) {
      setPrefilledReferralId(refId);
    }

    if (action === 'new') {
      if (type === 'thankyou' || refId) {
        setIsSubmitSlipOpen(true);
      } else if (type === 'testimonial') {
        setIsGiveTestimonialOpen(true);
      } else if (type === 'onetoone' || type === 'one-to-one') {
        setIsScheduleOneToOneOpen(true);
      } else {
        setIsPassReferralOpen(true);
      }
    }
  }, [searchParams]);

  // Fetch Users Mapping for name resolution using shared TTL directory cache
  const fetchUsers = useCallback(async (forceRefresh = false) => {
    try {
      const { users: data, allUsers } = await getDirectorySnapshot({ forceRefresh });
      const activeUsers = data || [];
      setUsersList(activeUsers);
      const lookupList = (allUsers && allUsers.length > 0 ? allUsers : activeUsers);
      if (lookupList.length > 0) {
        const map: Record<string, UserProfile> = {};
        lookupList.forEach((u: any) => {
          const keys = [u.uid, u.id, u.user_id, u.member_id].filter(Boolean);
          keys.forEach((k) => {
            const s = String(k).trim();
            if (s) {
              map[s] = u;
              map[s.toLowerCase()] = u;
            }
          });
        });
        setUsersMap(map);
      }
    } catch (e) {
      console.warn('Failed to load users map:', e);
    }
  }, []);

  // Fetch all Referrals, Thank You Slips, and Testimonials in parallel with timeout protection
  const fetchActivities = useCallback(async (silent = false) => {
    const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
    if (userCandidateIds.length === 0 && !isMasterAdmin) {
      if (!silent) setLoading(false);
      return;
    }

    if (!silent && !hasLoadedOnceRef.current) setLoading(true);
    setLoadError(null);
    try {
      let refQuery = supabase
        .from('referrals')
        .select(`
          *,
          sender:users!sender_id(*),
          receiver:users!receiver_id(*)
        `)
        .order('created_at', { ascending: false });

      let slipQuery = supabase
        .from('thank_you_slips')
        .select('*')
        .order('created_at', { ascending: false });

      let testQuery = supabase
        .from('testimonials')
        .select('*')
        .order('created_at', { ascending: false });

      if (!isMasterAdmin && userCandidateIds.length > 0) {
        const refOr = userCandidateIds
          .flatMap((id) => [`sender_id.eq.${id}`, `from_user_id.eq.${id}`, `receiver_id.eq.${id}`, `to_user_id.eq.${id}`])
          .join(',');
        const slipOr = userCandidateIds
          .flatMap((id) => [`from_user_id.eq.${id}`, `sender_id.eq.${id}`, `submitted_by.eq.${id}`, `to_user_id.eq.${id}`, `receiver_id.eq.${id}`])
          .join(',');
        const testOr = userCandidateIds
          .flatMap((id) => [`author_id.eq.${id}`, `receiver_id.eq.${id}`])
          .join(',');
        refQuery = refQuery.or(refOr);
        slipQuery = slipQuery.or(slipOr);
        testQuery = testQuery.or(testOr);
      }

      const [refResult, slipResult, testResult] = await withTimeout(
        Promise.all([refQuery, slipQuery, testQuery]),
        12_000,
        'Loading activity feed'
      );

      let loadedRefs: Referral[] = [];
      if (!refResult.error && refResult.data) {
        loadedRefs = refResult.data.map((r: any) => {
          const getSpecificRole = (u: any) => {
            if (!u) return '';
            const rawPos = String(u.position || u.chapter_position || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
            const rawRole = String(u.role || '').trim().toUpperCase();
            if (rawRole === 'PRESIDENT' || rawPos === 'president') return 'President';
            if (rawRole === 'VICE_PRESIDENT' || rawPos === 'vice president' || rawPos === 'vp') return 'Vice President';
            if (rawRole === 'TREASURER' || rawPos === 'treasurer') return 'Treasurer';
            if (rawRole === 'CHAPTER_ADMIN' || rawPos === 'chapter admin') return 'Chapter Admin';
            return '';
          };
          const getCat = (u: any) => {
            if (!u) return '';
            const extra = extractMemberExtraData(u.profile_photo || u.photo_url || u.photoURL || '');
            return resolveMemberCategory(u, extra);
          };
          return {
            ...r,
            id: String(r.id),
            fromUserId: String(r.sender_id || r.from_user_id || '').trim(),
            toUserId: String(r.receiver_id || r.to_user_id || '').trim(),
            senderName: r.sender?.name || r.sender?.full_name || r.sender_name || '',
            receiverName: r.receiver?.name || r.receiver?.full_name || r.receiver_name || '',
            senderFullName: r.sender?.name || r.sender?.full_name || r.sender_name,
            receiverFullName: r.receiver?.name || r.receiver?.full_name || r.receiver_name,
            senderRole: getSpecificRole(r.sender),
            receiverRole: getSpecificRole(r.receiver),
            senderCategory: getCat(r.sender),
            receiverCategory: getCat(r.receiver),
            senderPhoto: r.sender?.photo_url || r.sender?.photoURL,
            receiverPhoto: r.receiver?.photo_url || r.receiver?.photoURL,
            contactName: r.contact_name || r.customer_name || 'Client',
            contactPhone: r.contact_phone || r.customer_mobile || r.phone || '',
            requirement: r.business_requirement || r.requirement || '',
            notes: r.notes || '',
            status: r.status || 'New',
            createdAt: r.created_at || r.createdAt || new Date().toISOString(),
            isOffline: isOfflineReferral(r)
          };
        });
      } else {
        let fallbackRefQuery = supabase
          .from('referrals')
          .select('*')
          .order('created_at', { ascending: false });
        if (!isMasterAdmin && userCandidateIds.length > 0) {
          const refOr = userCandidateIds
            .flatMap((id) => [`sender_id.eq.${id}`, `from_user_id.eq.${id}`, `receiver_id.eq.${id}`, `to_user_id.eq.${id}`])
            .join(',');
          fallbackRefQuery = fallbackRefQuery.or(refOr);
        }
        const { data: fallbackRefs } = await withTimeout<any>(fallbackRefQuery, 10_000, 'Loading referrals fallback');
        if (fallbackRefs) {
          loadedRefs = fallbackRefs.map((r: any) => ({
            ...r,
            id: String(r.id),
            fromUserId: String(r.sender_id || r.from_user_id || '').trim(),
            toUserId: String(r.receiver_id || r.to_user_id || '').trim(),
            senderName: r.sender_name || '',
            receiverName: r.receiver_name || '',
            contactName: r.contact_name || r.customer_name || 'Client',
            contactPhone: r.contact_phone || r.customer_mobile || '',
            requirement: r.business_requirement || r.requirement || '',
            notes: r.notes || '',
            status: r.status || 'New',
            createdAt: r.created_at || new Date().toISOString(),
            isOffline: isOfflineReferral(r)
          }));
        }
      }
      setReferrals(deduplicateReferrals(loadedRefs));

      if (slipResult.data) {
        const mappedSlips = slipResult.data.map((s: any) => ({
          ...s,
          id: String(s.id),
          referralId: String(s.referral_id || s.referralId || ''),
          fromUserId: String(s.from_user_id || s.fromUserId || s.submitted_by || s.sender_id || '').trim(),
          toUserId: String(s.to_user_id || s.toUserId || s.receiver_id || '').trim(),
          customerName: s.customer_name || s.customerName || s.contact_name || '',
          businessValue: Number(s.business_value ?? s.businessValue ?? s.amount ?? 0),
          notes: s.notes || s.thank_you_message || '',
          createdAt: s.created_at || s.createdAt || new Date().toISOString(),
          businessRequirement: s.business_requirement || s.requirement || ''
        }));
        setThankYouSlips(deduplicateSlips(mappedSlips));
      }

      let rawTestimonials: any[] = testResult.data || [];
      if (testResult.error && rawTestimonials.length === 0) {
        try {
          rawTestimonials = await databaseService.list<any>('testimonials');
        } catch {
          rawTestimonials = [];
        }
      }

      const mappedTestimonials = rawTestimonials.map((t: any) => ({
        id: String(t.id),
        fromUserId: String(
          t.sender_id ||
          t.from_user_id ||
          t.fromUserId ||
          t.authorMemberId ||
          t.author_id ||
          t.author_member_id ||
          t.giver_uid ||
          t.giver_id ||
          t.created_by ||
          t.userId ||
          ''
        ).trim(),
        toUserId: String(
          t.receiver_id ||
          t.to_user_id ||
          t.toUserId ||
          t.recipientMemberId ||
          t.recipient_id ||
          t.recipient_member_id ||
          t.recipient_uid ||
          t.member_id ||
          ''
        ).trim(),
        senderName: t.sender_name || t.giver_name || t.fromUserName || t.author_name || t.authorName || t.author || '',
        receiverName: t.receiver_name || t.recipient_name || t.toUserName || t.recipientName || t.recipient || '',
        senderCategory: t.sender_category || t.giver_category || '',
        receiverCategory: t.receiver_category || t.recipient_category || '',
        content: String(t.testimonial || t.content || t.text || t.message || t.description || ''),
        title: t.title ? String(t.title) : '',
        rating: Number(t.rating || 5),
        createdAt: t.created_at || t.createdAt || t.date || new Date().toISOString()
      })).sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      setTestimonials(deduplicateById(mappedTestimonials));
      hasLoadedOnceRef.current = true;
    } catch (err: any) {
      console.error('Error fetching activities:', err);
      if (!hasLoadedOnceRef.current) {
        setLoadError(err?.message || 'Unable to load activities right now. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [userCandidateIds, profile?.role]);

  useEffect(() => {
    fetchUsers();
    fetchActivities(false);
  }, [fetchUsers, fetchActivities]);

  // Real-time listener on referrals & thank_you_slips (debounced silent refresh)
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSilentRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        fetchActivities(true);
      }, 350);
    };

    const channel = supabase
      .channel('activity-feed-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'referrals' }, scheduleSilentRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'thank_you_slips' }, scheduleSilentRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'testimonials' }, scheduleSilentRefresh)
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase.removeChannel(channel);
    };
  }, [fetchActivities]);

  const usersLookupMap = useMemo(
    () => buildUsersLookupMap(Object.values(usersMap)),
    [usersMap]
  );

  // Helper: Resolve Member Name (gracefully handles deleted & missing users)
  const getMemberName = useCallback((userId: string, defaultName?: string) => {
    return resolveUserDisplayName(userId, usersLookupMap, defaultName, 'Unavailable Member');
  }, [usersLookupMap]);

  // Pre-cache parsed user categories once per usersMap update
  const userCategoryMap = useMemo(() => {
    const cache: Record<string, string> = {};
    for (const [uid, u] of Object.entries(usersMap)) {
      const extra = extractMemberExtraData((u as any).profile_photo || (u as any).photo_url || (u as any).photoURL || '');
      cache[uid] = resolveMemberCategory(u, extra);
      cache[uid.toLowerCase()] = cache[uid];
    }
    return cache;
  }, [usersMap]);

  // Helper: Resolve Member Category
  const getMemberCategory = useCallback((userId: string, fallbackCategory?: string) => {
    const key = String(userId || '').trim();
    const cat = key ? (userCategoryMap[key] || userCategoryMap[key.toLowerCase()]) : '';
    if (cat && cat !== 'Business Owner') return cat;
    if (fallbackCategory) return fallbackCategory;
    return cat || 'Business Owner';
  }, [userCategoryMap]);

  // Helper: Resolve Specific Leadership Role (only Chapter Admin, President, Vice President, Treasurer)
  const getMemberSpecificRole = useCallback((userId: string, fallbackRole?: string) => {
    const key = String(userId || '').trim();
    const u: any = key ? (usersMap[key] || usersMap[key.toLowerCase()]) : null;
    const rawPos = String(u?.position || u?.chapter_position || fallbackRole || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
    const rawRole = String(u?.role || fallbackRole || '').trim().toUpperCase();
    if (rawRole === 'PRESIDENT' || rawPos === 'president') return 'President';
    if (rawRole === 'VICE_PRESIDENT' || rawPos === 'vice president' || rawPos === 'vp') return 'Vice President';
    if (rawRole === 'TREASURER' || rawPos === 'treasurer') return 'Treasurer';
    if (rawRole === 'CHAPTER_ADMIN' || rawPos === 'chapter admin') return 'Chapter Admin';
    return '';
  }, [usersMap]);

  // Format Date cleanly: "September 08 2026"
  const formatActivityDate = (dateStr: string) => {
    try {
      const d = parseSafeDate(dateStr);
      if (!d) return dateStr;
      return format(d, 'MMMM dd yyyy');
    } catch {
      return dateStr;
    }
  };

  const referralByIdMap = useMemo(() => {
    const map = new Map<string, Referral>();
    referrals.forEach((r) => {
      if (r?.id) map.set(String(r.id), r);
    });
    return map;
  }, [referrals]);

  const slipByReferralIdMap = useMemo(() => {
    const map = new Map<string, ThankYouSlip>();
    thankYouSlips.forEach((s) => {
      const rId = String(s.referralId || (s as any).referral_id || '').trim();
      if (rId) map.set(rId, s);
    });
    return map;
  }, [thankYouSlips]);

  // Combine and Unify Referrals, Thank You Slips, and Testimonials
  const allActivities: UnifiedActivityItem[] = useMemo(() => {
    const items: UnifiedActivityItem[] = [];

    // 1. Process Normal Referrals (exclude Offline marker referrals)
    referrals.forEach((ref) => {
      if (!isNormalReferral(ref)) return;

      const senderName = getMemberName(ref.fromUserId, ref.senderFullName || ref.senderName);
      const receiverName = getMemberName(ref.toUserId, ref.receiverFullName || ref.receiverName);
      const targetUserId = activeTab === 'given' ? ref.toUserId : ref.fromUserId;
      const targetFallbackCat = activeTab === 'given' ? ref.receiverCategory : ref.senderCategory;
      const linkedSlip = slipByReferralIdMap.get(String(ref.id));
      const linkedAmount = linkedSlip ? resolveSlipAmount(linkedSlip, ref) : undefined;

      items.push({
        id: `ref-${ref.id}`,
        type: 'referral',
        date: ref.createdAt,
        formattedDate: formatActivityDate(ref.createdAt),
        rawDate: parseSafeDate(ref.createdAt) || new Date(0),
        fromUserId: ref.fromUserId,
        toUserId: ref.toUserId,
        senderName,
        receiverName,
        personName:
          activeTab === 'all'
            ? `${senderName} → ${receiverName}`
            : activeTab === 'given'
            ? receiverName
            : senderName,
        personCategory:
          activeTab === 'all'
            ? `${ref.contactName || 'Client'}`
            : getMemberCategory(targetUserId, targetFallbackCat),
        amount: linkedAmount,
        status: ref.status,
        requirement: ref.requirement,
        notes: ref.notes,
        contactName: ref.contactName,
        contactPhone: ref.contactPhone,
        referralId: ref.id,
        rawData: ref
      });
    });

    // 2. Process Thank You Slips (deduplicated)
    thankYouSlips.forEach((slip) => {
      const linkedRef = slip.referralId ? referralByIdMap.get(String(slip.referralId)) : undefined;
      const senderName = getMemberName(slip.fromUserId, (slip as any).senderName);
      const receiverName = getMemberName(slip.toUserId, (slip as any).receiverName);
      const targetUserId = activeTab === 'given' ? slip.toUserId : slip.fromUserId;
      const resolvedAmt = resolveSlipAmount(slip, linkedRef);

      items.push({
        id: `slip-${slip.id}`,
        type: 'thank_you_slip',
        date: slip.createdAt,
        formattedDate: formatActivityDate(slip.createdAt),
        rawDate: parseSafeDate(slip.createdAt) || new Date(0),
        fromUserId: slip.fromUserId,
        toUserId: slip.toUserId,
        senderName,
        receiverName,
        personName:
          activeTab === 'all'
            ? `${senderName} → ${receiverName}`
            : activeTab === 'given'
            ? receiverName
            : senderName,
        personCategory: getMemberCategory(targetUserId),
        amount: resolvedAmt,
        requirement: slip.businessRequirement || linkedRef?.requirement || '',
        contactName: slip.customerName || linkedRef?.contactName || '',
        notes: slip.notes,
        referralId: slip.referralId,
        rawData: {
          ...slip,
          businessValue: resolvedAmt,
          customerName: slip.customerName || linkedRef?.contactName || '',
          businessRequirement: slip.businessRequirement || linkedRef?.requirement || '',
        }
      });
    });

    // 3. Process Testimonials (strictly separated into Sent for Given and Received for Received)
    testimonials.forEach((t) => {
      const senderName = getMemberName(t.fromUserId, t.senderName);
      const receiverName = getMemberName(t.toUserId, t.receiverName);
      const isSender = userCandidateIdSet.has(normalizeId(t.fromUserId));
      const isReceiver = userCandidateIdSet.has(normalizeId(t.toUserId));
      const formattedTestimonialDate = formatActivityDate(t.createdAt);

      if (isSender) {
        items.push({
          id: `test-sent-${t.id}`,
          type: 'testimonial',
          activityLabel: 'Testimonial Sent',
          date: t.createdAt,
          formattedDate: formattedTestimonialDate,
          rawDate: parseSafeDate(t.createdAt) || new Date(0),
          fromUserId: t.fromUserId,
          toUserId: t.toUserId,
          senderName,
          receiverName,
          personName: receiverName,
          personCategory: getMemberCategory(t.toUserId, t.receiverCategory),
          testimonialContent: t.content,
          testimonialTitle: t.title,
          testimonialRating: t.rating,
          rawData: { ...t, activityLabel: 'Testimonial Sent' }
        });
      }

      if (isReceiver) {
        items.push({
          id: `test-received-${t.id}`,
          type: 'testimonial',
          activityLabel: 'Testimonial Received',
          date: t.createdAt,
          formattedDate: formattedTestimonialDate,
          rawDate: parseSafeDate(t.createdAt) || new Date(0),
          fromUserId: t.fromUserId,
          toUserId: t.toUserId,
          senderName,
          receiverName,
          personName: senderName,
          personCategory: getMemberCategory(t.fromUserId, t.senderCategory),
          testimonialContent: t.content,
          testimonialTitle: t.title,
          testimonialRating: t.rating,
          rawData: { ...t, activityLabel: 'Testimonial Received' }
        });
      }

      if (!isSender && !isReceiver && profile?.role === 'MASTER_ADMIN' && activeTab === 'all') {
        items.push({
          id: `test-${t.id}`,
          type: 'testimonial',
          activityLabel: 'Testimonial Sent',
          date: t.createdAt,
          formattedDate: formattedTestimonialDate,
          rawDate: parseSafeDate(t.createdAt) || new Date(0),
          fromUserId: t.fromUserId,
          toUserId: t.toUserId,
          senderName,
          receiverName,
          personName: `${senderName} → ${receiverName}`,
          personCategory: getMemberCategory(t.toUserId, t.receiverCategory),
          testimonialContent: t.content,
          testimonialTitle: t.title,
          testimonialRating: t.rating,
          rawData: { ...t, activityLabel: 'Testimonial Sent' }
        });
      }
    });

    return items.sort((a, b) => b.rawDate.getTime() - a.rawDate.getTime());
  }, [referrals, thankYouSlips, testimonials, referralByIdMap, slipByReferralIdMap, getMemberName, getMemberCategory, activeTab, userCandidateIdSet, profile?.role]);

  // Filter items by tab (Given vs Received), search query, type, and date range
  const filteredActivities = useMemo(() => {
    const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
    return allActivities.filter((item) => {
      // 1. Strict Tab Filtering (Given vs Received)
      if (item.type === 'testimonial') {
        if (activeTab === 'given') {
          if (item.activityLabel !== 'Testimonial Sent' && !userCandidateIdSet.has(normalizeId(item.fromUserId))) {
            return false;
          }
          if (!userCandidateIdSet.has(normalizeId(item.fromUserId))) return false;
        } else if (activeTab === 'received') {
          if (item.activityLabel !== 'Testimonial Received' && !userCandidateIdSet.has(normalizeId(item.toUserId))) {
            return false;
          }
          if (!userCandidateIdSet.has(normalizeId(item.toUserId))) return false;
        } else if (!isMasterAdmin) {
          const isMemberTestimonial =
            userCandidateIdSet.has(normalizeId(item.fromUserId)) ||
            userCandidateIdSet.has(normalizeId(item.toUserId));
          if (!isMemberTestimonial) return false;
        }
      } else if (activeTab === 'given') {
        if (!userCandidateIdSet.has(normalizeId(item.fromUserId))) return false;
      } else if (activeTab === 'received') {
        if (!userCandidateIdSet.has(normalizeId(item.toUserId))) return false;
      }

      // 2. Type Filtering (All, Referrals, Thank You Slips, Testimonials)
      if (filterType === 'referrals' && item.type !== 'referral') return false;
      if (filterType === 'slips' && item.type !== 'thank_you_slip') return false;
      if (filterType === 'testimonials' && item.type !== 'testimonial') return false;

      // 3. Search Query
      if (deferredSearchQuery.trim()) {
        const q = deferredSearchQuery.toLowerCase().trim();
        const matchesName = item.personName.toLowerCase().includes(q);
        const matchesSender = item.senderName.toLowerCase().includes(q);
        const matchesReceiver = item.receiverName.toLowerCase().includes(q);
        const matchesReq = (item.requirement || '').toLowerCase().includes(q);
        const matchesContact = (item.contactName || '').toLowerCase().includes(q);
        const matchesTestimonial =
          (item.testimonialContent || '').toLowerCase().includes(q) ||
          (item.testimonialTitle || '').toLowerCase().includes(q) ||
          (item.activityLabel || '').toLowerCase().includes(q);
        if (!matchesName && !matchesSender && !matchesReceiver && !matchesReq && !matchesContact && !matchesTestimonial) {
          return false;
        }
      }

      // 4. Date Range (IST bounds)
      if (startDate) {
        const { start } = getISTDayBounds(startDate);
        if (item.rawDate < start) return false;
      }
      if (endDate) {
        const { end } = getISTDayBounds(endDate);
        if (item.rawDate > end) return false;
      }

      return true;
    });
  }, [allActivities, activeTab, userCandidateIdSet, profile?.role, filterType, deferredSearchQuery, startDate, endDate]);

  // Aggregate stats for the current tab
  const stats = useMemo(() => {
    const refCount = filteredActivities.filter(a => a.type === 'referral').length;
    const slipCount = filteredActivities.filter(a => a.type === 'thank_you_slip').length;

    return {
      total: filteredActivities.length,
      refCount,
      slipCount
    };
  }, [filteredActivities]);

  // Handle Item Click -> Open Respective Details Modal
  const handleItemClick = useCallback((item: UnifiedActivityItem) => {
    if (item.type === 'referral') {
      setSelectedReferralForDetails(item.rawData as Referral);
      setStatusVal(item.rawData.status || 'New');
    } else if (item.type === 'testimonial') {
      setSelectedTestimonialForDetails(item.rawData);
    } else {
      setSelectedSlipForDetails(item.rawData as ThankYouSlip);
    }
  }, []);

  // Handle Item Edit -> Open Edit Modal only for the sender of referrals & thank you slips
  const handleItemEdit = useCallback((item: UnifiedActivityItem) => {
    const isSender = userCandidateIdSet.has(normalizeId(item.fromUserId));
    if (!isSender) {
      showError('Only the sender can edit this record.');
      return;
    }
    if (item.type === 'referral') {
      setEditingReferral(item.rawData as Referral);
      setIsPassReferralOpen(true);
    } else if (item.type === 'thank_you_slip') {
      setPrefilledReferralId(undefined);
      setEditingSlip(item.rawData as ThankYouSlip);
      setIsSubmitSlipOpen(true);
    }
  }, [userCandidateIdSet]);

  // Update Referral Status handler
  const handleUpdateReferralStatus = async () => {
    if (!selectedReferralForDetails || !statusVal || isUpdatingStatusRef.current) return;
    isUpdatingStatusRef.current = true;
    setIsUpdatingStatus(true);
    try {
      const { error } = await supabase
        .from('referrals')
        .update({ 
          status: statusVal,
          updated_at: new Date().toISOString()
        })
        .eq('id', selectedReferralForDetails.id);

      if (error) throw error;

      showSuccess(`Referral status updated to ${statusVal}`);
      setSelectedReferralForDetails(prev => prev ? { ...prev, status: statusVal as any } : null);
      invalidateDocsCache('referrals');
      window.dispatchEvent(new CustomEvent('referrals-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      fetchActivities();
    } catch (err: any) {
      showError(err.message || 'Failed to update status');
    } finally {
      isUpdatingStatusRef.current = false;
      setIsUpdatingStatus(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#05070E] text-white pb-36 relative select-none sm:select-auto">
      
      {/* 1. Header Bar: < ACTIVITY FEED (?) */}
      <div className="max-w-2xl mx-auto px-4 pt-4 pb-2">
        <div className="flex items-center justify-between py-2 border-b border-white/5 mb-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="p-1.5 -ml-1 text-neutral-400 hover:text-white active:scale-95 transition-all rounded-lg"
              aria-label="Go back"
            >
              <ChevronLeft size={22} className="text-[#E53935]" />
            </button>
            <h1 className="text-[17px] sm:text-[19px] font-black uppercase tracking-wider text-white">
              Activity Feed
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <ReportExportMenu
              label="Export"
              variant="dark"
              size="sm"
              getPayload={(): ReportExportPayload => {
                const activeFilters: { label: string; value: string }[] = [
                  { label: 'Direction', value: activeTab.toUpperCase() },
                  { label: 'Activity Type', value: filterType.toUpperCase() },
                ];
                if (startDate) activeFilters.push({ label: 'From', value: startDate });
                if (endDate) activeFilters.push({ label: 'To', value: endDate });
                if (deferredSearchQuery.trim()) activeFilters.push({ label: 'Search', value: deferredSearchQuery.trim() });

                return {
                  fileName: `activity_feed_${activeTab}_${filterType}`,
                  title: 'Activity Feed Report',
                  subtitle: 'Referrals, Thank You Slips & Testimonials Activity History',
                  generatedBy: profile?.name || 'Member',
                  filters: activeFilters,
                  summary: [
                    { label: 'Total Activities', value: stats.total },
                    { label: 'Referrals', value: stats.refCount },
                    { label: 'Thank You Slips', value: stats.slipCount },
                  ],
                  sections: [
                    {
                      title: 'Activity Records',
                      columns: [
                        { header: 'Date', key: 'date' },
                        { header: 'Activity Type', key: 'type' },
                        { header: 'Given By', key: 'sender' },
                        { header: 'Received By', key: 'receiver' },
                        { header: 'Client / Contact', key: 'contactName' },
                        { header: 'Category', key: 'category' },
                        { header: 'Status', key: 'status' },
                        { header: 'Notes / Details', key: 'notes' },
                      ],
                      rows: filteredActivities.map((item) => ({
                        date: item.formattedDate || item.date,
                        type:
                          item.activityLabel ||
                          (item.type === 'referral'
                            ? 'Referral'
                            : item.type === 'thank_you_slip'
                            ? 'Thank You Slip'
                            : 'Testimonial'),
                        sender: item.senderName,
                        receiver: item.receiverName,
                        contactName: item.contactName || '-',
                        category: item.personCategory || '-',
                        status: item.status || '-',
                        notes:
                          item.testimonialContent ||
                          item.requirement ||
                          item.notes ||
                          '-',
                      })),
                    },
                  ],
                };
              }}
            />

            <button
              type="button"
              onClick={() => setIsHelpOpen(true)}
              className="p-1.5 text-neutral-400 hover:text-[#E53935] transition-colors rounded-lg"
              title="Activity Feed Information"
              aria-label="Help and instructions"
            >
              <HelpCircle size={20} className="text-[#E53935]/80 hover:text-[#E53935]" />
            </button>
          </div>
        </div>

        {/* 2. Tabs Bar: [ GIVEN ] [ RECEIVED ] + [ Filter Icon ] */}
        <div className="flex items-center gap-2 mb-3">
          <div className="flex-1 grid grid-cols-2 rounded-xl bg-[#111827] p-1 border border-white/5 shadow-inner">
            <button
              type="button"
              onClick={() => setActiveTab('given')}
              className={cn(
                "py-2.5 text-[13px] font-extrabold uppercase tracking-wider rounded-lg transition-all text-center",
                activeTab === 'given'
                  ? "bg-[#E53935] text-white shadow-md shadow-[#E53935]/30"
                  : "text-[#E53935] hover:bg-white/[0.03]"
              )}
            >
              Given
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('received')}
              className={cn(
                "py-2.5 text-[13px] font-extrabold uppercase tracking-wider rounded-lg transition-all text-center",
                activeTab === 'received'
                  ? "bg-[#E53935] text-white shadow-md shadow-[#E53935]/30"
                  : "text-[#E53935] hover:bg-white/[0.03]"
              )}
            >
              Received
            </button>
          </div>

          {/* Filter Toggle Button */}
          <button
            type="button"
            onClick={() => setIsFilterOpen(true)}
            className={cn(
              "h-11 w-11 rounded-xl flex items-center justify-center border transition-all active:scale-95 shrink-0 relative",
              (filterType !== 'all' || startDate || endDate || searchQuery)
                ? "bg-[#E53935]/15 border-[#E53935] text-[#E53935]"
                : "bg-[#111827] border-white/5 text-[#E53935] hover:bg-[#151C2E]"
            )}
            title="Filter activities"
            aria-label="Filter activities"
          >
            <SlidersHorizontal size={18} />
            {(filterType !== 'all' || startDate || endDate || searchQuery) && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#E53935] animate-ping" />
            )}
          </button>
        </div>

        {/* Master Admin All Activities switch */}
        {profile?.role === 'MASTER_ADMIN' && (
          <div className="flex items-center justify-between px-3 py-1.5 bg-[#151C2E] rounded-lg border border-white/5 text-[11px] font-bold text-neutral-400 mb-3">
            <span>Admin Supervision:</span>
            <div className="flex gap-2">
              <button 
                type="button"
                onClick={() => setActiveTab(activeTab === 'all' ? 'given' : 'all')}
                className={cn(
                  "px-2.5 py-0.5 rounded-full uppercase text-[10px] tracking-wider transition-all",
                  activeTab === 'all' ? "bg-amber-500 text-black font-extrabold" : "bg-white/5 text-neutral-300 hover:text-white"
                )}
              >
                {activeTab === 'all' ? 'Viewing All Chapter Activities' : 'Show All Global Activities'}
              </button>
            </div>
          </div>
        )}

        {/* Active Filter Indicators */}
        {(filterType !== 'all' || startDate || endDate || searchQuery) && (
          <div className="flex flex-wrap items-center gap-1.5 py-1.5 px-2 bg-white/[0.02] rounded-lg border border-white/5 mb-3 text-[11px]">
            <span className="text-neutral-500 font-bold uppercase tracking-wider text-[10px]">Filters:</span>
            {filterType !== 'all' && (
              <span className="bg-[#E53935]/20 text-[#E53935] px-2 py-0.5 rounded-md font-semibold border border-[#E53935]/30">
                {filterType === 'referrals'
                  ? 'Referrals Only'
                  : filterType === 'testimonials'
                  ? 'Testimonials Only'
                  : 'Thank You Slips Only'}
              </span>
            )}
            {searchQuery && (
              <span className="bg-white/10 text-white px-2 py-0.5 rounded-md font-semibold">
                "{searchQuery}"
              </span>
            )}
            {(startDate || endDate) && (
              <span className="bg-white/10 text-neutral-300 px-2 py-0.5 rounded-md">
                {startDate || '...'} to {endDate || '...'}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setFilterType('all');
                setSearchQuery('');
                setStartDate('');
                setEndDate('');
              }}
              className="ml-auto text-neutral-400 hover:text-white underline text-[10px]"
            >
              Clear
            </button>
          </div>
        )}

        {/* Summary Metric Ribbon */}
        <div className="grid grid-cols-2 gap-2 mb-3">
          <div className="bg-[#111827] border border-white/5 rounded-xl p-2.5 text-center">
            <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block">Activities</span>
            <span className="text-base font-black text-white">{stats.total}</span>
          </div>
          <div className="bg-[#111827] border border-white/5 rounded-xl p-2.5 text-center">
            <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block">Referrals</span>
            <span className="text-base font-black text-[#E53935]">{stats.refCount}</span>
          </div>
        </div>

        {/* 3. Continuous Activity Feed List */}
        <div className="bg-[#111827] rounded-2xl border border-white/5 shadow-xl overflow-hidden divide-y divide-white/5">
          {loading ? (
            <div className="py-16 text-center text-neutral-400 flex flex-col items-center justify-center gap-3">
              <div className="w-8 h-8 rounded-full border-2 border-[#E53935] border-t-transparent animate-spin" />
              <p className="text-xs font-semibold tracking-wider uppercase">Loading activity feed...</p>
            </div>
          ) : loadError && filteredActivities.length === 0 ? (
            <div className="py-16 px-6 text-center text-neutral-400 flex flex-col items-center justify-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-400">
                <RotateCcw size={26} />
              </div>
              <div>
                <p className="text-sm font-bold text-white mb-1">Unable to load activities</p>
                <p className="text-xs text-neutral-400 max-w-xs mx-auto">{loadError}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  hasLoadedOnceRef.current = false;
                  void fetchActivities(false);
                }}
                className="mt-2 inline-flex items-center gap-2 px-4 py-2 bg-[#E53935] text-white text-xs font-bold rounded-xl shadow-md hover:bg-[#D32F2F] active:scale-95 transition-all"
              >
                <RotateCcw size={15} /> Retry
              </button>
            </div>
          ) : filteredActivities.length === 0 ? (
            <div className="py-16 px-6 text-center text-neutral-400 flex flex-col items-center justify-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-white/[0.02] border border-white/5 flex items-center justify-center text-neutral-500">
                <Calendar size={28} />
              </div>
              <div>
                <p className="text-sm font-bold text-white mb-1">No activities found</p>
                <p className="text-xs text-neutral-400 max-w-xs mx-auto">
                  {activeTab === 'given' 
                    ? "You haven't passed any referrals or submitted thank you slips yet." 
                    : "No referrals or thank you slips have been received yet."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsActionMenuOpen(true)}
                className="mt-2 inline-flex items-center gap-2 px-4 py-2 bg-[#E53935] text-white text-xs font-bold rounded-xl shadow-md hover:bg-[#D32F2F] active:scale-95 transition-all"
              >
                <Plus size={16} /> Create Activity
              </button>
            </div>
          ) : (
            filteredActivities.map((item) => {
              const canEdit =
                (item.type === 'referral' || item.type === 'thank_you_slip') &&
                userCandidateIdSet.has(normalizeId(item.fromUserId));
              return (
                <ActivityRow
                  key={item.id}
                  item={item}
                  onSelect={handleItemClick}
                  canEdit={canEdit}
                  onEdit={handleItemEdit}
                />
              );
            })
          )}
        </div>
      </div>

      {/* 4. Floating "+" Button at Bottom */}
      <div className="fixed bottom-24 md:bottom-8 left-1/2 -translate-x-1/2 z-40">
        <button
          type="button"
          onClick={() => setIsActionMenuOpen(prev => !prev)}
          className="w-14 h-14 rounded-full bg-[#E53935] text-white flex items-center justify-center shadow-[0_10px_30px_rgba(229,57,53,0.55)] hover:bg-[#D32F2F] active:scale-90 transition-all outline-none border-2 border-white/20"
          aria-label="Add Activity"
          title="Create Referral or Thank You Slip"
        >
          <Plus 
            size={28} 
            strokeWidth={2.75}
            className={cn("transition-transform duration-300", isActionMenuOpen ? "rotate-45" : "rotate-0")} 
          />
        </button>
      </div>

      {/* 5. Floating Action Selection Sheet */}
      <AnimatePresence>
        {isActionMenuOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={{ duration: 0.12 }}
              onClick={() => setIsActionMenuOpen(false)}
              className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 cursor-pointer"
            />
            
            <motion.div
              initial={{ opacity: 0, y: 50, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 50, scale: 0.95, pointerEvents: 'none' }}
              transition={{ type: "spring", damping: 25, stiffness: 350 }}
              className="fixed bottom-36 md:bottom-24 left-1/2 -translate-x-1/2 w-[90%] max-w-sm bg-[#111827] rounded-3xl p-4 border border-white/10 shadow-[0_20px_50px_rgba(0,0,0,0.8)] z-50 flex flex-col gap-2.5"
            >
              <div className="text-center pb-2 border-b border-white/5">
                <span className="text-[11px] font-black uppercase tracking-widest text-neutral-400">
                  New Activity
                </span>
              </div>

              {/* Option 1: Send Referral */}
              <button
                type="button"
                onClick={() => {
                  setIsActionMenuOpen(false);
                  setEditingReferral(null);
                  setIsPassReferralOpen(true);
                }}
                className="flex items-center gap-3.5 p-3 rounded-2xl bg-[#151C2E] hover:bg-[#1C2538] border border-white/5 hover:border-[#E53935]/40 transition-all text-left active:scale-98 group"
              >
                <div className="w-12 h-12 rounded-xl bg-[#E53935]/15 border border-[#E53935]/30 flex items-center justify-center shrink-0 text-[#E53935] group-hover:scale-105 transition-transform">
                  <ReferralNotepadIcon className="w-6 h-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="text-[14px] font-bold text-white group-hover:text-[#E53935] transition-colors">
                    Referral Sent
                  </h4>
                  <p className="text-[11px] text-neutral-400 font-medium leading-tight">
                    Pass a business lead or referral to a member
                  </p>
                </div>
                <ChevronRight size={18} className="text-neutral-500 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" />
              </button>

              {/* Option 2: Send Thank Slip */}
              <button
                type="button"
                onClick={() => {
                  setIsActionMenuOpen(false);
                  setEditingSlip(null);
                  setPrefilledReferralId(undefined);
                  setIsSubmitSlipOpen(true);
                }}
                className="flex items-center gap-3.5 p-3 rounded-2xl bg-[#151C2E] hover:bg-[#1C2538] border border-white/5 hover:border-[#E53935]/40 transition-all text-left active:scale-98 group"
              >
                <div className="w-12 h-12 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0 text-emerald-400 group-hover:scale-105 transition-transform">
                  <Handshake className="w-6 h-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="text-[14px] font-bold text-white group-hover:text-emerald-400 transition-colors">
                    Send Thank Slip
                  </h4>
                  <p className="text-[11px] text-neutral-400 font-medium leading-tight">
                    Acknowledge and record closed deal value
                  </p>
                </div>
                <ChevronRight size={18} className="text-neutral-500 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" />
              </button>

              {/* Option 3: Send Testimonial */}
              <button
                type="button"
                onClick={() => {
                  setIsActionMenuOpen(false);
                  setIsGiveTestimonialOpen(true);
                }}
                className="flex items-center gap-3.5 p-3 rounded-2xl bg-[#151C2E] hover:bg-[#1C2538] border border-white/5 hover:border-[#E53935]/40 transition-all text-left active:scale-98 group"
              >
                <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0 text-amber-400 group-hover:scale-105 transition-transform">
                  <Star className="w-6 h-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="text-[14px] font-bold text-white group-hover:text-amber-400 transition-colors">
                    Send Testimonial
                  </h4>
                  <p className="text-[11px] text-neutral-400 font-medium leading-tight">
                    Write and share a testimonial for a member
                  </p>
                </div>
                <ChevronRight size={18} className="text-neutral-500 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" />
              </button>

              {/* Option 4: One-to-One Meeting */}
              <button
                type="button"
                onClick={() => {
                  setIsActionMenuOpen(false);
                  setIsScheduleOneToOneOpen(true);
                }}
                className="flex items-center gap-3.5 p-3 rounded-2xl bg-[#151C2E] hover:bg-[#1C2538] border border-white/5 hover:border-[#E53935]/40 transition-all text-left active:scale-98 group"
              >
                <div className="w-12 h-12 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0 text-blue-400 group-hover:scale-105 transition-transform">
                  <Users className="w-6 h-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <h4 className="text-[14px] font-bold text-white group-hover:text-blue-400 transition-colors">
                    One-to-One Meeting
                  </h4>
                  <p className="text-[11px] text-neutral-400 font-medium leading-tight">
                    Schedule a 1-to-1 meeting with a member
                  </p>
                </div>
                <ChevronRight size={18} className="text-neutral-500 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0" />
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* 6. Referral Details Modal */}
      <Modal
        isOpen={selectedReferralForDetails !== null}
        onClose={() => setSelectedReferralForDetails(null)}
        title="Referral Details"
      >
        {selectedReferralForDetails && (
          <div className="space-y-4 text-left">
            {/* ID, Date & Status Banner */}
            <div className="flex items-center justify-between p-3 bg-[#151C2E] rounded-xl border border-white/5 gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-[#E53935]/15 text-[#E53935] flex items-center justify-center shrink-0">
                  <ReferralNotepadIcon className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">
                    #REF-{selectedReferralForDetails.id.slice(-6).toUpperCase()}
                  </span>
                  <span className="text-xs font-bold text-white block truncate">
                    Date: {formatActivityDate(selectedReferralForDetails.createdAt)}
                  </span>
                </div>
              </div>
              <span className={cn(
                "text-[10px] font-black uppercase px-2.5 py-1 rounded-full border shrink-0",
                selectedReferralForDetails.status === 'Converted to Business' || selectedReferralForDetails.status === 'Completed'
                  ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/30"
                  : selectedReferralForDetails.status === 'Closed - Not Converted' || selectedReferralForDetails.status === 'Rejected'
                  ? "bg-red-500/20 text-red-400 border-red-500/30"
                  : "bg-blue-500/20 text-blue-400 border-blue-500/30"
              )}>
                {selectedReferralForDetails.status || 'New'}
              </span>
            </div>

            {/* Referred By & Referred To Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="p-3 bg-[#111827] rounded-xl border border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-1">Referred By</span>
                <p className="text-sm font-bold text-white">
                  {getMemberName(selectedReferralForDetails.fromUserId, selectedReferralForDetails.senderName)}
                </p>
                <p className="text-[11px] font-semibold text-[#E53935]">
                  {getMemberCategory(selectedReferralForDetails.fromUserId, selectedReferralForDetails.senderCategory)}
                </p>
                {getMemberSpecificRole(selectedReferralForDetails.fromUserId, selectedReferralForDetails.senderRole) && (
                  <p className="text-[10px] font-medium text-neutral-400 mt-0.5">
                    {getMemberSpecificRole(selectedReferralForDetails.fromUserId, selectedReferralForDetails.senderRole)}
                  </p>
                )}
              </div>

              <div className="p-3 bg-[#111827] rounded-xl border border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-1">Referred To</span>
                <p className="text-sm font-bold text-white">
                  {getMemberName(selectedReferralForDetails.toUserId, selectedReferralForDetails.receiverName)}
                </p>
                <p className="text-[11px] font-semibold text-[#E53935]">
                  {getMemberCategory(selectedReferralForDetails.toUserId, selectedReferralForDetails.receiverCategory)}
                </p>
                {getMemberSpecificRole(selectedReferralForDetails.toUserId, selectedReferralForDetails.receiverRole) && (
                  <p className="text-[10px] font-medium text-neutral-400 mt-0.5">
                    {getMemberSpecificRole(selectedReferralForDetails.toUserId, selectedReferralForDetails.receiverRole)}
                  </p>
                )}
              </div>
            </div>

            {/* Client / Contact Person Card */}
            <div className="p-3.5 bg-[#151C2E] rounded-xl border border-white/5 space-y-2">
              <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block">Client Contact</span>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-bold text-white">{selectedReferralForDetails.contactName}</p>
                  <p className="text-xs text-neutral-400">{selectedReferralForDetails.contactPhone || 'No phone provided'}</p>
                </div>
                {selectedReferralForDetails.contactPhone && (
                  <div className="flex items-center gap-1.5">
                    <a
                      href={`tel:${selectedReferralForDetails.contactPhone}`}
                      className="p-2 rounded-lg bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 transition-colors"
                      title="Call Client"
                    >
                      <Phone size={16} />
                    </a>
                    <a
                      href={`https://wa.me/${selectedReferralForDetails.contactPhone.replace(/\D/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                      className="p-2 rounded-lg bg-green-500/20 text-green-400 hover:bg-green-500/30 transition-colors"
                      title="WhatsApp Client"
                    >
                      <MessageCircle size={16} />
                    </a>
                  </div>
                )}
              </div>
            </div>

            {/* Description & Notes */}
            <div className="p-3.5 bg-[#111827] rounded-xl border border-white/5 space-y-2">
              <div>
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block">Description</span>
                <p className="text-xs text-neutral-200 mt-0.5 leading-relaxed">
                  {selectedReferralForDetails.requirement || 'No description specified.'}
                </p>
              </div>

              {selectedReferralForDetails.notes && (
                <div className="pt-2 border-t border-white/5">
                  <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block">Notes</span>
                  <p className="text-xs text-neutral-300 mt-0.5 leading-relaxed">
                    {selectedReferralForDetails.notes}
                  </p>
                </div>
              )}
            </div>

            {/* If Current User is the Receiver: Status Changer & Thank You Slip CTA */}
            {userCandidateIdSet.has(normalizeId(selectedReferralForDetails.toUserId)) && (
              <div className="p-3.5 bg-[#151C2E] rounded-xl border border-white/10 space-y-3">
                <span className="text-[11px] font-bold text-white uppercase tracking-wider block">Update Status</span>
                <div className="flex gap-2">
                  <select
                    value={statusVal}
                    onChange={(e) => setStatusVal(e.target.value)}
                    className="flex-1 bg-[#111827] border border-white/10 rounded-xl px-3 py-2 text-xs font-semibold text-white outline-none focus:border-[#E53935]"
                  >
                    <option value="New">New</option>
                    <option value="Contacted">Contacted</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Converted to Business">Converted to Business</option>
                    <option value="Closed - Not Converted">Closed - Not Converted</option>
                  </select>

                  <button
                    type="button"
                    onClick={handleUpdateReferralStatus}
                    disabled={isUpdatingStatus || statusVal === selectedReferralForDetails.status}
                    className="px-4 py-2 bg-[#E53935] text-white rounded-xl text-xs font-bold disabled:opacity-50 hover:bg-[#D32F2F] active:scale-95 transition-all shrink-0"
                  >
                    {isUpdatingStatus ? 'Saving...' : 'Update'}
                  </button>
                </div>

                {/* Direct CTA to convert to Thank You Slip */}
                <button
                  type="button"
                  onClick={() => {
                    const refId = selectedReferralForDetails.id;
                    setSelectedReferralForDetails(null);
                    setPrefilledReferralId(refId);
                    setIsSubmitSlipOpen(true);
                  }}
                  className="w-full py-2.5 px-3 bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 text-emerald-400 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all active:scale-98"
                >
                  <Handshake size={16} /> Generate Thank You Slip for this Referral
                </button>
              </div>
            )}
            {/* If Current User is the Sender: Edit Referral CTA */}
            {userCandidateIdSet.has(normalizeId(selectedReferralForDetails.fromUserId)) && (
              <button
                type="button"
                onClick={() => {
                  const refToEdit = selectedReferralForDetails;
                  setSelectedReferralForDetails(null);
                  setEditingReferral(refToEdit);
                  setIsPassReferralOpen(true);
                }}
                className="w-full py-2.5 px-3 bg-[#E53935]/15 hover:bg-[#E53935]/25 border border-[#E53935]/35 text-[#E53935] rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all active:scale-98"
              >
                <Pencil size={15} /> Edit Referral
              </button>
            )}
          </div>
        )}
      </Modal>

      {/* 7. Thank You Slip Details Modal */}
      <Modal
        isOpen={selectedSlipForDetails !== null}
        onClose={() => setSelectedSlipForDetails(null)}
        title="Thank You Slip"
      >
        {selectedSlipForDetails && (
          <div className="space-y-4 text-left">
            {/* Clean Slip Header (Business Value hidden in Activity Feed) */}
            <div className="p-4 bg-gradient-to-r from-emerald-500/10 to-[#151C2E] rounded-2xl border border-emerald-500/30 flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block">Thank You Slip</span>
                <span className="text-base font-black text-emerald-400 tracking-tight">
                  {formatActivityDate(selectedSlipForDetails.createdAt)}
                </span>
              </div>
              <div className="w-12 h-12 rounded-xl bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 flex items-center justify-center">
                <Handshake size={24} />
              </div>
            </div>

            {/* Given By & Received By Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="p-3 bg-[#111827] rounded-xl border border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-1">
                  Given By
                </span>
                <p className="text-sm font-bold text-white">
                  {getMemberName(selectedSlipForDetails.fromUserId)}
                </p>
                <p className="text-[11px] font-semibold text-[#E53935]">
                  {getMemberCategory(selectedSlipForDetails.fromUserId)}
                </p>
              </div>

              <div className="p-3 bg-[#111827] rounded-xl border border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-1">
                  Received By
                </span>
                <p className="text-sm font-bold text-white">
                  {getMemberName(selectedSlipForDetails.toUserId)}
                </p>
                <p className="text-[11px] font-semibold text-[#E53935]">
                  {getMemberCategory(selectedSlipForDetails.toUserId)}
                </p>
              </div>
            </div>

            {/* Slip Date & Description */}
            <div className="p-3.5 bg-[#151C2E] rounded-xl border border-white/5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-400 font-semibold">Date:</span>
                <span className="text-white font-bold">{formatActivityDate(selectedSlipForDetails.createdAt)}</span>
              </div>

              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-400 font-semibold">Referral Reference:</span>
                <span className="font-mono text-emerald-400 font-bold">
                  {selectedSlipForDetails.referralId && selectedSlipForDetails.referralId !== 'N/A' && !selectedSlipForDetails.referralId.startsWith('offline_')
                    ? `#REF-${selectedSlipForDetails.referralId.slice(-6).toUpperCase()}`
                    : 'Direct / Offline Closed Business'}
                </span>
              </div>

              <div className="pt-2 border-t border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-0.5">Description</span>
                <p className="text-xs text-neutral-200">
                  {selectedSlipForDetails.businessRequirement || selectedSlipForDetails.notes || 'Thank you'}
                </p>
              </div>

              {selectedSlipForDetails.businessRequirement && selectedSlipForDetails.notes && selectedSlipForDetails.notes !== selectedSlipForDetails.businessRequirement && (
                <div className="pt-2 border-t border-white/5">
                  <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-0.5">Remarks</span>
                  <p className="text-xs text-neutral-300 italic">{selectedSlipForDetails.notes}</p>
                </div>
              )}
            </div>

            {/* If Current User is the Sender: Edit Thank You Slip CTA */}
            {userCandidateIdSet.has(normalizeId(selectedSlipForDetails.fromUserId)) && (
              <button
                type="button"
                onClick={() => {
                  const slipToEdit = selectedSlipForDetails;
                  setSelectedSlipForDetails(null);
                  setPrefilledReferralId(undefined);
                  setEditingSlip(slipToEdit);
                  setIsSubmitSlipOpen(true);
                }}
                className="w-full py-2.5 px-3 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-400 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all active:scale-98"
              >
                <Pencil size={15} /> Edit Thank You Slip
              </button>
            )}
          </div>
        )}
      </Modal>

      {/* 7b. Testimonial Details Modal */}
      <Modal
        isOpen={selectedTestimonialForDetails !== null}
        onClose={() => setSelectedTestimonialForDetails(null)}
        title={selectedTestimonialForDetails?.activityLabel || "Testimonial Details"}
      >
        {selectedTestimonialForDetails && (
          <div className="space-y-4 text-left">
            <div className="p-4 bg-gradient-to-r from-amber-500/10 to-[#151C2E] rounded-2xl border border-amber-500/30 flex items-center justify-between">
              <div>
                <span className={cn(
                  "text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-md border inline-block mb-1.5",
                  selectedTestimonialForDetails.activityLabel === 'Testimonial Sent'
                    ? "bg-amber-500/15 text-amber-400 border-amber-500/30"
                    : "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                )}>
                  {selectedTestimonialForDetails.activityLabel || 'Testimonial'}
                </span>
                <div className="flex items-center gap-1 mt-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <Star
                      key={star}
                      size={16}
                      className={cn(
                        star <= (selectedTestimonialForDetails.rating || 5)
                          ? "text-amber-400 fill-amber-400"
                          : "text-neutral-600"
                      )}
                    />
                  ))}
                </div>
              </div>
              <div className="w-12 h-12 rounded-xl bg-amber-500/20 border border-amber-500/30 text-amber-400 flex items-center justify-center">
                <Star size={24} />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="p-3 bg-[#111827] rounded-xl border border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-1">
                  From (Sender)
                </span>
                <p className="text-sm font-bold text-white">
                  {getMemberName(selectedTestimonialForDetails.fromUserId, selectedTestimonialForDetails.senderName)}
                </p>
                <p className="text-[11px] font-semibold text-[#E53935]">
                  {getMemberCategory(selectedTestimonialForDetails.fromUserId, selectedTestimonialForDetails.senderCategory)}
                </p>
              </div>

              <div className="p-3 bg-[#111827] rounded-xl border border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-1">
                  To (Receiver)
                </span>
                <p className="text-sm font-bold text-white">
                  {getMemberName(selectedTestimonialForDetails.toUserId, selectedTestimonialForDetails.receiverName)}
                </p>
                <p className="text-[11px] font-semibold text-[#E53935]">
                  {getMemberCategory(selectedTestimonialForDetails.toUserId, selectedTestimonialForDetails.receiverCategory)}
                </p>
              </div>
            </div>

            <div className="p-3.5 bg-[#151C2E] rounded-xl border border-white/5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-neutral-400 font-semibold">Date:</span>
                <span className="text-white font-bold">{formatActivityDate(selectedTestimonialForDetails.createdAt)}</span>
              </div>

              {selectedTestimonialForDetails.title && (
                <div className="pt-2 border-t border-white/5">
                  <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-0.5">Headline</span>
                  <p className="text-xs font-bold text-white">{selectedTestimonialForDetails.title}</p>
                </div>
              )}

              <div className="pt-2 border-t border-white/5">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest block mb-0.5">Testimonial Content</span>
                <p className="text-xs text-neutral-200 leading-relaxed whitespace-pre-wrap">
                  {selectedTestimonialForDetails.content || 'No content provided.'}
                </p>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* 8. Help / Information Modal */}
      <Modal
        isOpen={isHelpOpen}
        onClose={() => setIsHelpOpen(false)}
        title="About Activity Feed"
      >
        <div className="space-y-4 text-left text-xs leading-relaxed text-neutral-300">
          <p>
            The <strong className="text-white">Activity Feed</strong> unites both <strong className="text-[#E53935]">Referrals</strong> and <strong className="text-emerald-400">Thank You Slips</strong> into one continuous timeline.
          </p>

          <div className="space-y-2.5 pt-2">
            <div className="flex items-start gap-3 p-3 bg-[#151C2E] rounded-xl border border-white/5">
              <div className="w-8 h-8 rounded-lg bg-[#E53935]/20 text-[#E53935] flex items-center justify-center shrink-0">
                <ReferralNotepadIcon className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-bold text-white mb-0.5">Referrals</h4>
                <p className="text-[11px] text-neutral-400">
                  Business leads passed to peers. In the <strong>Given</strong> tab, you see referrals you passed. In <strong>Received</strong>, you see leads sent to you.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 p-3 bg-[#151C2E] rounded-xl border border-white/5">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                <Handshake size={20} />
              </div>
              <div>
                <h4 className="font-bold text-white mb-0.5">Thank You Slips</h4>
                <p className="text-[11px] text-neutral-400">
                  Closed business acknowledgements. In the <strong>Given</strong> tab, you see slips you submitted. In <strong>Received</strong>, you see thank you slips credited to you.
                </p>
              </div>
            </div>
          </div>

          <p className="pt-2 text-[11px] text-neutral-400">
            Tap the red <strong className="text-[#E53935]">+ button</strong> at the bottom anytime to quickly send a new Referral or Thank You Slip.
          </p>
        </div>
      </Modal>

      {/* 9. Filter Modal / Drawer */}
      <Modal
        isOpen={isFilterOpen}
        onClose={() => setIsFilterOpen(false)}
        title="Filter Activity Feed"
      >
        <div className="space-y-4 text-left">
          {/* Search by name/keyword */}
          <div>
            <label className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider block mb-1.5">
              Search by Member or Keyword
            </label>
            <div className="relative flex items-center bg-[#151C2E] border border-white/10 rounded-xl px-3 py-2">
              <Search size={16} className="text-neutral-400 mr-2 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search member name, client, etc."
                className="bg-transparent border-none outline-none text-xs text-white w-full placeholder-neutral-500"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery('')} className="text-neutral-400 hover:text-white">
                  <X size={14} />
                </button>
              )}
            </div>
          </div>

          {/* Filter by Activity Type */}
          <div>
            <label className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider block mb-1.5">
              Activity Type
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => setFilterType('all')}
                className={cn(
                  "py-2 px-3 rounded-xl text-xs font-bold border transition-all text-center",
                  filterType === 'all'
                    ? "bg-[#E53935] text-white border-[#E53935]"
                    : "bg-[#151C2E] text-neutral-300 border-white/5 hover:bg-white/[0.04]"
                )}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setFilterType('referrals')}
                className={cn(
                  "py-2 px-3 rounded-xl text-xs font-bold border transition-all text-center",
                  filterType === 'referrals'
                    ? "bg-[#E53935] text-white border-[#E53935]"
                    : "bg-[#151C2E] text-neutral-300 border-white/5 hover:bg-white/[0.04]"
                )}
              >
                Referrals
              </button>
              <button
                type="button"
                onClick={() => setFilterType('slips')}
                className={cn(
                  "py-2 px-3 rounded-xl text-xs font-bold border transition-all text-center",
                  filterType === 'slips'
                    ? "bg-[#E53935] text-white border-[#E53935]"
                    : "bg-[#151C2E] text-neutral-300 border-white/5 hover:bg-white/[0.04]"
                )}
              >
                Thank You
              </button>
              <button
                type="button"
                onClick={() => setFilterType('testimonials')}
                className={cn(
                  "py-2 px-3 rounded-xl text-xs font-bold border transition-all text-center",
                  filterType === 'testimonials'
                    ? "bg-[#E53935] text-white border-[#E53935]"
                    : "bg-[#151C2E] text-neutral-300 border-white/5 hover:bg-white/[0.04]"
                )}
              >
                Testimonials
              </button>
            </div>
          </div>

          {/* Date Range */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider block mb-1">
                From Date
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full bg-[#151C2E] border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#E53935]"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider block mb-1">
                To Date
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full bg-[#151C2E] border border-white/10 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#E53935]"
              />
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setFilterType('all');
                setSearchQuery('');
                setStartDate('');
                setEndDate('');
              }}
              className="flex-1 py-2.5 bg-[#151C2E] hover:bg-[#1F2937] text-neutral-300 rounded-xl text-xs font-bold transition-all border border-white/5"
            >
              Reset Filters
            </button>
            <button
              type="button"
              onClick={() => setIsFilterOpen(false)}
              className="flex-1 py-2.5 bg-[#E53935] hover:bg-[#D32F2F] text-white rounded-xl text-xs font-bold transition-all shadow-md"
            >
              Apply
            </button>
          </div>
        </div>
      </Modal>

      {/* 10. Existing Send / Edit Referral Modal (PassReferralModal) */}
      <PassReferralModal
        isOpen={isPassReferralOpen}
        editingReferral={editingReferral}
        onClose={() => {
          setIsPassReferralOpen(false);
          setEditingReferral(null);
        }}
        onSuccess={() => {
          setIsPassReferralOpen(false);
          setEditingReferral(null);
          fetchActivities();
        }}
      />

      {/* 11. Existing Send / Edit Thank You Slip Modal (SubmitThankYouSlipModal) */}
      <SubmitThankYouSlipModal
        isOpen={isSubmitSlipOpen}
        editingSlip={editingSlip}
        onClose={() => {
          setIsSubmitSlipOpen(false);
          setEditingSlip(null);
          setPrefilledReferralId(undefined);
        }}
        initialReferralId={editingSlip ? undefined : prefilledReferralId}
        onSuccess={() => {
          setIsSubmitSlipOpen(false);
          setEditingSlip(null);
          setPrefilledReferralId(undefined);
          fetchActivities();
        }}
      />

      {/* 12. Send Testimonial Modal (GiveTestimonialModal) */}
      <GiveTestimonialModal
        isOpen={isGiveTestimonialOpen}
        onClose={() => setIsGiveTestimonialOpen(false)}
        onSuccess={() => {
          setIsGiveTestimonialOpen(false);
          fetchActivities();
        }}
      />

      {/* 13. One-to-One Meeting Modal (ScheduleOneToOneModal) */}
      <ScheduleOneToOneModal
        isOpen={isScheduleOneToOneOpen}
        onClose={() => setIsScheduleOneToOneOpen(false)}
        onSuccess={() => {
          setIsScheduleOneToOneOpen(false);
          fetchActivities();
        }}
      />
    </div>
  );
}
