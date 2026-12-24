import { Avatar } from '../components/Avatar';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion } from 'motion/react';
import { 
  Plus, 
  CheckCircle2, 
  XCircle, 
  ArrowRightLeft,
  AlertCircle,
  Share2,
  Users,
  Building2,
  FileText,
  Filter,
  RotateCcw,
  PhoneCall,
  Search,
  ChevronDown,
  X,
  Check,
  Pencil
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useSearchParams } from 'react-router-dom';
import { Referral, UserProfile, ThankYouSlip, isOfflineReferral } from '../types';
import { Modal } from '../components/Modal';
import { PassReferralModal } from '../components/modals/PassReferralModal';
import { isValid } from 'date-fns';
import { safeFormat as format, parseSafeDate } from '../utils/dateUtils';
import { getISTDayBounds } from '../utils/growthScore';
import { getSubscriptionDates, getTodayISTYMD } from '../utils/memberStatus';
import { cn } from '../lib/utils';
import { normalizePhoneNumber } from '../utils/phoneUtils';
import { notificationService } from '../services/notificationService';
import { databaseService } from '../services/databaseService';
import { invalidateDocsCache } from '../lib/database';
import { supabase } from '../lib/supabaseClient';
import { getCleanFullName } from '../utils/authUtils';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { deduplicateSlips } from '../utils/deduplicateSlips';
import {
  deduplicateReferrals,
  findDuplicateReferral,
  getCandidateUserIds,
  idsMatch,
  isDeletedOrArchivedUser,
  normalizeId,
  resolveSlipAmount,
} from '../utils/referralAnalytics';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';
import { isExcludedAdminMember } from '../utils/adminExclusion';

const getUserFullName = (user: any): string => {
  if (!user) return '';
  const rawName = user.full_name || user.name || `${user.first_name || ''} ${user.last_name || ''}`.trim();
  if (!rawName) return '';
  return getCleanFullName(rawName);
};

import { getDisplayPosition } from '../utils/authUtils';

const formatUserRoleOrPosition = (user: any): string => {
  if (!user) return '';
  const pos = getDisplayPosition(user.position || user.chapter_position || user.chapterPosition, user.role);
  if (['President', 'Vice President', 'Treasurer', 'Chapter Admin'].includes(pos)) {
    return pos;
  }
  return '';
};

const getUserCategoryName = (user: any): string => {
  if (!user) return 'Business Owner';
  let extraData: any = {};
  const rawPhoto = user.profile_photo || user.photo_url || user.photoURL || '';
  if (typeof rawPhoto === 'string' && rawPhoto.includes('|||')) {
    try {
      extraData = JSON.parse(rawPhoto.split('|||')[1] || '{}');
    } catch (e) {}
  }
  return user.category || extraData.category || user.business_category || extraData.business_category || user.businessName || user.business_name || extraData.business_name || 'Business Owner';
};

