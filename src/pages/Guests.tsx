import { supabase } from '../lib/supabaseClient';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import { CategorySelect } from '../components/CategorySelect';
import { 
  Plus, 
  UserPlus, 
  MessageSquare, 
  Calendar,
  Eye,
  AlertCircle,
  CheckCircle2,
  Phone,
  PhoneCall
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { databaseService } from '../services/databaseService';
import { Category } from '../types';
import { Modal } from '../components/Modal';
import { isValid } from 'date-fns';
import { safeFormat as format } from '../utils/dateUtils';
import { db, normalizeMeetingRecord, invalidateDocsCache } from '../lib/database';
import {
  getISTNow,
  parseMeetingDateParts,
  isMeetingDone,
  isSameMeetingDate
} from '../utils/recurringMeetingUtils';
import { normalizePhoneNumber, normalizePhoneDigits, isSamePhoneNumber } from '../utils/phoneUtils';
import { cn } from '../lib/utils';
import { ContactPickerButton } from '../components/PhoneInputWithPicker';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { getDirectorySnapshot, withTimeout, fetchWithTimeout } from '../utils/directoryCache';
import { extractMemberExtraData } from '../components/OfflineReferralMemberSelect';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';

export function Guests() {
  const { profile } = useAuth();
  const [searchParams] = useSearchParams();
  
  const [invitations, setInvitations] = useState<any[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [allMeetings, setAllMeetings] = useState<any[]>([]);
  const [upcomingMeetings, setUpcomingMeetings] = useState<any[]>([]);
  const [allUsers, setAllUsers] = useState<any[]>([]);
  const [matchedMember, setMatchedMember] = useState<{ name: string; position: string; phone: string } | null>(null);
  const [duplicateMeetingError, setDuplicateMeetingError] = useState<string | null>(null);
  
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedGuest, setSelectedGuest] = useState<any | null>(null);
  const [isDetailModalOpen, setIsDetailModalOpen] = useState(false);

  useEffect(() => {
    const action = searchParams.get('action');
    const openModal = searchParams.get('openModal');
    if (action === 'new' || openModal === 'true') {
      setIsModalOpen(true);
    }
  }, [searchParams]);
  const [error, setError] = useState<string | null>(null);
  const [showSuccess, setShowSuccess] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  
  const [formData, setFormData] = useState({
    guestName: '',
    guestPhone: '',
    guestWhatsapp: '',
    guestBusiness: '',
    meetingId: ''
  });

  const getFormattedRole = (user: any): string => {
    const pos = user.position ? String(user.position).trim() : (user.chapter_position ? String(user.chapter_position).trim() : '');
    if (pos) {
      const pLower = pos.toLowerCase();
      if (pLower === 'president') return 'President';
      if (pLower === 'vice_president' || pLower === 'vice president') return 'Vice President';
      if (pLower === 'treasurer') return 'Treasurer';
      if (pLower === 'secretary') return 'Secretary';
      if (pLower === 'chapter_admin' || pLower === 'chapter admin') return 'Chapter Admin';
      if (pLower === 'member') return 'Member';
      return pos.split(/[\s_]+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    }
    if (user.role === 'CHAPTER_ADMIN') return 'Chapter Admin';
    if (user.role === 'MASTER_ADMIN') return 'Master Admin';
    return 'Member';
  };

  const validatePhone = (phoneInput: string, meetingIdInput?: string, userList?: any[], invList?: any[]) => {
    const users = userList || allUsers;
    const invs = invList || invitations;
    const digits = normalizePhoneDigits(phoneInput);

    if (!phoneInput || digits.length < 10) {
      setMatchedMember(null);
      setDuplicateMeetingError(null);
      return null;
    }

    // 1. Check if phone matches any active registered Member, Chapter Admin, President, VP, Treasurer, Secretary, Position Holder
    for (const u of users) {
      if (u?.deleted === true || u?.deleted === 'true' || u?.status === 'DELETED' || u?.membershipStatus === 'DELETED') {
        continue;
      }
      const userPhones: any[] = [
        u.phone,
        u.mobile,
        u.phoneNumber,
        u.phone_number,
        u.whatsapp,
        u.whatsapp_number,
        u.contactPhone
      ];
      const extra = extractMemberExtraData(u.profile_photo || u.photo_url || u.photoURL);
      if (extra.phone) userPhones.push(extra.phone);
      if (extra.mobile) userPhones.push(extra.mobile);
      if (extra.whatsapp) userPhones.push(extra.whatsapp);

      const isMatch = userPhones.some(p => isSamePhoneNumber(p, phoneInput));
      if (isMatch) {
        const mName = u.name || u.full_name || u.displayName || `${u.first_name || ''} ${u.last_name || ''}`.trim() || 'Member';
        const mPos = getFormattedRole(u);
        const memberInfo = { name: mName, position: mPos, phone: phoneInput };
        setMatchedMember(memberInfo);
        setDuplicateMeetingError(null);
        return { type: 'MEMBER_EXISTS', member: memberInfo };
      }
    }
    setMatchedMember(null);

    // 2. Check if already invited for the selected meeting
    const targetMeetingId = meetingIdInput || formData.meetingId;
    if (targetMeetingId && invs && invs.length > 0) {
      const isDup = invs.some((inv: any) => 
        (inv.meeting_id === targetMeetingId || inv.meetingId === targetMeetingId) &&
        (isSamePhoneNumber(inv.guest_phone, phoneInput) || isSamePhoneNumber(inv.guest_whatsapp, phoneInput) || isSamePhoneNumber(inv.phone, phoneInput))
      );
      if (isDup) {
        const dupMsg = "This guest has already been invited to this meeting.";
        setDuplicateMeetingError(dupMsg);
        return { type: 'DUPLICATE_GUEST', message: dupMsg };
      }
    }
    setDuplicateMeetingError(null);
    return null;
  };

  const fetchInitialData = useCallback(async (silent = false, forceRefreshDirectory = false) => {
    if (!profile) {
      if (!silent) setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const userId = profile.id || profile.uid;
      const userChapterId = profile.chapter_id || (profile as any).chapterId;
      const todayYMD = getISTNow().dateString;

      let meetingsQuery = supabase.from('meetings').select('*').order('date', { ascending: true });
      if (userChapterId && profile.role !== 'MASTER_ADMIN') {
        meetingsQuery = meetingsQuery.eq('chapter_id', userChapterId);
      }

      let invsQuery = supabase.from('guest_invitations').select('*');
      if (profile.role !== 'MASTER_ADMIN') {
        invsQuery = invsQuery.or(`invited_by.eq.${userId},invited_by_user_id.eq.${userId},created_by.eq.${userId}`);
      }

      const [snapshot, meetingsRes, invsRes] = await withTimeout(
        Promise.all([
          getDirectorySnapshot({ forceRefresh: forceRefreshDirectory, timeoutMs: 12_000 }),
          meetingsQuery,
          invsQuery.order('created_at', { ascending: false })
        ]),
        12_000,
        'Loading guest invitations'
      );

      if (snapshot.categories) {
        const sortedCats = [...snapshot.categories].sort((a: any, b: any) =>
          String(a.name || '').localeCompare(String(b.name || ''))
        );
        setCategories(sortedCats as unknown as Category[]);
      }

      if (snapshot.users) {
        setAllUsers(snapshot.users);
      }

      const fetchedMeetings = meetingsRes?.data;
      if (fetchedMeetings) {
        const normalizedMeetings = fetchedMeetings.map((m: any) => normalizeMeetingRecord({ ...m }));
        setAllMeetings(normalizedMeetings);

        const activeUpcomingMeetings = normalizedMeetings.filter((m: any) => {
          if (userChapterId && String(m.chapter_id || m.chapterId || '').trim() !== String(userChapterId).trim()) {
            return false;
          }
          if (isMeetingDone(m)) return false;
          const mDateParts = parseMeetingDateParts(m.date || m.meeting_date);
          if (!mDateParts || mDateParts.dateString < todayYMD) return false;
          return true;
        });
        setUpcomingMeetings(activeUpcomingMeetings);
      }

      const invs = invsRes?.data;
      let combinedInvs = invs ? [...invs] : [];

      // Check fallback invitations in user profile photo extra JSON
      if (profile) {
        const extra = extractMemberExtraData(profile.profile_photo || profile.photoURL);
        if (extra.guest_invitations && Array.isArray(extra.guest_invitations)) {
          const existingIds = new Set(combinedInvs.map((i: any) => i.id));
          for (const extraInv of extra.guest_invitations) {
            if (!existingIds.has(extraInv.id) && (profile.role === 'MASTER_ADMIN' || extraInv.invited_by === userId || extraInv.invited_by_user_id === userId || extraInv.created_by === userId)) {
              combinedInvs.push(extraInv);
            }
          }
        }
      }

      setInvitations(combinedInvs);
    } catch (err) {
      console.error("Error fetching data:", err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [profile]);

  useEffect(() => {
    let isMounted = true;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    fetchInitialData(false);

    const scheduleSilentRefresh = () => {
      if (!isMounted) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (isMounted) fetchInitialData(true);
      }, 220);
    };

    window.addEventListener('dashboard-refresh', scheduleSilentRefresh);
    window.addEventListener('meetings-updated', scheduleSilentRefresh);
    window.addEventListener('profile-updated', scheduleSilentRefresh);

    const channel = supabase
      .channel('guests-meetings-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'meetings' }, scheduleSilentRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'guest_invitations' }, scheduleSilentRefresh)
      .subscribe();

    return () => {
      isMounted = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      window.removeEventListener('dashboard-refresh', scheduleSilentRefresh);
      window.removeEventListener('meetings-updated', scheduleSilentRefresh);
      window.removeEventListener('profile-updated', scheduleSilentRefresh);
      supabase.removeChannel(channel);
    };
  }, [fetchInitialData]);

  // Filter invitations to show only guests invited for an upcoming/pending meeting
  // whose meeting has NOT been completed/cancelled and whose meeting date has NOT passed.
  const activeGuestInvitations = useMemo(() => {
    const todayYMD = getISTNow().dateString;
    const userChapterId = String(profile?.chapter_id || (profile as any)?.chapterId || '').trim();

    return invitations.filter((inv: any) => {
      if (!inv) return false;

      // 1. Check guest invitation's own status / attendance status
      const invStatus = String(
        inv.status || inv.attendance_status || inv.attendanceStatus || ''
      )
        .trim()
        .toUpperCase();

      if (
        invStatus === 'COMPLETED' ||
        invStatus === 'DONE' ||
        invStatus === 'CANCELLED' ||
        invStatus === 'CANCELED' ||
        invStatus === 'ATTENDED' ||
        invStatus === 'PRESENT' ||
        invStatus === 'ABSENT'
      ) {
        return false;
      }

      // 2. Match linked meeting from meetings table
      const invMeetingId = String(inv.meeting_id || inv.meetingId || '').trim();
      const invMeetingDateRaw = inv.meeting_date || inv.meetingDate;
      const invChapterId = String(
        inv.chapter_id || inv.invited_by_chapter || userChapterId || ''
      ).trim();

      let linkedMeeting = invMeetingId
        ? allMeetings.find((m: any) => String(m.id).trim() === invMeetingId)
        : undefined;

      if (!linkedMeeting && invMeetingDateRaw) {
        linkedMeeting = allMeetings.find((m: any) => {
          const mChap = String(
            m.chapter_id || m.chapterId || m.admin_id || m.adminId || ''
          ).trim();
          if (invChapterId && mChap && invChapterId !== mChap) return false;
          const mDate = m.date || m.meeting_date;
          return mDate && isSameMeetingDate(mDate, invMeetingDateRaw);
        });
      }

      // If linked meeting is found and is completed or cancelled, hide the guest
      if (linkedMeeting && isMeetingDone(linkedMeeting)) {
        return false;
      }

      // If invitation had a meeting_id and meetings have loaded, but meeting doesn't exist anymore
      if (invMeetingId && allMeetings.length > 0 && !linkedMeeting) {
        return false;
      }

      // 3. Check meeting date: hide if meeting date is missing or has already passed
      const effectiveMeetingDate =
        linkedMeeting?.date || linkedMeeting?.meeting_date || invMeetingDateRaw;
      if (!effectiveMeetingDate) {
        return false;
      }

      const parsedMeetingDate = parseMeetingDateParts(effectiveMeetingDate);
      if (!parsedMeetingDate) {
        return false;
      }

      if (parsedMeetingDate.dateString < todayYMD) {
        return false;
      }

      return true;
    });
  }, [invitations, allMeetings, profile]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    
    // Validation
    if (!formData.guestName || !formData.guestPhone || !formData.guestWhatsapp || !formData.guestBusiness || !formData.meetingId) {
      const msg = "Please fill all required fields.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (profile.role === 'MASTER_ADMIN') {
      const msg = "Master Admin cannot invite guests.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    // Run phone validation
    const valResult = validatePhone(formData.guestPhone, formData.meetingId);
    if (valResult?.type === 'MEMBER_EXISTS') {
      const msg = `${valResult.member.name} is already a member (${valResult.member.position}) and cannot be added as a guest.`;
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }
    if (valResult?.type === 'DUPLICATE_GUEST') {
      const msg = "This guest has already been invited to this meeting.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    const userId = profile.id || profile.uid;
    const userChapterId = profile.chapter_id || (profile as any).chapterId;

    if (!userChapterId) {
      const msg = "You must belong to a chapter to invite guests.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      const selectedMeeting = upcomingMeetings.find(m => m.id === formData.meetingId);
      if (!selectedMeeting) throw new Error("Please select a valid meeting.");

      if (selectedMeeting.chapter_id && userChapterId && String(selectedMeeting.chapter_id).trim() !== String(userChapterId).trim()) {
        throw new Error("You can only invite guests to meetings belonging to your own chapter.");
      }

      // Fetch dynamic Chapter Name
      let resolvedChapterName = profile.chapter_name || (profile as any).chapterName || selectedMeeting.chapter_name || selectedMeeting.chapterName || '';

      if (!resolvedChapterName && userChapterId) {
        const { data: chapDoc } = await supabase
          .from('chapters')
          .select('chapter_name')
          .eq('id', userChapterId)
          .maybeSingle();
        if (chapDoc?.chapter_name) {
          resolvedChapterName = chapDoc.chapter_name;
        }
      }

      if (!resolvedChapterName) {
        resolvedChapterName = 'SSK Business Network';
      }

      const invitedByName = profile.name || profile.full_name || (profile as any).fullName || 'Member';
      const invitedByRole = getFormattedRole(profile);

      const newInvitation = {
        invited_by: userId,
        invited_by_user_id: userId,
        created_by: userId,
        invited_by_name: invitedByName,
        invited_by_role: invitedByRole,
        chapter_id: userChapterId || selectedMeeting.chapter_id,
        invited_by_chapter: userChapterId || selectedMeeting.chapter_id,
        chapter_name: resolvedChapterName,
        guest_name: formData.guestName,
        guest_phone: formData.guestPhone,
        guest_whatsapp: formData.guestWhatsapp,
        business_category: formData.guestBusiness,
        meeting_id: selectedMeeting.id,
        meeting_title: selectedMeeting.title || 'Weekly Chapter Meeting',
        meeting_date: selectedMeeting.date,
        meeting_time: selectedMeeting.time || '10:00 AM',
        venue: selectedMeeting.venue || selectedMeeting.location || 'SSK Business Hall',
        status: 'Pending',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      // Call Backend API first for authoritative server validation
      let resData: any = null;
      let resStatus = 200;
      try {
        const res = await fetchWithTimeout('/api/guests/invite', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            newInvitation,
            callerId: userId
          })
        }, 8_000);
        resStatus = res.status;
        const text = await res.text();
        try {
          resData = text ? JSON.parse(text) : null;
        } catch (pErr) {
          console.warn("Raw response text from /api/guests/invite was not JSON:", text);
        }
      } catch (fetchErr) {
        console.warn("Fetch error for /api/guests/invite:", fetchErr);
      }

      if (resStatus === 409 || resData?.error === 'MEMBER_CANNOT_BE_GUEST') {
        const errMemberName = resData?.memberName || formData.guestName;
        const errMemberPos = resData?.memberPosition || 'Member';
        setMatchedMember({ name: errMemberName, position: errMemberPos, phone: formData.guestPhone });
        const errorMsg = resData?.message || `${errMemberName} is already a member (${errMemberPos}) and cannot be added as a guest.`;
        setError(errorMsg);
        showError(errorMsg);
        scrollToError();
        return;
      }

      if (resStatus === 409 || resData?.error === 'GUEST_ALREADY_INVITED') {
        const dupMsg = resData?.message || "This guest has already been invited to this meeting.";
        setDuplicateMeetingError(dupMsg);
        setError(dupMsg);
        showError(dupMsg);
        scrollToError();
        return;
      }

      if (!resData || !resData.success) {
        // Direct insert fallback to existing guest_invitations Supabase table
        const { error: directErr } = await supabase
          .from('guest_invitations')
          .insert([newInvitation]);

        if (directErr) {
          try {
            await databaseService.create('guest_invitations', newInvitation);
          } catch (dbErr: any) {
            const failedMsg = resData?.error || resData?.message || directErr?.message || "Failed to send guest invitation. Please check the details.";
            showError(failedMsg);
            scrollToError();
            throw new Error(failedMsg);
          }
        }
      }

      // Refresh list and invalidate cached reads
      invalidateDocsCache('guest_invitations');
      invalidateDocsCache('users');
      fetchInitialData();
      triggerSuccessToast("Guest invited successfully!");

      const venue = selectedMeeting.venue || selectedMeeting.location || 'SSK Business Hall';
      const locationLink = selectedMeeting.location_link || selectedMeeting.locationLink || selectedMeeting.location_url || (selectedMeeting.location && selectedMeeting.location.startsWith('http') ? selectedMeeting.location : '') || selectedMeeting.location || 'N/A';

      // WhatsApp sharing logic
      const message = `Hello *${formData.guestName}*,

You are warmly invited to attend the *SSK Business Network – ${resolvedChapterName}* Chapter Meeting.

📅 Date: ${selectedMeeting.date}
🕙 Time: ${selectedMeeting.time || '10:00 AM'}
📍 Venue: ${venue}
📍 Location: ${locationLink}

We would be delighted to have you join us to connect with local business professionals, build relationships, and explore new business opportunities.

Looking forward to seeing you.

Regards,
${invitedByName} (${invitedByRole})
${resolvedChapterName} Chapter
SSK Business Network`;
      
      const waUrl = `https://wa.me/${normalizePhoneNumber(formData.guestWhatsapp)}?text=${encodeURIComponent(message)}`;
      const waLink = document.createElement('a');
      waLink.href = waUrl;
      waLink.target = '_blank';
      waLink.rel = 'noopener noreferrer';
      waLink.click();
      
      setShowSuccess(true);
      setFormData({
        guestName: '',
        guestPhone: '',
        guestWhatsapp: '',
        guestBusiness: '',
        meetingId: ''
      });
      setMatchedMember(null);
      setDuplicateMeetingError(null);
      
      // Broadcast events so Growth Score, My Analytics, Chapter Analytics, and My Chapter Report update instantly
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('profile-updated'));
    } catch (error: any) {
      console.error("Error sending invitation:", error);
      const errMsg = error.message || "Failed to send invitation. Please try again.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto px-3 sm:px-6 lg:px-6 py-4 md:py-6">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-2">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Guest Invitations</h1>
          <p className="text-sm text-neutral-400 mt-1">Invite and track your guests to upcoming chapter meetings.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ReportExportMenu
            label="Export"
            variant="dark"
            size="sm"
            getPayload={(): ReportExportPayload => ({
              fileName: 'guest_invitations_report',
              title: 'Guest Invitations Report',
              subtitle: 'Invited Guests & Upcoming Chapter Meeting Schedule',
              generatedBy: profile?.name || 'Member',
              summary: [
                { label: 'Upcoming Invitations', value: activeGuestInvitations.length },
              ],
              sections: [
                {
                  title: 'Guest Invitations',
                  columns: [
                    { header: 'Guest Name', key: 'guestName' },
                    { header: 'Phone', key: 'phone' },
                    { header: 'WhatsApp', key: 'whatsapp' },
                    { header: 'Business Category', key: 'category' },
                    { header: 'Meeting Title', key: 'meetingTitle' },
                    { header: 'Meeting Date', key: 'meetingDate' },
                    { header: 'Time', key: 'meetingTime' },
                    { header: 'Venue', key: 'venue' },
                    { header: 'Invited By', key: 'invitedBy' },
                    { header: 'Status', key: 'status' },
                  ],
                  rows: activeGuestInvitations.map((inv) => {
                    const invMeetingId = String(inv.meeting_id || inv.meetingId || '').trim();
                    const linkedMeeting = invMeetingId
                      ? allMeetings.find((m: any) => String(m.id).trim() === invMeetingId)
                      : undefined;
                    const effectiveMeetingDate =
                      linkedMeeting?.date || linkedMeeting?.meeting_date || inv.meeting_date || inv.meetingDate;
                    const parsedDate = parseMeetingDateParts(effectiveMeetingDate);
                    return {
                      guestName: inv.guest_name || inv.guestName || 'Guest',
                      phone: inv.guest_phone || inv.phone || '-',
                      whatsapp: inv.guest_whatsapp || '-',
                      category: inv.business_category || inv.businessCategory || 'Guest Visitor',
                      meetingTitle: linkedMeeting?.title || inv.meeting_title || 'Weekly Chapter Meeting',
                      meetingDate: parsedDate ? parsedDate.displayDate : (effectiveMeetingDate || 'Upcoming'),
                      meetingTime: linkedMeeting?.time || inv.meeting_time || '-',
                      venue: linkedMeeting?.venue || linkedMeeting?.location || inv.venue || '-',
                      invitedBy: inv.invited_by_name || profile?.name || 'Member',
                      status: inv.status || 'Upcoming',
                    };
                  }),
                },
              ],
            })}
          />
          {profile?.role !== 'MASTER_ADMIN' && (
            <button
              onClick={() => {
                setIsModalOpen(true);
                setShowSuccess(false);
              }}
              className="flex items-center justify-center gap-2 px-6 py-3 bg-primary text-white rounded-[12px] font-bold uppercase tracking-widest hover:bg-primary/90 transition-all text-xs"
            >
              <Plus size={16} />
              <span>Invite a New Guest</span>
            </button>
          )}
        </div>
      </header>

      {/* Guest Invitations */}
      <div className="bg-[#111827] rounded-[16px] border border-white/5 overflow-hidden">
        <div className="p-6 border-b border-white/5">
          <h2 className="text-lg font-bold text-white">Guest Invitations</h2>
        </div>
        
        {loading ? (
          <div className="p-12 text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary mx-auto"></div>
          </div>
        ) : activeGuestInvitations.length > 0 ? (
          <div className="p-6 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
            {activeGuestInvitations.map((inv) => {
              const invMeetingId = String(inv.meeting_id || inv.meetingId || '').trim();
              const linkedMeeting = invMeetingId
                ? allMeetings.find((m: any) => String(m.id).trim() === invMeetingId)
                : undefined;
              const effectiveMeetingDate =
                linkedMeeting?.date || linkedMeeting?.meeting_date || inv.meeting_date || inv.meetingDate;
              const parsedDate = parseMeetingDateParts(effectiveMeetingDate);
              const displayMeetingDate = parsedDate ? parsedDate.displayDate : 'Upcoming Meeting';

              return (
                <div
                  key={inv.id}
                  onClick={() => {
                    setSelectedGuest(inv);
                    setIsDetailModalOpen(true);
                  }}
                  className="p-4 bg-[#151C2E]/60 rounded-xl border border-white/5 hover:border-white/15 transition-all cursor-pointer group flex flex-col gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="text-sm font-bold text-white uppercase tracking-tight truncate group-hover:text-primary transition-colors">
                        {inv.guest_name || inv.guestName}
                      </h4>
                      <p className="text-[11px] text-neutral-400 font-medium mt-0.5 truncate uppercase tracking-wider">
                        {inv.business_category || inv.businessCategory || 'Guest Visitor'}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border shrink-0 bg-blue-500/10 text-blue-400 border-blue-500/20">
                      Upcoming
                    </span>
                  </div>
                  <div className="flex items-center justify-between mt-1 pt-2 border-t border-white/5">
                    <span className="text-[10px] text-neutral-400 font-medium flex items-center gap-1.5">
                      <Calendar size={12} className="text-primary shrink-0" />
                      {displayMeetingDate}
                    </span>
                    <span className="text-[10px] font-bold text-primary uppercase tracking-wider bg-primary/10 hover:bg-primary/20 transition-colors px-2 py-1 rounded-md">
                      VIEW
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="p-12 text-center flex flex-col items-center">
            <div className="w-16 h-16 bg-[#151C2E] rounded-full flex items-center justify-center mb-4 border border-white/5">
              <UserPlus size={24} className="text-neutral-500" />
            </div>
            <p className="text-neutral-400 font-medium">No upcoming guest invitations.</p>
            <button
              onClick={() => setIsModalOpen(true)}
              className="mt-4 text-primary text-sm font-bold uppercase tracking-widest hover:underline"
            >
              Invite a New Guest
            </button>
          </div>
        )}
      </div>

      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsModalOpen(false);
            setShowSuccess(false);
          }
        }}
        title="Invite a New Guest"
      >
        {showSuccess ? (
          <div className="py-8 flex flex-col items-center justify-center text-center">
            <div className="w-16 h-16 bg-emerald-500/10 rounded-full flex items-center justify-center mb-6 border border-emerald-500/20">
              <CheckCircle2 size={32} className="text-emerald-500" />
            </div>
            <h3 className="text-2xl font-bold text-white mb-2">Invitation Sent!</h3>
            <p className="text-neutral-400 mb-8 max-w-sm">
              The invitation has been saved and WhatsApp has been opened for sharing.
            </p>
            <button
              onClick={() => {
                setShowSuccess(false);
                setIsModalOpen(false);
              }}
              className="w-full py-4 bg-[#151C2E] text-white rounded-[12px] font-bold hover:bg-[#1C2538] transition-all border border-white/5 uppercase tracking-widest text-xs"
            >
              Close
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && !matchedMember && !duplicateMeetingError && (
              <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-[12px] flex items-start gap-3">
                <AlertCircle className="text-red-400 shrink-0 mt-0.5" size={18} />
                <p className="text-sm text-red-400 font-medium">{error}</p>
              </div>
            )}

            {matchedMember && (
              <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-[12px] space-y-2">
                <div className="flex items-center gap-2 text-red-400 font-bold text-sm">
                  <AlertCircle size={18} className="shrink-0" />
                  <span>Already a Member</span>
                </div>
                <div className="text-xs text-neutral-300 space-y-1.5 pl-6">
                  <div className="flex items-center gap-2">
                    <span className="text-neutral-400">Name:</span>
                    <span className="font-bold text-white">{matchedMember.name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-neutral-400">Position:</span>
                    <span className="font-semibold text-primary">{matchedMember.position}</span>
                  </div>
                  <p className="text-red-400 font-medium pt-1">
                    {matchedMember.name} is already a member ({matchedMember.position}) and cannot be added as a guest.
                  </p>
                </div>
              </div>
            )}

            {duplicateMeetingError && (
              <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-[12px] flex items-start gap-3">
                <AlertCircle className="text-amber-400 shrink-0 mt-0.5" size={18} />
                <div>
                  <p className="text-sm text-amber-400 font-bold">Already Invited</p>
                  <p className="text-xs text-amber-300 mt-0.5">{duplicateMeetingError}</p>
                </div>
              </div>
            )}
            
            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest ml-1">Guest Name <span className="text-red-400">*</span></label>
              <input
                required
                type="text"
                value={formData.guestName}
                onChange={(e) => setFormData({ ...formData, guestName: e.target.value })}
                placeholder="Enter guest name"
                className="w-full px-4 py-3 bg-[#151C2E] text-white border border-white/5 rounded-[12px] focus:ring-2 focus:ring-primary outline-none transition-all placeholder:text-neutral-600 font-medium text-sm"
              />
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest ml-1">Guest Phone <span className="text-red-400">*</span></label>
                  {matchedMember && (
                    <span className="text-[10px] text-red-400 font-bold uppercase tracking-wider">Member Detected</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    required
                    type="tel"
                    value={formData.guestPhone}
                    onChange={(e) => {
                      const val = e.target.value;
                      const prevPhone = formData.guestPhone;
                      setFormData(prev => ({
                        ...prev,
                        guestPhone: val,
                        guestWhatsapp: prev.guestWhatsapp === '' || prev.guestWhatsapp === prevPhone ? val : prev.guestWhatsapp
                      }));
                      validatePhone(val, formData.meetingId);
                    }}
                    onBlur={() => {
                      validatePhone(formData.guestPhone, formData.meetingId);
                    }}
                    placeholder="e.g. +91 9876543210"
                    className={cn(
                      "w-full px-4 pr-11 py-3 bg-[#151C2E] text-white border rounded-[12px] outline-none transition-all placeholder:text-neutral-600 font-medium text-sm",
                      matchedMember 
                        ? "border-red-500/60 focus:ring-2 focus:ring-red-500" 
                        : duplicateMeetingError
                          ? "border-amber-500/60 focus:ring-2 focus:ring-amber-500"
                          : "border-white/5 focus:ring-2 focus:ring-primary"
                    )}
                  />
                  <ContactPickerButton
                    onSelect={(phone) => {
                      const prevPhone = formData.guestPhone;
                      setFormData(prev => ({
                        ...prev,
                        guestPhone: phone,
                        guestWhatsapp: prev.guestWhatsapp === '' || prev.guestWhatsapp === prevPhone ? phone : prev.guestWhatsapp
                      }));
                      validatePhone(phone, formData.meetingId);
                    }}
                    onContactSelect={({ phone, name }) => {
                      const prevPhone = formData.guestPhone;
                      setFormData(prev => ({
                        ...prev,
                        guestName: !prev.guestName.trim() && name ? name : prev.guestName,
                        guestPhone: phone,
                        guestWhatsapp: prev.guestWhatsapp === '' || prev.guestWhatsapp === prevPhone ? phone : prev.guestWhatsapp
                      }));
                      validatePhone(phone, formData.meetingId);
                    }}
                  />
                </div>
              </div>
              
              <div className="space-y-2">
                <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest ml-1">WhatsApp Number <span className="text-red-400">*</span></label>
                <div className="relative">
                  <input
                    required
                    type="tel"
                    value={formData.guestWhatsapp}
                    onChange={(e) => setFormData({ ...formData, guestWhatsapp: e.target.value })}
                    placeholder="For invitation message"
                    className="w-full px-4 pr-11 py-3 bg-[#151C2E] text-white border border-white/5 rounded-[12px] focus:ring-2 focus:ring-primary outline-none transition-all placeholder:text-neutral-600 font-medium text-sm"
                  />
                  <ContactPickerButton onSelect={(phone) => setFormData(prev => ({ ...prev, guestWhatsapp: phone }))} />
                </div>
              </div>
            </div>
            
            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest ml-1">Business Category <span className="text-red-400">*</span></label>
              <CategorySelect
                value={formData.guestBusiness}
                onChange={(val) => setFormData({ ...formData, guestBusiness: val })}
                categories={categories}
                placeholder="Select Category"
                required
              />
            </div>
            
            <div className="space-y-2">
              <label className="text-xs font-bold text-neutral-400 uppercase tracking-widest ml-1">Meeting <span className="text-red-400">*</span></label>
              <select
                required
                value={formData.meetingId}
                onChange={(e) => {
                  const mId = e.target.value;
                  setFormData({ ...formData, meetingId: mId });
                  validatePhone(formData.guestPhone, mId);
                }}
                className="w-full px-4 py-3 bg-[#151C2E] text-white border border-white/5 rounded-[12px] focus:ring-2 focus:ring-primary outline-none transition-all font-medium text-sm"
              >
                <option value="" className="bg-[#111827] text-white">Select Upcoming Meeting</option>
                {upcomingMeetings.filter((m: any) => {
                  const s = String(m.status || '').trim().toUpperCase();
                  if (s === 'COMPLETED' || s === 'CANCELLED') return false;
                  if (m.isCompleted === true || m.isCompleted === 'true' || m.is_completed === true || m.is_completed === 'true') return false;
                  if (m.isCancelled === true || m.isCancelled === 'true' || m.is_cancelled === true || m.is_cancelled === 'true') return false;
                  return true;
                }).map((m) => (
                  <option key={m.id} value={m.id} className="bg-[#111827] text-white">
                    {m.title || 'Weekly Chapter Meeting'} - {format(m.date, 'dd MMM yyyy')} {m.time || '10:00 AM'} ({m.venue || m.location || 'SSK Business Hall'})
                  </option>
                ))}
              </select>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={isSubmitting || Boolean(matchedMember) || Boolean(duplicateMeetingError)}
                className="w-full py-4 bg-primary text-white rounded-[12px] font-bold uppercase tracking-widest text-xs hover:bg-primary/90 transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {isSubmitting ? 'Sending...' : 'Send Invitation'}
              </button>
            </div>
          </form>
        )}
      </Modal>
      {/* Guest Detail Modal */}
      <Modal
        isOpen={isDetailModalOpen}
        onClose={() => {
          setIsDetailModalOpen(false);
          setSelectedGuest(null);
        }}
        title="Guest Details"
      >
        {selectedGuest && (
          <div className="space-y-4 text-xs text-neutral-300">
            <div className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 space-y-3">
              <div className="flex items-center justify-between pb-3 border-b border-white/5">
                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Guest Name</p>
                  <p className="text-base font-bold text-white mt-0.5">{selectedGuest.guest_name}</p>
                </div>
                <span className="px-2.5 py-1 bg-primary/10 text-primary border border-primary/20 rounded-full text-[10px] font-bold uppercase tracking-widest">
                  {selectedGuest.status || 'Upcoming'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Phone Number</p>
                  <div className="flex items-center gap-2 mt-0.5">
                    <p className="text-sm font-semibold text-white">{selectedGuest.guest_phone}</p>
                    <a href={`tel:${selectedGuest.guest_phone}`} className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center hover:bg-primary hover:text-white transition-colors" title="Call Guest">
                      <PhoneCall size={12} />
                    </a>
                  </div>
                </div>

                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">WhatsApp Number</p>
                  <div className="flex items-center gap-2 mt-0.5">
                    <p className="text-sm font-semibold text-white">{selectedGuest.guest_whatsapp}</p>
                    <a href={`https://wa.me/${normalizePhoneNumber(selectedGuest.guest_whatsapp)}`} target="_blank" rel="noopener noreferrer" className="w-6 h-6 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center hover:bg-emerald-500 hover:text-white transition-colors" title="WhatsApp Guest">
                      <MessageSquare size={12} />
                    </a>
                  </div>
                </div>

                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Business Category</p>
                  <p className="text-xs font-semibold text-white mt-0.5">{selectedGuest.business_category || 'N/A'}</p>
                </div>

                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Invited By</p>
                  <p className="text-xs font-semibold text-white mt-0.5">{selectedGuest.invited_by_name || selectedGuest.invited_by_user_name || (profile?.displayName || profile?.name || 'Member')}</p>
                </div>

                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Meeting</p>
                  <p className="text-xs font-semibold text-white mt-0.5">{selectedGuest.meeting_title || 'Chapter Meeting'}</p>
                  {selectedGuest.meeting_date && (
                    <p className="text-[10px] text-neutral-400 mt-0.5">{format(selectedGuest.meeting_date, 'dd MMM yyyy')} at {selectedGuest.meeting_time || '07:30 AM'}</p>
                  )}
                </div>

                <div>
                  <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Invited Date</p>
                  <p className="text-xs font-semibold text-white mt-0.5">{selectedGuest.created_at ? format(selectedGuest.created_at, 'dd MMM yyyy') : 'N/A'}</p>
                </div>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  setIsDetailModalOpen(false);
                  setSelectedGuest(null);
                }}
                className="w-full py-3 bg-[#151C2E] text-white border border-white/10 rounded-[12px] font-bold uppercase tracking-widest text-xs hover:bg-[#1C2538] transition-all cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
