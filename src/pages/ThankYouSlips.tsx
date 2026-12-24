import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { 
  Plus, 
  TrendingUp, 
  Award, 
  Calendar, 
  User, 
  IndianRupee,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  Pencil
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { databaseService } from '../services/databaseService';
import { supabase } from '../lib/supabaseClient';
import { ThankYouSlip, Referral, UserProfile, Category, isOfflineReferral, isNormalReferral } from '../types';
import { Modal } from '../components/Modal';
import { BusinessValueDetailsModal } from '../components/modals/BusinessValueDetailsModal';
import { SubmitThankYouSlipModal } from '../components/modals/SubmitThankYouSlipModal';
import { deduplicateSlips } from '../utils/deduplicateSlips';
import {
  buildBusinessTransactions,
  buildUsersLookupMap,
  deduplicateReferrals,
  getCandidateUserIds,
  isDeletedOrArchivedUser,
  resolveSlipAmount,
  resolveUserDisplayName,
} from '../utils/referralAnalytics';
import { getDirectorySnapshot } from '../utils/directoryCache';
import { isValid } from 'date-fns';
import { safeFormat as format, parseSafeDate } from '../utils/dateUtils';
import { getISTDayBounds, getISTDateString } from '../utils/growthScore';
import {  where, orderBy, invalidateDocsCache  } from '../lib/database';
import { cn } from '../lib/utils';
import { WriteTestimonialModal } from '../components/WriteTestimonialModal';
import { notificationService } from '../services/notificationService';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { isChapterLeaderRole } from '../utils/authUtils';
import {
  OfflineReferralMemberSelect,
  NormalizedMemberOption,
  normalizeMemberOption,
} from '../components/OfflineReferralMemberSelect';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';
import { isExcludedAdminMember } from '../utils/adminExclusion';

export function ThankYouSlips() {
  const { profile } = useAuth();
  const [searchParams] = useSearchParams();
  const [slips, setSlips] = useState<ThankYouSlip[]>([]);
  const [receivedSlips, setReceivedSlips] = useState<ThankYouSlip[]>([]);
  const [allSlips, setAllSlips] = useState<ThankYouSlip[]>([]);
  const [referrals, setReferrals] = useState<Referral[]>([]);
  const [memberNames, setMemberNames] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<'sent' | 'received' | 'chapter'>('sent');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedSlipForDetails, setSelectedSlipForDetails] = useState<ThankYouSlip | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [showTestimonialPrompt, setShowTestimonialPrompt] = useState(false);
  const [showWriteModal, setShowWriteModal] = useState(false);
  const [slipToDelete, setSlipToDelete] = useState<ThankYouSlip | null>(null);
  const [editingSlip, setEditingSlip] = useState<ThankYouSlip | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [testimonialReceiver, setTestimonialReceiver] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [allCategories, setAllCategories] = useState<Category[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [lookupUsers, setLookupUsers] = useState<any[]>([]);
  const [allReferralsForJoin, setAllReferralsForJoin] = useState<any[]>([]);
  const [isBusinessDetailsOpen, setIsBusinessDetailsOpen] = useState(false);
  const [businessDetailsDirection, setBusinessDetailsDirection] = useState<'all' | 'given' | 'received'>('all');
  const [chapterMap, setChapterMap] = useState<Map<string, string>>(new Map());
  const [categoryMap, setCategoryMap] = useState<Map<string, string>>(new Map());

  const usersLookupMap = useMemo(
    () => buildUsersLookupMap([...lookupUsers, ...allUsers]),
    [lookupUsers, allUsers]
  );

  const getUserName = (userId?: string | null): string => {
    const target = userId ? String(userId).trim() : '';
    const candidate = target ? memberNames[target] || memberNames[target.toLowerCase()] : undefined;
    return resolveUserDisplayName(userId, usersLookupMap, candidate, 'Unavailable Member');
  };

  // Filter state
  const [filters, setFilters] = useState({
    startDate: '',
    endDate: '',
    category: '',
    fromUserId: '',
    toUserId: ''
  });

  // Form state
  const [formData, setFormData] = useState({
    referralId: '',
    customerName: '',
    contactPhone: '',
    businessRequirement: '',
    senderName: '',
    referralDate: '',
    businessValue: '',
    notes: ''
  });
  const [isOffline, setIsOffline] = useState(false);
  const [offlineMemberId, setOfflineMemberId] = useState('');

  const isOfflineSlip = useCallback((slip: any) => {
    if (!slip) return false;
    if (slip.referral_source === 'offline' || slip.referralSource === 'offline' || slip.is_offline || slip.isOffline) return true;
    if (slip.business_requirement === 'Offline Referral' || slip.businessRequirement === 'Offline Referral') return true;
    const refId = String(slip.referralId || slip.referral_id || '');
    if (refId.startsWith('offline_') || refId.toLowerCase().includes('offline')) return true;
    const matched = referrals.find(r => String(r.id) === refId);
    if (matched && ((matched as any).referral_source === 'offline' || (matched as any).referral_type === 'offline' || matched.requirement === 'Offline Referral')) return true;
    return false;
  }, [referrals]);

  const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
  const isChapterAdmin = isChapterLeaderRole(profile);
  const currentUserId = String(profile?.id || profile?.uid);

  // Fetch converted referrals where current user is the RECEIVER (Member B) and no Thank You Slip exists yet
  const fetchConvertedReferrals = useCallback(async () => {
    if (!profile) return;
    const userCandidateIds = Array.from(new Set([profile.id, profile.uid].filter(Boolean))).map(String);
    if (userCandidateIds.length === 0) return;

    const currentUid = String(profile.id || profile.uid);

    // Fetch existing slips to filter out referrals that already have a slip
    const { data: existingSlips } = await supabase
      .from('thank_you_slips')
      .select('referral_id');

    const existingSlipReferralIds = new Set<string>();
    if (existingSlips) {
      existingSlips.forEach((s: any) => {
        const refId = String(s.referral_id || s.referralId || '');
        if (refId && refId !== 'null' && refId !== 'undefined') {
          existingSlipReferralIds.add(refId);
        }
      });
    }

    const recOrClause = userCandidateIds.map(id => `receiver_id.eq.${id},to_user_id.eq.${id}`).join(',');
    const { data: rawRefs } = await supabase
      .from('referrals')
      .select('*')
      .or(recOrClause);

    if (rawRefs && rawRefs.length > 0) {
      const converted = rawRefs.filter((r: any) => {
        if (isOfflineReferral(r)) return false;
        const sUpper = String(r.status || '').toUpperCase();
        const isConverted = sUpper === 'COMPLETED' || sUpper === 'CONVERTED' || sUpper === 'CONVERTED TO BUSINESS' || sUpper === 'GOT THE BUSINESS' || (r.status as string) === 'Completed';
        const receiverId = String(r.receiver_id || r.to_user_id || r.toUserId || '');
        const isReceiver = userCandidateIds.includes(receiverId) || receiverId === currentUid;
        const hasSlip = existingSlipReferralIds.has(String(r.id));
        return isConverted && isReceiver && !hasSlip;
      }).map((r: any) => ({
        id: String(r.id),
        sender_id: String(r.sender_id || r.from_user_id || r.fromUserId || ''),
        fromUserId: String(r.sender_id || r.from_user_id || r.fromUserId || ''),
        receiver_id: String(r.receiver_id || r.to_user_id || r.toUserId || ''),
        toUserId: String(r.receiver_id || r.to_user_id || r.toUserId || ''),
        contactName: r.contact_name || r.customer_name || 'Client',
        contactPhone: r.contact_phone || r.phone || r.contact_number || r.mobile || 'N/A',
        requirement: r.business_requirement || r.requirement || '',
        notes: r.notes || '',
        status: r.status,
        createdAt: r.created_at || r.createdAt
      } as Referral));
      setReferrals(converted);
    } else {
      databaseService.list<Referral>('referrals', [
        where('toUserId', '==', currentUid)
      ]).then(list => {
        setReferrals(list.filter(r => {
          if (isOfflineReferral(r)) return false;
          const sUpper = String(r.status || '').toUpperCase();
          const isConverted = sUpper === 'COMPLETED' || sUpper === 'CONVERTED' || sUpper === 'CONVERTED TO BUSINESS' || sUpper === 'GOT THE BUSINESS' || (r.status as string) === 'Completed';
          return isConverted && !existingSlipReferralIds.has(String(r.id));
        }));
      });
    }
  }, [profile]);

  useEffect(() => {
    if (isMasterAdmin) {
      setActiveTab('all' as any);
    }
  }, [isMasterAdmin]);

  useEffect(() => {
    if (!profile) return;

    const userCandidateIds = Array.from(new Set([profile.id, profile.uid].filter(Boolean))).map(String);
    const currentUid = profile.uid || profile.id;

    // Fetch sent slips (where fromUserId == currentUid, i.e. logged-in user created/sent the slip)
    const unsubscribeSent = databaseService.subscribe<ThankYouSlip>('thank_you_slips', [
      where('fromUserId', '==', currentUid),
      orderBy('createdAt', 'desc')
    ], (data) => {
      if (data && data.length > 0) {
        setSlips(deduplicateSlips(data));
        setLoading(false);
      }
    });

    // Fetch received slips (where toUserId == currentUid, i.e. logged-in user receives the slip)
    const unsubscribeReceived = databaseService.subscribe<ThankYouSlip>('thank_you_slips', [
      where('toUserId', '==', currentUid),
      orderBy('createdAt', 'desc')
    ], (data) => {
      if (data && data.length > 0) {
        setReceivedSlips(deduplicateSlips(data));
      }
    });

    // Supabase fallback / sync for Sent & Received slips
    const fetchSupabaseSlips = async () => {
      if (userCandidateIds.length === 0) {
        setLoading(false);
        return;
      }

      setError(null);
      try {
        const sentOrClause = userCandidateIds.flatMap(id => [`from_user_id.eq.${id}`, `sender_id.eq.${id}`, `submitted_by.eq.${id}`]).join(',');
        const receivedOrClause = userCandidateIds.flatMap(id => [`to_user_id.eq.${id}`, `receiver_id.eq.${id}`]).join(',');

        const [sentRes, recRes, refsJoinRes] = await Promise.all([
          supabase.from('thank_you_slips').select('*').or(sentOrClause).order('created_at', { ascending: false }),
          supabase.from('thank_you_slips').select('*').or(receivedOrClause).order('created_at', { ascending: false }),
          isMasterAdmin
            ? supabase.from('referrals').select('*')
            : supabase.from('referrals').select('*').or(
                userCandidateIds.flatMap(id => [`sender_id.eq.${id}`, `from_user_id.eq.${id}`, `receiver_id.eq.${id}`, `to_user_id.eq.${id}`]).join(',')
              )
        ]);

        if (refsJoinRes?.data) {
          setAllReferralsForJoin(refsJoinRes.data);
        }

        if (sentRes.error) {
          console.error("Error fetching sent thank you slips:", sentRes.error);
          setError(`Failed to load sent slips: ${sentRes.error.message}`);
        } else if (sentRes.data) {
          const mapSent = new Map<string, ThankYouSlip>();
          sentRes.data.forEach((s: any) => {
            const from = String(s.from_user_id || s.fromUserId || s.submitted_by || s.sender_id || '').trim();
            const to = String(s.to_user_id || s.toUserId || (s.receiver_id && String(s.receiver_id) !== from ? s.receiver_id : '') || '').trim();
            const item: ThankYouSlip = {
              id: String(s.id),
              referralId: String(s.referral_id || s.referralId || ''),
              fromUserId: from,
              toUserId: to,
              customerName: s.customer_name || s.customerName || s.contact_name || '',
              businessValue: Number(s.business_value ?? s.businessValue ?? s.amount ?? 0),
              notes: s.notes || s.thank_you_message || '',
              createdAt: s.created_at || s.createdAt || new Date().toISOString(),
              businessRequirement: s.business_requirement || s.requirement || ''
            };
            mapSent.set(item.id, item);
          });
          setSlips(deduplicateSlips(Array.from(mapSent.values())));
        }

        if (recRes.error) {
          console.error("Error fetching received thank you slips:", recRes.error);
          setError(`Failed to load received slips: ${recRes.error.message}`);
        } else if (recRes.data) {
          const mapRec = new Map<string, ThankYouSlip>();
          recRes.data.forEach((s: any) => {
            const from = String(s.from_user_id || s.fromUserId || s.submitted_by || s.sender_id || '').trim();
            const to = String(s.to_user_id || s.toUserId || (s.receiver_id && String(s.receiver_id) !== from ? s.receiver_id : '') || '').trim();
            const item: ThankYouSlip = {
              id: String(s.id),
              referralId: String(s.referral_id || s.referralId || ''),
              fromUserId: from,
              toUserId: to,
              customerName: s.customer_name || s.customerName || s.contact_name || '',
              businessValue: Number(s.business_value ?? s.businessValue ?? s.amount ?? 0),
              notes: s.notes || s.thank_you_message || '',
              createdAt: s.created_at || s.createdAt || new Date().toISOString(),
              businessRequirement: s.business_requirement || s.requirement || ''
            };
            mapRec.set(item.id, item);
          });
          setReceivedSlips(deduplicateSlips(Array.from(mapRec.values())));
        }

        if (isMasterAdmin) {
          const { data: allData, error: allError } = await supabase
            .from('thank_you_slips')
            .select('*')
            .order('created_at', { ascending: false });

          if (allError) {
            console.error("Error fetching all thank you slips:", allError);
          } else if (allData) {
            const mappedAll: ThankYouSlip[] = allData.map((s: any) => {
              const from = String(s.from_user_id || s.fromUserId || s.submitted_by || s.sender_id || '').trim();
              const to = String(s.to_user_id || s.toUserId || (s.receiver_id && String(s.receiver_id) !== from ? s.receiver_id : '') || '').trim();
              return {
                id: String(s.id),
                referralId: String(s.referral_id || s.referralId || ''),
                fromUserId: from,
                toUserId: to,
                customerName: s.customer_name || s.customerName || s.contact_name || '',
                businessValue: Number(s.business_value ?? s.businessValue ?? s.amount ?? 0),
                notes: s.notes || s.thank_you_message || '',
                createdAt: s.created_at || s.createdAt || new Date().toISOString(),
                businessRequirement: s.business_requirement || s.requirement || ''
              };
            });
            setAllSlips(deduplicateSlips(mappedAll));
          }
        }
      } catch (err: any) {
        console.error("Error in fetchSupabaseSlips:", err);
        setError("Failed to fetch thank you slips. Please try again.");
      } finally {
        setLoading(false);
      }
    };

    fetchSupabaseSlips();
    fetchConvertedReferrals();

    // Subscribe to Supabase Realtime changes for immediate updates
    const realtimeChannel = supabase
      .channel('public:thank_you_slips_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'thank_you_slips' }, () => {
        fetchSupabaseSlips();
        fetchConvertedReferrals();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'referrals' }, () => {
        fetchConvertedReferrals();
      })
      .subscribe();

    let unsubscribeAll = () => {};
    if (isMasterAdmin) {
      const constraints = [orderBy('createdAt', 'desc')];

      unsubscribeAll = databaseService.subscribe<ThankYouSlip>('thank_you_slips', constraints, (data) => {
        setAllSlips(deduplicateSlips(data));
      });

      // Fetch users to resolve names
      databaseService.list<UserProfile>('users', []).then(users => {
        setAllUsers(users);
        const names: Record<string, string> = {};
        users.forEach(u => {
          const name = u.name || u.displayName || 'Member Not Found';
          if (u.uid) names[String(u.uid)] = name;
          if (u.id) names[String(u.id)] = name;
        });
        setMemberNames(prev => ({ ...prev, ...names }));
      }).catch(err => console.warn("ThankYouSlips load users notice:", err));

      // Fetch categories
      supabase.from('categories').select('id, name').order('name').then(
        ({ data }) => {
          if (data) setAllCategories(data as unknown as Category[]);
        },
        err => console.warn("ThankYouSlips load categories notice:", err)
      );
    }

    // Fetch chapters & categories for member selector resolution
    supabase.from('chapters').select('id, chapter_name').then(
      ({ data: chapData }) => {
        if (chapData) {
          const map = new Map<string, string>();
          chapData.forEach((c: any) => {
            if (c.id) map.set(String(c.id).trim().toLowerCase(), c.chapter_name || '');
          });
          setChapterMap(map);
        }
      },
      err => console.warn("ThankYouSlips load chapters notice:", err)
    );

    supabase.from('categories').select('id, name').order('name').then(
      ({ data: catData }) => {
        if (catData) {
          setAllCategories(catData as unknown as Category[]);
          const map = new Map<string, string>();
          catData.forEach((cat: any) => {
            if (cat.id && cat.name) map.set(String(cat.id).trim().toLowerCase(), String(cat.name));
          });
          setCategoryMap(map);
        }
      },
      err => console.warn("ThankYouSlips load categories notice:", err)
    );

    // Fetch members to show names
    databaseService.list<UserProfile>('users', []).then(users => {
      const names: Record<string, string> = {};
      users.forEach(u => {
        const name = u.name || u.displayName || 'Member Not Found';
        if (u.uid) names[String(u.uid)] = name;
        if (u.id) names[String(u.id)] = name;
      });
      setMemberNames(prev => ({ ...prev, ...names }));
    }).catch(err => console.warn("ThankYouSlips load members notice:", err));

    // Fetch complete directory (all chapters + archived users) strictly for name resolution
    getDirectorySnapshot()
      .then((snap) => {
        const directoryAll = snap.allUsers || snap.users || [];
        setLookupUsers(directoryAll);
        const dirNames: Record<string, string> = {};
        directoryAll.forEach((u: any) => {
          const rawName = String(u.name || u.full_name || u.displayName || '').trim();
          const resolved = rawName
            ? (isDeletedOrArchivedUser(u) ? `${rawName} (Unavailable)` : rawName)
            : 'Unavailable Member';
          if (u.uid) dirNames[String(u.uid)] = resolved;
          if (u.id) dirNames[String(u.id)] = resolved;
        });
        setMemberNames(prev => ({ ...prev, ...dirNames }));
      })
      .catch(() => {});

    // Also fetch users from Supabase for complete active member + historical name resolution
    supabase.from('users').select('*').then(
      ({ data: sbUsers }) => {
        if (sbUsers) {
          setLookupUsers(prev => [...prev, ...sbUsers]);
          const activeSbUsers = sbUsers.filter((u: any) => !isDeletedOrArchivedUser(u));
          setAllUsers(prev => {
            const byId = new Map<string, UserProfile>();
            prev.forEach(existing => {
              const eid = String(existing.id || existing.uid || '');
              if (eid && !isDeletedOrArchivedUser(existing)) byId.set(eid, existing);
            });
            activeSbUsers.forEach((u: any) => {
              const uid = String(u.id || u.uid || '');
              if (uid) {
                const existing = byId.get(uid) || {};
                byId.set(uid, { ...u, ...existing } as unknown as UserProfile);
              }
            });
            return Array.from(byId.values());
          });
          const sbNames: Record<string, string> = {};
          sbUsers.forEach((u: any) => {
            const rawName = String(u.name || u.full_name || u.displayName || '').trim();
            const resolved = rawName
              ? (isDeletedOrArchivedUser(u) ? `${rawName} (Unavailable)` : rawName)
              : 'Unavailable Member';
            if (u.uid) sbNames[String(u.uid)] = resolved;
            if (u.id) sbNames[String(u.id)] = resolved;
          });
          setMemberNames(prev => ({ ...prev, ...sbNames }));
        }
      },
      err => console.warn("ThankYouSlips load sbUsers notice:", err)
    );

    const handleSlipsUpdated = () => {
      fetchSupabaseSlips();
      fetchConvertedReferrals();
    };
    window.addEventListener('slips-updated', handleSlipsUpdated);

    return () => {
      unsubscribeSent();
      unsubscribeReceived();
      unsubscribeAll();
      realtimeChannel.unsubscribe();
      window.removeEventListener('slips-updated', handleSlipsUpdated);
    };
  }, [profile, isMasterAdmin]);

  const handleReferralSelect = (refId: string) => {
    const selected = referrals.find(r => String(r.id) === String(refId));
    if (selected) {
      const senderId = selected.sender_id || selected.fromUserId || '';
      const sName = memberNames[senderId] || (allUsers.find(u => String(u.id) === senderId || String(u.uid) === senderId)?.name) || (selected as any).senderName || 'Member';
      const refDate = selected.createdAt ? format(selected.createdAt, 'dd MMM yyyy') : '';
      setFormData(prev => ({
        ...prev,
        referralId: refId,
        customerName: selected.contactName || (selected as any).contact_name || (selected as any).customer_name || '',
        contactPhone: selected.contactPhone || (selected as any).contact_phone || (selected as any).phone || '',
        businessRequirement: selected.requirement || (selected as any).business_requirement || (selected as any).requirement || '',
        senderName: sName,
        referralDate: refDate
      }));
    } else {
      setFormData(prev => ({
        ...prev,
        referralId: '',
        customerName: '',
        contactPhone: '',
        businessRequirement: '',
        senderName: '',
        referralDate: ''
      }));
    }
  };

  const eligibleOfflineMembers = useMemo<NormalizedMemberOption[]>(() => {
    const selfId = String(profile?.uid || profile?.id || '').trim().toLowerCase();
    return allUsers
      .filter((u: any) => {
        if (u.deleted === true || u.deleted === 'true' || String(u.status || '').toUpperCase() === 'DELETED' || String(u.membershipStatus || '').toUpperCase() === 'DELETED') {
          return false;
        }
        const uId = String(u.uid || u.id || '').trim().toLowerCase();
        return Boolean(uId) && uId !== selfId && !isExcludedAdminMember(u);
      })
      .map((u: any) => normalizeMemberOption(u, chapterMap, categoryMap))
      .filter((m): m is NormalizedMemberOption => Boolean(m))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
  }, [allUsers, profile?.uid, profile?.id, chapterMap, categoryMap]);

  useEffect(() => {
    const paramRefId = searchParams.get('referralId');
    const action = searchParams.get('action');
    const openModal = searchParams.get('openModal');

    if (paramRefId) {
      if (referrals.length > 0) {
        const matchedRef = referrals.find(r => String(r.id) === String(paramRefId));
        if (matchedRef) {
          handleReferralSelect(matchedRef.id);
        }
      }
      setIsModalOpen(true);
    } else if (action === 'new' || openModal === 'true') {
      setIsModalOpen(true);
    }
  }, [searchParams, referrals]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || isSubmitting) return;

    if (!isOffline && !formData.referralId) {
      const msg = "Please select an eligible referral.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (isOffline && !offlineMemberId) {
      const msg = "Please select the member who provided the offline referral.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (!formData.businessValue || Number(formData.businessValue) <= 0) {
      const msg = "Please enter a valid business transaction value.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      const currentUserId = String(profile.uid || profile.id);
      const userCandidateIds = Array.from(new Set([profile.id, profile.uid].filter(Boolean))).map(String);

      let targetSenderId = '';
      let effectiveReferralId = '';
      let customerName = formData.customerName?.trim() || '';
      let contactPhone = formData.contactPhone?.trim() || '';
      let businessRequirement = formData.businessRequirement?.trim() || '';

      if (isOffline) {
        // OFFLINE REFERRAL FLOW
        targetSenderId = String(offlineMemberId);
        if (!targetSenderId) {
          throw new Error("Please select the member who provided the offline referral.");
        }

        customerName = customerName || 'Offline Customer';
        businessRequirement = businessRequirement || 'Offline Referral';

        // Create an explicit Offline Referral record in the database
        const offlineRefPayload = {
          from_user_id: targetSenderId,
          sender_id: targetSenderId,
          to_user_id: currentUserId,
          receiver_id: currentUserId,
          contact_name: customerName,
          customer_name: customerName,
          contact_phone: contactPhone,
          customer_mobile: contactPhone,
          requirement: 'Offline Referral',
          business_requirement: 'Offline Referral',
          notes: formData.notes?.trim() ? `[Offline Referral] ${formData.notes.trim()}` : '[Offline Referral] Direct offline referral',
          status: 'Offline',
          chapter_id: profile.chapter_id || (profile as any).chapterId || null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };

        const { data: createdRef, error: refInsertErr } = await supabase
          .from('referrals')
          .insert([offlineRefPayload])
          .select()
          .maybeSingle();

        if (refInsertErr) {
          console.warn("Notice inserting offline referral:", refInsertErr);
        }

        effectiveReferralId = createdRef?.id ? String(createdRef.id) : `offline_${Date.now()}`;
      } else {
        // NORMAL REFERRAL FLOW
        const selectedReferral = referrals.find(r => String(r.id) === String(formData.referralId));
        if (!selectedReferral) {
          throw new Error("Please select an eligible referral.");
        }

        effectiveReferralId = String(selectedReferral.id);

        // Fetch exact referral record from database to obtain original sender & receiver IDs
        const { data: refRow, error: refError } = await supabase
          .from('referrals')
          .select('*')
          .eq('id', selectedReferral.id)
          .maybeSingle();

        if (refError) {
          console.warn("Notice fetching referral record:", refError);
        }

        const originalSenderId = refRow?.sender_id || refRow?.from_user_id || refRow?.fromUserId || selectedReferral.sender_id || selectedReferral.fromUserId;
        const originalReceiverId = refRow?.receiver_id || refRow?.to_user_id || refRow?.toUserId || selectedReferral.receiver_id || selectedReferral.toUserId;

        // Rule 1: Validate that ONLY the Referral Receiver (Member B) can submit
        if (userCandidateIds.length > 0 && !userCandidateIds.includes(String(originalReceiverId)) && String(currentUserId) !== String(originalReceiverId)) {
          throw new Error("Only the referral receiver can submit a Thank You Slip for this referral.");
        }

        // Rule 5: DUPLICATE PREVENTION - Check if a Thank You Slip already exists for this referral
        const { data: existingSlips, error: checkError } = await supabase
          .from('thank_you_slips')
          .select('*')
          .eq('referral_id', String(selectedReferral.id));

        if (checkError) {
          console.warn("Check existing slips notice:", checkError);
        }

        if (existingSlips && existingSlips.length > 0) {
          setReferrals(prev => prev.filter(r => String(r.id) !== String(selectedReferral.id)));
          throw new Error("A Thank You Slip has already been submitted for this referral.");
        }

        targetSenderId = String(originalSenderId);
        customerName = customerName || selectedReferral.contactName || refRow?.contact_name || refRow?.customer_name || '';
        contactPhone = contactPhone || selectedReferral.contactPhone || refRow?.contact_phone || refRow?.phone || '';
        businessRequirement = businessRequirement || selectedReferral.requirement || refRow?.business_requirement || refRow?.requirement || '';
      }

      // Clean payload for thank_you_slips table (REQUIREMENT 1 & 9)
      const cleanDbPayload = {
        referral_id: effectiveReferralId,
        sender_id: currentUserId,
        receiver_id: targetSenderId,
        submitted_by: currentUserId,
        contact_name: customerName,
        customer_name: customerName,
        contact_phone: contactPhone,
        business_requirement: businessRequirement,
        thank_you_message: formData.notes?.trim() || '',
        notes: formData.notes?.trim() || '',
        business_value: Number(formData.businessValue),
        from_user_id: currentUserId,
        to_user_id: targetSenderId,
        created_at: new Date().toISOString()
      };

      // Perform single direct Supabase insert
      const { data: insertedData, error: insertError } = await supabase
        .from('thank_you_slips')
        .insert([cleanDbPayload])
        .select()
        .maybeSingle();

      if (insertError) {
        if (insertError.code === '23505' || insertError.message?.toLowerCase().includes('unique') || insertError.message?.toLowerCase().includes('duplicate')) {
          throw new Error("A Thank You Slip has already been submitted for this referral.");
        }
        const errorParts = [
          insertError.message,
          insertError.code ? `(Code: ${insertError.code})` : '',
          insertError.details ? `Details: ${insertError.details}` : '',
          insertError.hint ? `Hint: ${insertError.hint}` : ''
        ].filter(Boolean).join(' ');
        throw new Error(errorParts || "Failed to save Thank You Slip to database.");
      }

      const newSlipId = insertedData?.id ? String(insertedData.id) : Math.random().toString(36).substring(2, 15);

      const slipObject: ThankYouSlip = {
        id: newSlipId,
        referralId: effectiveReferralId,
        fromUserId: currentUserId,
        toUserId: targetSenderId,
        customerName: cleanDbPayload.customer_name,
        businessValue: cleanDbPayload.business_value,
        notes: cleanDbPayload.notes,
        createdAt: cleanDbPayload.created_at
      };

      // Real-time update local state with deduplication
      setSlips(prev => deduplicateSlips([slipObject, ...prev]));

      if (!isOffline && formData.referralId) {
        // Remove referral from dropdown immediately
        setReferrals(prev => prev.filter(r => String(r.id) !== String(formData.referralId)));

        // Mark referral status as completed
        await supabase.from('referrals').update({ status: 'Completed', updated_at: new Date().toISOString() }).eq('id', formData.referralId);
        try {
          await databaseService.update('referrals', formData.referralId, { status: 'Completed' });
        } catch (dbErr) {}
      }

      // Send Notification to Referral Sender (Member A)
      if (targetSenderId) {
        try {
          const receiverName = profile.name || (profile as any).displayName || 'a member';
          await notificationService.sendNotification({
            userId: targetSenderId,
            type: 'THANKYOU',
            title: isOffline ? 'Thank You Slip Received (Offline Referral)' : 'Thank You Slip Received',
            message: `You have received a Thank You Slip from ${receiverName} for ₹${Number(formData.businessValue).toLocaleString('en-IN')}.`,
            link: '/thank-you-slips'
          });
        } catch (notifErr) {
          console.warn("Notification error:", notifErr);
        }
      }

      invalidateDocsCache('thank_you_slips');
      invalidateDocsCache('referrals');

      window.dispatchEvent(new CustomEvent('slips-updated'));
      window.dispatchEvent(new CustomEvent('referrals-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));

      const receiver = allUsers.find(u => String(u.uid) === targetSenderId || String(u.id) === targetSenderId) || null;
      setTestimonialReceiver(receiver);

      setShowSuccess(true);
      triggerSuccessToast('Thank You Slip submitted successfully!');
      setFormData({
        referralId: '',
        customerName: '',
        contactPhone: '',
        businessRequirement: '',
        senderName: '',
        referralDate: '',
        businessValue: '',
        notes: ''
      });
      setIsOffline(false);
      setOfflineMemberId('');

      setTimeout(() => {
        setIsModalOpen(false);
        setShowSuccess(false);
        // Removed testimonial prompt for receiver
      }, 2000);
    } catch (err: any) {
      console.error("Error submitting thank you slip:", err);
      const errMsg = err?.message || "Failed to submit thank you slip.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmDeleteSlip = async () => {
    if (!slipToDelete) return;
    setIsDeleting(true);
    try {
      await databaseService.delete('thank_you_slips', slipToDelete.id);
      invalidateDocsCache('thank_you_slips');
      
      // Also delete from UI state immediately
      setSlips(prev => prev.filter(s => s.id !== slipToDelete.id));
      setReceivedSlips(prev => prev.filter(s => s.id !== slipToDelete.id));
      setAllSlips(prev => prev.filter(s => s.id !== slipToDelete.id));
      window.dispatchEvent(new CustomEvent('slips-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      
      triggerSuccessToast("Thank you slip deleted successfully!");
      setSlipToDelete(null);
    } catch (err: any) {
      console.error("Error deleting slip:", err);
      showError(err.message || "Failed to delete thank you slip");
    } finally {
      setIsDeleting(false);
    }
  };

  const matchesSlipFilters = useCallback(
    (slip: any, skipUserDirectionFilters = false) => {
      if (filters.startDate) {
        const d = parseSafeDate(slip.createdAt || slip.created_at || slip.date);
        const { start } = getISTDayBounds(filters.startDate);
        if (!d || d < start) return false;
      }
      if (filters.endDate) {
        const d = parseSafeDate(slip.createdAt || slip.created_at || slip.date);
        const { end } = getISTDayBounds(filters.endDate);
        if (!d || d > end) return false;
      }

      if (!skipUserDirectionFilters) {
        if (filters.fromUserId && String(slip.fromUserId || '').trim().toLowerCase() !== String(filters.fromUserId).trim().toLowerCase()) return false;
        if (filters.toUserId && String(slip.toUserId || '').trim().toLowerCase() !== String(filters.toUserId).trim().toLowerCase()) return false;
      }

      if (filters.category) {
        const toLower = String(slip.toUserId || '').trim().toLowerCase();
        const recipient = allUsers.find(
          u => String(u.uid || '').trim().toLowerCase() === toLower || String(u.id || '').trim().toLowerCase() === toLower
        );
        if (recipient?.category !== filters.category) return false;
      }

      return true;
    },
    [filters, allUsers]
  );

  const filteredSlips = useMemo(() => {
    const dedupedAll = deduplicateSlips(allSlips);
    const myChapLower = String(profile?.chapter_id || '').trim().toLowerCase();
    const myUidLower = String(profile?.uid || '').trim().toLowerCase();
    const myIdLower = String(profile?.id || '').trim().toLowerCase();
    const associatedMemberSet = isChapterAdmin
      ? new Set(
          [
            ...allUsers
              .filter(
                m =>
                  (myChapLower && String(m.chapter_id || m.chapterId || '').trim().toLowerCase() === myChapLower) ||
                  (myUidLower && String(m.adminId || '').trim().toLowerCase() === myUidLower)
              )
              .flatMap(m => [String(m.uid || ''), String((m as any).id || '')]),
            myUidLower,
            myIdLower
          ]
            .map(id => id.trim().toLowerCase())
            .filter(Boolean)
        )
      : null;

    return dedupedAll.filter(slip => {
      if (associatedMemberSet) {
        const fromLower = String(slip.fromUserId || '').trim().toLowerCase();
        const toLower = String(slip.toUserId || '').trim().toLowerCase();
        if (!associatedMemberSet.has(fromLower) && !associatedMemberSet.has(toLower)) return false;
      }
      return matchesSlipFilters(slip);
    });
  }, [allSlips, isChapterAdmin, allUsers, profile?.chapter_id, profile?.uid, profile?.id, matchesSlipFilters]);

  const filteredSentSlips = useMemo(
    () => deduplicateSlips(slips).filter(slip => matchesSlipFilters(slip, true)),
    [slips, matchesSlipFilters]
  );

  const filteredReceivedSlips = useMemo(
    () => deduplicateSlips(receivedSlips).filter(slip => matchesSlipFilters(slip, true)),
    [receivedSlips, matchesSlipFilters]
  );

  const referralJoinMap = useMemo(() => {
    const map = new Map<string, any>();
    [...referrals, ...allReferralsForJoin].forEach((r) => {
      if (r?.id) map.set(String(r.id).trim().toLowerCase(), r);
    });
    return map;
  }, [referrals, allReferralsForJoin]);

  const authorizedTransactions = useMemo(() => {
    const combinedSlips = isMasterAdmin ? filteredSlips : deduplicateSlips([...filteredSentSlips, ...filteredReceivedSlips]);
    return buildBusinessTransactions({
      slips: combinedSlips,
      referrals: allReferralsForJoin.length > 0 ? allReferralsForJoin : referrals,
      users: allUsers,
      viewerProfile: profile,
    });
  }, [isMasterAdmin, filteredSlips, filteredSentSlips, filteredReceivedSlips, allReferralsForJoin, referrals, allUsers, profile]);

  // Business Generated & Business Sent: Total business sent by the user (slips received from referrals user gave)
  const totalBusinessSent = isMasterAdmin
    ? filteredSlips.reduce((acc, slip) => acc + resolveSlipAmount(slip, referralJoinMap.get(String(slip.referralId || slip.referral_id || '').trim().toLowerCase())), 0)
    : filteredReceivedSlips.reduce((acc, slip) => {
        const ref = referralJoinMap.get(String(slip.referralId || slip.referral_id || '').trim().toLowerCase());
        return acc + resolveSlipAmount(slip, ref);
      }, 0);

  // Business Generated always equals Business Sent
  const totalBusinessGenerated = totalBusinessSent;

  // Business Received: Total business received by the user (slips submitted by user)
  const totalBusinessReceived = isMasterAdmin
    ? filteredSlips.reduce((acc, slip) => acc + resolveSlipAmount(slip, referralJoinMap.get(String(slip.referralId || slip.referral_id || '').trim().toLowerCase())), 0)
    : filteredSentSlips.reduce((acc, slip) => {
        const ref = referralJoinMap.get(String(slip.referralId || slip.referral_id || '').trim().toLowerCase());
        return acc + resolveSlipAmount(slip, ref);
      }, 0);

  const totalBusinessReceivedFiltered = filteredSlips.reduce(
    (acc, slip) => acc + resolveSlipAmount(slip, referralJoinMap.get(String(slip.referralId || slip.referral_id || '').trim().toLowerCase())),
    0
  );

  const totalNetworkBusiness = totalBusinessReceivedFiltered;

  const buildThankYouSlipsExportPayload = (): ReportExportPayload => {
    const dataToExport =
      isMasterAdmin || activeTab === 'chapter'
        ? filteredSlips
        : activeTab === 'sent'
        ? filteredSentSlips
        : activeTab === 'received'
        ? filteredReceivedSlips
        : filteredSlips;

    const tabLabel =
      isMasterAdmin
        ? 'All Network Slips'
        : activeTab === 'chapter'
        ? 'Chapter Slips'
        : activeTab === 'sent'
        ? 'Given Slips'
        : 'Received Slips';

    const totalVal = dataToExport.reduce(
      (acc, slip) =>
        acc + resolveSlipAmount(slip, referralJoinMap.get(String(slip.referralId || slip.referral_id || ''))),
      0
    );

    const activeFilters: { label: string; value: string }[] = [
      { label: 'View', value: tabLabel },
    ];
    if (filters.startDate) activeFilters.push({ label: 'Start Date', value: filters.startDate });
    if (filters.endDate) activeFilters.push({ label: 'End Date', value: filters.endDate });
    if (filters.category) activeFilters.push({ label: 'Category', value: filters.category });

    return {
      fileName: `thank_you_slips_${tabLabel.toLowerCase().replace(/\s+/g, '_')}`,
      title: `Thank You Slips Report (${tabLabel})`,
      subtitle: 'SSK Business Network — Verified Closed Business & Thank You Slips',
      generatedBy: profile?.name || (profile as any)?.full_name || 'Member',
      filters: activeFilters,
      summary: [
        { label: 'Total Slips', value: dataToExport.length },
        { label: 'Total Business Value', value: `₹${totalVal.toLocaleString('en-IN')}` },
      ],
      sections: [
        {
          title: tabLabel,
          columns: [
            { header: 'Date & Time', key: 'date' },
            { header: 'Customer / Client', key: 'customer' },
            { header: 'Given By', key: 'fromMember' },
            { header: 'Received By', key: 'toMember' },
            { header: 'Business Value (INR)', key: 'amount', align: 'right' },
            { header: 'Referral ID', key: 'referralId' },
            { header: 'Description', key: 'notes' },
          ],
          rows: dataToExport.map((slip) => {
            const linkedRef = referralJoinMap.get(String(slip.referralId || slip.referral_id || ''));
            const resolvedAmt = resolveSlipAmount(slip, linkedRef);
            return {
              date: format(slip.createdAt, 'yyyy-MM-dd HH:mm'),
              customer: slip.customerName || linkedRef?.contact_name || linkedRef?.customer_name || 'N/A',
              fromMember: getUserName(slip.fromUserId),
              toMember: getUserName(slip.toUserId),
              amount: `₹${Number(resolvedAmt || 0).toLocaleString('en-IN')}`,
              referralId: slip.referralId || slip.referral_id || 'N/A',
              notes: ((slip as any).businessRequirement || slip.notes || '').replace(/\n/g, ' '),
            };
          }),
        },
      ],
    };
  };

  return (
      <div className="max-w-7xl mx-auto px-2 sm:px-6 lg:px-6 py-2 sm:py-6 md:py-8 space-y-3 sm:space-y-8 overflow-x-hidden">
        {/* Header Section */}
        <header className="relative p-4 sm:p-6 md:p-8 bg-[#111827] border border-white/5 rounded-2xl sm:rounded-[2.5rem] overflow-hidden shadow-2xl">
          <div className="absolute top-0 right-0 w-64 h-64 bg-primary/10 rounded-full -mr-32 -mt-32 blur-3xl animate-pulse" />
          <div className="absolute bottom-0 left-0 w-48 h-48 bg-secondary/10 rounded-full -ml-24 -mb-24 blur-2xl" />
          
          <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4 sm:gap-6">
            <div className="flex items-center gap-3 sm:gap-5">
              <div className="w-12 h-12 sm:w-16 sm:h-16 bg-white/10 backdrop-blur-md rounded-xl sm:rounded-[16px] flex items-center justify-center text-white shadow-inner shrink-0">
                <Award className="w-6 h-6 sm:w-8 sm:h-8" strokeWidth={1.5} />
              </div>
              <div>
                <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-white tracking-tight uppercase">
                  Thank You Slips
                </h1>
                <p className="text-[9px] sm:text-[10px] text-neutral-300 font-bold uppercase tracking-[0.15em] mt-0.5">
                  Business Value generated through the network
                </p>
              </div>
            </div>
            
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-4">
              {!isMasterAdmin && (
                <button
                  onClick={() => {
                    setError(null);
                    fetchConvertedReferrals();
                    setIsModalOpen(true);
                  }}
                  className="group relative flex items-center justify-center gap-2 sm:gap-3 px-4 py-2.5 sm:px-6 sm:py-4 bg-primary text-white rounded-xl sm:rounded-[16px] text-[10px] sm:text-xs font-bold uppercase tracking-[0.15em] sm:tracking-[0.2em] transition-all hover:bg-primary/90 active:scale-95 shadow-lg cursor-pointer"
                >
                  <Plus className="w-4 h-4 sm:w-4.5 sm:h-4.5" />
                  <span>Give Thank You Slip</span>
                </button>
              )}
              <ReportExportMenu
                getPayload={buildThankYouSlipsExportPayload}
                label="Export Report"
                variant="dark"
                size="md"
              />
            </div>
          </div>
        </header>

        {/* Filters */}
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-[#111827] p-3.5 sm:p-6 rounded-2xl sm:rounded-[2.5rem] border border-white/5 shadow-2xl space-y-3 sm:space-y-6"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-1.5 h-4 sm:h-6 bg-secondary rounded-full" />
            <h2 className="text-xs sm:text-sm font-bold text-white uppercase tracking-[0.15em] sm:tracking-[0.2em] font-display">Filter Reports</h2>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 sm:gap-6 items-end">
            <div className="space-y-1 sm:space-y-2">
              <label className="text-[9px] sm:text-[10px] font-bold text-neutral-400 uppercase tracking-widest ml-1">Start Date</label>
              <input
                type="date"
                value={filters.startDate}
                onChange={(e) => setFilters({ ...filters, startDate: e.target.value })}
                className="w-full px-3 py-2 sm:px-5 sm:py-3 rounded-xl sm:rounded-[16px] bg-[#151C2E] border border-white/5 text-xs sm:text-sm font-bold text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                style={{ colorScheme: 'dark' }}
              />
            </div>
            <div className="space-y-1 sm:space-y-2">
              <label className="text-[9px] sm:text-[10px] font-bold text-neutral-400 uppercase tracking-widest ml-1">End Date</label>
              <input
                type="date"
                value={filters.endDate}
                onChange={(e) => setFilters({ ...filters, endDate: e.target.value })}
                className="w-full px-3 py-2 sm:px-5 sm:py-3 rounded-xl sm:rounded-[16px] bg-[#151C2E] border border-white/5 text-xs sm:text-sm font-bold text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                style={{ colorScheme: 'dark' }}
              />
            </div>
            <div className="col-span-2 sm:col-span-1 flex items-end">
              <button
                onClick={() => setFilters({ startDate: '', endDate: '', category: '', fromUserId: '', toUserId: '' })}
                className="w-full sm:w-auto px-3 sm:px-6 py-2 sm:py-3 text-[10px] sm:text-xs font-bold text-red-400 uppercase tracking-widest hover:bg-red-500/10 rounded-xl sm:rounded-[12px] transition-all"
              >
                Reset Filters
              </button>
            </div>
          </div>
        </motion.div>

        {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4">
        {!isMasterAdmin ? (
          <>
            <button
              type="button"
              onClick={() => {
                setBusinessDetailsDirection('given');
                setIsBusinessDetailsOpen(true);
              }}
              className="bg-[#0F172A]/80 backdrop-blur-md rounded-xl sm:rounded-[14px] p-2.5 sm:p-3.5 shadow-[0_8px_25px_rgba(0,0,0,0.5)] border border-white/10 hover:border-emerald-500/40 flex flex-col justify-center items-center text-center h-[95px] sm:h-[135px] transition-all duration-300 w-full gap-0.5 sm:gap-1 cursor-pointer active:scale-[0.98]"
            >
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full flex items-center justify-center shrink-0 border border-emerald-500/30 bg-emerald-950/80 text-emerald-400 shadow-[0_0_12px_rgba(16,185,129,0.2)]">
                <TrendingUp className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.5} />
              </div>
              <span className="text-[9px] sm:text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider leading-none truncate w-full mt-0.5">Business Generated</span>
              <div className="text-[15px] sm:text-[22px] font-black text-white leading-none tracking-tight truncate w-full mt-0.5">
                ₹{totalBusinessSent.toLocaleString('en-IN')}
              </div>
              <div className="flex flex-col items-center justify-center gap-0.5 w-full mt-0.5">
                <span className="text-[7.5px] sm:text-[9px] font-bold text-[#9CA3AF] leading-none uppercase truncate w-full">
                  {filteredReceivedSlips.length} slips received
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setBusinessDetailsDirection('received');
                setIsBusinessDetailsOpen(true);
              }}
              className="bg-[#0F172A]/80 backdrop-blur-md rounded-xl sm:rounded-[14px] p-2.5 sm:p-3.5 shadow-[0_8px_25px_rgba(0,0,0,0.5)] border border-white/10 hover:border-blue-500/40 flex flex-col justify-center items-center text-center h-[95px] sm:h-[135px] transition-all duration-300 w-full gap-0.5 sm:gap-1 cursor-pointer active:scale-[0.98]"
            >
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full flex items-center justify-center shrink-0 border border-blue-500/30 bg-blue-950/80 text-blue-400 shadow-[0_0_12px_rgba(59,130,246,0.2)]">
                <Award className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.5} />
              </div>
              <span className="text-[9px] sm:text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider leading-none truncate w-full mt-0.5">Business Received</span>
              <div className="text-[15px] sm:text-[22px] font-black text-white leading-none tracking-tight truncate w-full mt-0.5">
                ₹{totalBusinessReceived.toLocaleString('en-IN')}
              </div>
              <div className="flex flex-col items-center justify-center gap-0.5 w-full mt-0.5">
                <span className="text-[7.5px] sm:text-[9px] font-bold text-[#9CA3AF] leading-none uppercase truncate w-full">
                  {filteredSentSlips.length} slips submitted
                </span>
              </div>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                setBusinessDetailsDirection('all');
                setIsBusinessDetailsOpen(true);
              }}
              className="bg-[#0F172A]/80 backdrop-blur-md rounded-xl sm:rounded-[14px] p-2.5 sm:p-3.5 shadow-[0_8px_25px_rgba(0,0,0,0.5)] border border-white/10 hover:border-emerald-500/40 flex flex-col justify-center items-center text-center h-[95px] sm:h-[135px] transition-all duration-300 w-full gap-0.5 sm:gap-1 cursor-pointer active:scale-[0.98]"
            >
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full flex items-center justify-center shrink-0 border border-emerald-500/30 bg-emerald-950/80 text-emerald-400 shadow-[0_0_12px_rgba(16,185,129,0.2)]">
                <TrendingUp className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.5} />
              </div>
              <span className="text-[9px] sm:text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider leading-none truncate w-full mt-0.5">Total Generated</span>
              <div className="text-[15px] sm:text-[22px] font-black text-white leading-none tracking-tight truncate w-full mt-0.5">
                ₹{totalBusinessGenerated.toLocaleString('en-IN')}
              </div>
              <div className="flex flex-col items-center justify-center gap-0.5 w-full mt-0.5">
                <span className="text-[7.5px] sm:text-[9px] font-bold text-[#9CA3AF] leading-none uppercase truncate w-full">
                  Network-wide passed
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setBusinessDetailsDirection('all');
                setIsBusinessDetailsOpen(true);
              }}
              className="bg-[#0F172A]/80 backdrop-blur-md rounded-xl sm:rounded-[14px] p-2.5 sm:p-3.5 shadow-[0_8px_25px_rgba(0,0,0,0.5)] border border-white/10 hover:border-blue-500/40 flex flex-col justify-center items-center text-center h-[95px] sm:h-[135px] transition-all duration-300 w-full gap-0.5 sm:gap-1 cursor-pointer active:scale-[0.98]"
            >
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full flex items-center justify-center shrink-0 border border-blue-500/30 bg-blue-950/80 text-blue-400 shadow-[0_0_12px_rgba(59,130,246,0.2)]">
                <Award className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.5} />
              </div>
              <span className="text-[9px] sm:text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider leading-none truncate w-full mt-0.5">Total Received</span>
              <div className="text-[15px] sm:text-[22px] font-black text-white leading-none tracking-tight truncate w-full mt-0.5">
                ₹{totalBusinessReceivedFiltered.toLocaleString('en-IN')}
              </div>
              <div className="flex flex-col items-center justify-center gap-0.5 w-full mt-0.5">
                <span className="text-[7.5px] sm:text-[9px] font-bold text-[#9CA3AF] leading-none uppercase truncate w-full">
                  Network-wide received
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setBusinessDetailsDirection('all');
                setIsBusinessDetailsOpen(true);
              }}
              className="bg-[#0F172A]/80 backdrop-blur-md rounded-xl sm:rounded-[14px] p-2.5 sm:p-3.5 shadow-[0_8px_25px_rgba(0,0,0,0.5)] border border-white/10 hover:border-amber-500/40 flex flex-col justify-center items-center text-center h-[95px] sm:h-[135px] transition-all duration-300 w-full gap-0.5 sm:gap-1 col-span-2 sm:col-span-1 lg:col-span-1 cursor-pointer active:scale-[0.98]"
            >
              <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full flex items-center justify-center shrink-0 border border-amber-500/30 bg-amber-950/80 text-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.2)]">
                <TrendingUp className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={2.5} />
              </div>
              <span className="text-[9px] sm:text-[11px] font-bold text-[#9CA3AF] uppercase tracking-wider leading-none truncate w-full mt-0.5">Network Volume</span>
              <div className="text-[15px] sm:text-[22px] font-black text-white leading-none tracking-tight truncate w-full mt-0.5">
                ₹{totalNetworkBusiness.toLocaleString('en-IN')}
              </div>
              <div className="flex flex-col items-center justify-center gap-0.5 w-full mt-0.5">
                <span className="text-[7.5px] sm:text-[9px] font-bold text-[#9CA3AF] leading-none uppercase truncate w-full">
                  Total transaction volume
                </span>
              </div>
            </button>
          </>
        )}
      </div>

      {/* Tabs / Section Header */}
      {!isMasterAdmin ? (
        <div className="flex p-1 bg-[#151C2E] rounded-xl sm:rounded-[12px] w-full md:w-fit border border-white/5">
          <button
            onClick={() => setActiveTab('sent')}
            className={cn(
              "flex-1 md:flex-none px-4 sm:px-6 py-1.5 sm:py-2.5 rounded-lg text-[11px] sm:text-xs font-semibold transition-all duration-300",
              activeTab === 'sent' ? "bg-primary text-white shadow-sm" : "text-neutral-400 hover:text-white"
            )}
          >
            Sent
          </button>
          <button
            onClick={() => setActiveTab('received')}
            className={cn(
              "flex-1 md:flex-none px-4 sm:px-6 py-1.5 sm:py-2.5 rounded-lg text-[11px] sm:text-xs font-semibold transition-all duration-300",
              activeTab === 'received' ? "bg-primary text-white shadow-sm" : "text-neutral-400 hover:text-white"
            )}
          >
            Received
          </button>
        </div>
      ) : (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4 p-4 sm:p-6 bg-[#111827] rounded-xl sm:rounded-[16px] border border-white/5 shadow-sm">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <div className="w-1.5 h-5 sm:h-6 bg-primary rounded-full" />
            <div>
              <h2 className="text-base sm:text-lg font-bold text-white tracking-tight">
                Business Activity Reports
              </h2>
              <p className="text-neutral-400 text-[10px] sm:text-xs font-medium tracking-wide">Viewing all business activity across the network.</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="px-4 sm:px-6 py-1.5 sm:py-2 bg-primary/10 text-primary rounded-full text-[9px] sm:text-[10px] font-bold uppercase tracking-[0.15em] sm:tracking-[0.2em] border border-primary/20">
              {isMasterAdmin ? 'Master Admin' : 'Chapter Admin'}
            </div>
          </div>
        </div>
      )}

      {/* Slips List */}
      <div className="space-y-2 sm:space-y-6 w-full">
        {loading ? (
          <div className="py-16 sm:py-24 text-center">
            <div className="w-12 h-12 sm:w-16 sm:h-16 border-4 border-primary/10 border-t-primary rounded-full animate-spin mx-auto mb-3 sm:mb-4" />
            <p className="text-[10px] sm:text-xs font-bold text-neutral-400 uppercase tracking-widest">Loading Slips...</p>
          </div>
        ) : (activeTab === 'sent' ? filteredSentSlips : activeTab === 'received' ? filteredReceivedSlips : filteredSlips).length > 0 ? (
          <div className="flex flex-col sm:grid sm:grid-cols-1 md:grid-cols-2 gap-0 sm:gap-6 divide-y divide-white/10 sm:divide-y-0 w-full">
            {(activeTab === 'sent' ? filteredSentSlips : activeTab === 'received' ? filteredReceivedSlips : filteredSlips).map((slip) => {
              const targetUser = activeTab === 'sent'
                ? allUsers.find(u => String(u.uid) === String(slip.toUserId) || String(u.id) === String(slip.toUserId))
                : allUsers.find(u => String(u.uid) === String(slip.fromUserId) || String(u.id) === String(slip.fromUserId));
              const businessCategory = targetUser?.category || targetUser?.businessCategory || 'General';

              return (
                <motion.div
                  layout
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  key={slip.id}
                  className="group bg-transparent sm:bg-[#111827] rounded-none sm:rounded-[16px] border-none sm:border sm:border-white/5 shadow-none sm:shadow-sm sm:hover:border-white/10 transition-all duration-300"
                >
                  {/* MOBILE COMPACT LIST (visible only on mobile) */}
                  <div 
                    className="sm:hidden flex items-center justify-between py-3 px-2 cursor-pointer gap-2"
                    onClick={() => setSelectedSlipForDetails(slip)}
                  >
                    <div className="flex flex-col min-w-0 pr-2">
                      <span className="text-[13px] font-bold text-white truncate leading-tight">
                        {`${getUserName(slip.fromUserId)} → ${getUserName(slip.toUserId)}`}
                      </span>
                      <span className="text-[11px] text-neutral-400 truncate mt-0.5">
                        Given By: {getUserName(slip.fromUserId)} • Received By: {getUserName(slip.toUserId)}
                      </span>
                      <span className="text-[10px] text-neutral-500 truncate mt-0.5">
                        {format(new Date(slip.createdAt), 'dd MMM yyyy')}
                        {(slip as any).businessRequirement || slip.notes ? ` • ${(slip as any).businessRequirement || slip.notes}` : ''}
                      </span>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-[14px] font-bold text-emerald-400">
                        ₹{Number(slip.businessValue || slip.business_value || slip.amount || 0).toLocaleString('en-IN')}
                      </div>
                    </div>
                  </div>

                  {/* DESKTOP CARD (hidden on mobile, visible on sm and up) */}
                  <div className="hidden sm:block p-6 space-y-4">
                  {/* Top Bar: Slip Number, Status Badge & Date/Time */}
                  <div className="flex items-center justify-between pb-3 sm:pb-4 border-b border-white/5">
                    <div className="flex items-center gap-2">
                      <div className={cn(
                        "w-8 h-8 sm:w-9 sm:h-9 rounded-lg flex items-center justify-center shadow-sm shrink-0",
                        activeTab === 'sent' ? "bg-emerald-500/10 text-emerald-400" : 
                        activeTab === 'received' ? "bg-primary/10 text-primary" : "bg-[#151C2E] text-neutral-400"
                      )}>
                        {activeTab === 'sent' ? <TrendingUp className="w-4 h-4 sm:w-4.5 sm:h-4.5" /> : <Award className="w-4 h-4 sm:w-4.5 sm:h-4.5" />}
                      </div>
                      <div>
                        <span className="text-[11px] sm:text-xs font-bold text-white tracking-wide block">
                          #TYS-{slip.id.slice(-6).toUpperCase()}
                        </span>
                        <span className="inline-block px-2 py-0.5 text-[8px] sm:text-[9px] font-bold uppercase rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 mt-0.5">
                          Completed
                        </span>
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="text-[9px] sm:text-[10px] font-medium text-neutral-400 block">
                        {format(new Date(slip.createdAt), 'dd MMM yyyy, hh:mm a')}
                      </span>
                    </div>
                  </div>

                  {/* Grid Details */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-4 py-1 sm:py-2">
                    <div className="space-y-0.5 sm:space-y-1">
                      <p className="text-[9px] sm:text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">Given By</p>
                      <Link 
                        to={`/profile?id=${slip.fromUserId}`}
                        onClick={(e) => e.stopPropagation()}
                        className="text-[11px] sm:text-xs font-bold text-white hover:text-primary transition-colors truncate block"
                      >
                        {getUserName(slip.fromUserId)}
                      </Link>
                    </div>

                    <div className="space-y-0.5 sm:space-y-1">
                      <p className="text-[9px] sm:text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">Received By</p>
                      <Link 
                        to={`/profile?id=${slip.toUserId}`}
                        onClick={(e) => e.stopPropagation()}
                        className="text-[11px] sm:text-xs font-bold text-white hover:text-primary transition-colors truncate block"
                      >
                        {getUserName(slip.toUserId)}
                      </Link>
                    </div>

                    <div className="space-y-0.5 sm:space-y-1">
                      <p className="text-[9px] sm:text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">Date</p>
                      <p className="text-[11px] sm:text-xs font-semibold text-white">
                        {format(new Date(slip.createdAt), 'dd MMM yyyy')}
                      </p>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">Amount</p>
                      <p className="text-sm font-bold text-emerald-400 tracking-tight">
                        ₹{Number(slip.businessValue || slip.business_value || slip.amount || 0).toLocaleString('en-IN')}
                      </p>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">Customer</p>
                      <p className="text-xs font-semibold text-white truncate">{slip.customerName || 'N/A'}</p>
                    </div>

                    <div className="space-y-1">
                      <p className="text-[10px] font-semibold text-neutral-400 uppercase tracking-wider">Category</p>
                      <span className="inline-block px-2 py-0.5 text-[9px] sm:text-[10px] font-semibold text-neutral-300 bg-white/5 rounded-md border border-white/10 truncate max-w-full">
                        {businessCategory}
                      </span>
                    </div>
                  </div>

                  {/* Description & View Details Footer */}
                  <div className="pt-3 border-t border-white/5 flex items-center justify-between gap-2">
                    {((slip as any).businessRequirement || slip.notes) ? (
                      <p className="text-xs text-neutral-300 italic line-clamp-1 leading-relaxed max-w-[70%]">
                        "{(slip as any).businessRequirement || slip.notes}"
                      </p>
                    ) : <div />}
                    <div className="flex items-center gap-4 shrink-0 ml-auto">
                      {(() => {
                        const viewerIds = getCandidateUserIds(profile).map((id) => id.toLowerCase());
                        const slipSenderIds = [
                          slip.fromUserId,
                          (slip as any).from_user_id,
                          (slip as any).sender_id,
                          (slip as any).submitted_by,
                        ]
                          .filter(Boolean)
                          .map((id) => String(id).trim().toLowerCase());
                        return slipSenderIds.some((id) => viewerIds.includes(id));
                      })() && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingSlip(slip);
                          }}
                          className="text-xs font-bold text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          <Pencil size={12} /> Edit
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSlipToDelete(slip);
                        }}
                        className="text-xs font-bold text-red-500 hover:underline flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedSlipForDetails(slip);
                        }}
                        className="text-xs font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        View Details <ChevronRight size={14} />
                      </button>
                    </div>
                  </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        ) : (
          <div className="py-32 text-center bg-[#111827] rounded-[2.5rem] border border-dashed border-white/5">
            <div className="w-20 h-20 bg-[#151C2E] rounded-full flex items-center justify-center mx-auto mb-6 text-neutral-600">
              {activeTab === 'sent' ? <TrendingUp size={40} /> : <Award size={40} />}
            </div>
            <h3 className="text-xl font-bold text-white uppercase tracking-tight mb-2">
              {activeTab === 'sent' ? 'No slips sent yet' : 'No slips received yet'}
            </h3>
            <p className="text-neutral-400 text-sm font-medium max-w-md mx-auto">
              {activeTab === 'sent' 
                ? 'Submit your first thank you slip once a referral converts into business.' 
                : 'When other members generate business from your referrals, they will appear here.'}
            </p>
          </div>
        )}
      </div>

      {/* Submit Slip Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsModalOpen(false);
            setShowSuccess(false);
          }
        }}
        title="Submit Thank You Slip"
      >
        {showSuccess ? (
          <div className="py-8 text-center space-y-4">
            <div className="w-20 h-20 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 size={48} />
            </div>
            <h3 className="text-2xl font-bold text-white uppercase tracking-tight">Slip Submitted!</h3>
            <p className="text-neutral-400 font-medium">Thank you for sharing your business success.</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6">
            {error && (
              <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
                <AlertCircle size={18} />
                {error}
              </div>
            )}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">
                  Select Referral {!isOffline && <span className="text-red-400">*</span>}
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer select-none px-2.5 py-1 rounded-lg bg-[#151C2E] border border-white/10 hover:border-primary/40 transition-all">
                  <input
                    type="checkbox"
                    checked={isOffline}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setIsOffline(checked);
                      if (checked) {
                        setFormData(prev => ({
                          ...prev,
                          referralId: '',
                          businessRequirement: 'Offline Referral',
                          customerName: prev.customerName || '',
                          senderName: prev.senderName || '',
                          referralDate: format(new Date(), 'dd MMM yyyy')
                        }));
                      } else {
                        setFormData(prev => ({
                          ...prev,
                          referralId: '',
                          businessRequirement: '',
                          customerName: '',
                          contactPhone: '',
                          senderName: '',
                          referralDate: ''
                        }));
                        setOfflineMemberId('');
                      }
                    }}
                    className="w-4 h-4 rounded border-white/20 bg-black/40 text-primary focus:ring-primary focus:ring-offset-0 cursor-pointer accent-[#E53935]"
                  />
                  <span className={cn(
                    "text-xs font-semibold transition-colors",
                    isOffline ? "text-primary font-bold" : "text-neutral-300"
                  )}>
                    Offline Referral
                  </span>
                </label>
              </div>

              <select
                required={!isOffline}
                disabled={isOffline}
                value={formData.referralId}
                onChange={(e) => handleReferralSelect(e.target.value)}
                className={cn(
                  "w-full px-4 py-3 rounded-[12px] border transition-all text-sm font-medium",
                  isOffline
                    ? "border-white/5 bg-[#111827]/60 text-neutral-500 cursor-not-allowed"
                    : "border-white/5 bg-[#151C2E] text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none"
                )}
              >
                <option value="" className="bg-[#111827]">
                  {isOffline ? "Offline Referral selected (no referral required)" : "Choose an eligible converted referral..."}
                </option>
                {!isOffline && referrals.map((r) => {
                  const dateStr = r.createdAt ? format(new Date(r.createdAt), 'dd MMM yyyy') : '';
                  return (
                    <option key={r.id} value={r.id} className="bg-[#111827]">
                      {r.contactName || 'Client'} - {r.requirement || 'Requirement'} {dateStr ? `(${dateStr})` : ''}
                    </option>
                  );
                })}
              </select>
              {!isOffline && (
                <p className="text-xs text-neutral-400">Only referrals received by you that haven't received a Thank You Slip yet will appear here.</p>
              )}
            </div>

            {isOffline && (
              <div className="space-y-4 p-4 rounded-[12px] bg-[#151C2E]/70 border border-primary/20">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
                  <p className="text-[10px] font-bold text-primary uppercase tracking-wider">Offline Referral Details</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">
                      Referral Given By (Member) <span className="text-red-400">*</span>
                    </label>
                    <OfflineReferralMemberSelect
                      members={eligibleOfflineMembers}
                      value={offlineMemberId}
                      userChapterId={String(profile?.chapter_id || (profile as any)?.chapterId || '')}
                      onChange={(mId, memberObj) => {
                        setOfflineMemberId(mId);
                        const mName = memberObj?.displayName || memberNames[mId] || 'Member';
                        setFormData(prev => ({
                          ...prev,
                          senderName: mName
                        }));
                      }}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Customer Name</label>
                    <input
                      type="text"
                      value={formData.customerName}
                      onChange={(e) => setFormData({ ...formData, customerName: e.target.value })}
                      placeholder="e.g. Client / Customer Name"
                      className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Customer Mobile Number</label>
                    <div className="relative">
                      <input
                        type="tel"
                        value={formData.contactPhone}
                        onChange={(e) => setFormData({ ...formData, contactPhone: e.target.value })}
                        placeholder="e.g. +91 98765 43210"
                        className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                      />
                    </div>
                  </div>

                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Business Requirement / Description</label>
                    <input
                      type="text"
                      value={formData.businessRequirement}
                      onChange={(e) => setFormData({ ...formData, businessRequirement: e.target.value })}
                      placeholder="e.g. Offline Client Project"
                      className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                    />
                  </div>
                </div>
              </div>
            )}

            {!isOffline && formData.referralId && (
              <div className="space-y-4 p-4 rounded-[12px] bg-[#151C2E]/70 border border-white/5">
                <p className="text-[10px] font-bold text-primary uppercase tracking-wider">Auto-filled Referral Details</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Customer Name</label>
                    <input
                      required
                      type="text"
                      value={formData.customerName}
                      onChange={(e) => setFormData({ ...formData, customerName: e.target.value })}
                      placeholder="Customer Name"
                      className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Customer Mobile Number</label>
                    <div className="relative">
                      <input
                        type="tel"
                        value={formData.contactPhone}
                        onChange={(e) => setFormData({ ...formData, contactPhone: e.target.value })}
                        placeholder="Customer Mobile Number"
                        className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                      />
                    </div>
                  </div>

                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Business Requirement</label>
                    <input
                      type="text"
                      value={formData.businessRequirement}
                      onChange={(e) => setFormData({ ...formData, businessRequirement: e.target.value })}
                      placeholder="Business Requirement"
                      className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Referral Sender Name</label>
                    <input
                      type="text"
                      readOnly
                      value={formData.senderName}
                      className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827]/60 text-neutral-300 text-xs outline-none cursor-not-allowed"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider">Referral Date</label>
                    <input
                      type="text"
                      readOnly
                      value={formData.referralDate}
                      className="w-full px-3 py-2 rounded-[8px] border border-white/5 bg-[#111827]/60 text-neutral-300 text-xs outline-none cursor-not-allowed"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Transaction Value (₹)</label>
              <div className="relative">
                <div className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-400">
                  <IndianRupee size={18} />
                </div>
                <input
                  required
                  type="number"
                  value={formData.businessValue}
                  onChange={(e) => setFormData({ ...formData, businessValue: e.target.value })}
                  placeholder="0.00"
                  className="w-full pl-12 pr-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all text-sm"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Thank You Message (Optional)</label>
              <textarea
                value={formData.notes}
                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                placeholder="Write a thank you message to the referrer..."
                rows={3}
                className="w-full px-4 py-3 rounded-[12px] border border-white/5 bg-[#151C2E] text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all resize-none text-sm"
              />
              <p className="text-xs text-neutral-400 italic">This message will be visible to the member who provided the referral.</p>
            </div>

            <div className="sticky bottom-0 bg-[#111827] pt-3 pb-2 sm:pb-1 -mx-4 px-4 sm:-mx-6 sm:px-6 border-t border-white/5 shadow-xl z-10 mt-6">
              <button
                type="submit"
                disabled={isSubmitting}
                className={cn(
                  "w-full py-3.5 sm:py-4 bg-primary text-white rounded-xl sm:rounded-[12px] font-bold hover:bg-primary/90 transition-all shadow-2xl active:scale-[0.98] flex items-center justify-center gap-2 text-xs uppercase tracking-widest cursor-pointer",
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
        )}
      </Modal>

              {testimonialReceiver && (
                <WriteTestimonialModal
                  isOpen={showWriteModal}
                  onClose={() => setShowWriteModal(false)}
                  author={profile}
                  receiver={testimonialReceiver}
                />
              )}

      {/* Thank You Slip Details Modal */}
      <Modal
        isOpen={selectedSlipForDetails !== null}
        onClose={() => setSelectedSlipForDetails(null)}
        title="Thank You Slip Details"
      >
        {selectedSlipForDetails && (() => {
          const senderId = selectedSlipForDetails.fromUserId || (selectedSlipForDetails as any).from_user_id || (selectedSlipForDetails as any).submitted_by;
          const receiverId = selectedSlipForDetails.toUserId || (selectedSlipForDetails as any).to_user_id;

          const senderName = getUserName(senderId);
          const receiverName = getUserName(receiverId);

          const formattedDate = selectedSlipForDetails.createdAt
            ? format(new Date(selectedSlipForDetails.createdAt), 'dd MMM yyyy')
            : 'Unknown Date';
          const formattedAmount = `₹${Number(selectedSlipForDetails.businessValue || (selectedSlipForDetails as any).business_value || (selectedSlipForDetails as any).amount || 0).toLocaleString('en-IN')}`;
          const descriptionText =
            (selectedSlipForDetails as any).businessRequirement ||
            (selectedSlipForDetails as any).business_requirement ||
            selectedSlipForDetails.notes ||
            'Thank you';

          return (
            <div className="space-y-4 p-1">
              <div className="p-4 sm:p-5 bg-[#151C2E] rounded-[16px] sm:rounded-[20px] border border-white/10 space-y-3 shadow-xl w-full max-w-full overflow-hidden">
                {/* Referral */}
                <div className="flex items-center justify-between pb-3 border-b border-white/5">
                  <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Referral:</span>
                  <span className="text-sm font-bold text-primary text-right max-w-[60%] break-words">
                    {isOfflineSlip(selectedSlipForDetails)
                      ? "Offline Referral"
                      : `#REF-${(selectedSlipForDetails.referralId || 'N/A').slice(-6).toUpperCase()}`}
                  </span>
                </div>

                {/* Given By */}
                <div className="flex items-center justify-between pb-3 border-b border-white/5">
                  <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Given By:</span>
                  <span className="text-sm font-bold text-white text-right max-w-[60%] break-words">{senderName}</span>
                </div>

                {/* Received By */}
                <div className="flex items-center justify-between pb-3 border-b border-white/5">
                  <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Received By:</span>
                  <span className="text-sm font-bold text-white text-right max-w-[60%] break-words">{receiverName}</span>
                </div>

                {/* Date */}
                <div className="flex items-center justify-between pb-3 border-b border-white/5">
                  <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Date:</span>
                  <span className="text-sm font-semibold text-white text-right max-w-[60%] break-words">{formattedDate}</span>
                </div>

                {/* Amount */}
                <div className="flex items-center justify-between pb-3 border-b border-white/5">
                  <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Amount:</span>
                  <span className="text-base font-extrabold text-emerald-400 text-right max-w-[60%] truncate">{formattedAmount}</span>
                </div>

                {/* Description */}
                <div className="flex flex-col gap-1.5 pt-1">
                  <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider">Description:</span>
                  <p className="text-xs text-neutral-200 leading-relaxed italic bg-black/20 p-3 rounded-xl border border-white/5">
                    {descriptionText}
                  </p>
                </div>
                {selectedSlipForDetails.notes && (selectedSlipForDetails as any).businessRequirement && selectedSlipForDetails.notes !== (selectedSlipForDetails as any).businessRequirement && (
                  <div className="flex flex-col gap-1 pt-1">
                    <span className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider">Remarks:</span>
                    <p className="text-xs text-neutral-300 leading-relaxed italic bg-black/20 p-2.5 rounded-xl border border-white/5">
                      {selectedSlipForDetails.notes}
                    </p>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                <div className="flex items-center gap-2">
                  {(() => {
                    const viewerIds = getCandidateUserIds(profile).map((id) => id.toLowerCase());
                    const slipSenderIds = [
                      selectedSlipForDetails.fromUserId,
                      (selectedSlipForDetails as any).from_user_id,
                      (selectedSlipForDetails as any).sender_id,
                      (selectedSlipForDetails as any).submitted_by,
                    ]
                      .filter(Boolean)
                      .map((id) => String(id).trim().toLowerCase());
                    return slipSenderIds.some((id) => viewerIds.includes(id));
                  })() && (
                    <button
                      type="button"
                      onClick={() => {
                        const slipToEdit = selectedSlipForDetails;
                        setSelectedSlipForDetails(null);
                        setEditingSlip(slipToEdit);
                      }}
                      className="px-4 py-2.5 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 font-bold text-xs rounded-xl transition-all cursor-pointer border border-emerald-500/30 flex items-center gap-1.5"
                    >
                      <Pencil size={13} /> Edit Slip
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSlipForDetails(null);
                      setSlipToDelete(selectedSlipForDetails);
                    }}
                    className="px-4 py-2.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 font-bold text-xs rounded-xl transition-all cursor-pointer border border-red-500/20"
                  >
                    Delete Slip
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSlipForDetails(null)}
                  className="px-5 py-2.5 bg-white/10 hover:bg-white/15 text-white font-bold text-xs rounded-xl transition-all cursor-pointer ml-auto"
                >
                  Close
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={!!slipToDelete}
        onClose={() => setSlipToDelete(null)}
        title="Delete Thank You Slip"
        maxWidth="max-w-md"
      >
        <div className="flex flex-col gap-5 p-1">
          <div className="flex items-start gap-4">
            <div className="w-10 h-10 rounded-full bg-red-500/10 flex items-center justify-center shrink-0 border border-red-500/20">
              <AlertTriangle className="w-5 h-5 text-red-400" />
            </div>
            <div>
              <h3 className="text-[15px] font-bold text-white mb-2">Confirm Deletion</h3>
              <p className="text-sm text-neutral-400 leading-relaxed">
                Are you sure you want to delete this Thank You slip? This action cannot be undone and will permanently remove this slip from all reports and records.
              </p>
            </div>
          </div>
          
          <div className="flex flex-col-reverse sm:flex-row items-center gap-3 mt-4 pt-5 border-t border-white/10">
            <button
              onClick={() => setSlipToDelete(null)}
              className="w-full sm:w-auto px-5 py-2.5 rounded-xl font-bold text-sm text-white bg-[#151C2E] hover:bg-[#1E293B] border border-white/10 transition-all text-center cursor-pointer"
              disabled={isDeleting}
            >
              Cancel
            </button>
            <button
              onClick={confirmDeleteSlip}
              disabled={isDeleting}
              className="w-full sm:w-auto px-5 py-2.5 rounded-xl font-bold text-sm text-white bg-red-600 hover:bg-red-500 transition-all text-center cursor-pointer flex items-center justify-center gap-2"
            >
              {isDeleting ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  Deleting...
                </>
              ) : (
                'Delete Slip'
              )}
            </button>
          </div>
        </div>
      </Modal>

      <BusinessValueDetailsModal
        isOpen={isBusinessDetailsOpen}
        onClose={() => setIsBusinessDetailsOpen(false)}
        title="Business Value — Transaction Details"
        transactions={authorizedTransactions}
        initialDirection={businessDetailsDirection}
        loading={loading}
      />

      <SubmitThankYouSlipModal
        isOpen={editingSlip !== null}
        editingSlip={editingSlip}
        onClose={() => setEditingSlip(null)}
        onSuccess={() => {
          setEditingSlip(null);
        }}
      />
    </div>
  );
}