export function Referrals() {
  const { profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [referrals, setReferrals] = useState<Referral[]>([]);
  const [thankYouSlips, setThankYouSlips] = useState<ThankYouSlip[]>([]);
  const [members, setMembers] = useState<UserProfile[]>([]);
  const [allMembers, setAllMembers] = useState<any[]>([]);
  const [memberFilter, setMemberFilter] = useState<'all' | 'my_chapter'>('all');
  const [currentUserChapterId, setCurrentUserChapterId] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [filter, setFilter] = useState<'passed' | 'received'>('received');
  const [loading, setLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isThankYouModalOpen, setIsThankYouModalOpen] = useState(false);
  const [isNotConvertedModalOpen, setIsNotConvertedModalOpen] = useState(false);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);
  const [isUpdateStatusModalOpen, setIsUpdateStatusModalOpen] = useState(false);
  const [updateStatusVal, setUpdateStatusVal] = useState('');
  const [selectedReferral, setSelectedReferral] = useState<Referral | null>(null);
  const [editingReferral, setEditingReferral] = useState<Referral | null>(null);
  const [notConvertedReason, setNotConvertedReason] = useState('');
  const [thankYouData, setThankYouData] = useState({
    businessValue: '',
    notes: ''
  });

  // Master Admin All Referral Report Filters
  const [chaptersList, setChaptersList] = useState<{ id: string; name: string }[]>([]);
  const [masterStartDate, setMasterStartDate] = useState('');
  const [masterEndDate, setMasterEndDate] = useState('');
  const [masterChapterFilter, setMasterChapterFilter] = useState('ALL');
  const [masterMemberFilter, setMasterMemberFilter] = useState('ALL');
  const [masterStatusFilter, setMasterStatusFilter] = useState('ALL');

  // Form state
  const [formData, setFormData] = useState({
    toUserId: '',
    contactName: '',
    contactPhone: '',
    requirement: '',
    notes: ''
  });
  const [isMemberDropdownOpen, setIsMemberDropdownOpen] = useState(false);
  const [memberSearchTerm, setMemberSearchTerm] = useState('');
  const memberDropdownRef = useRef<HTMLDivElement>(null);
  const memberSearchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isMemberDropdownOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (memberDropdownRef.current && !memberDropdownRef.current.contains(event.target as Node)) {
        setIsMemberDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsMemberDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMemberDropdownOpen]);

  useEffect(() => {
    if (isMemberDropdownOpen) {
      setTimeout(() => {
        memberSearchInputRef.current?.focus();
      }, 50);
    } else {
      setMemberSearchTerm('');
    }
  }, [isMemberDropdownOpen]);

  useEffect(() => {
    if (!isModalOpen) {
      setIsMemberDropdownOpen(false);
      setMemberSearchTerm('');
    }
  }, [isModalOpen]);

  useEffect(() => {
    const toUserId = searchParams.get('to');
    const action = searchParams.get('action');
    const openModal = searchParams.get('openModal');
    if (toUserId || action === 'new' || openModal === 'true') {
      if (toUserId) {
        setFormData(prev => ({ ...prev, toUserId }));
      }
      setIsModalOpen(true);
      setMemberFilter('all');
    }
    const tab = searchParams.get('tab');
    if (tab === 'passed' || tab === 'received') {
      setFilter(tab);
    }
  }, [searchParams]);

  useEffect(() => {
    if (formData.toUserId && allMembers.length > 0) {
      const match = allMembers.find(m => String(m.id) === String(formData.toUserId) || String(m.uid) === String(formData.toUserId));
      if (match && formData.toUserId !== match.id) {
        setFormData(prev => ({ ...prev, toUserId: match.id }));
      }
    }
  }, [allMembers, formData.toUserId]);

  useEffect(() => {
    const updateId = searchParams.get('update');
    if (updateId && referrals.length > 0) {
      const ref = referrals.find(r => r.id === updateId);
      if (ref) {
        setSelectedReferral(ref);
        let defaultStatus = ref.status || 'New';
        if (defaultStatus === 'Pending' || defaultStatus === 'PENDING') defaultStatus = 'New';
        if (defaultStatus === 'Completed' || defaultStatus === 'COMPLETED' || defaultStatus === 'CONVERTED') defaultStatus = 'Converted to Business';
        if (defaultStatus === 'Rejected' || defaultStatus === 'NOT_CONVERTED') defaultStatus = 'Closed - Not Converted';
        setUpdateStatusVal(defaultStatus);
        setIsUpdateStatusModalOpen(true);
        const newParams = new URLSearchParams(searchParams);
        newParams.delete('update');
        setSearchParams(newParams, { replace: true });
      }
    }
  }, [referrals, searchParams, setSearchParams]);

  // Fetch referrals from Supabase table with sender and receiver relations
  const fetchReferrals = async () => {
    setLoading(true);
    setErrorMessage(null);
    setReferrals([]);
    setSelectedReferral(null);
    setIsDetailModalOpen(false);

    try {
      const currentUserId = profile?.id || profile?.uid || (await supabase.auth.getUser()).data?.user?.id;

      if (!currentUserId && profile?.role !== 'MASTER_ADMIN') {
        setLoading(false);
        return;
      }

      // Query chapters table for chapter names mapping
      const { data: chaptersData } = await supabase
        .from('chapters')
        .select('id, name, chapter_name');

      const chapterMap = new Map<string, string>();
      const cList: { id: string; name: string }[] = [];
      if (chaptersData) {
        chaptersData.forEach((c: any) => {
          const cName = c.chapter_name || c.name || '';
          if (c.id && cName) {
            chapterMap.set(String(c.id).trim().toLowerCase(), cName);
            cList.push({ id: String(c.id), name: cName });
          }
        });
      }
      setChaptersList(cList);

      // Query referrals from Supabase with sender and receiver joins
      let refRows: any[] = [];
      let queryError: any = null;

      const { data: joinedData, error: joinedErr } = await supabase
        .from('referrals')
        .select(`
          *,
          sender:users!sender_id(*),
          receiver:users!receiver_id(*)
        `)
        .order('created_at', { ascending: false });

      const candidateIds = getCandidateUserIds(profile);
      if (candidateIds.length === 0 && currentUserId) {
        candidateIds.push(String(currentUserId));
      }
      const candidateSet = new Set(candidateIds.map((id) => id.toLowerCase()));

      if (!joinedErr && joinedData) {
        if (profile?.role === 'MASTER_ADMIN') {
          refRows = joinedData;
        } else if (filter === 'passed') {
          refRows = joinedData.filter((r: any) =>
            candidateSet.has(normalizeId(r.sender_id)) || candidateSet.has(normalizeId(r.from_user_id))
          );
        } else {
          refRows = joinedData.filter((r: any) =>
            candidateSet.has(normalizeId(r.receiver_id)) || candidateSet.has(normalizeId(r.to_user_id))
          );
        }
      } else {
        if (joinedErr) {
          console.warn("Supabase relation query failed, falling back to manual query:", joinedErr);
        }
        let fallbackQuery = supabase
          .from('referrals')
          .select('*')
          .order('created_at', { ascending: false });

        if (profile?.role === 'MASTER_ADMIN') {
          // fetch all
        } else if (filter === 'passed') {
          const orClause = candidateIds.flatMap(id => [`sender_id.eq.${id}`, `from_user_id.eq.${id}`]).join(',');
          fallbackQuery = fallbackQuery.or(orClause);
        } else {
          const orClause = candidateIds.flatMap(id => [`receiver_id.eq.${id}`, `to_user_id.eq.${id}`]).join(',');
          fallbackQuery = fallbackQuery.or(orClause);
        }

        const fallbackRes = await fallbackQuery;
        if (fallbackRes.error) {
          queryError = fallbackRes.error;
        } else {
          refRows = fallbackRes.data || [];
        }
      }

      if (queryError) {
        console.error("Supabase referrals query error:", queryError);
        setErrorMessage(`Database Error (${queryError.code || 'ERR'}): ${queryError.message || 'Failed to fetch referrals'}`);
        setReferrals([]);
        setLoading(false);
        return;
      }

      // Fetch users table for complete mapping

      // STEP 2 - VERIFY USERS TABLE: Fetch users table for complete mapping
      const { data: usersData, error: usersErr } = await supabase
        .from('users')
        .select('*');

      if (usersErr) {
        console.warn("Could not fetch users list for referral mapping:", usersErr);
      }

      const userMap = new Map<string, any>();
      if (usersData) {
        usersData.forEach(u => {
          if (u.id) userMap.set(String(u.id).trim().toLowerCase(), u);
          if (u.uid) userMap.set(String(u.uid).trim().toLowerCase(), u);
        });
      }

      const formattedList: Referral[] = [];

      for (const r of refRows) {
        if (isOfflineReferral(r)) {
          continue;
        }
        const senderIdRaw = r.sender_id || r.from_user_id || '';
        const receiverIdRaw = r.receiver_id || r.to_user_id || '';
        const senderKey = String(senderIdRaw).trim().toLowerCase();
        const receiverKey = String(receiverIdRaw).trim().toLowerCase();

        const senderUser = r.sender || userMap.get(senderKey);
        const receiverUser = r.receiver || userMap.get(receiverKey);

        // Admin Member must never appear as a sender or receiver
        if (isExcludedAdminMember(senderUser) || isExcludedAdminMember(receiverUser)) {
          continue;
        }

        const senderBaseName = senderUser ? getUserFullName(senderUser) : '';
        const senderFullName = senderUser
          ? (isDeletedOrArchivedUser(senderUser)
              ? (senderBaseName ? `${senderBaseName} (Unavailable)` : 'Unavailable Member')
              : (senderBaseName || 'Unavailable Member'))
          : 'Unavailable Member';
        const senderRoleFormatted = senderUser ? formatUserRoleOrPosition(senderUser) : '';
        const senderChapId = senderUser?.chapter_id || senderUser?.chapterId || '';
        const senderChapterName = senderChapId ? (chapterMap.get(String(senderChapId).trim().toLowerCase()) || '') : '';
        const senderCategoryName = senderUser ? getUserCategoryName(senderUser) : 'Business Owner';
        const senderPhotoUrl = senderUser ? (senderUser.photo_url || senderUser.photoURL || senderUser.avatar_url || senderUser.profile_photo || senderUser.image_url || '') : '';

        const receiverBaseName = receiverUser ? getUserFullName(receiverUser) : '';
        const receiverFullName = receiverUser
          ? (isDeletedOrArchivedUser(receiverUser)
              ? (receiverBaseName ? `${receiverBaseName} (Unavailable)` : 'Unavailable Member')
              : (receiverBaseName || 'Unavailable Member'))
          : 'Unavailable Member';
        const receiverRoleFormatted = receiverUser ? formatUserRoleOrPosition(receiverUser) : '';
        const receiverChapId = receiverUser?.chapter_id || receiverUser?.chapterId || '';
        const receiverChapterName = receiverChapId ? (chapterMap.get(String(receiverChapId).trim().toLowerCase()) || '') : '';
        const receiverCategoryName = receiverUser ? getUserCategoryName(receiverUser) : 'Business Owner';
        const receiverPhotoUrl = receiverUser ? (receiverUser.photo_url || receiverUser.photoURL || receiverUser.avatar_url || receiverUser.profile_photo || receiverUser.image_url || '') : '';

        formattedList.push({
          id: r.id,
          sender_id: senderIdRaw,
          receiver_id: receiverIdRaw,
          fromUserId: senderIdRaw,
          toUserId: receiverIdRaw,
          senderName: senderFullName,
          receiverName: receiverFullName,
          fromUserName: senderFullName,
          toUserName: receiverFullName,
          senderFullName,
          senderRole: senderRoleFormatted,
          senderChapter: senderChapterName,
          senderChapterId: senderChapId ? String(senderChapId) : '',
          senderCategory: senderCategoryName,
          senderPhoto: senderPhotoUrl,
          receiverFullName,
          receiverRole: receiverRoleFormatted,
          receiverChapter: receiverChapterName,
          receiverChapterId: receiverChapId ? String(receiverChapId) : '',
          receiverCategory: receiverCategoryName,
          receiverPhoto: receiverPhotoUrl,
          contactName: r.contact_name || r.customer_name || 'N/A',
          contactPhone: r.contact_phone || r.customer_mobile || 'N/A',
          requirement: r.business_requirement || r.requirement || 'N/A',
          status: r.status || 'Pending',
          createdAt: r.created_at || r.createdAt || new Date().toISOString(),
          updatedAt: r.updated_at || r.updatedAt || new Date().toISOString(),
          notes: r.notes || '',
          notConvertedReason: r.not_converted_reason || r.notConvertedReason || ''
        } as Referral);
      }

      setReferrals(deduplicateReferrals(formattedList));

      // Fetch thank you slips if any
      const { data: slips, error: slipsErr } = await supabase.from('thank_you_slips').select('*');
      if (slipsErr) {
        console.warn("Error fetching thank_you_slips in Referrals:", slipsErr);
      } else if (slips) {
        const mappedSlips = slips.map((s: any) => ({
          ...s,
          id: String(s.id),
          referralId: String(s.referral_id || s.referralId || ''),
          fromUserId: String(s.from_user_id || s.fromUserId || s.submitted_by || s.sender_id || s.senderId || '').trim(),
          toUserId: String(s.to_user_id || s.toUserId || s.receiver_id || s.receiverId || '').trim(),
          customerName: s.customer_name || s.customerName || s.contact_name || '',
          businessValue: Number(s.business_value ?? s.businessValue ?? s.amount ?? 0),
          notes: s.notes || s.thank_you_message || '',
          createdAt: s.created_at || s.createdAt || new Date().toISOString()
        }));
        setThankYouSlips(deduplicateSlips(mappedSlips));
      }

    } catch (err: any) {
      console.error("Error in fetchReferrals:", err);
      setErrorMessage(err?.message || "Failed to fetch referral data from database.");
    } finally {
      setLoading(false);
    }
  };

  // Fetch all active members from Supabase users table for referral recipient dropdown
  const loadAllMembers = async () => {
    try {
      const currentAuthId = profile?.id || profile?.uid || (await supabase.auth.getUser()).data?.user?.id;
      if (!currentAuthId) return;

      // 1. Fetch chapters mapping for chapter names
      const { data: chaptersData } = await supabase
        .from('chapters')
        .select('id, name, chapter_name');

      const cmap = new Map<string, string>();
      if (chaptersData) {
        chaptersData.forEach((c: any) => {
          const cName = c.chapter_name || c.name || '';
          if (c.id && cName) {
            cmap.set(String(c.id).trim().toLowerCase(), cName);
            cmap.set(String(c.id).trim(), cName);
          }
        });
      }

      // 2. Lookup current user
      let currentUserQuery = supabase.from('users').select('id, chapter_id, role');
      currentUserQuery = currentUserQuery.eq('id', currentAuthId);
      const { data: dbUserRecord } = await currentUserQuery.maybeSingle();

      const userChapId = dbUserRecord?.chapter_id || profile?.chapter_id || (profile as any)?.chapterId;
      if (userChapId) {
        setCurrentUserChapterId(String(userChapId));
      }

      const currentUserId = dbUserRecord?.id || profile?.id;
      const currentUserUid = profile?.uid;

      // 3. Query all users from Supabase users table
      let usersQuery = supabase.from('users').select('*');
      
      if (memberFilter === 'my_chapter') {
        if (profile?.role === 'MASTER_ADMIN') {
          // keep all
        } else if (userChapId) {
          usersQuery = usersQuery.eq('chapter_id', userChapId);
        } else {
          setAllMembers([]);
          setMembers([]);
          return;
        }
      }
      
      const { data: usersData, error } = await usersQuery;

      if (error) {
        console.error("Error fetching active members for referral dropdown:", error);
        return;
      }

      if (usersData) {
        const activeMembers = usersData
          .filter((m: any) => {
            // Exclude Admin Member and soft-deleted accounts
            if (isExcludedAdminMember(m)) return false;
            if (m.deleted === true || m.deleted === 'true') return false;

            // Exclude currently logged in user
            if (currentUserId && (String(m.id) === String(currentUserId) || String(m.uid) === String(currentUserId))) {
              return false;
            }
            if (currentUserUid && (String(m.id) === String(currentUserUid) || String(m.uid) === String(currentUserUid))) {
              return false;
            }

            // Status check
            const statusStr = (m.status || '').toUpperCase().trim();
            if (statusStr === 'INACTIVE' || statusStr === 'EXPIRED' || statusStr === 'SUSPENDED' || statusStr === 'DELETED' || String(m.membership_status || m.membershipStatus || '').toUpperCase().trim() === 'DELETED') {
              return false;
            }

            // Subscription status check
            const subStatusStr = (m.subscription_status || m.subscriptionStatus || '').toUpperCase().trim();
            if (subStatusStr === 'INACTIVE' || subStatusStr === 'EXPIRED') {
              return false;
            }

            // Subscription end date check (IST)
            const { endDateStr } = getSubscriptionDates(m);
            if (endDateStr && subStatusStr !== 'ACTIVE') {
              if (endDateStr < getTodayISTYMD()) {
                return false;
              }
            }

            return true;
          })
          .map((m: any) => {
            const fullName = getUserFullName(m) || m.name || m.full_name || 'Member';
            const pos = formatUserRoleOrPosition(m);
            const cat = getUserCategoryName(m);
            const phone = m.phone || m.contact_phone || m.mobile || m.phone_number || '';
            const rawChapId = m.chapter_id || m.chapterId || '';
            const cId = rawChapId ? String(rawChapId).trim().toLowerCase() : '';
            const chapterName = cId ? (cmap.get(cId) || m.chapter_name || m.chapterName || 'Chapter') : (m.chapter_name || m.chapterName || 'No Chapter');

            return {
              ...m,
              id: m.id,
              uid: m.uid || m.id,
              name: fullName,
              displayName: fullName,
              position: pos,
              category: cat,
              phone: phone,
              chapterId: rawChapId,
              chapter_id: rawChapId,
              chapterName: chapterName
            };
          });

        setAllMembers(activeMembers);
        setMembers(activeMembers as unknown as UserProfile[]);
      }
    } catch (err) {
      console.error("Failed to fetch active members for referral dropdown:", err);
    }
  };

  const currentUserRecord = useMemo(() => allMembers.find(m => m.uid === profile?.uid || m.id === profile?.uid), [allMembers, profile]);
  const effectiveUserChapterId = currentUserRecord?.chapter_id || currentUserChapterId || profile?.chapter_id || (profile as any)?.chapterId;

  const filteredMembers = useMemo(() => {
    if (memberFilter === 'my_chapter') {
      const myChapId = String(effectiveUserChapterId || '').trim();
      if (!myChapId) return [];
      
      return allMembers.filter(m => {
        const memberChapId = String(m.chapter_id || m.chapterId || '').trim();
        if (!memberChapId) return false;
        return memberChapId === myChapId;
      });
    }
    return allMembers;
  }, [allMembers, memberFilter, effectiveUserChapterId]);

  const searchableMembers = useMemo(() => {
    if (!memberSearchTerm.trim()) return filteredMembers;
    const query = memberSearchTerm.toLowerCase().trim();
    return filteredMembers.filter((m) => {
      const nameStr = (m.displayName || m.name || '').toLowerCase();
      const catStr = (m.category || '').toLowerCase();
      return nameStr.includes(query) || catStr.includes(query);
    });
  }, [filteredMembers, memberSearchTerm]);

  const allCount = allMembers.length;
  const myChapterCount = useMemo(() => {
    const myChapId = String(effectiveUserChapterId || '').trim();
    if (!myChapId) return 0;
    
    return allMembers.filter(m => {
      const memberChapId = String(m.chapter_id || m.chapterId || '').trim();
      if (!memberChapId) return false;
      return memberChapId === myChapId;
    }).length;
  }, [allMembers, effectiveUserChapterId]);

  const masterAdminMemberList = useMemo(() => {
    if (masterChapterFilter === 'ALL') {
      return allMembers;
    }
    return allMembers.filter(m => {
      const mChap = String(m.chapter_id || m.chapterId || '').trim().toLowerCase();
      return mChap === String(masterChapterFilter).trim().toLowerCase();
    });
  }, [allMembers, masterChapterFilter]);

  const filteredMasterReferrals = useMemo(() => {
    if (profile?.role !== 'MASTER_ADMIN') return referrals;

    return referrals.filter(ref => {
      // 1. Chapter Filter
      if (masterChapterFilter !== 'ALL') {
        const sChap = String(ref.senderChapterId || '').trim().toLowerCase();
        const rChap = String(ref.receiverChapterId || '').trim().toLowerCase();
        const targetChap = String(masterChapterFilter).trim().toLowerCase();

        if (sChap !== targetChap && rChap !== targetChap) {
          return false;
        }
      }

      // 2. Member Filter
      if (masterMemberFilter !== 'ALL') {
        const targetMem = String(masterMemberFilter).trim().toLowerCase();
        const sId = String(ref.sender_id || ref.fromUserId || '').trim().toLowerCase();
        const rId = String(ref.receiver_id || ref.toUserId || '').trim().toLowerCase();

        if (sId !== targetMem && rId !== targetMem) {
          return false;
        }
      }

      // 3. Status Filter
      if (masterStatusFilter !== 'ALL') {
        const s = String(ref.status || '').toUpperCase().trim();
        const ms = String(masterStatusFilter).toUpperCase().trim();

        if (ms === 'PENDING') {
          if (s !== 'PENDING' && s !== 'NEW') return false;
        } else if (ms === 'CONVERTED') {
          if (s !== 'COMPLETED' && s !== 'CONVERTED') return false;
        } else if (ms === 'REJECTED') {
          if (s !== 'REJECTED' && s !== 'NOT_CONVERTED' && s !== 'CLOSED') return false;
        } else if (ms === 'ACCEPTED') {
          if (s !== 'ACCEPTED' && s !== 'CONTACTED' && s !== 'IN_PROGRESS') return false;
        } else if (s !== ms) {
          return false;
        }
      }

      // 4. Start Date Filter (IST)
      if (masterStartDate) {
        const refStartDate = parseSafeDate(ref.createdAt);
        const { start: sDate } = getISTDayBounds(masterStartDate);
        if (refStartDate && refStartDate < sDate) return false;
      }

      // 5. End Date Filter (IST)
      if (masterEndDate) {
        const refEndDate = parseSafeDate(ref.createdAt);
        const { end: eDate } = getISTDayBounds(masterEndDate);
        if (refEndDate && refEndDate > eDate) return false;
      }

      return true;
    });
  }, [referrals, profile, masterChapterFilter, masterMemberFilter, masterStatusFilter, masterStartDate, masterEndDate]);

  useEffect(() => {
    if (!profile) return;

    fetchReferrals();
    loadAllMembers();

    // Subscribe to realtime changes on referrals table
    const channel = supabase
      .channel('referrals-db-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'referrals' },
        () => {
          fetchReferrals();
        }
      )
      .subscribe();

    const handleRefresh = () => {
      fetchReferrals();
    };
    window.addEventListener('dashboard-refresh', handleRefresh);

    return () => {
      supabase.removeChannel(channel);
      window.removeEventListener('dashboard-refresh', handleRefresh);
    };
  }, [profile, filter, memberFilter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || isSubmittingRef.current) return;

    const requiredFields = [
      { id: 'toUserId', value: formData.toUserId, name: 'Member' },
      { id: 'contactName', value: formData.contactName, name: 'Contact Name' },
      { id: 'contactPhone', value: formData.contactPhone, name: 'Contact Phone' },
      { id: 'requirement', value: formData.requirement, name: 'Requirement' }
    ];

    for (const field of requiredFields) {
      if (!field.value.trim()) {
        const el = document.getElementById(`referral-${field.id}`);
        if (el) {
          el.focus();
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('ring-2', 'ring-red-500', 'border-red-500');
          setTimeout(() => el.classList.remove('ring-2', 'ring-red-500', 'border-red-500'), 3000);
        }
        
        let validationMsg = `${field.name} is required.`;
        if (field.id === 'toUserId') {
          validationMsg = "Receiver not selected.";
        }
        setErrorMessage(validationMsg);
        showError(validationMsg);
        scrollToError();
        return;
      }
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const normalizedPhone = normalizePhoneNumber(formData.contactPhone);
      const currentAuthId = profile?.id || profile?.uid || (await supabase.auth.getUser()).data?.user?.id;

      if (!currentAuthId) {
        throw new Error("Missing sender_id: User is not authenticated.");
      }

      // STEP 4 - Sender: Use Logged in user's users.id
      let senderQuery = supabase.from('users').select('*');
      senderQuery = senderQuery.eq('id', currentAuthId);
      const { data: currentUserRecord, error: senderErr } = await senderQuery.maybeSingle();

      if (senderErr || !currentUserRecord) {
        console.error("Sender lookup error:", senderErr);
        throw new Error("The logged in user is invalid.");
      }

      const sender_id = currentUserRecord.id; // users.id
      let chapter_id = currentUserRecord.chapter_id || profile?.chapter_id || (profile as any)?.chapterId;

      const userRole = currentUserRecord.role || profile?.role;
      if (userRole === 'MASTER_ADMIN') {
        throw new Error("Master Admins cannot send referrals as they are not part of the business network.");
      }

      const selectedReceiverId = formData.toUserId || null;
      if (!selectedReceiverId) {
        throw new Error("The selected member is invalid.");
      }

      // STEP 3 - Before inserting: Run SELECT * FROM users WHERE id = receiver_id
      const { data: receiverRecord, error: receiverError } = await supabase
        .from('users')
        .select('*')
        .eq('id', selectedReceiverId)
        .maybeSingle();

      if (receiverError || !receiverRecord) {
        console.error("Receiver lookup error:", receiverError);
        throw new Error("The selected member is invalid.");
      }

      if (!chapter_id) {
        chapter_id = receiverRecord.chapter_id;
      }

      if (!chapter_id) {
        throw new Error("Missing chapter_id: Your account is not assigned to any chapter. Please contact your Chapter Admin.");
      }

      // STEP 7 - Debug logging
      console.log("Logged in user id:", sender_id);
      console.log("Selected member id:", selectedReceiverId);
      console.log("Sender lookup:", currentUserRecord);
      console.log("Receiver lookup:", receiverRecord);

      if (receiverError || !receiverRecord) {
        console.error("Receiver lookup error:", receiverError);
        throw new Error("The selected member is invalid.");
      }

      const receiver_id = receiverRecord.id; // users.id

      if (receiverRecord.role === 'MASTER_ADMIN') {
        throw new Error("Master Admins cannot receive referrals.");
      }

      if (idsMatch(sender_id, receiver_id)) {
        throw new Error("You cannot send a referral to yourself.");
      }

      const contact_name = formData.contactName ? formData.contactName.trim() : null;
      const contact_phone = normalizedPhone ? normalizedPhone.trim() : null;
      const business_requirement = formData.requirement ? formData.requirement.trim() : null;

      if (!contact_name) throw new Error("Missing contact_name (Customer Name)");
      if (!contact_phone) throw new Error("Missing contact_phone (Mobile Number)");
      if (!business_requirement) throw new Error("Missing business_requirement (Requirement)");

      // Duplicate referral prevention check
      const { data: existingRefs } = await supabase
        .from('referrals')
        .select('id, sender_id, from_user_id, receiver_id, to_user_id, contact_name, customer_name, contact_phone, customer_mobile, business_requirement, requirement, status, notes, created_at')
        .or(`sender_id.eq.${sender_id},from_user_id.eq.${sender_id}`);

      const duplicate = findDuplicateReferral(existingRefs || [], {
        senderId: String(sender_id),
        receiverId: String(receiver_id),
        contactName: contact_name,
        contactPhone: contact_phone,
        requirement: business_requirement,
        createdAt: new Date(),
      });

      if (duplicate) {
        throw new Error('This exact referral has already been passed to this member.');
      }

      // STEP 5 - Referral insert
      const newReferral = {
        sender_id: sender_id,
        receiver_id: receiver_id,
        chapter_id: chapter_id,
        from_user_id: sender_id,
        to_user_id: receiver_id,
        contact_name: contact_name,
        contact_phone: contact_phone,
        business_requirement: business_requirement,
        customer_name: contact_name,
        customer_mobile: contact_phone,
        requirement: business_requirement,
        notes: formData.notes ? formData.notes.trim() : '',
        status: 'Pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      const { error: insertError } = await supabase
        .from('referrals')
        .insert([newReferral]);

      if (insertError) {
        console.error("Referral Insert Error:", insertError);
        throw insertError;
      }

      try {
        await notificationService.sendNotification({
          userId: receiver_id,
          role: 'MEMBER',
          type: 'REFERRAL',
          title: 'Referral Received',
          message: `You received a new referral from ${profile?.name || currentUserRecord?.name || 'a member'} for ${contact_name}.`,
          relatedUserId: profile?.uid || profile?.id,
          link: '/referrals'
        });
      } catch (notifErr) {
        console.warn("Notification error:", notifErr);
      }

      // Requirement 6: Close modal, show success message, refresh list automatically
      setIsModalOpen(false);
      if (searchParams.has('to')) {
        const newParams = new URLSearchParams(searchParams);
        newParams.delete('to');
        setSearchParams(newParams, { replace: true });
      }
      setFormData({ toUserId: '', contactName: '', contactPhone: '', requirement: '', notes: '' });
      setSuccessMessage("Referral submitted successfully.");
      triggerSuccessToast("Referral submitted successfully.");
      setTimeout(() => setSuccessMessage(null), 4000);

      invalidateDocsCache('referrals');
      await fetchReferrals();
      window.dispatchEvent(new CustomEvent('referrals-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
    } catch (error: any) {
      console.error("Referral submission error:", error);
      const fullErrorMsg = error?.message || (typeof error === 'string' ? error : "Database error occurred.");
      setErrorMessage(fullErrorMsg);
      showError(fullErrorMsg);
      scrollToError();
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleThankYouSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !selectedReferral || isSubmitting) return;

    if (!thankYouData.businessValue || Number(thankYouData.businessValue) <= 0) {
      const msg = "Please enter a valid business value greater than 0.";
      setErrorMessage(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const currentUserId = String(profile.uid || profile.id);

      // Fetch exact referral record from database to obtain original sender & receiver IDs
      const { data: refRecord } = await supabase
        .from('referrals')
        .select('*')
        .eq('id', selectedReferral.id)
        .maybeSingle();

      const originalSenderId = refRecord?.sender_id || refRecord?.from_user_id || refRecord?.fromUserId || selectedReferral.sender_id || selectedReferral.fromUserId || (selectedReferral as any).from_user_id;
      const originalReceiverId = refRecord?.receiver_id || refRecord?.to_user_id || refRecord?.toUserId || selectedReferral.receiver_id || selectedReferral.toUserId || (selectedReferral as any).to_user_id;

      const userCandidateIds = Array.from(new Set([profile.id, profile.uid].filter(Boolean))).map(String);

      // Rule 1: Validate that ONLY the Referral Receiver (Member B) can submit
      if (userCandidateIds.length > 0 && !userCandidateIds.includes(String(originalReceiverId)) && String(currentUserId) !== String(originalReceiverId)) {
        throw new Error("Only the referral receiver can submit a Thank You Slip for this referral.");
      }

      // Rule 2: Prevent Duplicates - Check if a Thank You Slip already exists for this referral
      const { data: existingSlips } = await supabase
        .from('thank_you_slips')
        .select('*')
        .eq('referral_id', String(selectedReferral.id));

      if (existingSlips && existingSlips.length > 0) {
        throw new Error("A Thank You Slip has already been submitted for this referral.");
      }

      const targetReferrerId = String(originalSenderId);

      const cleanDbPayload = {
        referral_id: String(selectedReferral.id),
        sender_id: currentUserId,
        receiver_id: targetReferrerId,
        submitted_by: currentUserId,
        from_user_id: currentUserId,
        to_user_id: targetReferrerId,
        customer_name: selectedReferral.contactName || refRecord?.contact_name || refRecord?.customer_name || '',
        business_value: Number(thankYouData.businessValue),
        amount: Number(thankYouData.businessValue),
        chapter_id: refRecord?.chapter_id || selectedReferral.chapter_id || profile?.chapter_id || null,
        notes: thankYouData.notes || '',
        thank_you_message: thankYouData.notes || '',
        created_at: new Date().toISOString()
      };

      // Perform single direct Supabase insert
      const { error: directSlipErr } = await supabase.from('thank_you_slips').insert([cleanDbPayload]);
      if (directSlipErr) {
        if (directSlipErr.code === '23505' || directSlipErr.message?.toLowerCase().includes('unique') || directSlipErr.message?.toLowerCase().includes('duplicate')) {
          throw new Error("A Thank You Slip has already been submitted for this referral.");
        }
        throw new Error(directSlipErr.message || "Failed to submit Thank You Slip.");
      }

      const { error: updateErr } = await supabase
        .from('referrals')
        .update({ 
          status: 'Completed',
          updated_at: new Date().toISOString()
        })
        .eq('id', selectedReferral.id);

      if (updateErr) throw updateErr;

      try {
        await databaseService.update('referrals', selectedReferral.id, { status: 'Completed' });
      } catch (dbErr) {}

      // Send Notification to Referral Sender (Member A)
      if (targetReferrerId) {
        try {
          const receiverName = profile.name || (profile as any).displayName || 'a member';
          await notificationService.sendNotification({
            userId: targetReferrerId,
            type: 'THANKYOU',
            title: 'Thank You Slip Received',
            message: `You have received a Thank You Slip from ${receiverName}.`,
            link: '/thank-you-slips'
          });
        } catch (nErr) {
          console.warn("Notification error:", nErr);
        }
      }

      setSuccessMessage("Thank You Slip submitted successfully!");
      triggerSuccessToast("Thank You Slip submitted successfully!");
      setTimeout(() => setSuccessMessage(null), 3000);
      setIsThankYouModalOpen(false);
      setThankYouData({ businessValue: '', notes: '' });
      setSelectedReferral(null);
      invalidateDocsCache('thank_you_slips');
      invalidateDocsCache('referrals');
      window.dispatchEvent(new CustomEvent('slips-updated'));
      window.dispatchEvent(new CustomEvent('referrals-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      await fetchReferrals();
    } catch (error: any) {
      console.error("Error submitting thank you slip:", error);
      const errMsg = error?.message || "Failed to submit thank you slip.";
      setErrorMessage(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleNotConverted = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !selectedReferral || !notConvertedReason || isSubmitting) return;

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const { error: updateErr } = await supabase
        .from('referrals')
        .update({ 
          status: 'Rejected',
          not_converted_reason: notConvertedReason,
          updated_at: new Date().toISOString()
        })
        .eq('id', selectedReferral.id);

      if (updateErr) throw updateErr;

      const referrerId = selectedReferral.sender_id || selectedReferral.fromUserId || selectedReferral.from_user_id;
      if (referrerId) {
        try {
          await notificationService.sendNotification({
            userId: referrerId,
            type: 'REFERRAL',
            title: 'Referral Rejected',
            message: `Your referral for ${selectedReferral.contactName || selectedReferral.contact_name || 'your client'} was rejected / marked lost.`,
            link: '/referrals'
          });
        } catch (nErr) {
          console.warn("Notification error:", nErr);
        }
      }
      triggerSuccessToast("Referral marked as lost.");
      setTimeout(() => setSuccessMessage(null), 3000);
      setIsNotConvertedModalOpen(false);
      setNotConvertedReason('');
      setSelectedReferral(null);
      invalidateDocsCache('referrals');
      window.dispatchEvent(new CustomEvent('referrals-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      await fetchReferrals();
    } catch (error: any) {
      console.error("Error updating status:", error);
      const errMsg = error?.message || "Failed to update referral status.";
      setErrorMessage(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !selectedReferral || !updateStatusVal || isSubmitting) return;

    // Map 'Closed - Not Converted' to 'Rejected' and 'Converted to Business' to 'Completed' for consistency,
    // or we can use the exact strings. But we should respect the existing UI that handles 'Completed' and 'Rejected'.
    let dbStatus = updateStatusVal;
    if (updateStatusVal === 'Closed - Not Converted') dbStatus = 'Rejected';
    if (updateStatusVal === 'Converted to Business') dbStatus = 'Completed';

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const { error: updateErr } = await supabase
        .from('referrals')
        .update({ 
          status: dbStatus,
          updated_at: new Date().toISOString()
        })
        .eq('id', selectedReferral.id);

      if (updateErr) throw updateErr;
      invalidateDocsCache('referrals');
      window.dispatchEvent(new CustomEvent('referrals-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));

      const referrerId = selectedReferral.sender_id || selectedReferral.fromUserId || selectedReferral.from_user_id;
      if (referrerId) {
        let title = 'Referral Updated';
        let message = `The status of your referral for ${selectedReferral.contactName || selectedReferral.contact_name || 'your client'} was updated to: ${updateStatusVal}.`;
        
        if (dbStatus === 'Completed') {
          title = 'Referral Converted!';
          message = `Congratulations! Your referral for ${selectedReferral.contactName || selectedReferral.contact_name || 'your client'} was converted to business.`;
          
          // Notify the recipient as well
          const myId = profile.uid || profile.id;
          if (myId) {
            try {
              await notificationService.sendNotification({
                userId: myId,
                type: 'REFERRAL',
                title: 'Business Closed!',
                message: `Congratulations! You successfully converted the referral for ${selectedReferral.contactName || selectedReferral.contact_name || 'your client'} into business.`,
                link: '/referrals'
              });
            } catch (nErr) {}
          }
        }

        try {
          await notificationService.sendNotification({
            userId: referrerId,
            type: 'REFERRAL',
            title,
            message,
            link: '/referrals'
          });
        } catch (nErr) {
          console.warn("Notification error:", nErr);
        }
      }

      setSuccessMessage('Status updated successfully!');
      triggerSuccessToast('Status updated successfully!');
      setTimeout(() => setSuccessMessage(null), 3000);
      setIsUpdateStatusModalOpen(false);
      
      if (dbStatus === 'Completed') {
        setIsThankYouModalOpen(true);
      } else if (dbStatus === 'Rejected') {
        setIsNotConvertedModalOpen(true);
      } else {
        setSelectedReferral(null);
      }
      
      await fetchReferrals();
    } catch (error: any) {
      console.error("Error updating status:", error);
      const errMsg = error?.message || "Failed to update referral status.";
      setErrorMessage(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
  const isPending = profile?.membershipStatus === 'PENDING' && !isMasterAdmin;

  const formatDateSafely = (dateStr?: string) => {
    if (!dateStr) return '';
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return dateStr;
      return format(d, 'dd MMM yyyy, HH:mm');
    } catch {
      return dateStr;
    }
  };

  const buildReferralsExportPayload = (): ReportExportPayload => {
    const dataRows = isMasterAdmin ? filteredMasterReferrals : referrals;
    const activeFilters: { label: string; value: string }[] = [];

    if (isMasterAdmin) {
      if (masterStartDate) activeFilters.push({ label: 'Start Date', value: masterStartDate });
      if (masterEndDate) activeFilters.push({ label: 'End Date', value: masterEndDate });
      if (masterChapterFilter !== 'ALL') {
        const chapName = chaptersList.find((c) => c.id === masterChapterFilter)?.name || masterChapterFilter;
        activeFilters.push({ label: 'Chapter', value: chapName });
      }
      if (masterMemberFilter !== 'ALL') {
        const memName = masterAdminMemberList.find((m) => String(m.id || m.uid) === String(masterMemberFilter))?.name || masterMemberFilter;
        activeFilters.push({ label: 'Member', value: memName });
      }
      if (masterStatusFilter !== 'ALL') activeFilters.push({ label: 'Status', value: masterStatusFilter });
    } else {
      activeFilters.push({ label: 'Tab', value: filter === 'passed' ? 'Given Referrals' : 'Received Referrals' });
    }

    const convertedCount = dataRows.filter((r) => {
      const s = String(r.status || '').toUpperCase();
      return s === 'COMPLETED' || s === 'CONVERTED' || s === 'CONVERTED TO BUSINESS';
    }).length;
    const totalBusinessVal = dataRows.reduce((sum, r) => {
      const slip = thankYouSlips.find((s) => String(s.referralId || s.referral_id) === String(r.id));
      return sum + (slip ? resolveSlipAmount(slip, r) : 0);
    }, 0);

    return {
      fileName: isMasterAdmin ? 'all_referral_report' : `my_referrals_${filter === 'passed' ? 'given' : 'received'}`,
      title: isMasterAdmin
        ? 'All Referral Report'
        : `My Referrals (${filter === 'passed' ? 'Given' : 'Received'})`,
      subtitle: isMasterAdmin
        ? 'Organization-wide Referral Monitoring & Business Conversion Report'
        : 'Member Business Referral History',
      generatedBy: profile?.name || 'Member',
      filters: activeFilters,
      summary: [
        { label: 'Total Referrals', value: dataRows.length },
        { label: 'Converted', value: convertedCount },
        { label: 'Business Value', value: `₹${totalBusinessVal.toLocaleString('en-IN')}` },
      ],
      sections: [
        {
          title: isMasterAdmin ? 'Referral Records' : filter === 'passed' ? 'Referrals Given' : 'Referrals Received',
          columns: [
            { header: 'Referral ID', key: 'id' },
            { header: 'Date & Time', key: 'date' },
            { header: 'Given By', key: 'sender' },
            { header: 'Sender Category', key: 'senderCategory' },
            { header: 'Sender Chapter', key: 'senderChapter' },
            { header: 'Received By', key: 'receiver' },
            { header: 'Receiver Category', key: 'receiverCategory' },
            { header: 'Receiver Chapter', key: 'receiverChapter' },
            { header: 'Client / Contact', key: 'contactName' },
            { header: 'Contact Phone', key: 'contactPhone' },
            { header: 'Business Requirement', key: 'requirement' },
            { header: 'Status', key: 'status' },
            { header: 'Business Value (INR)', key: 'businessValue', align: 'right' },
          ],
          rows: dataRows.map((ref) => {
            const slip = thankYouSlips.find((s) => String(s.referralId || s.referral_id) === String(ref.id));
            const val = slip ? resolveSlipAmount(slip, ref) : 0;
            return {
              id: String(ref.id || ''),
              date: formatDateSafely(ref.createdAt) || 'N/A',
              sender: ref.senderFullName || ref.senderName || 'Member',
              senderCategory: (ref as any).senderCategory || 'Business Owner',
              senderChapter: (ref as any).senderChapter || 'N/A',
              receiver: ref.receiverFullName || ref.receiverName || 'Member',
              receiverCategory: (ref as any).receiverCategory || 'Business Owner',
              receiverChapter: (ref as any).receiverChapter || 'N/A',
              contactName: ref.contactName || 'N/A',
              contactPhone: ref.contactPhone || 'N/A',
              requirement: ref.requirement || 'N/A',
              status: (ref.status || 'Pending').replace(/_/g, ' '),
              businessValue: val > 0 ? `₹${val.toLocaleString('en-IN')}` : '-',
            };
          }),
        },
      ],
    };
  };

  return (
    <div className={cn("space-y-6 mx-auto pb-24 px-4 sm:px-0 py-6 md:py-8", isMasterAdmin ? "max-w-6xl" : "max-w-2xl")}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/5 pb-6 mb-6">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 bg-primary/10 text-primary rounded-[16px] flex items-center justify-center shrink-0 shadow-sm shadow-primary/5">
            {isMasterAdmin ? <FileText size={24} /> : <Users size={24} />}
          </div>
          <div>
            <h1 className="text-lg md:text-xl font-bold text-white tracking-tight uppercase">
              {isMasterAdmin ? 'All Referral Report' : 'My Referrals'}
            </h1>
            <p className="text-[10px] text-neutral-400 font-bold uppercase tracking-[0.12em] mt-0.5">
              {isMasterAdmin ? 'Organization-wide referral monitoring and analytics' : 'Pass and receive business opportunities'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <ReportExportMenu
            getPayload={buildReferralsExportPayload}
            label="Export"
            variant="dark"
            size="sm"
          />
          {!isPending && !isMasterAdmin && (
            <button
              onClick={() => setIsModalOpen(true)}
              className="flex items-center justify-center gap-2 h-11 px-5 bg-primary text-white rounded-[12px] text-xs font-bold uppercase tracking-wider transition-all active:scale-95 shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-primary/10 hover:bg-primary/90 shrink-0"
            >
              <Plus size={14} />
              <span>Pass Referral</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Messages */}
      {successMessage && (
        <motion.div 
          initial={{ opacity: 0, y: 50 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed bottom-24 right-4 left-4 z-[100] bg-emerald-500 text-white px-6 py-4 rounded-[16px] shadow-2xl flex items-center gap-3"
        >
          <CheckCircle2 size={24} />
          <span className="font-bold text-sm uppercase tracking-wider">{successMessage}</span>
        </motion.div>
      )}

      {errorMessage && (
        <motion.div 
          initial={{ opacity: 0, y: 50 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-red-500/10 border border-red-500/20 text-red-400 p-4 rounded-[16px] flex items-start gap-3"
        >
          <AlertCircle size={20} className="shrink-0 mt-0.5" />
          <span className="text-xs font-semibold leading-relaxed">{errorMessage}</span>
        </motion.div>
      )}

      {/* Role-Specific View: Master Admin Report Filters OR Member Tabs */}
      {isMasterAdmin ? (
        <div className="space-y-6">
          {/* Master Admin Report Filters */}
          <div className="bg-[#111827] p-5 rounded-[20px] border border-white/5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wider">
                <Filter size={16} className="text-primary" />
                <span>Report Filters</span>
              </div>
              {(masterStartDate || masterEndDate || masterChapterFilter !== 'ALL' || masterMemberFilter !== 'ALL' || masterStatusFilter !== 'ALL') && (
                <button
                  onClick={() => {
                    setMasterStartDate('');
                    setMasterEndDate('');
                    setMasterChapterFilter('ALL');
                    setMasterMemberFilter('ALL');
                    setMasterStatusFilter('ALL');
                  }}
                  className="flex items-center gap-1.5 text-[11px] font-bold text-primary hover:underline cursor-pointer"
                >
                  <RotateCcw size={12} />
                  <span>Reset Filters</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {/* Start Date */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Start Date</label>
                <input 
                  type="date"
                  value={masterStartDate}
                  onChange={(e) => setMasterStartDate(e.target.value)}
                  className="w-full h-10 bg-[#05070D] border border-white/10 rounded-[10px] px-3 text-xs text-white focus:outline-none focus:border-primary/50"
                />
              </div>

              {/* End Date */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">End Date</label>
                <input 
                  type="date"
                  value={masterEndDate}
                  onChange={(e) => setMasterEndDate(e.target.value)}
                  className="w-full h-10 bg-[#05070D] border border-white/10 rounded-[10px] px-3 text-xs text-white focus:outline-none focus:border-primary/50"
                />
              </div>

              {/* Chapter */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Chapter</label>
                <select
                  value={masterChapterFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setMasterChapterFilter(val);
                    setMasterMemberFilter('ALL');
                  }}
                  className="w-full h-10 bg-[#05070D] border border-white/10 rounded-[10px] px-3 text-xs text-white focus:outline-none focus:border-primary/50"
                >
                  <option value="ALL">All Chapters</option>
                  {chaptersList.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              {/* Member */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Member</label>
                <select
                  value={masterMemberFilter}
                  onChange={(e) => setMasterMemberFilter(e.target.value)}
                  className="w-full h-10 bg-[#05070D] border border-white/10 rounded-[10px] px-3 text-xs text-white focus:outline-none focus:border-primary/50"
                >
                  <option value="ALL">All Members</option>
                  {masterAdminMemberList.map(m => {
                    const cat = m.category || (m as any).business_category || 'No Category';
                    return (
                      <option key={m.id || m.uid} value={m.id || m.uid}>
                        {m.name || m.displayName} — Category: {cat} ({m.chapterName || 'No Chapter'})
                      </option>
                    );
                  })}
                </select>
              </div>

              {/* Status */}
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Status</label>
                <select
                  value={masterStatusFilter}
                  onChange={(e) => setMasterStatusFilter(e.target.value)}
                  className="w-full h-10 bg-[#05070D] border border-white/10 rounded-[10px] px-3 text-xs text-white focus:outline-none focus:border-primary/50"
                >
                  <option value="ALL">All Statuses</option>
                  <option value="PENDING">Pending / New</option>
                  <option value="CONVERTED">Converted to Business</option>
                  <option value="REJECTED">Closed - Not Converted</option>
                  <option value="ACCEPTED">Contacted / In Progress</option>
                </select>
              </div>
            </div>
          </div>

          {/* Summary Analytics Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-[#111827] p-4 rounded-[16px] border border-white/5">
              <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Total Referrals</p>
              <p className="text-xl font-black text-white mt-1">{filteredMasterReferrals.length}</p>
            </div>
            <div className="bg-[#111827] p-4 rounded-[16px] border border-emerald-500/20 bg-emerald-500/5">
              <p className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider">Converted</p>
              <p className="text-xl font-black text-emerald-400 mt-1">
                {filteredMasterReferrals.filter(r => r.status === 'Completed' || r.status === 'COMPLETED' || r.status === 'CONVERTED').length}
              </p>
            </div>
            <div className="bg-[#111827] p-4 rounded-[16px] border border-amber-500/20 bg-amber-500/5">
              <p className="text-[10px] font-bold text-amber-400 uppercase tracking-wider">Pending</p>
              <p className="text-xl font-black text-amber-400 mt-1">
                {filteredMasterReferrals.filter(r => r.status === 'Pending' || r.status === 'PENDING' || r.status === 'New').length}
              </p>
            </div>
            <div className="bg-[#111827] p-4 rounded-[16px] border border-primary/20 bg-primary/5">
              <p className="text-[10px] font-bold text-primary uppercase tracking-wider">Business Value</p>
              <p className="text-xl font-black text-white mt-1">
                ₹{filteredMasterReferrals.reduce((sum, r) => {
                  const slip = thankYouSlips.find(s => String(s.referralId || s.referral_id) === String(r.id));
                  return sum + (slip ? resolveSlipAmount(slip, r) : 0);
                }, 0).toLocaleString('en-IN')}
              </p>
            </div>
          </div>
        </div>
      ) : (
        /* Tabs for Members */
        <div className="bg-[#111827] p-4 rounded-[20px] border border-white/5 space-y-4">
          <div className="flex gap-2 p-1 bg-[#05070D] rounded-[12px]">
            <button
              onClick={() => setFilter('received')}
              className={cn(
                "flex-1 py-2 text-xs font-bold rounded-lg transition-all",
                filter === 'received' ? "bg-primary text-white shadow-sm" : "text-neutral-400 hover:bg-[#1C2538]"
              )}
            >
              Received
            </button>
            <button
              onClick={() => setFilter('passed')}
              className={cn(
                "flex-1 py-2 text-xs font-bold rounded-lg transition-all",
                filter === 'passed' ? "bg-primary text-white shadow-sm" : "text-neutral-400 hover:bg-[#1C2538]"
              )}
            >
              Given
            </button>
          </div>
        </div>
      )}

      {isPending && (
        <div className="p-4 bg-amber-950/20 border border-amber-900/30 rounded-[14px] flex items-center gap-3 text-amber-400">
          <AlertCircle size={20} className="text-amber-500 shrink-0" />
          <p className="text-[11px] font-bold leading-tight">
            Membership <span className="text-amber-500 uppercase">Pending</span>. You can pass referrals once approved.
          </p>
        </div>
      )}

      {/* Referral List / Report Table */}
      <div className="space-y-3">
        {loading ? (
          <div className="py-12 text-center bg-[#111827] rounded-[20px] border border-white/5">
            <div className="w-10 h-10 border-3 border-primary/20 border-t-primary rounded-full animate-spin mx-auto mb-3" />
            <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Loading Referrals...</p>
          </div>
        ) : isMasterAdmin ? (
          /* Master Admin Table View */
          filteredMasterReferrals.length > 0 ? (
            <div className="bg-[#111827] rounded-[20px] border border-white/5 overflow-hidden">
              <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left border-collapse min-w-[1000px]">
                  <thead>
                    <tr className="border-b border-white/10 bg-[#05070D]/50 text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                      <th className="p-4">Date & ID</th>
                      <th className="p-4">Referred By</th>
                      <th className="p-4">Referred To</th>
                      <th className="p-4">Contact & Requirement</th>
                      <th className="p-4 text-center">Status</th>
                      <th className="p-4 text-right">Business Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-xs text-neutral-300">
                    {filteredMasterReferrals.map((ref) => {
                      const slip = thankYouSlips.find(s => String(s.referralId || s.referral_id) === String(ref.id));
                      return (
                        <tr 
                          key={ref.id}
                          onClick={() => {
                            setSelectedReferral(ref);
                            setIsDetailModalOpen(true);
                          }}
                          className="hover:bg-white/[0.02] cursor-pointer transition-colors"
                        >
                          <td className="p-4 align-top whitespace-nowrap">
                            <p className="text-white font-bold text-xs">{formatDateSafely(ref.createdAt)}</p>
                            <p className="text-[10px] text-neutral-500 font-mono mt-0.5">#{String(ref.id).slice(0, 8)}</p>
                          </td>
                          <td className="p-4 align-top">
                            <p className="font-bold text-white">{ref.senderName}</p>
                            <p className="text-[11px] font-semibold text-primary">{ref.senderCategory || 'Business Owner'}</p>
                            <p className="text-[10px] text-neutral-400">{ref.senderChapter || 'N/A'}</p>
                          </td>
                          <td className="p-4 align-top">
                            <p className="font-bold text-white">{ref.receiverName}</p>
                            <p className="text-[11px] font-semibold text-primary">{ref.receiverCategory || 'Business Owner'}</p>
                            <p className="text-[10px] text-neutral-400">{ref.receiverChapter || 'N/A'}</p>
                          </td>
                          <td className="p-4 align-top max-w-xs">
                            <div className="flex items-center gap-2">
                              <p className="font-semibold text-white truncate">{ref.contactName} {ref.contactPhone ? `(${ref.contactPhone})` : ''}</p>
                              {ref.contactPhone && (
                                <a href={`tel:${ref.contactPhone}`} className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center hover:bg-primary hover:text-white transition-colors shrink-0" title="Call">
                                  <PhoneCall size={12} />
                                </a>
                              )}
                            </div>
                            <p className="text-[11px] text-neutral-400 line-clamp-1 mt-0.5">{ref.requirement}</p>
                          </td>
                          <td className="p-4 align-top text-center whitespace-nowrap">
                            <span className={cn(
                              "inline-block text-[9px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-full",
                              (ref.status === 'Pending' || ref.status === 'PENDING') && "text-amber-400 bg-amber-500/10 border border-amber-500/20",
                              (ref.status === 'Completed' || ref.status === 'COMPLETED' || ref.status === 'CONVERTED') && "text-emerald-400 bg-emerald-500/10 border border-emerald-500/20",
                              (ref.status === 'Rejected' || ref.status === 'NOT_CONVERTED') && "text-red-400 bg-red-500/10 border border-red-500/20",
                              (ref.status === 'Accepted' || ref.status === 'CONTACTED') && "text-blue-400 bg-blue-500/10 border border-blue-500/20"
                            )}>
                              {ref.status.replace('_', ' ')}
                            </span>
                          </td>
                          <td className="p-4 align-top text-right whitespace-nowrap font-bold text-white">
                            {slip ? `₹${resolveSlipAmount(slip, ref).toLocaleString('en-IN')}` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="py-20 text-center bg-[#111827] rounded-[20px] border border-dashed border-white/5">
              <FileText size={40} className="mx-auto text-neutral-500 mb-3" />
              <h3 className="text-sm font-bold text-white">No referrals found</h3>
              <p className="text-xs text-neutral-400 mt-1">No organization referrals match the selected filters.</p>
            </div>
          )
        ) : referrals.length > 0 ? (
          referrals.map((ref, i) => {
            const fromLower = String(ref.fromUserId || '').trim().toLowerCase();
            const isSender = filter === 'passed' || (fromLower !== '' && (fromLower === String(profile?.id || '').trim().toLowerCase() || fromLower === String(profile?.uid || '').trim().toLowerCase()));
            const referredByName = ref.senderFullName || ref.senderName || 'Unavailable Member';
            const referredToName = ref.receiverFullName || ref.receiverName || 'Unavailable Member';
            const otherMemberName = isSender ? referredToName : referredByName;
            const otherMemberCategory = isSender ? (ref.receiverCategory || 'Business Owner') : (ref.senderCategory || 'Business Owner');
            const statusLabel = (ref.status || 'Pending').replace('_', ' ');

            return (
              <motion.div
                key={ref.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.03 }}
                onClick={() => {
                  setSelectedReferral(ref);
                  setIsDetailModalOpen(true);
                }}
                className={cn(
                  "bg-[#111827] px-4 sm:px-5 py-3.5 rounded-[16px] border transition-all duration-200 cursor-pointer flex items-center justify-between gap-3 hover:bg-[#151C2E] group shadow-sm",
                  (ref.status === 'PENDING' || ref.status === 'Pending') && filter === 'received' ? "border-amber-900/30 bg-amber-950/10" : "border-white/5"
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8.5 h-8.5 rounded-full bg-[#151C2E] group-hover:bg-primary/20 border border-white/5 flex items-center justify-center shrink-0 transition-colors">
                    <ArrowRightLeft size={15} className="text-primary" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs sm:text-sm font-bold text-white tracking-tight truncate group-hover:text-primary transition-colors">
                      {otherMemberName}
                    </h4>
                    <p className="text-[11px] text-neutral-300 font-semibold mt-0.5 truncate">
                      Referred By: <span className="text-white">{referredByName}</span> &bull; Referred To: <span className="text-white">{referredToName}</span>
                    </p>
                    <p className="text-[10px] text-neutral-400 font-medium mt-0.5 truncate">
                      {formatDateSafely(ref.createdAt)} &bull; {ref.requirement && ref.requirement !== 'N/A' ? ref.requirement : `Client: ${ref.contactName || 'Referral Contact'}`} &bull; <span className="text-primary font-semibold">{otherMemberCategory}</span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {getCandidateUserIds(profile).map((id) => id.toLowerCase()).includes(normalizeId(ref.fromUserId || (ref as any).sender_id || (ref as any).from_user_id)) && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingReferral(ref);
                      }}
                      className="p-2 rounded-lg bg-white/[0.04] hover:bg-primary/20 border border-white/5 hover:border-primary/40 text-neutral-300 hover:text-primary transition-colors active:scale-95"
                      title="Edit Referral"
                      aria-label="Edit Referral"
                    >
                      <Pencil size={13} />
                    </button>
                  )}
                  <span className={cn(
                    "px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border shrink-0",
                    (ref.status === 'Pending' || ref.status === 'PENDING') && "text-amber-400 bg-amber-500/10 border border-amber-500/20",
                    (ref.status === 'Completed' || ref.status === 'COMPLETED' || ref.status === 'CONVERTED') && "text-emerald-400 bg-emerald-500/10 border border-emerald-500/20",
                    (ref.status === 'Rejected' || ref.status === 'NOT_CONVERTED') && "text-red-400 bg-red-500/10 border border-red-500/20",
                    (ref.status === 'Accepted' || ref.status === 'CONTACTED') && "text-blue-400 bg-blue-500/10 border border-blue-500/20"
                  )}>
                    {statusLabel}
                  </span>
                </div>
              </motion.div>
            );
          })
        ) : (
          <div className="py-20 text-center bg-[#111827] rounded-[14px] border border-dashed border-white/5">
            <Share2 size={40} className="mx-auto text-neutral-500 mb-3" />
            <h3 className="text-sm font-bold text-white">No referrals yet.</h3>
            <p className="text-xs text-neutral-400 mt-1">Your business referrals will appear here.</p>
          </div>
        )}
      </div>

      {/* Pass Referral Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          if (searchParams.has('to')) {
            const newParams = new URLSearchParams(searchParams);
            newParams.delete('to');
            setSearchParams(newParams, { replace: true });
          }
        }}
        title="Pass a New Referral"
      >
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Member Filter */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest">
              Filter Members
            </label>
            <div className="grid grid-cols-2 gap-2 bg-[#111827] p-1.5 rounded-xl border border-white/5">
              <button
                type="button"
                onClick={() => setMemberFilter('all')}
                className={cn(
                  "py-2.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-2",
                  memberFilter === 'all'
                    ? "bg-primary text-white shadow-md shadow-primary/20"
                    : "text-neutral-400 hover:text-white"
                )}
              >
                <Users size={14} />
                All Members ({allCount})
              </button>
              <button
                type="button"
                onClick={() => setMemberFilter('my_chapter')}
                className={cn(
                  "py-2.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-2",
                  memberFilter === 'my_chapter'
                    ? "bg-primary text-white shadow-md shadow-primary/20"
                    : "text-neutral-400 hover:text-white"
                )}
              >
                <Building2 size={14} />
                My Chapter ({myChapterCount})
              </button>
            </div>
          </div>

          {/* Member Selection Dropdown */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-bold text-neutral-300 uppercase tracking-wider">Select Member</label>
              <span className="text-xs text-neutral-400 font-semibold">{filteredMembers.length} active member(s)</span>
            </div>
            <div className="relative" ref={memberDropdownRef}>
              <button
                type="button"
                id="referral-toUserId"
                disabled={!!searchParams.get('to')}
                onClick={() => {
                  if (!searchParams.get('to')) {
                    setIsMemberDropdownOpen(prev => !prev);
                  }
                }}
                aria-haspopup="listbox"
                aria-expanded={isMemberDropdownOpen}
                className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white rounded-[12px] focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all text-sm font-medium disabled:opacity-75 disabled:cursor-not-allowed flex items-center justify-between text-left cursor-pointer"
              >
                <span className={cn("truncate pr-2", !formData.toUserId && "text-neutral-400")}>
                  {(() => {
                    if (!formData.toUserId) return 'Choose a member...';
                    const sel = filteredMembers.find(m => String(m.id) === String(formData.toUserId)) || allMembers.find(m => String(m.id) === String(formData.toUserId));
                    if (!sel) return 'Choose a member...';
                    const nameStr = sel.displayName || sel.name || 'Member';
                    const catStr = sel.category ? ` — Category: ${sel.category}` : '';
                    const posStr = sel.position ? ` (${sel.position})` : '';
                    const chapterStr = sel.chapterName ? ` • ${sel.chapterName}` : '';
                    return `${nameStr}${catStr}${posStr}${chapterStr}`;
                  })()}
                </span>
                <ChevronDown
                  size={16}
                  className={cn(
                    "shrink-0 text-neutral-400 transition-transform duration-200",
                    isMemberDropdownOpen && "rotate-180 text-primary"
                  )}
                />
              </button>

              {isMemberDropdownOpen && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-[#151C2E] border border-white/10 rounded-[12px] shadow-2xl overflow-hidden animate-in fade-in duration-150">
                  <div className="p-2.5 border-b border-white/10 bg-[#111827]">
                    <div className="relative flex items-center">
                      <Search size={15} className="absolute left-3 text-neutral-400 pointer-events-none" />
                      <input
                        ref={memberSearchInputRef}
                        type="text"
                        value={memberSearchTerm}
                        onChange={(e) => setMemberSearchTerm(e.target.value)}
                        placeholder="Search member by name or category..."
                        className="w-full h-9 pl-9 pr-8 text-xs font-medium rounded-lg bg-[#151C2E] border border-white/10 text-white placeholder-neutral-400 focus:outline-none focus:border-primary transition-all"
                      />
                      {memberSearchTerm && (
                        <button
                          type="button"
                          onClick={() => {
                            setMemberSearchTerm('');
                            memberSearchInputRef.current?.focus();
                          }}
                          className="absolute right-2.5 p-0.5 rounded-full text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-60 overflow-y-auto p-1.5 space-y-0.5 custom-scrollbar bg-[#111827]">
                    {!memberSearchTerm.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          setFormData({ ...formData, toUserId: '' });
                          setIsMemberDropdownOpen(false);
                        }}
                        className={cn(
                          "w-full text-left px-3 py-2 text-xs font-medium rounded-lg flex items-center justify-between transition-colors cursor-pointer",
                          !formData.toUserId ? "bg-primary/20 text-primary font-bold" : "text-neutral-400 hover:bg-white/5 hover:text-white"
                        )}
                      >
                        <span>Choose a member...</span>
                        {!formData.toUserId && <Check size={14} className="shrink-0 text-primary" />}
                      </button>
                    )}

                    {searchableMembers.length > 0 ? (
                      searchableMembers.map((m) => {
                        const nameStr = m.displayName || m.name || 'Member';
                        const catStr = m.category ? ` — Category: ${m.category}` : '';
                        const posStr = m.position ? ` (${m.position})` : '';
                        const chapterStr = m.chapterName ? ` • ${m.chapterName}` : '';
                        const isSelected = String(formData.toUserId) === String(m.id);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setFormData({ ...formData, toUserId: m.id });
                              setIsMemberDropdownOpen(false);
                            }}
                            className={cn(
                              "w-full text-left px-3 py-2.5 text-xs font-medium rounded-lg flex items-center justify-between gap-2 transition-colors cursor-pointer",
                              isSelected
                                ? "bg-primary/20 text-primary font-bold"
                                : "text-white hover:bg-[#151C2E]"
                            )}
                          >
                            <span className="truncate">
                              {nameStr}{catStr}{posStr}{chapterStr}
                            </span>
                            {isSelected && <Check size={14} className="shrink-0 text-primary" />}
                          </button>
                        );
                      })
                    ) : (
                      <div className="py-6 text-center text-xs font-medium text-neutral-400">
                        No members found matching "{memberSearchTerm}"
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
            {formData.toUserId && (() => {
              const sel = filteredMembers.find(m => String(m.id) === String(formData.toUserId)) || allMembers.find(m => String(m.id) === String(formData.toUserId));
              if (!sel) return null;
              return (
                <div className="p-3 bg-[#111827] rounded-[12px] border border-white/10 mt-2">
                  <p className="text-sm font-bold text-white leading-tight">{sel.displayName || sel.name}</p>
                  <p className="text-xs font-semibold text-primary mt-0.5">{sel.category || 'Business Owner'}</p>
                  {sel.position && (
                    <p className="text-[10px] font-medium text-neutral-400 mt-0.5">{sel.position}</p>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-bold text-neutral-300 uppercase tracking-wider">Contact Name</label>
              <input
                id="referral-contactName"
                required
                type="text"
                value={formData.contactName}
                onChange={(e) => setFormData({ ...formData, contactName: e.target.value })}
                placeholder="Who are you referring?"
                className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white placeholder-neutral-500 rounded-[12px] focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-bold text-neutral-300 uppercase tracking-wider">Contact Phone</label>
              <div className="relative">
                <input
                  id="referral-contactPhone"
                  required
                  type="tel"
                  value={formData.contactPhone}
                  onChange={(e) => setFormData({ ...formData, contactPhone: e.target.value })}
                  placeholder="Phone number"
                  className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white placeholder-neutral-500 rounded-[12px] focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-bold text-neutral-300 uppercase tracking-wider">Business Requirement</label>
            <textarea
              id="referral-requirement"
              required
              value={formData.requirement}
              onChange={(e) => setFormData({ ...formData, requirement: e.target.value })}
              placeholder="What does the contact need?"
              rows={3}
              className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white placeholder-neutral-500 rounded-[12px] focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all resize-none"
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-bold text-neutral-300 uppercase tracking-wider">Additional Notes (Optional)</label>
            <input
              type="text"
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              placeholder="Any extra info for the member?"
              className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white placeholder-neutral-500 rounded-[12px] focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all"
            />
          </div>

          <div className="pt-4">
            <button
              type="submit"
              disabled={isSubmitting}
              className={cn(
                "w-full py-4 bg-primary text-white rounded-[12px] font-bold hover:bg-red-700 transition-all shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-red-500/20 active:scale-[0.98] flex items-center justify-center gap-2",
                isSubmitting && "opacity-70 cursor-not-allowed"
              )}
            >
              {isSubmitting ? (
                <>
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Submitting...
                </>
              ) : (
                "Submit Referral"
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Thank You Modal */}
      <Modal
        isOpen={isThankYouModalOpen}
        onClose={() => setIsThankYouModalOpen(false)}
        title="Submit Thank You Slip"
      >
        <form onSubmit={handleThankYouSubmit} className="space-y-6">
          <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5">
            <p className="text-xs text-neutral-400 uppercase font-bold tracking-widest mb-1">Referral From</p>
            <p className="text-sm font-bold text-white">
              {selectedReferral?.senderName}
            </p>
            <p className="text-xs text-neutral-400 mt-2">For: {selectedReferral?.contactName}</p>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-bold text-neutral-300 uppercase tracking-wider">Business Value (₹)</label>
            <input
              required
              type="number"
              value={thankYouData.businessValue}
              onChange={(e) => setThankYouData({ ...thankYouData, businessValue: e.target.value })}
              placeholder="Enter amount in INR"
              className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white placeholder-neutral-500 rounded-[12px] focus:ring-2 focus:ring-red-500 focus:border-transparent outline-none transition-all"
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-bold text-neutral-300 uppercase tracking-wider">Notes (Optional)</label>
            <textarea
              value={thankYouData.notes}
              onChange={(e) => setThankYouData({ ...thankYouData, notes: e.target.value })}
              placeholder="Add a thank you note..."
              rows={3}
              className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white placeholder-neutral-500 rounded-[12px] focus:ring-2 focus:ring-red-500 focus:border-transparent outline-none transition-all resize-none"
            />
          </div>

          <div className="flex gap-3 sticky bottom-0 bg-[#111827] pt-3 pb-2 sm:pb-1 -mx-4 px-4 sm:-mx-6 sm:px-6 border-t border-white/5 shadow-xl z-10 mt-6">
            <button
              type="button"
              onClick={() => {
                setIsThankYouModalOpen(false);
                setIsDetailModalOpen(true);
              }}
              disabled={isSubmitting}
              className="flex-1 px-4 sm:px-6 py-3.5 sm:py-4 border border-white/10 text-neutral-400 rounded-xl sm:rounded-[12px] font-bold uppercase tracking-widest text-[10px] sm:text-xs hover:bg-[#1C2538] transition-all disabled:opacity-50 cursor-pointer"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className={cn(
                "flex-2 py-3.5 sm:py-4 bg-red-600 text-white rounded-xl sm:rounded-[12px] font-bold hover:bg-red-700 transition-all shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-red-500/20 flex items-center justify-center gap-2 text-xs uppercase tracking-widest cursor-pointer",
                isSubmitting && "opacity-70 cursor-not-allowed"
              )}
            >
              {isSubmitting ? (
                <>
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Submitting...
                </>
              ) : (
                "Submit Thank You Slip"
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Not Converted Modal */}
      <Modal
        isOpen={isNotConvertedModalOpen}
        onClose={() => {
          setIsNotConvertedModalOpen(false);
          setSelectedReferral(null);
          setNotConvertedReason('');
        }}
        title="Reason for Not Converted"
      >
        <form onSubmit={handleNotConverted} className="space-y-6">
          <div className="space-y-4">
            <div className="p-4 bg-red-950/20 rounded-[16px] border border-red-900/30">
              <p className="text-[10px] font-bold text-red-400 uppercase tracking-widest mb-1">Referral Details</p>
              <p className="text-sm font-bold text-white">{selectedReferral?.contactName}</p>
              <p className="text-xs text-neutral-400">{selectedReferral?.requirement}</p>
            </div>

            <div className="space-y-2">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest ml-1">
                Select Reason
              </label>
              <select
                required
                value={notConvertedReason}
                onChange={(e) => setNotConvertedReason(e.target.value)}
                className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white rounded-[12px] focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all text-sm font-medium"
              >
                <option value="" className="bg-[#111827] text-white">Choose a reason...</option>
                <option value="Price Related" className="bg-[#111827] text-white">Price Related</option>
                <option value="Material / Product Not Available" className="bg-[#111827] text-white">Material / Product Not Available</option>
                <option value="Requirement Not Available" className="bg-[#111827] text-white">Requirement Not Available</option>
                <option value="Customer Not Interested" className="bg-[#111827] text-white">Customer Not Interested</option>
                <option value="Other" className="bg-[#111827] text-white">Other</option>
              </select>
            </div>
          </div>

          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                setIsNotConvertedModalOpen(false);
                setIsDetailModalOpen(true);
              }}
              disabled={isSubmitting}
              className="flex-1 px-6 py-3 border border-white/10 text-neutral-400 rounded-[12px] font-bold uppercase tracking-widest text-[10px] hover:bg-[#1C2538] transition-all disabled:opacity-50"
            >
              Back
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className={cn(
                "flex-1 px-6 py-3 bg-red-600 text-white rounded-[12px] font-bold uppercase tracking-widest text-[10px] hover:bg-red-700 transition-all shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-red-200 flex items-center justify-center gap-2",
                isSubmitting && "opacity-70 cursor-not-allowed"
              )}
            >
              {isSubmitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Submitting...
                </>
              ) : (
                "Submit"
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Update Status Modal */}
      <Modal
        isOpen={isUpdateStatusModalOpen}
        onClose={() => {
          setIsUpdateStatusModalOpen(false);
          setSelectedReferral(null);
          setUpdateStatusVal('');
        }}
        title="Update Referral Status"
      >
        <form onSubmit={handleUpdateStatus} className="space-y-6">
          <div className="space-y-4">
            <div className="p-4 bg-primary/10 rounded-[16px] border border-primary/20">
              <p className="text-[10px] font-bold text-primary uppercase tracking-widest mb-1">Referral Details</p>
              <p className="text-sm font-bold text-white">{selectedReferral?.contactName}</p>
              <p className="text-xs text-neutral-400">{selectedReferral?.requirement}</p>
            </div>

            <div className="space-y-2">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest ml-1">
                Select Status
              </label>
              <select
                required
                value={updateStatusVal}
                onChange={(e) => setUpdateStatusVal(e.target.value)}
                className="w-full px-4 py-3 bg-[#151C2E] border border-white/5 text-white rounded-[12px] focus:ring-2 focus:ring-primary focus:border-transparent outline-none transition-all text-sm font-medium"
              >
                <option value="New" className="bg-[#111827] text-white">New</option>
                <option value="Contacted" className="bg-[#111827] text-white">Contacted</option>
                <option value="Meeting Scheduled" className="bg-[#111827] text-white">Meeting Scheduled</option>
                <option value="In Progress" className="bg-[#111827] text-white">In Progress</option>
                <option value="Converted to Business" className="bg-[#111827] text-white">Converted to Business</option>
                <option value="Closed - Not Converted" className="bg-[#111827] text-white">Closed - Not Converted</option>
              </select>
            </div>
          </div>

          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                setIsUpdateStatusModalOpen(false);
                setSelectedReferral(null);
              }}
              disabled={isSubmitting}
              className="flex-1 px-6 py-3 border border-white/10 text-neutral-400 rounded-[12px] font-bold uppercase tracking-widest text-[10px] hover:bg-[#1C2538] transition-all disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="flex-1 px-6 py-3 bg-gradient-to-r from-primary to-secondary text-white rounded-[12px] font-bold uppercase tracking-widest text-[10px] hover:opacity-90 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isSubmitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Updating...
                </>
              ) : (
                "Update Status"
              )}
            </button>
          </div>
        </form>
      </Modal>

      {/* Referral Detail Modal */}
      <Modal
        isOpen={isDetailModalOpen}
        onClose={() => {
          setIsDetailModalOpen(false);
          setSelectedReferral(null);
        }}
        title="Referral Details"
      >
        {selectedReferral && (
          <div className="space-y-6">
            <div className="space-y-4">
              <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                  <div className="p-3 bg-[#111827] rounded-[12px] border border-white/5 space-y-2">
                    <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">
                      Referred By
                    </p>
                    <div className="flex items-center gap-2.5">
                      {selectedReferral.senderPhoto ? (
                        <img 
                          src={selectedReferral.senderPhoto} 
                          alt={selectedReferral.senderFullName || 'Referred By'} 
                          className="w-9 h-9 rounded-full object-cover border border-white/10 shrink-0" 
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-primary/20 text-primary text-xs font-bold flex items-center justify-center shrink-0">
                          {(selectedReferral.senderFullName || 'U').charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white leading-tight truncate">
                          {selectedReferral.senderFullName || selectedReferral.senderName || 'Unavailable Member'}
                        </p>
                        <p className="text-xs font-semibold text-primary truncate">
                          {selectedReferral.senderCategory || 'Business Owner'}
                        </p>
                        {selectedReferral.senderRole && (
                          <p className="text-[10px] font-medium text-neutral-400">
                            {selectedReferral.senderRole}
                          </p>
                        )}
                      </div>
                    </div>
                    {selectedReferral.senderChapter && (
                      <p className="text-[11px] font-medium text-neutral-400">
                        Chapter: <span className="text-neutral-300">{selectedReferral.senderChapter}</span>
                      </p>
                    )}
                  </div>

                  <div className="p-3 bg-[#111827] rounded-[12px] border border-white/5 space-y-2">
                    <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">
                      Referred To
                    </p>
                    <div className="flex items-center gap-2.5">
                      {selectedReferral.receiverPhoto ? (
                        <img 
                          src={selectedReferral.receiverPhoto} 
                          alt={selectedReferral.receiverFullName || 'Referred To'} 
                          className="w-9 h-9 rounded-full object-cover border border-white/10 shrink-0" 
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-primary/20 text-primary text-xs font-bold flex items-center justify-center shrink-0">
                          {(selectedReferral.receiverFullName || 'U').charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-white leading-tight truncate">
                          {selectedReferral.receiverFullName || selectedReferral.receiverName || 'Unavailable Member'}
                        </p>
                        <p className="text-xs font-semibold text-primary truncate">
                          {selectedReferral.receiverCategory || 'Business Owner'}
                        </p>
                        {selectedReferral.receiverRole && (
                          <p className="text-[10px] font-medium text-neutral-400">
                            {selectedReferral.receiverRole}
                          </p>
                        )}
                      </div>
                    </div>
                    {selectedReferral.receiverChapter && (
                      <p className="text-[11px] font-medium text-neutral-400">
                        Chapter: <span className="text-neutral-300">{selectedReferral.receiverChapter}</span>
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-3 pt-3 border-t border-white/5">
                  <div className="flex justify-between items-start gap-3">
                    <div>
                      <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest mb-1">Contact Details</p>
                      <p className="text-sm font-bold text-white">{selectedReferral.contactName}</p>
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-medium text-neutral-400">{selectedReferral.contactPhone}</p>
                        {selectedReferral.contactPhone && (
                          <a href={`tel:${selectedReferral.contactPhone}`} className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center hover:bg-primary hover:text-white transition-colors" title="Call">
                            <PhoneCall size={10} />
                          </a>
                        )}
                      </div>
                    </div>
                    <div className="text-right space-y-1">
                      <div>
                        <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Date</p>
                        <p className="text-xs font-bold text-neutral-300">{formatDateSafely(selectedReferral.createdAt)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Status</p>
                        <span className="inline-block text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-white">
                          {(selectedReferral.status || 'Pending').replace('_', ' ')}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div>
                    <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest mb-1">Description</p>
                    <p className="text-sm font-medium text-white leading-relaxed">{selectedReferral.requirement}</p>
                  </div>

                  {selectedReferral.notes && (
                    <div>
                      <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest mb-1">Notes</p>
                      <p className="text-sm font-medium text-white leading-relaxed italic">"{selectedReferral.notes}"</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Status Specific Info */}
              {(selectedReferral.status === 'Completed' || selectedReferral.status === 'COMPLETED' || selectedReferral.status === 'CONVERTED' || selectedReferral.status === 'Converted to Business') && (() => {
                const matchedSlip = thankYouSlips.find(s => String(s.referralId || (s as any).referral_id || '') === String(selectedReferral.id));
                const slipAmt = matchedSlip ? resolveSlipAmount(matchedSlip, selectedReferral) : 0;
                return (
                <div className="p-4 bg-emerald-950/20 rounded-[16px] border border-emerald-900/30">
                  <div className="flex items-center gap-2 mb-3">
                    <CheckCircle2 size={18} className="text-emerald-400" />
                    <p className="text-[10px] font-bold text-emerald-400 uppercase tracking-widest">Referral Converted</p>
                  </div>
                  {matchedSlip && (
                    <div className="space-y-2">
                      <div className="flex justify-between items-center">
                        <span className="text-[10px] font-bold text-emerald-400 uppercase tracking-tight">Amount Generated</span>
                        <span className="text-sm font-bold text-emerald-400">₹{slipAmt.toLocaleString('en-IN')}</span>
                      </div>
                      {matchedSlip.notes && (
                        <div>
                          <p className="text-[10px] font-bold text-emerald-400 uppercase tracking-tight mb-1">Thank You Note</p>
                          <p className="text-xs font-medium text-emerald-400 italic">"{matchedSlip.notes}"</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                );
              })()}

              {(selectedReferral.status === 'Rejected' || selectedReferral.status === 'NOT_CONVERTED') && (
                <div className="p-4 bg-red-950/20 rounded-[16px] border border-red-900/30">
                  <div className="flex items-center gap-2 mb-2">
                    <XCircle size={18} className="text-red-400" />
                    <p className="text-[10px] font-bold text-red-400 uppercase tracking-widest">Not Converted</p>
                  </div>
                  <p className="text-xs font-bold text-red-400">Reason: {selectedReferral.notConvertedReason || 'N/A'}</p>
                </div>
              )}
            </div>

            {/* Actions for Received Tab */}
            {filter === 'received' && !['Completed', 'COMPLETED', 'CONVERTED', 'Converted to Business', 'Rejected', 'REJECTED', 'NOT_CONVERTED'].includes(String(selectedReferral.status || '')) && (
              <div className="flex gap-3 pt-2">
                <button
                  onClick={() => {
                    setIsDetailModalOpen(false);
                    let defaultStatus = selectedReferral.status || 'New';
                    if (defaultStatus === 'Pending' || defaultStatus === 'PENDING') defaultStatus = 'New';
                    if (defaultStatus === 'Completed' || defaultStatus === 'COMPLETED' || defaultStatus === 'CONVERTED') defaultStatus = 'Converted to Business';
                    if (defaultStatus === 'Rejected' || defaultStatus === 'NOT_CONVERTED') defaultStatus = 'Closed - Not Converted';
                    setUpdateStatusVal(defaultStatus);
                    setIsUpdateStatusModalOpen(true);
                  }}
                  className="w-full py-3 bg-gradient-to-r from-primary to-secondary text-white rounded-[12px] font-bold uppercase tracking-widest text-[10px] hover:opacity-90 transition-all active:scale-95"
                >
                  Update Status
                </button>
              </div>
            )}

            {/* Edit Action strictly for the Sender */}
            {getCandidateUserIds(profile).map((id) => id.toLowerCase()).includes(normalizeId(selectedReferral.fromUserId || (selectedReferral as any).sender_id || (selectedReferral as any).from_user_id)) && (
              <button
                type="button"
                onClick={() => {
                  const refToEdit = selectedReferral;
                  setIsDetailModalOpen(false);
                  setSelectedReferral(null);
                  setEditingReferral(refToEdit);
                }}
                className="w-full py-3 bg-primary/15 hover:bg-primary/25 border border-primary/35 text-primary rounded-[12px] font-bold uppercase tracking-widest text-[10px] transition-all active:scale-95 flex items-center justify-center gap-2"
              >
                <Pencil size={14} /> Edit Referral
              </button>
            )}

            <button
              onClick={() => setIsDetailModalOpen(false)}
              className="w-full py-3 text-neutral-400 font-bold uppercase tracking-widest text-[10px] hover:text-white transition-colors"
            >
              Close
            </button>
          </div>
        )}
      </Modal>

      {/* Edit Referral Modal */}
      <PassReferralModal
        isOpen={editingReferral !== null}
        editingReferral={editingReferral}
        onClose={() => setEditingReferral(null)}
        onSuccess={() => {
          setEditingReferral(null);
          fetchReferrals();
        }}
      />
    </div>
  );
}
