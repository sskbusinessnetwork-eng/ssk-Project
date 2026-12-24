import { Avatar } from '../components/Avatar';
import { supabase } from '../lib/supabaseClient';
import React, { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue, memo } from 'react';
import { motion } from 'motion/react';
import { 
  Plus, 
  Users, 
  Calendar, 
  Clock, 
  CheckCircle2, 
  Search,
  UserPlus,
  History,
  ChevronRight,
  X,
  AlertTriangle,
  AlertCircle,
  RotateCcw,
  Settings
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { databaseService } from '../services/databaseService';
import { notificationService } from '../services/notificationService';
import { OneToOneMeeting, UserProfile } from '../types';
import { Modal } from '../components/Modal';
import { isAfter, parseISO, isValid, addDays, addWeeks, addMonths } from 'date-fns';
import { safeFormat as format } from '../utils/dateUtils';
import { where, orderBy, collection, getDocs, query, or, invalidateDocsCache } from '../lib/database';
import { db } from '../lib/database';
import { cn } from '../lib/utils';
import { formatTime12h, parseTo12hParts, parseTimeTo24h } from '../utils/timeUtils';
import { getCleanFullName, isChapterLeaderRole } from '../utils/authUtils';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { isMemberActive, getTodayISTYMD } from '../utils/memberStatus';
import { getISTNow } from '../utils/recurringMeetingUtils';
import { getDirectorySnapshot, withTimeout, fetchWithTimeout } from '../utils/directoryCache';
import {
  extractMemberExtraData,
  extractCleanPhotoUrl,
  buildCategoryLookup,
  resolveMemberCategory
} from '../components/OfflineReferralMemberSelect';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';
import { isExcludedAdminMember } from '../utils/adminExclusion';

const WEEKDAYS: Record<string, number> = {
  'Sunday': 0,
  'Monday': 1,
  'Tuesday': 2,
  'Wednesday': 3,
  'Thursday': 4,
  'Friday': 5,
  'Saturday': 6
};

function calculateNextOccurrenceDate(
  currentDateStr: string,
  frequency: 'daily' | 'weekly' | 'monthly',
  targetDay?: string
): string {
  try {
    const d = currentDateStr ? parseISO(currentDateStr) : new Date();
    if (!isValid(d)) return getTodayISTYMD();

    let nextDate: Date;
    const freqLower = (frequency || 'weekly').toLowerCase();

    if (freqLower === 'daily') {
      nextDate = addDays(d, 1);
    } else if (freqLower === 'monthly') {
      nextDate = addMonths(d, 1);
    } else {
      // weekly
      nextDate = addWeeks(d, 1);
      if (targetDay && WEEKDAYS[targetDay] !== undefined) {
        const targetDayNum = WEEKDAYS[targetDay];
        while (nextDate.getDay() !== targetDayNum) {
          nextDate = addDays(nextDate, 1);
        }
      }
    }
    return format(nextDate, 'yyyy-MM-dd');
  } catch (e) {
    console.warn("Error calculating next occurrence date:", e);
    return getTodayISTYMD();
  }
}

function getMeetingExactDateTime(meeting: any): Date {
  if (!meeting || !meeting.date) return new Date();
  const dateStr = typeof meeting.date === 'string' ? meeting.date.split('T')[0] : '';
  let year = 2000, month = 0, day = 1;
  if (dateStr && dateStr.includes('-')) {
    const parts = dateStr.split('-').map(Number);
    year = parts[0] || 2000;
    month = (parts[1] || 1) - 1;
    day = parts[2] || 1;
  } else {
    const d = new Date(meeting.date);
    year = d.getFullYear();
    month = d.getMonth();
    day = d.getDate();
  }
  const { hours, minutes } = parseTimeTo24h(meeting.time || '10:00 AM');
  return new Date(year, month, day, hours, minutes, 0, 0);
}

const getUserFullName = (user: any): string => {
  if (!user) return '';
  const rawName = user.full_name || user.name || `${user.first_name || ''} ${user.last_name || ''}`.trim();
  if (!rawName) return '';
  return getCleanFullName(rawName);
};

import { getDisplayPosition } from '../utils/authUtils';

const formatUserRoleOrPosition = (user: any): string => {
  if (!user) return 'Member';
  return getDisplayPosition(user.position || user.chapter_position || user.chapterPosition, user.role);
};

const getUserFullAddress = (user: any): string => {
  if (!user) return '';

  let extra: any = {};
  const rawPhoto = user.profile_photo || user.photo_url || user.photoURL || user.profilePhoto || '';
  if (typeof rawPhoto === 'string' && rawPhoto.includes('|||')) {
    try {
      extra = JSON.parse(rawPhoto.split('|||')[1] || '{}');
    } catch (e) {
      console.warn("Failed to parse packed profile_photo JSON:", e);
    }
  }

  const pick = (...vals: any[]): string => {
    for (const v of vals) {
      if (v !== undefined && v !== null) {
        const s = String(v).trim();
        if (s && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined') return s;
      }
    }
    return '';
  };

  const addr = pick(user.address, extra.address, user.street, extra.street, user.business_address, extra.business_address, user.businessAddress, extra.businessAddress, user.address_line1, extra.address_line1, user.addressLine1, extra.addressLine1);
  const area = pick(user.area, extra.area, user.locality, extra.locality);
  const city = pick(user.city, extra.city, user.business_city, extra.business_city, user.businessCity, extra.businessCity);
  const state = pick(user.state, extra.state, user.business_state, extra.business_state, user.businessState, extra.businessState);
  const pincode = pick(user.pincode, extra.pincode, user.pin_code, extra.pin_code, user.pinCode, extra.pinCode, user.zip, extra.zip, user.postal_code, extra.postal_code, user.postalCode, extra.postalCode);

  const addressParts = [addr, area, city, state].filter(Boolean);

  let fullAddress = addressParts.join(', ');
  if (pincode) {
    if (fullAddress) {
      fullAddress += ` - ${pincode}`;
    } else {
      fullAddress = pincode;
    }
  }

  return fullAddress.trim();
};

export function OneToOneMeetings() {
  const { profile } = useAuth();
  const isAdmin = profile?.role === 'MASTER_ADMIN';
  const isChapterAdmin = isChapterLeaderRole(profile);
  const [meetings, setMeetings] = useState<OneToOneMeeting[]>([]);
  const [members, setMembers] = useState<UserProfile[]>([]);
  const [allUsersList, setAllUsersList] = useState<any[]>([]);
  const [chapterMap, setChapterMap] = useState<Map<string, string>>(new Map());
  const chapterMapRef = useRef<Map<string, string>>(new Map());
  const categoryLookupRef = useRef<{ categoryMap: Map<string, string>; validCategoryNames: Set<string> }>({
    categoryMap: new Map(),
    validCategoryNames: new Set()
  });

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [selectedMemberId, setSelectedMemberId] = useState('');
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [historyType, setHistoryType] = useState<'scheduled' | 'attended' | 'all'>('all');
  
  // Member Dropdown Tab Filter & Location Option State
  const [memberTab, setMemberTab] = useState<'my_chapter' | 'all'>('my_chapter');
  const [locationType, setLocationType] = useState<'' | 'Online' | 'My Address' | 'Member Address'>('');
  
  // Form state
  const [formData, setFormData] = useState({
    title: '',
    participantId: '',
    date: '',
    time: '',
    venue: '',
    notes: ''
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);

  // Attendance & Reschedule Modal State
  const [isAttendanceModalOpen, setIsAttendanceModalOpen] = useState(false);
  const [isRescheduleModalOpen, setIsRescheduleModalOpen] = useState(false);
  const [updatingMeeting, setUpdatingMeeting] = useState<OneToOneMeeting | null>(null);

  const [creatorAttendance, setCreatorAttendance] = useState<'PRESENT' | 'ABSENT'>('PRESENT');
  const [receiverAttendance, setReceiverAttendance] = useState<'PRESENT' | 'ABSENT'>('PRESENT');

  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');
  const [rescheduleVenue, setRescheduleVenue] = useState('');
  const [rescheduleLocationOption, setRescheduleLocationOption] = useState<'' | 'Online Meeting' | 'My Address' | 'Selected Member Address'>('');


  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const updateId = params.get('update');
    const action = params.get('action');
    const openModal = params.get('openModal');

    if ((action === 'new' || openModal === 'true') && !isModalOpen) {
      handleOpenScheduleModal();
    }

    if (updateId && meetings.length > 0) {
      const meetingToUpdate = meetings.find(m => m.id === updateId);
      if (meetingToUpdate && !isAttendanceModalOpen) {
        handleOpenAttendanceModal(meetingToUpdate);
        // Clear param so it doesn't reopen
        window.history.replaceState({}, '', '/one-to-one');
      }
    }
  }, [meetings]);

  const normalizeFetchedUser = useCallback(
    (doc: any, categoryMap: Map<string, string>, validCategoryNames: Set<string>, cmap: Map<string, string>) => {
      const rawPhoto = doc.profile_photo || doc.photo_url || doc.photoURL || doc.profilePhoto || '';
      const extraData = extractMemberExtraData(rawPhoto);
      const photo = extractCleanPhotoUrl(rawPhoto);

      const merged: any = { ...doc };
      Object.keys(extraData).forEach((k) => {
        const v = extraData[k];
        if (v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '')) {
          merged[k] = v;
        }
      });

      const resolvedCategory = resolveMemberCategory(doc, extraData, categoryMap, validCategoryNames);
      const chapId = String(merged.chapter_id || merged.chapterId || '').trim();
      const mappedChapName = chapId ? cmap.get(chapId.toLowerCase()) || cmap.get(chapId) || '' : '';

      return {
        ...merged,
        category: resolvedCategory,
        business_category: resolvedCategory,
        businessCategory: resolvedCategory,
        chapter_name: mappedChapName || merged.chapter_name || merged.chapterName || '',
        chapterName: mappedChapName || merged.chapterName || merged.chapter_name || '',
        photoURL: photo,
        profile_photo: photo,
        photo_url: photo,
        uid: doc.id
      };
    },
    []
  );

  const refreshUsersAndChapters = useCallback(async (forceRefresh = false) => {
    try {
      const snapshot = await getDirectorySnapshot({ forceRefresh, timeoutMs: 12_000 });

      const cmap = new Map<string, string>();
      if (snapshot.chapters.length > 0) {
        snapshot.chapters.forEach((c: any) => {
          const chapLabel = c.chapter_name || c.name || '';
          if (c.id && chapLabel) {
            cmap.set(String(c.id).trim().toLowerCase(), chapLabel);
            cmap.set(String(c.id).trim(), chapLabel);
          }
        });
        chapterMapRef.current = cmap;
        setChapterMap(cmap);
      }

      const catLookup = buildCategoryLookup(snapshot.categories);
      categoryLookupRef.current = catLookup;

      if (snapshot.users.length > 0) {
        const sortedUsers = [...snapshot.users].sort((a: any, b: any) =>
          String(a.name || '').localeCompare(String(b.name || ''))
        );
        const processedUsers = sortedUsers.map((doc: any) =>
          normalizeFetchedUser(doc, catLookup.categoryMap, catLookup.validCategoryNames, cmap)
        );

        setAllUsersList(processedUsers);

        const currentChapterId = profile?.chapter_id || profile?.chapterId;
        const memberList = processedUsers
          .filter((m: any) => {
            if (m.deleted === true || m.deleted === 'true' || m.status === 'DELETED' || m.membershipStatus === 'DELETED') return false;
            if (isExcludedAdminMember(m)) return false;
            if (!isMemberActive(m)) return false;
            const statusUpper = String(m.membership_status || m.membershipStatus || m.status || '').trim().toUpperCase();
            if (statusUpper === 'INACTIVE' || statusUpper === 'SUSPENDED') return false;
            if (currentChapterId && profile?.role !== 'MASTER_ADMIN') {
              return String(m.chapter_id) === String(currentChapterId);
            }
            return true;
          })
          .map((doc: any) => {
            const cleanName = getUserFullName(doc) || doc.name || doc.displayName || 'Member';
            return {
              ...doc,
              uid: doc.uid || doc.id,
              id: doc.id || doc.uid,
              name: cleanName
            } as UserProfile;
          });

        setMembers(memberList);
      }
    } catch (err) {
      console.error("Refresh users and chapters error:", err);
    }
  }, [profile?.chapter_id, profile?.chapterId, profile?.role, normalizeFetchedUser]);

  const formatOneToOneMeetingsList = useCallback((rows: any[]): OneToOneMeeting[] => {
    return (rows || []).map((m: any) => {
      const senderId = m.sender_id || m.organizer_id || m.creatorId;
      const receiverId = m.receiver_id || m.member_id || (m.participant_ids && m.participant_ids[0]) || (m.participantIds && m.participantIds[0]);

      return {
        id: m.id,
        title: m.title || '1:1 Meeting',
        organizer_id: senderId,
        creatorId: senderId,
        sender_id: senderId,
        member_id: receiverId,
        receiver_id: receiverId,
        participantIds: [receiverId].filter(Boolean),
        chapter_id: m.chapter_id,
        date: m.scheduled_date || m.date || getTodayISTYMD(),
        time: m.scheduled_time || m.meeting_time || m.time || '10:00 AM',
        venue: m.meeting_location || m.venue || 'Online Meeting',
        notes: m.notes || '',
        status: m.status || 'UPCOMING',
        attendance: m.attendance || {},
        is_recurring: m.is_recurring || false,
        recurring_schedule_id: m.recurring_schedule_id || null,
        createdAt: m.created_at || m.createdAt
      } as OneToOneMeeting;
    });
  }, []);

  const fetchMeetingsAndUsers = useCallback(async () => {
    try {
      setLoading(true);
      const [, meetingsRes] = await withTimeout(
        Promise.all([
          refreshUsersAndChapters(true),
          supabase
            .from('one_to_one_meetings')
            .select('*')
            .order('scheduled_date', { ascending: false })
        ]),
        12_000,
        'Loading one-to-one meetings'
      );

      if (meetingsRes?.data && !meetingsRes?.error) {
        setMeetings(formatOneToOneMeetingsList(meetingsRes.data));
      }
    } catch (err) {
      console.error("Fetch meetings and users error:", err);
    } finally {
      setLoading(false);
    }
  }, [refreshUsersAndChapters, formatOneToOneMeetingsList]);

  useEffect(() => {
    if (!profile) {
      setLoading(false);
      return;
    }

    refreshUsersAndChapters(false);

    const myIds = Array.from(new Set([profile.uid, profile.id].filter(Boolean).map(String)));
    const meetingsConstraints = (isAdmin || isChapterAdmin)
      ? [orderBy('scheduled_date', 'desc')]
      : [
          or(
            ...myIds.flatMap(uidVal => [
              where('organizer_id', '==', uidVal),
              where('member_id', '==', uidVal),
              where('sender_id', '==', uidVal),
              where('receiver_id', '==', uidVal)
            ])
          ),
          orderBy('scheduled_date', 'desc')
        ];

    const unsubscribe = databaseService.subscribe<OneToOneMeeting>(
      'one_to_one_meetings',
      meetingsConstraints,
      (data) => {
        setMeetings(formatOneToOneMeetingsList(data || []));
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [profile?.uid, profile?.id, profile?.chapter_id, profile?.role, isAdmin, isChapterAdmin, refreshUsersAndChapters, formatOneToOneMeetingsList]);

  // Listen for profile-updated and members-refresh events (debounced); dashboard-refresh is already handled by subscribe()
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handleRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        refreshUsersAndChapters(true);
      }, 200);
    };
    window.addEventListener('profile-updated', handleRefresh);
    window.addEventListener('members-refresh', handleRefresh);
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      window.removeEventListener('profile-updated', handleRefresh);
      window.removeEventListener('members-refresh', handleRefresh);
    };
  }, [refreshUsersAndChapters]);

  // Derive Logged In User Record & Chapter ID
  const currentAuthId = profile?.id || profile?.uid;
  const currentUserRecord = useMemo(() => {
    const foundInList = allUsersList.find(u => String(u.id) === String(currentAuthId) || String(u.uid) === String(currentAuthId));
    if (foundInList && getUserFullAddress(foundInList)) {
      return foundInList;
    }
    if (profile && getUserFullAddress(profile)) {
      return profile;
    }
    return foundInList || profile;
  }, [allUsersList, currentAuthId, profile]);

  // Fetch latest profile from Supabase for logged in user if needed
  useEffect(() => {
    if (!currentAuthId) return;
    supabase
      .from('users')
      .select('*')
      .eq('id', currentAuthId)
      .maybeSingle()
      .then(
        ({ data, error }) => {
          if (data && !error) {
            const { categoryMap, validCategoryNames } = categoryLookupRef.current;
            const updatedUser = normalizeFetchedUser(data, categoryMap, validCategoryNames, chapterMapRef.current);
            setAllUsersList(prev => {
              const idx = prev.findIndex(u => String(u.id) === String(currentAuthId) || String(u.uid) === String(currentAuthId));
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = { ...next[idx], ...updatedUser };
                return next;
              }
              return [...prev, updatedUser];
            });
          }
        },
        (err) => console.warn("OneToOneMeetings current user sync notice:", err)
      );
  }, [currentAuthId, normalizeFetchedUser]);

  const currentUserId = currentUserRecord?.id || profile?.id;
  const currentUserChapterId = currentUserRecord?.chapter_id || profile?.chapter_id;

  // Memoized eligible active members for the "Filter by Member" dropdown and analytics filtering
  const memberFilterOptions = useMemo(() => {
    const seenIds = new Set<string>();
    const validMembers: UserProfile[] = [];
    const currentChapterId = profile?.chapter_id || profile?.chapterId;

    for (const u of allUsersList) {
      const uid = String(u.id || u.uid || '').trim();
      if (!uid || seenIds.has(uid)) continue;

      // 1. Exclude Admin Member accounts (Master Admin / Chapter Admin) while preserving office bearers (President, VP, Treasurer)
      if (isExcludedAdminMember(u)) continue;

      // 2. Validate member eligibility
      const isPositionHolder = Boolean(u.position || u.chapter_position || u.chapterPosition);
      const isMemberOrPosition = u.role === 'MEMBER' || u.user_type === 'MEMBER' || u.member_type === 'MEMBER';
      if (!isMemberOrPosition && !isPositionHolder && u.is_member === false) {
        continue;
      }

      // 3. Active member validation
      if (!isMemberActive(u)) {
        const statusUpper = String(u.membership_status || u.membershipStatus || u.status || '').trim().toUpperCase();
        if (statusUpper === 'INACTIVE' || statusUpper === 'SUSPENDED') {
          continue;
        }
      }

      // 4. Chapter scoping for Chapter Admin
      if (isChapterAdmin && !isAdmin) {
        const uChapId = String(u.chapter_id || u.chapterId || '').trim();
        const myChapId = String(currentChapterId || '').trim();
        if (myChapId && uChapId && uChapId !== myChapId && uid !== String(profile?.uid || profile?.id)) {
          continue;
        }
      }

      // 5. Must have a member name (not a business)
      const memberName = getUserFullName(u) || u.name || u.displayName || u.full_name || '';
      if (!memberName.trim()) continue;

      seenIds.add(uid);
      validMembers.push({
        ...u,
        uid,
        name: memberName.trim()
      } as UserProfile);
    }

    return validMembers.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [allUsersList, isChapterAdmin, isAdmin, profile]);

  // Derive Available Members based on Tab (My Chapter Members vs All Members)
  const availableMembers = useMemo(() => {
    return allUsersList.filter(u => {
      // Exclude Admin Member accounts
      if (isExcludedAdminMember(u)) return false;

      // Validate active member
      if (!isMemberActive(u)) {
        const statusUpper = String(u.membership_status || u.membershipStatus || u.status || '').trim().toUpperCase();
        if (statusUpper === 'INACTIVE' || statusUpper === 'SUSPENDED') return false;
      }

      // Exclude logged in user
      if (currentUserId && (String(u.id) === String(currentUserId) || String(u.uid) === String(currentUserId))) {
        return false;
      }
      if (currentAuthId && String(u.id) === String(currentAuthId)) {
        return false;
      }

      if (memberTab === 'my_chapter') {
        const myChapId = String(currentUserChapterId || profile?.chapter_id || '').trim();
        if (!myChapId) return false;
        
        const memberChapId = String(u.chapter_id || '').trim();
        if (!memberChapId) return false;

        return myChapId === memberChapId;
      }

      return true; // 'all' members
    });
  }, [allUsersList, memberTab, currentUserChapterId, currentUserId, currentAuthId, profile]);

  // O(1) user lookup map for meeting cards
  const usersByIdMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const u of allUsersList) {
      if (u.id) map.set(String(u.id), u);
      if (u.uid) map.set(String(u.uid), u);
    }
    return map;
  }, [allUsersList]);

  // Search Filtered Members (sorted alphabetically)
  const sortedAvailableMembers = useMemo(() => {
    return [...availableMembers].sort((a, b) =>
      getUserFullName(a).localeCompare(getUserFullName(b), undefined, { sensitivity: 'base' })
    );
  }, [availableMembers]);

  const filteredMembers = useMemo(() => {
    if (!deferredSearchTerm.trim()) return sortedAvailableMembers;
    const q = deferredSearchTerm.toLowerCase().trim();

    return sortedAvailableMembers.filter(m => {
      const fullName = (getUserFullName(m) || m.name || m.full_name || '').toLowerCase();
      const phone = (m.phone || m.contact_phone || m.whatsappNumber || m.mobile || '').toLowerCase();
      const chapterName = (chapterMap.get(String(m.chapter_id)) || chapterMap.get(String(m.chapter_id || '').toLowerCase()) || m.chapter_name || '').toLowerCase();
      const cat = String(m.category || m.business_category || m.businessCategory || '').toLowerCase();

      return (
        fullName.includes(q) ||
        phone.includes(q) ||
        chapterName.includes(q) ||
        cat.includes(q)
      );
    });
  }, [sortedAvailableMembers, deferredSearchTerm, chapterMap]);

  // Addresses for location selection
  const myAddress = useMemo(() => getUserFullAddress(currentUserRecord), [currentUserRecord]);
  
  const selectedMember = useMemo(() => {
    if (!formData.participantId) return null;
    return allUsersList.find(m => String(m.id) === String(formData.participantId) || String(m.uid) === String(formData.participantId)) || null;
  }, [allUsersList, formData.participantId]);

  // Fetch latest profile from Supabase for selected member when participantId changes
  useEffect(() => {
    if (!formData.participantId) return;
    const pid = formData.participantId;
    supabase
      .from('users')
      .select('*')
      .eq('id', pid)
      .maybeSingle()
      .then(
        ({ data, error }) => {
          if (data && !error) {
            const { categoryMap, validCategoryNames } = categoryLookupRef.current;
            const updatedUser = normalizeFetchedUser(data, categoryMap, validCategoryNames, chapterMap);
            setAllUsersList(prev => {
              const idx = prev.findIndex(u => String(u.id) === String(pid) || String(u.uid) === String(pid));
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = { ...next[idx], ...updatedUser };
                return next;
              }
              return [...prev, updatedUser];
            });
          }
        },
        (err) => console.warn("OneToOneMeetings participant sync notice:", err)
      );
  }, [formData.participantId, normalizeFetchedUser, chapterMap]);

  const memberAddress = useMemo(() => getUserFullAddress(selectedMember), [selectedMember]);

  function handleOpenScheduleModal() {
    setError(null);
    setFormData({
      title: '',
      participantId: '',
      date: getTodayISTYMD(),
      time: '10:00 AM',
      venue: '',
      notes: ''
    });
    setLocationType('');
    setIsModalOpen(true);
    if (allUsersList.length === 0) {
      refreshUsersAndChapters();
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;

    if (!formData.participantId) {
      const msg = 'Please select a member.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (!formData.date) {
      const msg = 'Please select a meeting date.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (!formData.time) {
      const msg = 'Please select a meeting time.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (!locationType) {
      const msg = 'Please select a meeting location.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      // 1. SENDER LOOKUP FROM USERS TABLE
      let senderRecord: any = null;

      const profileId = profile?.id || profile?.uid;
      if (profileId) {
        senderRecord = allUsersList.find(u => String(u.id) === String(profileId) || String(u.uid) === String(profileId));
      }

      if (!senderRecord) {
        const { data: authUserObj } = await supabase.auth.getUser();
        const searchCandidates = [
          profile?.id,
          profile?.uid,
          (profile as any)?.auth_user_id,
          authUserObj?.user?.id,
          profile?.phone,
          profile?.email
        ].filter(Boolean);

        for (const candidate of searchCandidates) {
          if (!candidate) continue;
          let q = supabase.from('users').select('*');
          if (typeof candidate === 'number' || (typeof candidate === 'string' && /^\d+$/.test(candidate))) {
            q = q.eq('id', candidate);
          } else {
            q = q.or(`uid.eq.${candidate},id.eq.${candidate},auth_user_id.eq.${candidate},phone.eq.${candidate},email.eq.${candidate}`);
          }
          const { data, error: qErr } = await q.maybeSingle();
          if (data && !qErr) {
            senderRecord = data;
            break;
          }
        }
      }

      if (!senderRecord || !senderRecord.id) {
        const msg = "Your account record was not found in the users table. Please contact your Chapter Admin.";
        setError(msg);
        showError(msg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      const sender_id = senderRecord.id;

      // 2. RECEIVER LOOKUP FROM USERS TABLE
      let receiverRecord: any = allUsersList.find(u => String(u.id) === String(formData.participantId) || String(u.uid) === String(formData.participantId));

      if (!receiverRecord) {
        const { data: rData, error: rErr } = await supabase
          .from('users')
          .select('*')
          .eq('id', formData.participantId)
          .maybeSingle();
        if (rData && !rErr) {
          receiverRecord = rData;
        }
      }

      if (!receiverRecord || !receiverRecord.id) {
        const msg = "Selected member not found in users table.";
        setError(msg);
        showError(msg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      const receiver_id = receiverRecord.id;

      // Validate both IDs exist in users table
      if (!sender_id) {
        const msg = "Sender account not found in users table.";
        setError(msg);
        showError(msg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      if (!receiver_id) {
        const msg = "Selected member not found in users table.";
        setError(msg);
        showError(msg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      const chapter_id = senderRecord.chapter_id || receiverRecord.chapter_id || profile?.chapter_id;

      const senderFullAddress = getUserFullAddress(senderRecord) || myAddress;
      const receiverFullAddress = getUserFullAddress(receiverRecord) || memberAddress;

      let finalLocation = '';
      if (locationType === 'Online') {
        finalLocation = 'Online Meeting';
      } else if (locationType === 'My Address') {
        if (!senderFullAddress) {
          const msg = "Address not available. Please update your profile.";
          setError(msg);
          showError(msg);
          scrollToError();
          setIsSubmitting(false);
          return;
        }
        finalLocation = senderFullAddress;
      } else if (locationType === 'Member Address') {
        if (!receiverFullAddress) {
          const msg = "Selected member's address is not available.";
          setError(msg);
          showError(msg);
          scrollToError();
          setIsSubmitting(false);
          return;
        }
        finalLocation = receiverFullAddress;
      }

      const status = 'UPCOMING';
      const meetingTitle = formData.title?.trim() || `1:1 Meeting - ${getUserFullName(senderRecord)} & ${getUserFullName(receiverRecord)}`;

      const dbPayload = {
        title: meetingTitle,
        creator_id: sender_id,
        receiver_id: receiver_id,
        sender_id: sender_id,
        organizer_id: sender_id,
        member_id: receiver_id,
        chapter_id: chapter_id,
        meeting_location: finalLocation,
        venue: finalLocation,
        meeting_type: 'one_to_one',
        scheduled_date: formData.date,
        date: formData.date,
        scheduled_time: formData.time,
        time: formData.time,
        notes: formData.notes || '',
        description: formData.notes || '',
        status: status,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      let createdSuccessfully = false;
      try {
        const resp = await fetchWithTimeout('/api/one-to-one-meetings/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(dbPayload)
        }, 8_000);
        const resJson = await resp.json();
        if (resp.ok && resJson.success) {
          createdSuccessfully = true;
        } else if (resJson.error) {
          console.warn('API endpoint error in OneToOneMeetings.tsx:', resJson.error);
        }
      } catch (apiErr) {
        console.warn('API fetch error in OneToOneMeetings.tsx:', apiErr);
      }

      if (!createdSuccessfully) {
        const { error: dbErr } = await supabase
          .from('one_to_one_meetings')
          .insert([dbPayload]);

        if (dbErr) {
          console.warn("Direct insert error in one_to_one_meetings, trying databaseService fallback:", dbErr);
          await databaseService.create('one_to_one_meetings', dbPayload);
        }
      }

      try {
        const senderName = profile?.name || currentUserRecord?.name || 'A member';
        await notificationService.sendNotification({
          userId: receiver_id,
          role: 'MEMBER',
          type: 'MEETING',
          title: 'One-to-One Meeting Scheduled',
          message: `Your One-to-One Meeting with ${senderName} is scheduled for ${formData.date} at ${formData.time}.`,
          relatedUserId: sender_id,
          link: '/one-to-one'
        });
      } catch (nErr) {
        console.warn("Notification notice:", nErr);
      }

      invalidateDocsCache('one_to_one_meetings');
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('onetoone-updated'));
      window.dispatchEvent(new CustomEvent('meetings-refresh'));
      await fetchMeetingsAndUsers();

      setShowSuccess(true);
      setFormData({ 
        title: '',
        participantId: '', 
        date: '', 
        time: '', 
        venue: '', 
        notes: '' 
      });
      setLocationType('Online');
      setSearchTerm('');

      triggerSuccessToast('One-to-One Meeting scheduled successfully.');
      setTimeout(() => {
        setIsModalOpen(false);
        setShowSuccess(false);
      }, 1200);

    } catch (err: any) {
      console.error("Error creating one-to-one meeting:", err);
      let errMsg = "";
      if (err?.message?.includes('row-level security') || err?.message?.includes('RLS') || err?.message?.includes('violates row-level security policy')) {
        errMsg = "Database Security Error: Row-Level Security (RLS) is restricting creation of meetings. Please run the provided SQL script in your Supabase SQL Editor to allow insertions.";
      } else if (err?.message?.includes('schema cache')) {
        errMsg = "Unable to schedule the One-to-One Meeting. Please try again.";
      } else {
        errMsg = err.message || "Unable to schedule the One-to-One Meeting. Please try again.";
      }
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  function handleOpenAttendanceModal(meeting: OneToOneMeeting) {
    const senderId = meeting.sender_id || meeting.organizer_id || meeting.creatorId;
    const receiverId = meeting.receiver_id || meeting.member_id || (meeting.participantIds && meeting.participantIds[0]);
    
    const isAuthorized = 
      String(senderId) === String(profile?.id) || String(senderId) === String(profile?.uid) || 
      String(receiverId) === String(profile?.id) || String(receiverId) === String(profile?.uid) ||
      String(senderId) === String(currentUserRecord?.id) || String(senderId) === String(currentUserRecord?.uid) ||
      String(receiverId) === String(currentUserRecord?.id) || String(receiverId) === String(currentUserRecord?.uid);

    if (!isAuthorized && !isAdmin) {
      return;
    }

    setUpdatingMeeting(meeting);

    const existingAttendance = meeting.attendance || {};
    setCreatorAttendance(existingAttendance[senderId] || 'PRESENT');
    if (receiverId) {
      setReceiverAttendance(existingAttendance[receiverId] || 'PRESENT');
    } else {
      setReceiverAttendance('PRESENT');
    }

    setRescheduleDate(meeting.date || getTodayISTYMD());
    setRescheduleTime(meeting.time || '10:00 AM');
    setRescheduleVenue(meeting.venue || meeting.meeting_location || (meeting as any).location || '');
    setRescheduleLocationOption('');

    setError(null);
    setIsAttendanceModalOpen(true);
  };

  const handleMarkAsCompleted = async () => {
    if (!updatingMeeting || !updatingMeeting.id) return;
    setIsSubmitting(true);
    setError(null);

    try {
      const senderId = updatingMeeting.sender_id || updatingMeeting.organizer_id || updatingMeeting.creatorId;
      const receiverId = updatingMeeting.receiver_id || updatingMeeting.member_id || (updatingMeeting.participantIds && updatingMeeting.participantIds[0]);

      const attendancePayload: Record<string, 'PRESENT' | 'ABSENT'> = {};
      if (senderId) attendancePayload[senderId] = creatorAttendance;
      if (receiverId) attendancePayload[receiverId] = receiverAttendance;

      const payload = {
        attendance: attendancePayload,
        status: 'COMPLETED',
        updated_at: new Date().toISOString()
      };

      const { error: dbErr } = await supabase
        .from('one_to_one_meetings')
        .update(payload)
        .eq('id', updatingMeeting.id);

      if (dbErr) {
        console.warn("Direct update error, trying databaseService fallback:", dbErr);
        await databaseService.update('one_to_one_meetings', updatingMeeting.id, payload);
      }

      invalidateDocsCache('one_to_one_meetings');
      await fetchMeetingsAndUsers();
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('onetoone-updated'));

      triggerSuccessToast('Meeting marked as completed.');
      setIsAttendanceModalOpen(false);
      setUpdatingMeeting(null);
    } catch (err: any) {
      console.error("Error marking meeting as completed:", err);
      const errMsg = err.message || "Failed to mark as completed.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleNotCompleted = async () => {
    if (!updatingMeeting || !updatingMeeting.id) return;
    setIsSubmitting(true);
    setError(null);

    try {
      const senderId = updatingMeeting.sender_id || updatingMeeting.organizer_id || updatingMeeting.creatorId;
      const receiverId = updatingMeeting.receiver_id || updatingMeeting.member_id || (updatingMeeting.participantIds && updatingMeeting.participantIds[0]);

      const attendancePayload: Record<string, 'PRESENT' | 'ABSENT'> = {};
      if (senderId) attendancePayload[senderId] = creatorAttendance;
      if (receiverId) attendancePayload[receiverId] = receiverAttendance;

      const payload = {
        attendance: attendancePayload,
        status: 'NOT_COMPLETED',
        updated_at: new Date().toISOString()
      };

      const { error: dbErr } = await supabase
        .from('one_to_one_meetings')
        .update(payload)
        .eq('id', updatingMeeting.id);

      if (dbErr) {
        console.warn("Direct update error, trying databaseService fallback:", dbErr);
        await databaseService.update('one_to_one_meetings', updatingMeeting.id, payload);
      }

      invalidateDocsCache('one_to_one_meetings');
      await fetchMeetingsAndUsers();
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('onetoone-updated'));

      triggerSuccessToast('Meeting marked as not completed.');
      setIsAttendanceModalOpen(false);
      setUpdatingMeeting(null);
    } catch (err: any) {
      console.error("Error setting meeting as not completed:", err);
      const errMsg = err.message || "Failed to update meeting status.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelMeeting = async () => {
    if (!updatingMeeting || !updatingMeeting.id) return;
    setIsSubmitting(true);
    setError(null);

    try {
      const payload = {
        status: 'CANCELLED',
        updated_at: new Date().toISOString()
      };

      const { error: dbErr } = await supabase
        .from('one_to_one_meetings')
        .update(payload)
        .eq('id', updatingMeeting.id);

      if (dbErr) {
        console.warn("Direct update error, trying databaseService fallback:", dbErr);
        await databaseService.update('one_to_one_meetings', updatingMeeting.id, payload);
      }

      invalidateDocsCache('one_to_one_meetings');
      await fetchMeetingsAndUsers();
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('onetoone-updated'));

      triggerSuccessToast('Meeting cancelled successfully.');
      setIsAttendanceModalOpen(false);
      setUpdatingMeeting(null);
    } catch (err: any) {
      console.error("Error cancelling meeting:", err);
      const errMsg = err.message || "Failed to cancel meeting.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveReschedule = async () => {
    if (!updatingMeeting || !updatingMeeting.id) return;
    if (!rescheduleDate) {
      const msg = "Please select a meeting date.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }
    if (!rescheduleTime) {
      const msg = "Please select a meeting time.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const senderId = updatingMeeting.sender_id || updatingMeeting.organizer_id || updatingMeeting.creatorId;
      const receiverId = updatingMeeting.receiver_id || updatingMeeting.member_id || (updatingMeeting.participantIds && updatingMeeting.participantIds[0]);

      if (!rescheduleLocationOption) {
        const msg = "Please select a meeting location.";
        setError(msg);
        showError(msg);
        scrollToError();
        setIsSubmitting(false);
        return;
      }

      const senderRecord = allUsersList.find(u => String(u.id) === String(senderId) || String(u.uid) === String(senderId));
      const receiverRecord = allUsersList.find(u => String(u.id) === String(receiverId) || String(u.uid) === String(receiverId));

      let finalLocation = '';
      if (rescheduleLocationOption === 'Online Meeting') {
        finalLocation = 'Online Meeting';
      } else if (rescheduleLocationOption === 'My Address') {
        const addr = getUserFullAddress(senderRecord) || myAddress;
        if (!addr) {
          const msg = "Address not available. Please update your profile.";
          setError(msg);
          showError(msg);
          scrollToError();
          setIsSubmitting(false);
          return;
        }
        finalLocation = addr;
      } else if (rescheduleLocationOption === 'Selected Member Address') {
        const addr = getUserFullAddress(receiverRecord);
        if (!addr) {
          const msg = "Selected member's address is not available.";
          setError(msg);
          showError(msg);
          scrollToError();
          setIsSubmitting(false);
          return;
        }
        finalLocation = addr;
      }

      const payload = {
        meeting_date: rescheduleDate,
        scheduled_date: rescheduleDate,
        date: rescheduleDate,
        meeting_time: rescheduleTime,
        scheduled_time: rescheduleTime,
        time: rescheduleTime,
        meeting_location: finalLocation,
        venue: finalLocation,
        status: 'UPCOMING',
        updated_at: new Date().toISOString()
      };

      const { error: dbErr } = await supabase
        .from('one_to_one_meetings')
        .update(payload)
        .eq('id', updatingMeeting.id);

      if (dbErr) {
        console.warn("Direct update error, trying databaseService fallback:", dbErr);
        await databaseService.update('one_to_one_meetings', updatingMeeting.id, payload);
      }

      try {
        const senderName = profile?.name || currentUserRecord?.name || 'A member';
        const otherUserId = receiverId === (profile?.uid || profile?.id) ? senderId : receiverId;
        if (otherUserId) {
          await notificationService.sendNotification({
            userId: otherUserId,
            type: 'MEETING',
            title: 'Meeting Rescheduled',
            message: `Your One-to-One Meeting with ${senderName} has been rescheduled to ${rescheduleDate} at ${rescheduleTime}.`,
            relatedUserId: senderId,
            link: '/one-to-one'
          });
        }
      } catch (nErr) {
        console.warn("Notification error:", nErr);
      }

      invalidateDocsCache('one_to_one_meetings');
      await fetchMeetingsAndUsers();
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('onetoone-updated'));

      triggerSuccessToast('Meeting rescheduled successfully.');
      setIsRescheduleModalOpen(false);
      setUpdatingMeeting(null);
    } catch (err: any) {
      console.error("Error rescheduling meeting:", err);
      const errMsg = err.message || "Failed to reschedule meeting.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  // Analytics for Master Admin and Chapter Admin
  const stats = React.useMemo(() => {
    if (!isAdmin && !isChapterAdmin) return null;
    
    const seenIds = new Set<string>();
    let filteredMeetings = meetings.filter(m => {
      if (String(m.status || '').toUpperCase() === 'CANCELLED') return false;
      const idKey = String(m.id || '').trim().toLowerCase();
      if (idKey) {
        if (seenIds.has(idKey)) return false;
        seenIds.add(idKey);
      }
      return true;
    });
    
    // For Chapter Admin, we only care about meetings involving their chapter members
    if (isChapterAdmin) {
      const chapterMemberSet = new Set(
        [
          ...memberFilterOptions.flatMap(m => [m.uid, m.id].filter(Boolean).map(String)),
          profile?.uid ? String(profile.uid) : '',
          profile?.id ? String(profile.id) : ''
        ]
          .map(id => id.trim().toLowerCase())
          .filter(Boolean)
      );
      
      filteredMeetings = filteredMeetings.filter(m => 
        chapterMemberSet.has(String(m.creatorId || '').trim().toLowerCase()) || 
        chapterMemberSet.has(String(m.organizer_id || '').trim().toLowerCase()) || 
        chapterMemberSet.has(String(m.sender_id || '').trim().toLowerCase()) || 
        m.participantIds.some(id => chapterMemberSet.has(String(id).trim().toLowerCase()))
      );
    }

    if (selectedMemberId) {
      const selLower = String(selectedMemberId).trim().toLowerCase();
      const memberScheduled = filteredMeetings.filter(m => 
        String(m.creatorId || '').trim().toLowerCase() === selLower || 
        String(m.organizer_id || '').trim().toLowerCase() === selLower || 
        String(m.sender_id || '').trim().toLowerCase() === selLower
      ).length;
      const memberAttended = filteredMeetings.filter(m =>
        Object.entries(m.attendance || {}).some(([k, v]) => k.trim().toLowerCase() === selLower && String(v || '').toUpperCase() === 'PRESENT')
      ).length;
      return { scheduled: memberScheduled, attended: memberAttended };
    } else {
      const totalScheduled = filteredMeetings.length;
      const totalAttended = filteredMeetings.reduce((acc, m) => {
        const presentCount = Object.values(m.attendance || {}).filter(status => String(status || '').toUpperCase() === 'PRESENT').length;
        return acc + presentCount;
      }, 0);
      return { scheduled: totalScheduled, attended: totalAttended };
    }
  }, [isAdmin, isChapterAdmin, meetings, selectedMemberId, memberFilterOptions, profile]);

  const historyMeetings = React.useMemo(() => {
    if (!isAdmin && !isChapterAdmin) return [];
    
    const seenIds = new Set<string>();
    let filtered = meetings.filter(m => {
      const idKey = String(m.id || '').trim().toLowerCase();
      if (idKey) {
        if (seenIds.has(idKey)) return false;
        seenIds.add(idKey);
      }
      return true;
    });

    // For Chapter Admin, filter by chapter members
    if (isChapterAdmin) {
      const chapterMemberSet = new Set(
        [
          ...memberFilterOptions.flatMap(m => [m.uid, m.id].filter(Boolean).map(String)),
          profile?.uid ? String(profile.uid) : '',
          profile?.id ? String(profile.id) : ''
        ]
          .map(id => id.trim().toLowerCase())
          .filter(Boolean)
      );
      filtered = filtered.filter(m => 
        chapterMemberSet.has(String(m.creatorId || '').trim().toLowerCase()) || 
        chapterMemberSet.has(String(m.organizer_id || '').trim().toLowerCase()) || 
        chapterMemberSet.has(String(m.sender_id || '').trim().toLowerCase()) || 
        m.participantIds.some(id => chapterMemberSet.has(String(id).trim().toLowerCase()))
      );
    }

    if (selectedMemberId) {
      const selLower = String(selectedMemberId).trim().toLowerCase();
      if (historyType === 'scheduled') {
        filtered = filtered.filter(m => 
          String(m.creatorId || '').trim().toLowerCase() === selLower || 
          String(m.organizer_id || '').trim().toLowerCase() === selLower || 
          String(m.sender_id || '').trim().toLowerCase() === selLower
        );
      } else if (historyType === 'attended') {
        filtered = filtered.filter(m =>
          Object.entries(m.attendance || {}).some(([k, v]) => k.trim().toLowerCase() === selLower && String(v || '').toUpperCase() === 'PRESENT')
        );
      } else {
        filtered = filtered.filter(m => 
          String(m.creatorId || '').trim().toLowerCase() === selLower || 
          String(m.organizer_id || '').trim().toLowerCase() === selLower || 
          String(m.sender_id || '').trim().toLowerCase() === selLower || 
          m.participantIds.some(id => String(id).trim().toLowerCase() === selLower) || 
          String(m.member_id || '').trim().toLowerCase() === selLower || 
          String(m.receiver_id || '').trim().toLowerCase() === selLower
        );
      }
    }
    return filtered;
  }, [isAdmin, isChapterAdmin, meetings, selectedMemberId, historyType, memberFilterOptions, profile]);

  const upcomingMeetings = useMemo(() => {
    const rawUpcoming = meetings.filter(m => {
      const statusUpper = String(m.status || '').trim().toUpperCase();
      if (statusUpper === 'COMPLETED' || statusUpper === 'CANCELLED' || statusUpper === 'NOT_COMPLETED') return false;
      if (m.isCompleted === true || (m.isCompleted as any) === 'true' || (m as any).is_completed === true || (m as any).is_completed === 'true') return false;
      if (m.isCancelled === true || (m.isCancelled as any) === 'true' || (m as any).is_cancelled === true || (m as any).is_cancelled === 'true') return false;

      if (isChapterAdmin) {
        const chapterMemberIds = memberFilterOptions.map(mem => mem.uid);
        if (profile?.uid) chapterMemberIds.push(profile.uid);
        if (profile?.id) chapterMemberIds.push(profile.id);
        return chapterMemberIds.includes(m.creatorId) || chapterMemberIds.includes(m.organizer_id) || chapterMemberIds.includes(m.sender_id) || m.participantIds?.some(id => chapterMemberIds.includes(id));
      }
      if (!isAdmin && !isChapterAdmin) {
        const uid = String(profile?.uid || profile?.id || '');
        const senderId = String(m.sender_id || m.organizer_id || m.creatorId || '');
        const receiverId = String(m.receiver_id || m.member_id || (m.participantIds && m.participantIds[0]) || '');
        return senderId === uid || receiverId === uid || m.participantIds?.map(String).includes(uid);
      }
      return true;
    });

    return rawUpcoming.sort((a, b) => getMeetingExactDateTime(a).getTime() - getMeetingExactDateTime(b).getTime());
  }, [meetings, isChapterAdmin, memberFilterOptions, profile, isAdmin]);

  const pastMeetings = meetings
    .filter(m => {
      const statusUpper = String(m.status || '').trim().toUpperCase();
      const isActuallyCompleted = statusUpper === 'COMPLETED' || m.isCompleted === true || (m.isCompleted as any) === 'true' || (m as any).is_completed === true || (m as any).is_completed === 'true';
      const isActuallyCancelled = statusUpper === 'CANCELLED' || m.isCancelled === true || (m.isCancelled as any) === 'true' || (m as any).is_cancelled === true || (m as any).is_cancelled === 'true';
      const isActuallyNotCompleted = statusUpper === 'NOT_COMPLETED';

      if (!isActuallyCompleted && !isActuallyCancelled && !isActuallyNotCompleted) return false;
      if (isChapterAdmin) {
        const chapterMemberIds = memberFilterOptions.map(mem => mem.uid);
        if (profile?.uid) chapterMemberIds.push(profile.uid);
        if (profile?.id) chapterMemberIds.push(profile.id);
        return chapterMemberIds.includes(m.creatorId) || chapterMemberIds.includes(m.organizer_id) || chapterMemberIds.includes(m.sender_id) || m.participantIds?.some(id => chapterMemberIds.includes(id));
      }
      if (!isAdmin && !isChapterAdmin) {
        const uid = String(profile?.uid || profile?.id || '');
        const senderId = String(m.sender_id || m.organizer_id || m.creatorId || '');
        const receiverId = String(m.receiver_id || m.member_id || (m.participantIds && m.participantIds[0]) || '');
        return senderId === uid || receiverId === uid || m.participantIds?.map(String).includes(uid);
      }
      return true;
    })
    .sort((a, b) => getMeetingExactDateTime(b).getTime() - getMeetingExactDateTime(a).getTime());


  return (
    <div className="space-y-4 sm:space-y-8 max-w-7xl mx-auto px-3 sm:px-6 lg:px-6 py-4 sm:py-6 md:py-8">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 sm:gap-6 border-b border-white/5 pb-4 sm:pb-6">
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="w-10 h-10 sm:w-12 sm:h-12 bg-primary/10 text-primary rounded-xl sm:rounded-[16px] flex items-center justify-center shrink-0 shadow-sm shadow-primary/5">
            <Users className="w-5 h-5 sm:w-6 sm:h-6" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-white tracking-tight uppercase">
              1-to-1 Meetings
            </h1>
            <p className="text-[9px] sm:text-[10px] text-neutral-400 font-bold uppercase tracking-[0.15em] mt-0.5">
              Personalized direct business networking
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <ReportExportMenu
            label="Export"
            variant="dark"
            size="sm"
            getPayload={(): ReportExportPayload => {
              const filterMatchesSelected = (m: OneToOneMeeting) => {
                if (!selectedMemberId) return true;
                const sId = String(m.sender_id || m.organizer_id || m.creatorId || '');
                const rId = String(m.receiver_id || m.member_id || (m.participantIds && m.participantIds[0]) || '');
                return sId === selectedMemberId || rId === selectedMemberId || m.participantIds?.map(String).includes(selectedMemberId);
              };
              const visibleUpcoming = upcomingMeetings.filter(filterMatchesSelected);
              const visiblePast = pastMeetings.filter(filterMatchesSelected);
              const selectedMemberObj = selectedMemberId ? usersByIdMap.get(String(selectedMemberId)) : null;

              const mapMeetingRow = (m: OneToOneMeeting) => {
                const sId = m.sender_id || m.organizer_id || m.creatorId;
                const rId = m.receiver_id || m.member_id || (m.participantIds && m.participantIds[0]);
                const sender = sId ? usersByIdMap.get(String(sId)) : undefined;
                const receiver = rId ? usersByIdMap.get(String(rId)) : undefined;
                return {
                  title: m.title || '1:1 Meeting',
                  senderName: getUserFullName(sender) || 'Sender',
                  receiverName: getUserFullName(receiver) || 'Receiver',
                  date: m.date ? format(new Date(m.date), 'dd MMM yyyy') : 'N/A',
                  time: formatTime12h(m.time),
                  venue: (m as any).meeting_location || m.venue || '-',
                  status: m.status || 'UPCOMING',
                  notes: m.notes || '-',
                };
              };

              const activeFilters: { label: string; value: string }[] = [];
              if (selectedMemberObj) {
                activeFilters.push({ label: 'Member Filter', value: getUserFullName(selectedMemberObj) });
              }

              return {
                fileName: 'one_to_one_meetings_report',
                title: '1-to-1 Meetings Report',
                subtitle: 'Upcoming Scheduled Meetings & Historical 1-to-1 Networking Log',
                generatedBy: profile?.name || 'Member',
                filters: activeFilters,
                summary: [
                  { label: 'Upcoming Meetings', value: visibleUpcoming.length },
                  { label: 'Meeting History', value: visiblePast.length },
                  ...(stats ? [
                    { label: 'Total Scheduled', value: stats.scheduled },
                    { label: 'Total Attended', value: stats.attended },
                  ] : []),
                ],
                sections: [
                  {
                    title: 'Upcoming Meetings',
                    columns: [
                      { header: 'Meeting Title', key: 'title' },
                      { header: 'Organizer', key: 'senderName' },
                      { header: 'Participant', key: 'receiverName' },
                      { header: 'Date', key: 'date' },
                      { header: 'Time', key: 'time' },
                      { header: 'Venue / Mode', key: 'venue' },
                      { header: 'Status', key: 'status' },
                      { header: 'Notes', key: 'notes' },
                    ],
                    rows: visibleUpcoming.map(mapMeetingRow),
                  },
                  {
                    title: 'Meeting History',
                    columns: [
                      { header: 'Meeting Title', key: 'title' },
                      { header: 'Organizer', key: 'senderName' },
                      { header: 'Participant', key: 'receiverName' },
                      { header: 'Date', key: 'date' },
                      { header: 'Time', key: 'time' },
                      { header: 'Venue / Mode', key: 'venue' },
                      { header: 'Status', key: 'status' },
                      { header: 'Notes', key: 'notes' },
                    ],
                    rows: visiblePast.map(mapMeetingRow),
                  },
                ],
              };
            }}
          />
          {!isAdmin && (
            <button
              onClick={handleOpenScheduleModal}
              className="flex items-center justify-center gap-2 px-4 sm:px-6 h-9 sm:h-11 bg-primary text-white rounded-xl sm:rounded-[12px] font-bold uppercase tracking-wider transition-all active:scale-95 text-[10px] sm:text-xs shrink-0 shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-primary/10 hover:bg-primary/90 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Schedule 1:1 Meeting</span>
            </button>
          )}
        </div>
      </header>

      {(isAdmin || isChapterAdmin) && (
        <div className="space-y-4 sm:space-y-6">
          {/* Member Filter */}
          <div className="bg-[#111827] p-3.5 sm:p-6 rounded-2xl sm:rounded-[2.5rem] border border-white/5 shadow-sm flex flex-col md:flex-row md:items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
              <div className="w-8 h-8 sm:w-10 sm:h-10 bg-primary/10 rounded-xl sm:rounded-[12px] flex items-center justify-center text-primary">
                <Users className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <h2 className="text-xs sm:text-sm font-bold text-white uppercase tracking-widest">Filter by Member</h2>
            </div>
            <select
              value={selectedMemberId}
              onChange={(e) => setSelectedMemberId(e.target.value)}
              className="flex-1 px-3 py-2 sm:px-4 sm:py-3 rounded-xl sm:rounded-[12px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-bold text-xs sm:text-sm bg-[#151C2E] text-white"
            >
              <option value="" className="bg-[#111827] text-white">All Members (Overall Analytics)</option>
              {memberFilterOptions.map(m => {
                const cat = m.category || (m as any).business_category || (m as any).businessCategory || 'No Category';
                return (
                  <option key={m.uid} value={m.uid} className="bg-[#111827] text-white">
                    {m.name} — Category: {cat}
                  </option>
                );
              })}
            </select>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:gap-6">
        {/* Upcoming Meetings */}
        <section className="space-y-3 sm:space-y-4">
          <div className="flex items-center gap-2.5 sm:gap-3 mb-1 sm:mb-2">
            <div className="w-8 h-8 sm:w-10 sm:h-10 bg-primary/10 rounded-xl sm:rounded-[12px] flex items-center justify-center text-primary">
              <Calendar className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <h2 className="text-base sm:text-xl font-bold text-white uppercase tracking-tight">Upcoming Meetings</h2>
          </div>
          
          <div className="flex flex-col gap-3">
            {upcomingMeetings.length > 0 ? (
              upcomingMeetings.map((meeting) => {
                const senderId = String(meeting.sender_id || meeting.organizer_id || meeting.creatorId || '');
                const receiverId = String(meeting.receiver_id || meeting.member_id || (meeting.participantIds && meeting.participantIds[0]) || '');
                const myIds = [profile?.id, profile?.uid, currentUserRecord?.id, currentUserRecord?.uid].filter(Boolean).map(String);
                const isCreator = myIds.includes(senderId);
                const canManage = isAdmin || isCreator || myIds.includes(receiverId);
                return (
                  <MeetingCard
                    key={meeting.id}
                    meeting={meeting}
                    usersByIdMap={usersByIdMap}
                    isCreator={isCreator}
                    isAdmin={isAdmin}
                    canManage={canManage}
                    onUpdate={handleOpenAttendanceModal}
                  />
                );
              })
            ) : (
              <div className="p-8 sm:p-12 text-center bg-[#111827] rounded-xl sm:rounded-[24px] border border-dashed border-white/5">
                <p className="text-neutral-400 font-medium italic text-[10px] sm:text-xs uppercase tracking-widest">No upcoming meetings scheduled.</p>
              </div>
            )}
          </div>
        </section>

        {(isAdmin || isChapterAdmin) && (
          <div className="grid grid-cols-2 gap-2.5 sm:gap-6 mt-2">
            <button
              onClick={() => {
                setHistoryType('scheduled');
                setIsHistoryModalOpen(true);
              }}
              className="group relative bg-[#0F172A] p-4 sm:p-5 rounded-[16px] sm:rounded-[20px] border border-white/5 shadow-sm text-left transition-all hover:scale-[1.02]"
            >
              <div className="absolute top-0 right-0 w-24 h-24 bg-primary/10 rounded-full -mr-12 -mt-12 blur-2xl" />
              <div className="relative z-10 flex items-center gap-3">
                <div className="w-8 h-8 sm:w-10 sm:h-10 bg-white/10 rounded-xl flex items-center justify-center text-primary shrink-0">
                  <Calendar className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div>
                  <p className="text-[9px] sm:text-[10px] font-bold text-neutral-400 uppercase tracking-wider truncate">Scheduled</p>
                  <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">{stats?.scheduled}</h2>
                </div>
              </div>
            </button>
            <button
              onClick={() => {
                setHistoryType('attended');
                setIsHistoryModalOpen(true);
              }}
              className="group relative bg-[#111827] p-4 sm:p-5 rounded-[16px] sm:rounded-[20px] border border-white/5 shadow-sm text-left transition-all hover:scale-[1.02]"
            >
              <div className="absolute top-0 right-0 w-24 h-24 bg-primary/5 rounded-full -mr-12 -mt-12 blur-2xl" />
              <div className="relative z-10 flex items-center gap-3">
                <div className="w-8 h-8 sm:w-10 sm:h-10 bg-primary/10 rounded-xl flex items-center justify-center text-primary shrink-0">
                  <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div>
                  <p className="text-[9px] sm:text-[10px] font-bold text-neutral-400 uppercase tracking-wider truncate">Attended</p>
                  <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">{stats?.attended}</h2>
                </div>
              </div>
            </button>
          </div>
        )}

        {/* Meeting History */}
        <section className="space-y-3 sm:space-y-4">
          <div className="flex items-center gap-2.5 sm:gap-3 mb-1 sm:mb-2">
            <div className="w-8 h-8 sm:w-10 sm:h-10 bg-[#111827] rounded-xl sm:rounded-[12px] flex items-center justify-center text-neutral-400 border border-white/5">
              <History className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <h2 className="text-base sm:text-xl font-bold text-white uppercase tracking-tight">Meeting History</h2>
          </div>
          
          <div className="flex flex-col gap-3">
            {pastMeetings.length > 0 ? (
              pastMeetings.map((meeting) => {
                const senderId = String(meeting.sender_id || meeting.organizer_id || meeting.creatorId || '');
                const receiverId = String(meeting.receiver_id || meeting.member_id || (meeting.participantIds && meeting.participantIds[0]) || '');
                const myIds = [profile?.id, profile?.uid, currentUserRecord?.id, currentUserRecord?.uid].filter(Boolean).map(String);
                const isCreator = myIds.includes(senderId);
                const canManage = isAdmin || isCreator || myIds.includes(receiverId);
                return (
                  <MeetingCard
                    key={meeting.id}
                    meeting={meeting}
                    usersByIdMap={usersByIdMap}
                    isCreator={isCreator}
                    isAdmin={isAdmin}
                    canManage={canManage}
                    onUpdate={handleOpenAttendanceModal}
                  />
                );
              })
            ) : (
              <div className="py-20 text-center bg-[#111827] rounded-xl sm:rounded-[24px] border border-white/5 shadow-sm">
                <div className="w-16 h-16 bg-white/5 rounded-full flex items-center justify-center mx-auto mb-4 text-neutral-500">
                  <History size={32} />
                </div>
                <p className="text-xs font-bold text-neutral-400 uppercase tracking-widest">No meeting history found.</p>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Schedule Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsModalOpen(false);
            setFormData({ title: '', participantId: '', date: '', time: '', venue: '', notes: '' });
            setLocationType('');
            setSearchTerm('');
            setIsDropdownOpen(false);
          }
        }}
        title="Schedule One-to-One Meeting"
      >
        {showSuccess ? (
          <div className="py-8 text-center space-y-4">
            <div className="w-20 h-20 bg-emerald-500/15 text-emerald-400 rounded-full flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 size={48} />
            </div>
            <h3 className="text-2xl font-bold text-white uppercase tracking-tight">
              Meeting Scheduled!
            </h3>
            <p className="text-neutral-400 font-medium">
              Your meeting has been successfully created.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6">
            {error && (
              <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
                <AlertCircle size={18} />
                {error}
              </div>
            )}
            
            {/* Member Selection - Searchable Dropdown */}
            <div className="space-y-3">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Select Member</label>
              <div className="relative">
                <div 
                  onClick={() => {
                    const nextOpen = !isDropdownOpen;
                    setIsDropdownOpen(nextOpen);
                    if (nextOpen && allUsersList.length === 0) refreshUsersAndChapters();
                  }}
                  className="w-full px-4 py-4 rounded-[16px] border border-white/5 bg-[#151C2E] cursor-pointer flex items-center justify-between group hover:border-primary/50 transition-colors"
                >
                  <div className="flex items-center gap-2 overflow-hidden">
                    <Users size={18} className="text-neutral-400 group-hover:text-primary transition-colors shrink-0" />
                    {selectedMember ? (
                      <div className="flex items-center gap-2.5 overflow-hidden">
                        {selectedMember.photo_url || selectedMember.photoURL || selectedMember.avatar_url || selectedMember.profile_photo ? (
                          <img
                            src={selectedMember.photo_url || selectedMember.photoURL || selectedMember.avatar_url || selectedMember.profile_photo}
                            alt={getUserFullName(selectedMember)}
                            className="w-7 h-7 rounded-full object-cover shrink-0 border border-white/10"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="w-7 h-7 rounded-full bg-primary/20 text-primary text-xs font-bold flex items-center justify-center shrink-0">
                            {getUserFullName(selectedMember).charAt(0).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-white truncate">
                            {getUserFullName(selectedMember)}
                          </p>
                          <p className="text-[10px] text-neutral-400 font-medium truncate">
                            Category: <span className="text-primary font-semibold">{selectedMember.category || selectedMember.business_category || 'Business Owner'}</span> • {chapterMap.get(String(selectedMember.chapter_id)) || chapterMap.get(String(selectedMember.chapter_id || '').toLowerCase()) || selectedMember.chapter_name || 'General Chapter'}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <span className="text-sm font-medium text-neutral-400">Select a member...</span>
                    )}
                  </div>
                  <ChevronRight size={18} className={cn("text-neutral-400 transition-transform", isDropdownOpen ? "rotate-90" : "")} />
                </div>

                {isDropdownOpen && (
                  <div className="absolute z-50 top-full left-0 right-0 mt-2 bg-[#111827] rounded-[16px] border border-white/5 shadow-2xl overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200">
                    {/* Tab Switcher */}
                    <div className="flex border-b border-white/5 bg-[#151C2E]">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMemberTab('my_chapter');
                        }}
                        className={cn(
                          "flex-1 py-2.5 text-[10px] font-bold uppercase tracking-wider transition-all border-b-2 text-center",
                          memberTab === 'my_chapter'
                            ? "border-primary text-primary bg-primary/10"
                            : "border-transparent text-neutral-400 hover:text-white"
                        )}
                      >
                        My Chapter Members
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMemberTab('all');
                        }}
                        className={cn(
                          "flex-1 py-2.5 text-[10px] font-bold uppercase tracking-wider transition-all border-b-2 text-center",
                          memberTab === 'all'
                            ? "border-primary text-primary bg-primary/10"
                            : "border-transparent text-neutral-400 hover:text-white"
                        )}
                      >
                        All Members
                      </button>
                    </div>

                    {/* Search Input Box */}
                    <div className="p-3 border-b border-white/5 bg-[#151C2E]">
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={14} />
                        <input
                          type="text"
                          placeholder="Search by name, phone, category, chapter..."
                          value={searchTerm}
                          onChange={(e) => setSearchTerm(e.target.value)}
                          className="w-full pl-9 pr-4 py-2 text-xs rounded-[12px] border border-white/5 bg-[#111827] text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium"
                          onClick={(e) => e.stopPropagation()}
                        />
                      </div>
                    </div>

                    {/* Filtered Members List */}
                    <div className="max-h-60 overflow-y-auto p-3 custom-scrollbar space-y-2">
                      {filteredMembers.length > 0 ? (
                        filteredMembers.map((member) => {
                          const mName = getUserFullName(member);
                          const mCategory = member.category || member.business_category || member.businessName || member.business_name || 'Business Owner';
                          const mChapter = chapterMap.get(String(member.chapter_id)) || chapterMap.get(String(member.chapter_id || '').toLowerCase()) || member.chapter_name || 'General Chapter';
                          const mPhoto = member.photo_url || member.photoURL || member.avatar_url || member.profile_photo;
                          const memberIdToUse = member.id || member.uid;

                          return (
                            <div
                              key={memberIdToUse}
                              onClick={(e) => {
                                e.stopPropagation();
                                setFormData(prev => ({ ...prev, participantId: memberIdToUse }));
                                setIsDropdownOpen(false);
                              }}
                              className={cn(
                                "group/item flex items-center justify-between p-3 rounded-[12px] cursor-pointer transition-all",
                                String(formData.participantId) === String(memberIdToUse)
                                  ? "bg-primary/10 border border-primary/20 shadow-sm"
                                  : "bg-[#111827] border border-white/5 hover:bg-[#1C2538]"
                              )}
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                {mPhoto ? (
                                  <img
                                    src={mPhoto}
                                    alt={mName}
                                    className="w-10 h-10 rounded-full object-cover shadow-sm border border-white/10 shrink-0"
                                    referrerPolicy="no-referrer"
                                  />
                                ) : (
                                  <div className="w-10 h-10 rounded-full bg-primary/20 text-primary text-xs font-bold flex items-center justify-center shrink-0">
                                    {mName.charAt(0).toUpperCase()}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-white uppercase tracking-tight truncate">
                                    {mName}
                                  </p>
                                  <p className="text-[10px] font-bold text-neutral-400 truncate mt-0.5">
                                    Category: <span className="text-primary">{mCategory}</span> • {mChapter}
                                  </p>
                                </div>
                              </div>
                              {String(formData.participantId) === String(memberIdToUse) && (
                                <CheckCircle2 size={16} className="text-primary shrink-0 ml-2" />
                              )}
                            </div>
                          );
                        })
                      ) : (
                        <div className="py-6 text-center">
                          <p className="text-[10px] text-neutral-400 font-bold uppercase tracking-widest italic">No members found.</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Meeting Location Dropdown */}
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Meeting Location</label>
              <select
                required
                value={locationType}
                onChange={(e) => setLocationType(e.target.value as '' | 'Online' | 'My Address' | 'Member Address')}
                className={cn(
                  "w-full px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium text-sm bg-[#151C2E] cursor-pointer",
                  locationType === '' ? "text-neutral-400" : "text-white"
                )}
              >
                <option value="" disabled className="bg-[#111827] text-neutral-400">
                  Select meeting location...
                </option>
                <option value="Online" className="bg-[#111827] text-white">
                  1. Online Meeting
                </option>
                <option value="My Address" className="bg-[#111827] text-white">
                  2. My Address {myAddress ? `(${myAddress})` : '(Address not available)'}
                </option>
                <option value="Member Address" className="bg-[#111827] text-white">
                  3. Member's Address {memberAddress ? `(${memberAddress})` : selectedMember ? '(Address not available)' : '(Select member first)'}
                </option>
              </select>

              {locationType && (
                <div className="p-3 bg-[#111827] rounded-[12px] border border-white/5 text-xs text-neutral-300">
                  <span className="font-bold text-primary mr-1">Selected Address:</span>
                  {locationType === 'Online' && 'Online Meeting'}
                  {locationType === 'My Address' && (
                    myAddress ? myAddress : <span className="text-amber-400 font-semibold">Address not available. Please update your profile.</span>
                  )}
                  {locationType === 'Member Address' && (
                    selectedMember ? (
                      memberAddress ? memberAddress : <span className="text-amber-400 font-semibold">Address not available. Please update your profile.</span>
                    ) : (
                      <span className="text-neutral-400 italic">Please select a member first</span>
                    )
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Meeting Date</label>
                <input
                  required
                  type="date"
                  value={formData.date}
                  onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                  className="w-full px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium bg-[#151C2E] text-white"
                  style={{ colorScheme: 'dark' }}
                />
              </div>
              <div className="space-y-2">
                <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Meeting Time</label>
                {(() => {
                  const { time: timePart, ampm: ampmPart } = parseTo12hParts(formData.time);
                  const [selectedHour, selectedMinute] = timePart.split(':');
                  const hoursList = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
                  const minutesList = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
                  
                  const handleTimeUpdate = (hour: string, minute: string, ampm: 'AM' | 'PM') => {
                    setFormData({ ...formData, time: `${hour}:${minute} ${ampm}` });
                  };

                  return (
                    <div className="grid grid-cols-3 gap-2">
                      <select
                        value={selectedHour}
                        onChange={(e) => handleTimeUpdate(e.target.value, selectedMinute || '00', (ampmPart as 'AM' | 'PM') || 'AM')}
                        className="w-full px-2 sm:px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-bold text-sm bg-[#151C2E] text-white cursor-pointer"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">HH</option>
                        {hoursList.map(h => (
                          <option key={h} value={h} className="bg-[#111827] text-white">{h}</option>
                        ))}
                      </select>
                      <select
                        value={selectedMinute}
                        onChange={(e) => handleTimeUpdate(selectedHour || '10', e.target.value, (ampmPart as 'AM' | 'PM') || 'AM')}
                        className="w-full px-2 sm:px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-bold text-sm bg-[#151C2E] text-white cursor-pointer"
                      >
                        <option value="" disabled className="bg-[#111827] text-white">MM</option>
                        {minutesList.map(m => (
                          <option key={m} value={m} className="bg-[#111827] text-white">{m}</option>
                        ))}
                      </select>
                      <select
                        value={ampmPart}
                        onChange={(e) => handleTimeUpdate(selectedHour || '10', selectedMinute || '00', e.target.value as 'AM' | 'PM')}
                        className="w-full px-2 sm:px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-bold text-sm bg-[#151C2E] text-white cursor-pointer"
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
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Meeting Notes (Optional)</label>
              <textarea
                rows={3}
                value={formData.notes}
                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                placeholder="What would you like to discuss?"
                className="w-full px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium resize-none bg-[#151C2E] text-white"
              />
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-5 bg-primary text-white rounded-[16px] font-bold uppercase tracking-[0.2em] hover:shadow-2xl hover:shadow-primary/30 transition-all active:scale-95 disabled:opacity-50 text-xs cursor-pointer"
            >
              {isSubmitting ? 'Scheduling...' : 'Schedule Meeting'}
            </button>
          </form>
        )}
      </Modal>
      {/* Attendance Modal */}
      <Modal
        isOpen={isAttendanceModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsAttendanceModalOpen(false);
            setUpdatingMeeting(null);
          }
        }}
        title="ONE-TO-ONE MEETING ATTENDANCE"
      >
        {updatingMeeting && (() => {
          const senderId = updatingMeeting.sender_id || updatingMeeting.organizer_id || updatingMeeting.creatorId;
          const receiverId = updatingMeeting.receiver_id || updatingMeeting.member_id || (updatingMeeting.participantIds && updatingMeeting.participantIds[0]);

          const senderRecord = allUsersList.find(u => String(u.id) === String(senderId) || String(u.uid) === String(senderId));
          const receiverRecord = allUsersList.find(u => String(u.id) === String(receiverId) || String(u.uid) === String(receiverId));

          const senderName = getUserFullName(senderRecord) || 'Creator';
          const receiverName = getUserFullName(receiverRecord) || 'Receiver';
          const myIds = [profile?.id, profile?.uid, currentUserRecord?.id, currentUserRecord?.uid].filter(Boolean).map(String);
          const isModalCreator = myIds.includes(String(senderId || ''));
          const isModalCancelled = String(updatingMeeting.status || '').trim().toUpperCase() === 'CANCELLED' || updatingMeeting.isCancelled === true;
          const modalPartnerLabel = isAdmin
            ? `${senderName} & ${receiverName}`
            : isModalCreator
              ? receiverName
              : senderName;

          const formattedMeetingDate = updatingMeeting.date ? format(new Date(updatingMeeting.date), 'dd MMM yyyy') : 'N/A';
          const formattedMeetingTime = updatingMeeting.time ? formatTime12h(updatingMeeting.time) : 'N/A';

          return (
            <div className="space-y-6">
              {error && (
                <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
                  <AlertCircle size={18} />
                  {error}
                </div>
              )}

              {/* Meeting Info Section */}
              <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 space-y-3">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Meeting With:</span>
                  <span className="font-bold text-white text-sm">{modalPartnerLabel}</span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Meeting Date:</span>
                  <span className="font-bold text-white text-sm">{formattedMeetingDate}</span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-neutral-400 font-bold uppercase tracking-wider">Meeting Time:</span>
                  <span className="font-bold text-white text-sm">{formattedMeetingTime}</span>
                </div>
              </div>

              {/* Attendance Section */}
              <div className="space-y-4">
                <h4 className="text-xs font-bold text-white uppercase tracking-widest">Attendance</h4>

                {/* Creator */}
                <div className="p-4 bg-[#151C2E] rounded-[14px] border border-white/5 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-bold text-white">{senderName}</p>
                    <p className="text-[10px] text-neutral-400 font-medium mt-0.5">Creator{senderRecord ? ` • ${formatUserRoleOrPosition(senderRecord)}` : ''}</p>
                  </div>
                  <div className="flex items-center gap-4">
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-white">
                      <input 
                        type="radio" 
                        name="creatorAttendance" 
                        value="PRESENT" 
                        checked={creatorAttendance === 'PRESENT'} 
                        onChange={() => setCreatorAttendance('PRESENT')}
                        className="w-4 h-4 text-primary bg-[#111827] border-white/20 focus:ring-primary cursor-pointer" 
                      />
                      <span>Present</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-white">
                      <input 
                        type="radio" 
                        name="creatorAttendance" 
                        value="ABSENT" 
                        checked={creatorAttendance === 'ABSENT'} 
                        onChange={() => setCreatorAttendance('ABSENT')}
                        className="w-4 h-4 text-primary bg-[#111827] border-white/20 focus:ring-primary cursor-pointer" 
                      />
                      <span>Absent</span>
                    </label>
                  </div>
                </div>

                {/* Receiver */}
                <div className="p-4 bg-[#151C2E] rounded-[14px] border border-white/5 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-bold text-white">{receiverName}</p>
                    <p className="text-[10px] text-neutral-400 font-medium mt-0.5">Receiver{receiverRecord ? ` • ${formatUserRoleOrPosition(receiverRecord)}` : ''}</p>
                  </div>
                  <div className="flex items-center gap-4">
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-white">
                      <input 
                        type="radio" 
                        name="receiverAttendance" 
                        value="PRESENT" 
                        checked={receiverAttendance === 'PRESENT'} 
                        onChange={() => setReceiverAttendance('PRESENT')}
                        className="w-4 h-4 text-primary bg-[#111827] border-white/20 focus:ring-primary cursor-pointer" 
                      />
                      <span>Present</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-white">
                      <input 
                        type="radio" 
                        name="receiverAttendance" 
                        value="ABSENT" 
                        checked={receiverAttendance === 'ABSENT'} 
                        onChange={() => setReceiverAttendance('ABSENT')}
                        className="w-4 h-4 text-primary bg-[#111827] border-white/20 focus:ring-primary cursor-pointer" 
                      />
                      <span>Absent</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Meeting Status Section */}
              {!isModalCancelled && (
                <div className="space-y-3 pt-2 border-t border-white/5">
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Meeting Status</p>
                  <div className="grid grid-cols-1 gap-3">
                    <button
                      type="button"
                      onClick={handleMarkAsCompleted}
                      disabled={isSubmitting}
                      className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[14px] font-bold text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-2 shadow-lg shadow-emerald-900/20 disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 size={16} />
                      <span>Mark as Completed</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsAttendanceModalOpen(false);
                        setIsRescheduleModalOpen(true);
                      }}
                      disabled={isSubmitting}
                      className="w-full py-3.5 bg-[#151C2E] hover:bg-[#1C2538] text-white border border-white/10 rounded-[14px] font-bold text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                    >
                      <RotateCcw size={16} className="text-primary" />
                      <span>Reschedule Meeting</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleCancelMeeting}
                      disabled={isSubmitting}
                      className="w-full py-3.5 bg-red-600/20 hover:bg-red-600/30 text-red-400 border border-red-500/30 rounded-[14px] font-bold text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                    >
                      <X size={16} />
                      <span>Cancel Meeting</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </Modal>

      {/* Reschedule Meeting Modal */}
      <Modal
        isOpen={isRescheduleModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsRescheduleModalOpen(false);
            setUpdatingMeeting(null);
          }
        }}
        title="Reschedule One-to-One Meeting"
      >
        <div className="space-y-6">
          {error && (
            <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-[12px] text-sm font-bold flex items-center gap-2">
              <AlertCircle size={18} />
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Meeting Date */}
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Meeting Date</label>
              <input
                type="date"
                value={rescheduleDate}
                onChange={(e) => setRescheduleDate(e.target.value)}
                className="w-full px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium bg-[#151C2E] text-white"
                style={{ colorScheme: 'dark' }}
              />
            </div>

            {/* Meeting Time */}
            <div className="space-y-2">
            <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Meeting Time</label>
            {(() => {
              const { time: timePart, ampm: ampmPart } = parseTo12hParts(rescheduleTime);
              const [selectedHour, selectedMinute] = timePart.split(':');
              const hoursList = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
              const minutesList = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

              const handleTimeUpdate = (hour: string, minute: string, ampm: 'AM' | 'PM') => {
                setRescheduleTime(`${hour}:${minute} ${ampm}`);
              };

              return (
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={selectedHour}
                    onChange={(e) => handleTimeUpdate(e.target.value, selectedMinute || '00', (ampmPart as 'AM' | 'PM') || 'AM')}
                    className="w-full px-2 sm:px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-bold text-sm bg-[#151C2E] text-white cursor-pointer"
                  >
                    <option value="" disabled className="bg-[#111827] text-white">HH</option>
                    {hoursList.map(h => (
                      <option key={h} value={h} className="bg-[#111827] text-white">{h}</option>
                    ))}
                  </select>
                  <select
                    value={selectedMinute}
                    onChange={(e) => handleTimeUpdate(selectedHour || '10', e.target.value, (ampmPart as 'AM' | 'PM') || 'AM')}
                    className="w-full px-2 sm:px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-bold text-sm bg-[#151C2E] text-white cursor-pointer"
                  >
                    <option value="" disabled className="bg-[#111827] text-white">MM</option>
                    {minutesList.map(m => (
                      <option key={m} value={m} className="bg-[#111827] text-white">{m}</option>
                    ))}
                  </select>
                  <select
                    value={ampmPart}
                    onChange={(e) => handleTimeUpdate(selectedHour || '10', selectedMinute || '00', e.target.value as 'AM' | 'PM')}
                    className="w-full px-2 sm:px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-bold text-sm bg-[#151C2E] text-white cursor-pointer"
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
          {/* Meeting Location */}
          <div className="space-y-2">
            <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-[0.2em]">Meeting Location</label>
            <select
              required
              value={rescheduleLocationOption}
              onChange={(e) => setRescheduleLocationOption(e.target.value as any)}
              className={cn(
                "w-full px-4 py-4 rounded-[16px] border border-white/5 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium text-sm bg-[#151C2E] cursor-pointer",
                rescheduleLocationOption === '' ? "text-neutral-400" : "text-white"
              )}
            >
              <option value="" disabled className="bg-[#111827] text-neutral-400">Select meeting location...</option>
              <option value="Online Meeting" className="bg-[#111827] text-white">1. Online Meeting</option>
              <option value="My Address" className="bg-[#111827] text-white">2. My Address</option>
              <option value="Selected Member Address" className="bg-[#111827] text-white">3. Selected Member Address</option>
            </select>
          </div>

          {/* Action Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-4">
            <button
              type="button"
              onClick={handleSaveReschedule}
              disabled={isSubmitting}
              className="py-4 bg-primary text-white rounded-[16px] font-bold uppercase tracking-widest hover:bg-primary/90 transition-all text-xs disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? 'Saving...' : 'Save Schedule'}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsRescheduleModalOpen(false);
                setUpdatingMeeting(null);
              }}
              disabled={isSubmitting}
              className="py-4 bg-[#151C2E] text-neutral-300 hover:text-white rounded-[16px] font-bold uppercase tracking-widest border border-white/5 hover:bg-[#1C2538] transition-all text-xs disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>

      {/* History Table Modal for Master Admin */}
      <Modal
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
        title={historyType === 'scheduled' ? 'Scheduled Meetings History' : 'Attended Meetings History'}
        maxWidth="max-w-6xl"
      >
        <div className="bg-[#111827] rounded-[16px] overflow-hidden border border-white/5">
          <div className="overflow-x-auto custom-scrollbar">
            <table className="w-full text-left border-collapse min-w-[800px]">
              <thead>
                <tr className="bg-[#151C2E] border-b border-white/5">
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Scheduled By</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Meeting With</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Date</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Time</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Status</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Attendance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {historyMeetings.length > 0 ? (
                  historyMeetings.map((meeting) => {
                    const senderId = meeting.sender_id || meeting.organizer_id || meeting.creatorId;
                    const receiverId = meeting.receiver_id || meeting.member_id || (meeting.participantIds && meeting.participantIds[0]);

                    const sender = allUsersList.find(u => String(u.id) === String(senderId) || String(u.uid) === String(senderId));
                    const receiver = allUsersList.find(u => String(u.id) === String(receiverId) || String(u.uid) === String(receiverId));

                    const senderName = sender ? `${getUserFullName(sender)} (${formatUserRoleOrPosition(sender)})` : 'Member';
                    const receiverName = receiver ? `${getUserFullName(receiver)} (${formatUserRoleOrPosition(receiver)})` : 'Member';

                    return (
                      <tr key={meeting.id} className="hover:bg-[#1C2538] transition-colors">
                        <td className="px-6 py-4">
                          <span className="text-xs font-bold text-white">{senderName}</span>
                        </td>
                        <td className="px-6 py-4">
                          <span className="text-xs font-bold text-white">{receiverName}</span>
                        </td>
                        <td className="px-6 py-4">
                          <span className="text-xs font-bold text-neutral-300">{format(new Date(meeting.date), 'dd MMM yyyy')}</span>
                        </td>
                        <td className="px-6 py-4">
                          <span className="text-xs font-bold text-neutral-300">{formatTime12h(meeting.time)}</span>
                        </td>
                        <td className="px-6 py-4">
                          <span className={cn(
                            "text-[9px] font-bold px-2 py-1 rounded-md uppercase tracking-widest",
                            meeting.status === 'UPCOMING' ? "bg-amber-500/10 text-amber-400" : "bg-emerald-500/10 text-emerald-400"
                          )}>
                            {meeting.status}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-col gap-1">
                            {Object.entries(meeting.attendance || {}).map(([uid, status]) => {
                              const member = allUsersList.find(m => String(m.id) === String(uid) || String(m.uid) === String(uid));
                              return (
                                <div key={uid} className="flex items-center gap-2">
                                  <span className="text-[9px] font-bold text-neutral-400 truncate max-w-[80px]">{getUserFullName(member) || 'User'}:</span>
                                  <span className={cn(
                                    "text-[8px] font-bold uppercase tracking-tighter",
                                    status === 'PRESENT' ? "text-emerald-400" : "text-red-400"
                                  )}>{status}</span>
                                </div>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={6} className="px-6 py-8 text-center">
                      <p className="text-xs font-bold text-neutral-400 uppercase tracking-widest">No meeting history found.</p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>
    </div>
  );
}

interface MeetingCardProps {
  meeting: OneToOneMeeting;
  usersByIdMap: Map<string, any>;
  isCreator: boolean;
  isAdmin?: boolean;
  canManage?: boolean;
  onUpdate?: (meeting: OneToOneMeeting) => void;
}

function isMeetingOverdue(meeting: OneToOneMeeting): boolean {
  if (meeting.status === 'COMPLETED' || meeting.status === 'CANCELLED') {
    return false;
  }
  if (!meeting.date) return false;

  try {
    const todayStr = getTodayISTYMD();
    if (meeting.date < todayStr) {
      return true;
    }
    if (meeting.date === todayStr && meeting.time) {
      const { time, ampm } = parseTo12hParts(meeting.time);
      const [hStr, mStr] = time.split(':');
      let hours = parseInt(hStr, 10) || 0;
      const minutes = parseInt(mStr, 10) || 0;
      if (ampm === 'PM' && hours < 12) hours += 12;
      if (ampm === 'AM' && hours === 12) hours = 0;

      const istNow = getISTNow();
      return (istNow.hours * 60 + istNow.minutes) > (hours * 60 + minutes);
    }
  } catch (e) {
    console.warn("Error checking overdue status:", e);
  }
  return false;
}

const MeetingCard = memo<MeetingCardProps>(function MeetingCard({ meeting, usersByIdMap, isCreator, isAdmin, canManage = false, onUpdate }) {
  const senderId = meeting.sender_id || meeting.organizer_id || meeting.creatorId;
  const receiverId = meeting.receiver_id || meeting.member_id || (meeting.participantIds && meeting.participantIds[0]);

  const sender = senderId ? usersByIdMap.get(String(senderId)) : undefined;
  const receiver = receiverId ? usersByIdMap.get(String(receiverId)) : undefined;

  const senderName = getUserFullName(sender) || 'Sender';
  const receiverName = getUserFullName(receiver) || 'Receiver';

  let displayPersonName = receiverName;
  if (!isCreator && !isAdmin) {
    displayPersonName = senderName;
  } else if (isAdmin) {
    displayPersonName = `${senderName} & ${receiverName}`;
  }

  const isOverdue = isMeetingOverdue(meeting);
  const statusUpper = String(meeting.status || '').trim().toUpperCase();
  const isCompleted = statusUpper === 'COMPLETED' || meeting.isCompleted === true || String(meeting.isCompleted) === 'true';
  const isCancelled = statusUpper === 'CANCELLED' || meeting.isCancelled === true || String(meeting.isCancelled) === 'true';

  const dateStr = meeting.date ? format(new Date(meeting.date), 'dd MMM yyyy') : 'N/A';
  const timeStr = formatTime12h(meeting.time);

  return (
    <div
      onClick={() => onUpdate?.(meeting)}
      className={cn(
        "bg-[#111827] px-4 py-3 sm:px-5 sm:py-3.5 rounded-[12px] border transition-colors duration-200 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#151C2E] group shadow-sm",
        isOverdue && !isCompleted && !isCancelled ? "border-amber-500/30 bg-amber-500/5" : "border-white/5"
      )}
    >
      <div className="flex items-center gap-3 min-w-0 sm:flex-1">
        <div className="w-8 h-8 sm:w-8.5 sm:h-8.5 rounded-full bg-[#151C2E] group-hover:bg-primary/20 border border-white/5 flex items-center justify-center shrink-0 transition-colors hidden sm:flex">
          <Users size={15} className="text-primary" />
        </div>
        <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4">
          <h3 className="text-sm sm:text-sm font-bold text-white uppercase tracking-tight truncate group-hover:text-primary transition-colors">
            {displayPersonName}
          </h3>
          <p className="text-xs text-neutral-400 font-medium whitespace-nowrap">
            {dateStr} <span className="hidden sm:inline">&bull;</span> {timeStr}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 w-full sm:w-auto mt-2 sm:mt-0 pt-3 sm:pt-0 border-t sm:border-0 border-white/5">
        <span className={cn(
          "px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border shrink-0",
          isCompleted
            ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
            : isCancelled
               ? "bg-red-500/10 text-red-400 border-red-500/20"
               : isOverdue
                  ? "bg-amber-500/10 text-amber-400 border-amber-500/20"
                  : "bg-blue-500/10 text-blue-400 border-blue-500/20"
        )}>
          {isCompleted ? 'Completed' : isCancelled ? 'Cancelled' : (isOverdue ? 'Due' : 'Scheduled')}
        </span>
        
        <div className="flex items-center gap-2">
          {!isCompleted && !isCancelled && canManage && (
            <button 
              type="button"
              onClick={(e) => { e.stopPropagation(); onUpdate?.(meeting); }}
              className="text-[10px] sm:text-xs font-bold text-white bg-white/10 hover:bg-white/20 px-3 py-1.5 rounded-lg transition-colors border border-white/10"
            >
              UPDATE MEETING
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onUpdate?.(meeting); }}
              className="text-[10px] sm:text-xs font-bold text-primary bg-primary/10 hover:bg-primary/20 px-3 py-1.5 rounded-lg transition-colors border border-primary/20"
            >
              VIEW
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
