import React, { useState, useEffect, useMemo, useCallback, useDeferredValue } from 'react';
import { motion } from 'motion/react';
import { Link } from 'react-router-dom';
import { CategorySelect } from '../components/CategorySelect';
import { 
  Users, 
  Search, 
  Filter, 
  MoreVertical, 
  Shield, 
  UserCheck, 
  UserMinus,
  Phone,
  Briefcase,
  Tags,
  Calendar,
  CreditCard,
  Trash2,
  Building2,
  Plus,
  ArrowRight,
  Lock,
  UserPlus,
  ChevronRight,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
} from 'lucide-react';
import { normalizePhoneNumber, normalizePhoneDigits } from '../utils/phoneUtils';
import { isChapterLeaderRole } from '../utils/authUtils';
import { isExcludedAdminMember } from '../utils/adminExclusion';
import { useAuth } from '../hooks/useAuth';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { useSearchParams, useLocation } from 'react-router-dom';
import { databaseService } from '../services/databaseService';
import { subscriptionService } from '../services/subscriptionService';
import { UserProfile, Category, GuestInvitation } from '../types';
import { Modal } from '../components/Modal';
import { TransferMemberModal } from '../components/members/TransferMemberModal';
import { MemberTable } from '../components/members/MemberTable';

import { AddMemberModal } from '../components/members/AddMemberModal';
import { EditMemberModal } from '../components/members/EditMemberModal';
import { SubscriptionModal } from '../components/members/SubscriptionModal';
import { MemberSuccessPopup } from '../components/members/MemberSuccessPopup';
import { PositionManagement } from '../components/positions/PositionManagement';
import {  where, doc, setDoc, addDoc, collection, query, getDocs, orderBy, invalidateDocsCache  } from '../lib/database';
import { db } from '../lib/database';
import { isValid } from 'date-fns';
import { safeFormat as format } from '../utils/dateUtils';
import { cn } from '../lib/utils';
import { notificationService } from '../services/notificationService';
import { safeFetch } from '../utils/apiUtils';
import { fetchWithTimeout, invalidateDirectoryCache } from '../utils/directoryCache';
import {
  addCalendarYearsYMD,
  buildSyncedSubscriptionPayload,
  formatDateForInputYMD,
  formatDateForStorageDMY,
  getSubscriptionDates,
  getTodayISTYMD,
} from '../utils/memberStatus';
import { supabase } from '../lib/supabaseClient';
import bcrypt from 'bcryptjs';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';

export function Members() {
  const { profile } = useAuth();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab') as 'directory' | 'positions' | 'invites';
  const [activeTab, setActiveTab] = useState<'directory' | 'positions' | 'invites'>(tabParam || 'directory');
  const [members, setMembers] = useState<UserProfile[]>([]);
  const [memberInvites, setMemberInvites] = useState<GuestInvitation[]>([]);
  const [allAdmins, setAllAdmins] = useState<UserProfile[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [loading, setLoading] = useState(true);
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [chapters, setChapters] = useState<{id: string, chapter_name: string}[]>([]);
  const [filters, setFilters] = useState({
    chapter_id: '',
    category: '',
    state: '',
    city: '',
    area: ''
  });

  useEffect(() => {
    if (!profile) return;

    // CHAPTER ADMIN MEMBER SECTION: Show ONLY members created by that Chapter Admin
    const isChapterAdminUser = isChapterLeaderRole(profile);
    const constraints = profile.role !== 'MASTER_ADMIN'
      ? [where('chapter_id', '==', profile?.chapter_id)]
      : [];

    const unsubscribe = databaseService.subscribe<UserProfile>('users', constraints, (data) => {
      let filteredData = data;
      if (profile.role !== 'MASTER_ADMIN') {
        const currentUserDbRecord = data.find(u => u.uid === profile.uid || (u as any).id === profile.uid);
        const myChapId = String(currentUserDbRecord?.chapter_id || profile.chapter_id || '').trim();
        
        if (!myChapId) {
          filteredData = [];
        } else {
          filteredData = filteredData.filter(u => {
            const memId = String(u.chapter_id || (u as any).chapterId || '').trim();
            if (!memId) return false;
            return memId === myChapId;
          });
        }
      }
      filteredData = filteredData.filter(u => u.role !== 'MASTER_ADMIN');
      setMembers(filteredData);
      setLoading(false);
    });

    let unsubInvites: (() => void) | undefined;

    if (profile.role === 'MASTER_ADMIN' || isChapterAdminUser) {
      supabase.from('categories').select('id, name').order('name').then(
        ({ data }) => {
          if (data) setCategories(data as unknown as Category[]);
        },
        err => console.warn("Members load categories notice:", err)
      );

      supabase.from('chapters').select('id, chapter_name').then(
        ({data}) => {
          if (data) setChapters(data);
        },
        err => console.warn("Members load chapters notice:", err)
      );
      
      // Fetch all admins for the adminMap
      const adminsQuery = query(collection(db, 'users'), where('role', '==', 'MASTER_ADMIN'));
      const chapterAdminsQuery = query(collection(db, 'users'), where('position', '==', 'chapter_admin'));
      Promise.all([getDocs(adminsQuery), getDocs(chapterAdminsQuery)]).then(([snap1, snap2]: [any, any]) => {
        const list1 = (snap1?.docs || []).map((doc: any) => ({ uid: doc.id, ...doc.data() } as UserProfile));
        const list2 = (snap2?.docs || []).map((doc: any) => ({ uid: doc.id, ...doc.data() } as UserProfile));
        const combined = [...list1];
        list2.forEach(item => {
          if (!combined.some(u => u.uid === item.uid)) {
            combined.push(item);
          }
        });
        setAllAdmins(combined);
      }).catch(err => {
        console.warn("Members load admins notice:", err);
      });

      // Fetch member invites for Chapter Admin
      if (isChapterAdminUser) {
        const invitesConstraints = [
          where('chapter_id', '==', profile?.chapter_id),
          where('createdByRole', '==', 'MEMBER'),
          orderBy('createdAt', 'desc')
        ];
        unsubInvites = databaseService.subscribe<GuestInvitation>('guest_invitations', invitesConstraints, (data) => {
          setMemberInvites(data);
        });
      }
    }

    return () => {
      unsubscribe();
      if (unsubInvites) unsubInvites();
    };
  }, [profile?.uid, profile?.id, profile?.role, profile?.chapter_id, profile?.position]);

  const [isSubModalOpen, setIsSubModalOpen] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [transferMember, setTransferMember] = useState<UserProfile | null>(null);
  const [createdMemberData, setCreatedMemberData] = useState<any>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [deleteConfirmMember, setDeleteConfirmMember] = useState<UserProfile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [selectedMember, setSelectedMember] = useState<UserProfile | null>(null);
  const [resetPasswordMember, setResetPasswordMember] = useState<UserProfile | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [subDates, setSubDates] = useState({
    subscriptionStart: '',
    subscriptionEnd: ''
  });

  const [newMemberData, setNewMemberData] = useState(() => {
    const startYmd = getTodayISTYMD();
    const endYmd = addCalendarYearsYMD(startYmd, 1);
    return {
      name: '',
      phone: '',
      whatsapp: '',
      category: '',
      password: '',
      subscriptionStart: startYmd,
      subscriptionEnd: endYmd
    };
  });

  const [editMemberData, setEditMemberData] = useState({
    name: '',
    phone: '',
    businessName: '',
    category: '',
    state: '',
    city: '',
    area: '',
    address: ''
  });

  const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
  const isChapterAdmin = isChapterLeaderRole(profile);

  useEffect(() => {
    if (location.pathname === '/add-member') {
      handleOpenAddModal();
    }
  }, [location.pathname]);

  function handleOpenAddModal() {
    setError(null);
    const startYmd = getTodayISTYMD();
    const endYmd = addCalendarYearsYMD(startYmd, 1);
    setNewMemberData({
      name: '',
      phone: '',
      whatsapp: '',
      category: '',
      password: '',
      subscriptionStart: startYmd,
      subscriptionEnd: endYmd
    });
    setIsAddModalOpen(true);
  }

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);
    
    const newErrors: Record<string, string> = {};
    if (!newMemberData.name.trim()) newErrors.name = 'Full Name is required.';
    if (!newMemberData.whatsapp.trim()) newErrors.whatsapp = 'WhatsApp Number is required.';
    if (!newMemberData.phone.trim()) newErrors.phone = 'Mobile Number is required.';
    if (!newMemberData.category.trim()) newErrors.category = 'Business Category is required.';
    if (!newMemberData.password.trim()) newErrors.password = 'Default Password is required.';
    if (!newMemberData.subscriptionStart) newErrors.subscriptionStart = 'Subscription Start Date is required.';
    if (!newMemberData.subscriptionEnd) newErrors.subscriptionEnd = 'Subscription End Date is required.';

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      
      // Scroll to the first field with an error
      setTimeout(() => {
        const firstErrorField = document.querySelector(`[name="${Object.keys(newErrors)[0]}"]`);
        if (firstErrorField) {
          firstErrorField.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 100);
      return;
    } else {
      setErrors({});
    }
    
    if (newMemberData.password.length < 6) {
      const msg = 'Password must be at least 6 characters long';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    const startInputYmd = formatDateForInputYMD(newMemberData.subscriptionStart);
    const endInputYmd = formatDateForInputYMD(newMemberData.subscriptionEnd);
    if (!startInputYmd || !endInputYmd) {
      const msg = 'Valid subscription start and end dates are required';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (endInputYmd <= startInputYmd) {
      const msg = 'Subscription end date must be after start date';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    const phone10 = normalizePhoneDigits(newMemberData.phone);
    if (!phone10 || phone10.length < 10) {
      const msg = 'Please enter a valid 10-digit mobile number.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setIsSubmitting(true);
    try {
      const adminId = profile?.uid || profile?.id;
      if (!adminId) {
        throw new Error('You must be logged in to create members.');
      }

      // Fetch the logged-in Chapter Admin's profile from the database to guarantee it is secure and authentic
      const { data: adminProfile, error: profileErr } = await supabase
        .from('users')
        .select('id, chapter_id, chapter_name, role, name, position')
        .eq('id', adminId)
        .single();

      if (profileErr || !adminProfile) {
        throw new Error('Failed to verify Chapter Admin profile.');
      }

      // Enforce security role check
      const isAdminOrChapterAdmin = isChapterLeaderRole(adminProfile) || isChapterLeaderRole(profile);
      if (!isAdminOrChapterAdmin) {
        throw new Error('Unauthorized. Only Chapter Admins and Chapter Leaders are allowed to create regular members.');
      }

      const finalChapterId = adminProfile.chapter_id || profile?.chapter_id;
      const finalChapterName = adminProfile.chapter_name || profile?.chapter_name || profile?.chapterName;

      if (!finalChapterId) {
        throw new Error('Your Chapter Admin profile does not have an assigned Chapter ID. Please contact support.');
      }

      const normalizedPhone = normalizePhoneNumber(newMemberData.phone);
      const normalizedWhatsapp = normalizePhoneNumber(newMemberData.whatsapp);
      const whatsapp10 = normalizePhoneDigits(newMemberData.whatsapp);
      
      // 1. DUPLICATE MOBILE NUMBER CHECK (Across entire users table)
      const { data: allExistingUsers, error: checkPhoneError } = await supabase
        .from('users')
        .select('id, phone, whatsapp_number, deleted, status');

      if (checkPhoneError) throw checkPhoneError;
      if (allExistingUsers && allExistingUsers.length > 0) {
        const isDuplicatePhone = allExistingUsers.some(u => {
          const isDeleted = u.deleted === true || u.deleted === 'true' || u.status === 'DELETED';
          if (isDeleted) return false;
          const uP10 = normalizePhoneDigits(u.phone);
          const uWP10 = normalizePhoneDigits(u.whatsapp_number);
          return (uP10 && uP10 === phone10) || (uWP10 && uWP10 === phone10);
        });

        if (isDuplicatePhone) {
          const msg = "This mobile number is already registered to a member.";
          setError(msg);
          showError(msg);
          scrollToError();
          setIsSubmitting(false);
          return;
        }

        if (whatsapp10 && whatsapp10 !== phone10) {
          const isDuplicateWhatsapp = allExistingUsers.some(u => {
            const isDeleted = u.deleted === true || u.deleted === 'true' || u.status === 'DELETED';
            if (isDeleted) return false;
            const uP10 = normalizePhoneDigits(u.phone);
            const uWP10 = normalizePhoneDigits(u.whatsapp_number);
            return (uP10 && uP10 === whatsapp10) || (uWP10 && uWP10 === whatsapp10);
          });

          if (isDuplicateWhatsapp) {
            const msg = "This WhatsApp number is already registered to a member.";
            setError(msg);
            showError(msg);
            scrollToError();
            setIsSubmitting(false);
            return;
          }
        }
      }

      // Fetch the actual current Chapter Admin for this chapter to ensure association is correct
      let actualChapterAdminId = adminId;
      let actualChapterAdminName = adminProfile.name || profile?.name || 'Chapter Admin';
      const { data: chapterAdminUser } = await supabase
        .from('users')
        .select('id, name')
        .eq('chapter_id', finalChapterId)
        .eq('role', 'CHAPTER_ADMIN')
        .limit(1)
        .maybeSingle();
      
      if (chapterAdminUser) {
        actualChapterAdminId = chapterAdminUser.id;
        actualChapterAdminName = chapterAdminUser.name || actualChapterAdminName;
      }

      const syncedSub = buildSyncedSubscriptionPayload(newMemberData.subscriptionStart, newMemberData.subscriptionEnd);

      // 3. MEMBER DATA STRUCTURE
      const memberProfile = {
        name: newMemberData.name.trim(),
        role: "MEMBER",
        position: "member",
        phone: normalizedPhone,
        whatsappNumber: normalizedWhatsapp || normalizedPhone,
        whatsapp_number: normalizedWhatsapp || normalizedPhone,
        category: newMemberData.category,
        status: "ACTIVE",
        membershipStatus: "ACTIVE",
        account_status: "ACTIVE",
        accountStatus: "ACTIVE",
        disabled: false,
        deleted: false,
        blocked: false,
        password: bcrypt.hashSync(newMemberData.password, 10),
        password_changed: false,
        passwordChanged: false,
        must_change_password: true,
        mustChangePassword: true,
        chapter_id: finalChapterId,
        chapter_name: finalChapterName,
        chapterName: finalChapterName,
        createdByName: actualChapterAdminName,
        createdByRole: "CHAPTER_ADMIN",
        admin_id: actualChapterAdminId,
        adminId: actualChapterAdminId,
        created_by: adminId,
        callerId: adminId,
        createdAt: new Date().toISOString(),
        ...syncedSub,
        subscriptionType: "Annual",
        renewalRequested: false
      };

      // 4. SAVE TO DATABASE (via authoritative single-record insert)
      const res = await addDoc(collection(db, "users"), memberProfile);
      const newUserId = res.id;
      if (newUserId) {
        await subscriptionService.upsertSubscription({
          user_id: newUserId,
          member_name: memberProfile.name,
          chapter_id: finalChapterId,
          chapter_name: finalChapterName,
          position_name: 'Member',
          subscription_start: syncedSub.subscription_start,
          subscription_end: syncedSub.subscription_end,
          membership_status: syncedSub.subscriptionStatus,
          account_status: 'Active',
          created_by: adminId
        });
      }
      invalidateDocsCache('users');
      invalidateDirectoryCache();
      
      // Create notifications
      try {
        await notificationService.createNotification(
          newUserId,
          'MEMBER',
          'MEMBER_ADD',
          `Welcome to the network, ${newMemberData.name}! Your account has been created.`
        );
        
        await notificationService.notifyMasterAdmins('MEMBER_ADD', `New member ${newMemberData.name} has been added to the network.`);
      } catch (notifyErr) {
        console.warn("Notification notice:", notifyErr);
      }
      
      setCreatedMemberData({
        name: newMemberData.name,
        userId: newUserId,
        phone: normalizedPhone,
        password: newMemberData.password
      });
      setIsAddModalOpen(false);

      // Refresh Chapter Member list, Analytics, Directory
      window.dispatchEvent(new Event('dashboard-refresh'));
      window.dispatchEvent(new Event('members-refresh'));

      setSuccessMessage('Member created successfully!');
      triggerSuccessToast('Member created successfully!');
      setTimeout(() => setSuccessMessage(null), 3000);

      const resetStart = getTodayISTYMD();
      const resetEnd = addCalendarYearsYMD(resetStart, 1);
      setNewMemberData({
        name: '',
        phone: '',
        whatsapp: '',
        category: '',
        password: '',
        subscriptionStart: resetStart,
        subscriptionEnd: resetEnd
      });
    } catch (err: any) {
      console.error("Create Member Error:", err);
      const errMsg = err.message || "Failed to create member";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;

    setIsSubmitting(true);
    setError(null);
    try {
      const targetMemberId = selectedMember.uid || selectedMember.id;
      if (!targetMemberId) {
        throw new Error('Missing member ID.');
      }
      const normalizedPhone = editMemberData.phone?.trim()
        ? normalizePhoneNumber(editMemberData.phone)
        : selectedMember.phone;

      if (normalizedPhone) {
        const editedDigits = normalizePhoneDigits(normalizedPhone);
        const { data: existingRows, error: phoneErr } = await supabase
          .from('users')
          .select('id, phone, deleted, status');
        if (phoneErr) throw phoneErr;
        const dup = (existingRows || []).some((u: any) => {
          if (String(u.id) === String(targetMemberId)) return false;
          if (u.deleted === true || u.deleted === 'true' || u.status === 'DELETED') return false;
          return editedDigits && normalizePhoneDigits(u.phone) === editedDigits;
        });
        if (dup) {
          throw new Error('This phone number is already registered to another member.');
        }
      }

      const updates: Partial<UserProfile> & Record<string, any> = {
        name: editMemberData.name.trim(),
        phone: normalizedPhone,
        businessName: editMemberData.businessName,
        category: editMemberData.category,
        state: editMemberData.state,
        city: editMemberData.city,
        area: editMemberData.area,
        address: editMemberData.address
      };

      if ((editMemberData as any).password && (editMemberData as any).password.trim()) {
        if ((editMemberData as any).password.trim().length < 6) {
          throw new Error('Password must be at least 6 characters long.');
        }
        updates.password = bcrypt.hashSync((editMemberData as any).password.trim(), 10);
      }

      await databaseService.update('users', targetMemberId, updates);
      await supabase
        .from('member_subscriptions')
        .update({ member_name: updates.name, updated_at: new Date().toISOString() })
        .eq('user_id', targetMemberId);
      invalidateDocsCache('users');
      invalidateDirectoryCache();
      setIsEditModalOpen(false);
      setSelectedMember(null);
      window.dispatchEvent(new Event('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('profile-updated'));
      window.dispatchEvent(new CustomEvent('members-refresh'));
      setSuccessMessage('Member updated successfully!');
      triggerSuccessToast('Member updated successfully!');
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (err: any) {
      console.error('Error updating member:', err);
      const errMsg = `Failed to update member: ${err.message || 'Unknown error'}`;
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsSubmitting(false);
    }
  };

  const openEditModal = (member: UserProfile) => {
    setError(null);
    setSelectedMember(member);
    setEditMemberData({
      name: member.name || member.displayName || '',
      phone: member.phone || '',
      businessName: member.businessName || '',
      category: member.category || '',
      state: member.state || '',
      city: member.city || '',
      area: member.area || '',
      address: member.address || '',
      password: ''
    });
    setIsEditModalOpen(true);
  };

  const openSubModal = (member: UserProfile) => {
    setSelectedMember(member);
    const { startDateStr, endDateStr } = getSubscriptionDates(member);
    const todayStr = getTodayISTYMD();
    const nextYearStr = addCalendarYearsYMD(todayStr, 1);
    setSubDates({
      subscriptionStart: startDateStr || todayStr,
      subscriptionEnd: endDateStr || nextYearStr
    });
    setIsSubModalOpen(true);
  };

  const handleSubUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;

    const startInputYmd = formatDateForInputYMD(subDates.subscriptionStart);
    const endInputYmd = formatDateForInputYMD(subDates.subscriptionEnd);
    if (!startInputYmd || !endInputYmd) {
      const msg = 'Valid subscription start and end dates are required.';
      setError(msg);
      showError(msg);
      return;
    }
    if (endInputYmd <= startInputYmd) {
      const msg = 'Subscription end date must be after start date.';
      setError(msg);
      showError(msg);
      return;
    }

    setError(null);
    try {
      const targetUserId = selectedMember.uid || selectedMember.id;
      const syncedSub = buildSyncedSubscriptionPayload(startInputYmd, endInputYmd);

      await databaseService.update('users', targetUserId, syncedSub);

      // Also save to member_subscriptions table
      const { error: subTableErr } = await subscriptionService.upsertSubscription({
        user_id: targetUserId,
        member_name: selectedMember.name,
        chapter_id: selectedMember.chapter_id || (selectedMember as any).chapterId,
        chapter_name: selectedMember.chapter_name || (selectedMember as any).chapterName,
        position_name: selectedMember.position || selectedMember.role || 'Member',
        subscription_start: syncedSub.subscription_start,
        subscription_end: syncedSub.subscription_end,
        membership_status: syncedSub.subscriptionStatus,
        account_status: 'Active'
      });

      if (subTableErr && subTableErr.code !== 'PGRST205') {
        console.error("Failed to update member_subscriptions:", subTableErr);
        setError("Failed to save subscription details. Please try again.");
        return;
      }

      invalidateDocsCache('users');
      invalidateDirectoryCache();
      window.dispatchEvent(new Event('members-refresh'));
      window.dispatchEvent(new Event('dashboard-refresh'));
      setIsSubModalOpen(false);
      setSuccessMessage('Subscription updated successfully!');
      triggerSuccessToast('Subscription updated successfully!');
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (err: any) {
      console.error("Error updating subscription:", err);
      const errMsg = "Failed to save subscription details. Please try again.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPasswordMember) return;
    if (resetPasswordVal.length < 6) {
      const msg = 'Password must be at least 6 characters long.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setIsResettingPassword(true);
    try {
      const hashedPassword = bcrypt.hashSync(resetPasswordVal, 10);
      
      await databaseService.update('users', (resetPasswordMember as any).uid || resetPasswordMember.id, {
        password: hashedPassword,
        mustChangePassword: true,
        must_change_password: true,
        passwordChanged: false,
        password_changed: false
      });

      setResetPasswordMember(null);
      setResetPasswordVal('');
      setSuccessMessage('Password reset successfully!');
      triggerSuccessToast('Password reset successfully!');
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (err: any) {
      console.error('Error resetting password:', err);
      const errMsg = `Failed to reset password: ${err.message || 'Unknown error'}`;
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setIsResettingPassword(false);
    }
  };

  const updateStatus = async (uid: string, membershipStatus: UserProfile['membershipStatus']) => {
    try {
      await databaseService.update('users', uid, {
        status: membershipStatus,
        membershipStatus,
        membership_status: membershipStatus,
        account_status: membershipStatus === 'ACTIVE' ? 'Active' : 'Suspended'
      });
      await supabase
        .from('member_subscriptions')
        .update({
          membership_status: membershipStatus,
          account_status: membershipStatus === 'ACTIVE' ? 'Active' : 'Suspended',
          updated_at: new Date().toISOString()
        })
        .eq('user_id', uid);
      invalidateDocsCache('users');
      invalidateDirectoryCache();
      window.dispatchEvent(new Event('members-refresh'));
      window.dispatchEvent(new Event('dashboard-refresh'));
      setSuccessMessage(`Status updated to ${membershipStatus} successfully!`);
      triggerSuccessToast(`Status updated to ${membershipStatus} successfully!`);
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (err: any) {
      console.error("Error updating status:", err);
      const errMsg = "Failed to update status.";
      setError(errMsg);
      showError(errMsg);
      setTimeout(() => setError(null), 3000);
    }
  };

  const deleteMember = async (member: UserProfile) => {
    const memberUid = member.uid || (member as any).id;
    const adminUid = profile?.uid || profile?.id;

    const isUserChapterAdmin = isChapterLeaderRole(profile);
    if (!profile || (profile.role !== 'MASTER_ADMIN' && !isUserChapterAdmin)) {
      return;
    }

    if (!memberUid || !adminUid) {
      const msg = "Error: Missing user identification. Please refresh and try again.";
      setError(msg);
      showError(msg);
      return;
    }

    setDeleting(true);
    try {
      // 1. Delete user from database via API
      try {
        const resp = await fetchWithTimeout('/api/members/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid: memberUid, callerId: adminUid })
        }, 8_000);
        const resJson = await resp.json();
        if (!resp.ok) {
          throw new Error(resJson.error || resJson.message || 'Failed to delete member');
        }
      } catch (apiErr: any) {
        console.warn("API delete notice:", apiErr);
      }

      // 2. Direct database cleanup
      await supabase.from('member_subscriptions').delete().eq('user_id', memberUid);
      await supabase.from('meeting_participants').delete().eq('user_id', memberUid);
      await supabase.from('users').delete().eq('id', memberUid);

      // 3. Immediately remove from local state
      setMembers(prev => prev.filter(m => (m.uid || (m as any).id) !== memberUid));
      setDeleteConfirmMember(null);
      triggerSuccessToast('Member deleted successfully.');

      // 4. Trigger global refresh events
      invalidateDocsCache('users');
      invalidateDirectoryCache();
      window.dispatchEvent(new Event('dashboard-refresh'));
      window.dispatchEvent(new Event('members-refresh'));
    } catch (err: any) {
      console.error("Error deleting member:", err);
      const errMsg = err.message || "Failed to delete member.";
      setError(errMsg);
      showError(errMsg);
    } finally {
      setDeleting(false);
    }
  };

  const handleTransferMember = async (memberId: string, newChapterId: string) => {
    const member = members.find(m => (m.uid || m.id) === memberId);
    const chapter = chapters.find(c => c.id === newChapterId);
    if (!member || !chapter) return;

    const oldChapterId = member.chapter_id || (member as any).chapterId;
    try {
      await databaseService.update('users', memberId, {
        chapter_id: newChapterId,
        chapter_name: chapter.chapter_name,
        chapterName: chapter.chapter_name,
        role: 'MEMBER',
        position: 'member',
        chapter_position: 'MEMBER'
      });

      if (oldChapterId && String(oldChapterId) !== String(newChapterId)) {
        const { data: oldChap } = await supabase
          .from('chapters')
          .select('chapter_admin_id, president_id, vice_president_id, treasurer_id')
          .eq('id', oldChapterId)
          .maybeSingle();
        if (oldChap) {
          const chapPatch: Record<string, any> = {};
          if (String(oldChap.chapter_admin_id) === String(memberId)) chapPatch.chapter_admin_id = null;
          if (String(oldChap.president_id) === String(memberId)) chapPatch.president_id = null;
          if (String(oldChap.vice_president_id) === String(memberId)) chapPatch.vice_president_id = null;
          if (String(oldChap.treasurer_id) === String(memberId)) chapPatch.treasurer_id = null;
          if (Object.keys(chapPatch).length > 0) {
            await supabase.from('chapters').update(chapPatch).eq('id', oldChapterId);
          }
        }
      }

      await supabase
        .from('member_subscriptions')
        .update({
          chapter_id: newChapterId,
          chapter_name: chapter.chapter_name,
          position_name: 'Member',
          updated_at: new Date().toISOString()
        })
        .eq('user_id', memberId);

      invalidateDocsCache('users');
      invalidateDocsCache('chapters');
      invalidateDirectoryCache();
      triggerSuccessToast('Member transferred successfully!');
      window.dispatchEvent(new Event('members-refresh'));
      window.dispatchEvent(new Event('dashboard-refresh'));
    } catch (err: any) {
      console.error("Transfer Member Error:", err);
      showError('Failed to transfer member.');
    }
  };

  const filteredMembers = useMemo(() => {
    const q = deferredSearchTerm.toLowerCase();
    const stateFilter = filters.state.toLowerCase();
    const cityFilter = filters.city.toLowerCase();
    const areaFilter = filters.area.toLowerCase();
    const isUserChapterAdmin = isChapterLeaderRole(profile);
    const myChapId = String(profile?.chapter_id || '').trim();

    return members.filter(m => {
      // Hide self from the list
      const mId = m.uid || m.id;
      const myId = profile?.uid || profile?.id;
      if (mId && myId && mId === myId) return false;

      // Filter out deleted members
      if (m.deleted === true || m.deleted === 'true' || m.status === 'DELETED' || m.membershipStatus === 'DELETED') return false;

      // Exclude Master Admin & Chapter Admin non-member administrative accounts while keeping regular office bearers (President, VP, Treasurer)
      if (isExcludedAdminMember(m, chapters)) return false;

      // Chapter Admin & Chapter Leaders can ONLY see members in their chapter
      if (isUserChapterAdmin) {
        const memId = String(m.chapter_id || (m as any).chapterId || '').trim();
        if (!myChapId || !memId || memId !== myChapId) return false;
      }

      const matchesSearch = !q ||
        (m.name || m.displayName || '').toLowerCase().includes(q) ||
        m.businessName?.toLowerCase().includes(q) ||
        m.category?.toLowerCase().includes(q);

      const matchesChapter = !filters.chapter_id || String(m.chapter_id || (m as any).chapterId || '').trim() === filters.chapter_id;
      const matchesCategory = !filters.category || m.category === filters.category;
      const matchesState = !stateFilter || m.state?.toLowerCase().includes(stateFilter);
      const matchesCity = !cityFilter || m.city?.toLowerCase().includes(cityFilter);
      const matchesArea = !areaFilter || m.area?.toLowerCase().includes(areaFilter);

      return matchesSearch && matchesChapter && matchesCategory && matchesState && matchesCity && matchesArea;
    });
  }, [members, profile, deferredSearchTerm, filters]);

  const adminMap = useMemo(() => {
    return allAdmins.reduce((acc, user) => {
      acc[user.uid] = user.name || user.displayName || 'Unknown Admin';
      return acc;
    }, {} as Record<string, string>);
  }, [allAdmins]);

  const handleOpenTransferModal = useCallback((member: UserProfile) => {
    setTransferMember(member);
    setIsTransferModalOpen(true);
  }, []);

  return (
    <div className="min-h-screen bg-background pb-24">
      {successMessage && (
        <motion.div 
          initial={{ opacity: 0, y: 50 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed bottom-24 left-4 right-4 bg-emerald-500 text-white p-4 rounded-[16px] shadow-[0_2px_10px_rgba(0,0,0,0.02)] z-50 flex items-center gap-3 font-bold"
        >
          <CheckCircle2 size={24} />
          {successMessage}
        </motion.div>
      )}

      {error && !isAddModalOpen && !isEditModalOpen && (
        <motion.div 
          initial={{ opacity: 0, y: 50 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed bottom-24 left-4 right-4 bg-red-500 text-white p-4 rounded-[16px] shadow-[0_2px_10px_rgba(0,0,0,0.02)] z-50 flex items-center gap-3 font-bold"
        >
          <AlertCircle size={24} />
          {error}
        </motion.div>
      )}

      {/* Header */}
      <div className="pt-6 pb-12 px-4">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between max-w-7xl mx-auto gap-6">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-primary/10 text-primary rounded-[16px] flex items-center justify-center shrink-0 shadow-sm shadow-primary/5">
              <Users size={24} />
            </div>
            <div>
              <h1 className="text-xl md:text-2xl font-bold text-neutral-900 tracking-tight uppercase">
                {isChapterAdmin ? 'Member Management' : 'Members'}
              </h1>
              <p className="text-[10px] text-neutral-500 font-bold uppercase tracking-[0.15em] mt-0.5">
                {isChapterAdmin ? 'Manage chapter roster, roles, and status' : 'Manage roster, roles, and status'}
              </p>
            </div>
          </div>
          
          <div className="flex flex-wrap items-center gap-3">
            <ReportExportMenu
              label="Export"
              variant="light"
              size="sm"
              getPayload={(): ReportExportPayload => {
                const activeFilters: { label: string; value: string }[] = [];
                if (deferredSearchTerm.trim()) activeFilters.push({ label: 'Search', value: deferredSearchTerm.trim() });
                if (filters.chapter_id) {
                  const chap = chapters.find((c) => c.id === filters.chapter_id)?.chapter_name || filters.chapter_id;
                  activeFilters.push({ label: 'Chapter', value: chap });
                }
                if (filters.category) activeFilters.push({ label: 'Category', value: filters.category });
                if (filters.city) activeFilters.push({ label: 'City', value: filters.city });

                return {
                  fileName: 'members_directory_report',
                  title: 'Members Directory Report',
                  subtitle: 'Chapter & Business Network Roster',
                  generatedBy: profile?.name || 'Admin',
                  filters: activeFilters,
                  summary: [
                    { label: 'Total Members Exported', value: filteredMembers.length },
                  ],
                  sections: [
                    {
                      title: 'Members Roster',
                      columns: [
                        { header: 'Name', key: 'name' },
                        { header: 'Phone', key: 'phone' },
                        { header: 'Email', key: 'email' },
                        { header: 'Business Name', key: 'businessName' },
                        { header: 'Category', key: 'category' },
                        { header: 'Chapter', key: 'chapter' },
                        { header: 'Position / Role', key: 'position' },
                        { header: 'City', key: 'city' },
                        { header: 'Membership Status', key: 'status' },
                        { header: 'Subscription Start', key: 'subStart' },
                        { header: 'Subscription End', key: 'subEnd' },
                      ],
                      rows: filteredMembers.map((m) => {
                        const { startDisplay, endDisplay } = getSubscriptionDates(m);
                        const chapId = String(m.chapter_id || (m as any).chapterId || '').trim();
                        const chapName = m.chapter_name || (m as any).chapterName || chapters.find((c) => c.id === chapId)?.chapter_name || '-';
                        return {
                          name: m.name || m.displayName || 'Member',
                          phone: m.phone || '-',
                          email: m.email || '-',
                          businessName: m.businessName || (m as any).company_name || '-',
                          category: m.category || (m as any).business_category || '-',
                          chapter: chapName,
                          position: m.position || m.role || 'Member',
                          city: m.city || '-',
                          status: m.membershipStatus || (m as any).status || 'ACTIVE',
                          subStart: startDisplay || '-',
                          subEnd: endDisplay || '-',
                        };
                      }),
                    },
                  ],
                };
              }}
            />
            {isChapterAdmin && (
              <button
                onClick={handleOpenAddModal}
                className="h-11 px-6 bg-primary text-white rounded-[12px] text-xs font-bold uppercase tracking-wider transition-all active:scale-95 shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-primary/10 flex items-center gap-2 hover:bg-primary/90 hover:shadow-[0_4px_20px_rgba(0,0,0,0.03)]"
              >
                <Plus size={16} />
                Add Member
              </button>
            )}
            {isMasterAdmin && (
              <button
                onClick={() => {
                  setTransferMember(null);
                  setIsTransferModalOpen(true);
                }}
                className="h-11 px-6 bg-amber-600 text-white rounded-[12px] text-xs font-bold uppercase tracking-wider transition-all active:scale-95 shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-amber-500/10 flex items-center gap-2 hover:bg-amber-700 hover:shadow-[0_4px_20px_rgba(0,0,0,0.03)]"
              >
                <ArrowRight size={16} />
                Transfer Member
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 space-y-6">
        {isChapterAdmin && (
          <div className="flex gap-2 p-1 bg-[#151C2E] backdrop-blur-md rounded-[12px] w-fit mb-6 border border-white/5">
            <button 
              onClick={() => {
                setActiveTab('directory');
                setSearchParams({});
              }}
              className={cn(
                "px-6 py-2 text-xs font-bold rounded-lg transition-all",
                activeTab === 'directory' ? "bg-gradient-to-r from-red-600 to-red-700 text-white shadow-md shadow-red-500/10" : "text-neutral-400 hover:text-neutral-200"
              )}
            >
              Members
            </button>
            {isMasterAdmin && (
              <button 
                onClick={() => {
                  setActiveTab('positions');
                  setSearchParams({ tab: 'positions' });
                }}
                className={cn(
                  "px-6 py-2 text-xs font-bold rounded-lg transition-all",
                  activeTab === 'positions' ? "bg-gradient-to-r from-red-600 to-red-700 text-white shadow-md shadow-red-500/10" : "text-neutral-400 hover:text-neutral-200"
                )}
              >
                Positions
              </button>
            )}
          </div>
        )}

        {activeTab === 'directory' ? (
          <>
            {/* Search and Filters */}
            <div className="bg-card p-6 rounded-[16px] border border-white/5 shadow-card space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-4 relative">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-400" size={18} />
                  <input
                    type="text"
                    placeholder="Search members..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full h-11 pl-11 pr-4 rounded-[12px] bg-[#151C2E] border border-white/5 focus:border-primary outline-none transition-all text-sm font-medium focus:ring-4 focus:ring-primary/15 text-white placeholder:text-[#8A93A7]"
                  />
                </div>
                
                <div className="lg:col-span-8 flex flex-wrap items-center gap-3">
                  {isMasterAdmin && (
                  <select value={filters.chapter_id}
                    onChange={(e) => setFilters({ ...filters, chapter_id: e.target.value })}
                    className="h-11 px-4 bg-[#151C2E] border border-white/5 rounded-[12px] text-xs font-semibold text-neutral-200 uppercase tracking-wider focus:border-primary outline-none transition-all appearance-none cursor-pointer min-w-[150px] focus:ring-4 focus:ring-primary/15"
                  >
                    <option value="" className="bg-[#151C2E] text-white">All Chapters</option>
                    {chapters.map(chap => (
                      <option key={chap.id} value={chap.id} className="bg-[#151C2E] text-white">{chap.chapter_name}</option>
                    ))}
                  </select>
                )}
                <div className="min-w-[170px]">
                  <CategorySelect
                    value={filters.category}
                    onChange={(val) => setFilters({ ...filters, category: val })}
                    categories={categories}
                    allowAllOption
                    defaultOptionLabel="All Categories"
                    className="h-11 px-4 bg-[#151C2E] border border-white/5 rounded-[12px] text-xs font-semibold text-neutral-200 uppercase tracking-wider focus:border-primary outline-none transition-all cursor-pointer w-full flex items-center justify-between"
                  />
                </div>
                  
                  <input
                    type="text"
                    placeholder="City"
                    value={filters.city}
                    onChange={(e) => setFilters({ ...filters, city: e.target.value })}
                    className="h-11 px-4 bg-[#151C2E] border border-white/5 rounded-[12px] text-xs font-bold text-neutral-200 focus:border-primary outline-none transition-all min-w-[120px] focus:ring-4 focus:ring-primary/15 placeholder:text-[#8A93A7]"
                  />

                  <button
                    onClick={() => setFilters({ chapter_id: '', category: '', state: '', city: '', area: '' })}
                    className="h-11 px-4 text-[10px] font-bold text-neutral-400 hover:text-primary transition-colors uppercase tracking-widest"
                  >
                    Reset
                  </button>
                </div>
              </div>
            </div>

            <MemberTable currentUserId={profile?.uid || profile?.id}
              members={filteredMembers}
              adminMap={adminMap}
              loading={loading}
              isMasterAdmin={isMasterAdmin}
              isChapterAdmin={isChapterAdmin}
              onUpdateStatus={updateStatus}
              onOpenSubModal={openSubModal}
              onEditMember={openEditModal}
              onDeleteMember={setDeleteConfirmMember}
              onResetPassword={setResetPasswordMember}
              onTransferMember={handleOpenTransferModal}
            />
          </>
        ) : activeTab === 'invites' ? (
          <div className="space-y-4">
            <div className="bg-card p-6 rounded-[20px] card-shadow border border-white/5">
              <h3 className="text-lg font-bold text-white mb-4 uppercase tracking-tight">New Associate Member Invites</h3>
              <div className="space-y-4">
                {memberInvites.length > 0 ? (
                  memberInvites.map((invite) => {
                    const inviterId = String((invite as any).invited_by_user_id || (invite as any).invited_by || invite.createdBy || (invite as any).user_id || '').trim();
                    const inviter = members.find(m => String(m.uid || m.id) === inviterId);
                    const inviterName = (invite as any).invited_by_name || inviter?.name || 'Member';
                    const inviterCategory = inviter?.category || inviter?.businessName || '';
                    return (
                      <div key={invite.id} className="p-4 bg-[#151C2E] rounded-[16px] border border-white/5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div className="flex items-center gap-4">
                          <div className="w-10 h-10 bg-primary/10 text-primary rounded-[12px] flex items-center justify-center">
                            <UserPlus size={20} />
                          </div>
                          <div>
                            <h4 className="text-sm font-bold text-white">{invite.guestName || (invite as any).guest_name}</h4>
                            <p className="text-[10px] text-neutral-400 font-bold uppercase tracking-widest">{invite.guestBusiness || (invite as any).business_category}</p>
                            <p className="text-[10px] text-primary font-bold uppercase tracking-widest mt-1">
                              Invited By: {inviterName}{inviterCategory ? ` (${inviterCategory})` : ''}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-4">
                          <div className="text-right hidden md:block">
                            <p className="text-[10px] text-neutral-400 font-bold uppercase tracking-widest">Date</p>
                            <p className="text-xs font-bold text-neutral-200">{format(new Date(invite.createdAt), 'dd MMM yyyy')}</p>
                          </div>
                          <Link 
                            to={`/guests?highlight=${invite.id}`}
                            className="px-4 py-2 bg-card border border-white/5 text-primary rounded-lg text-[10px] font-bold uppercase tracking-widest hover:bg-primary hover:text-white transition-all"
                          >
                            View in Guests
                          </Link>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="py-8 text-center">
                    <UserPlus size={40} className="mx-auto text-neutral-200 mb-4" />
                    <p className="text-sm font-bold text-neutral-400 uppercase tracking-widest">No member invites yet</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <PositionManagement isMasterAdmin={isMasterAdmin} />
        )}
      </div>

      <MemberSuccessPopup 
        isOpen={!!createdMemberData} 
        onClose={() => setCreatedMemberData(null)} 
        memberData={createdMemberData} 
      />
      <AddMemberModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onSubmit={handleAddMember}
        isSubmitting={isSubmitting}
        formData={newMemberData}
        setFormData={setNewMemberData}
        isMasterAdmin={isMasterAdmin}
        categories={categories}
        profile={profile}
        error={error}
        errors={errors}
      />

      <EditMemberModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        onSubmit={handleEditMember}
        isSubmitting={isSubmitting}
        member={selectedMember}
        formData={editMemberData}
        setFormData={setEditMemberData}
        isMasterAdmin={isMasterAdmin}
        categories={categories}
      />

      <SubscriptionModal
        isOpen={isSubModalOpen}
        onClose={() => setIsSubModalOpen(false)}
        onSubmit={handleSubUpdate}
        selectedMember={selectedMember}
        subDates={subDates}
        setSubDates={setSubDates}
      />

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={!!deleteConfirmMember}
        onClose={() => setDeleteConfirmMember(null)}
        title="Delete Member"
      >
        <div className="space-y-6 py-4">
          <div className="w-16 h-16 bg-red-50 text-red-600 rounded-full flex items-center justify-center mx-auto">
            <Trash2 size={32} />
          </div>
          <div className="text-center">
            <h3 className="text-xl font-bold text-neutral-900">Are you sure?</h3>
            <p className="text-neutral-500 mt-2">
              Are you sure you want to PERMANENTLY delete <span className="font-bold text-neutral-900">{deleteConfirmMember?.name || deleteConfirmMember?.displayName}</span>? 
              This will also delete their login account and all associated data. This action cannot be undone.
            </p>
          </div>
          <div className="flex gap-3">
            <button
              onClick={() => setDeleteConfirmMember(null)}
              className="flex-1 py-3 bg-neutral-100 text-neutral-600 rounded-[12px] font-bold hover:bg-neutral-200 transition-all"
            >
              Cancel
            </button>
            <button
              onClick={() => deleteConfirmMember && deleteMember(deleteConfirmMember)}
              disabled={deleting}
              className="flex-1 py-3 bg-red-600 text-white rounded-[12px] font-bold hover:bg-red-700 transition-all shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {deleting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Deleting...
                </>
              ) : (
                'Delete'
              )}
            </button>
          </div>
        </div>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        isOpen={!!resetPasswordMember}
        onClose={() => {
          setResetPasswordMember(null);
          setResetPasswordVal('');
        }}
        title="Reset Password"
      >
        <form onSubmit={handleResetPassword} className="space-y-5 py-2">
          <div className="space-y-2">
            <p className="text-sm font-semibold text-neutral-300">
              Reset login password for <span className="font-bold text-white">{resetPasswordMember?.name || resetPasswordMember?.displayName}</span>.
            </p>
          </div>
          <div className="space-y-2">
            <label className="text-[9px] font-bold text-neutral-400 uppercase tracking-widest">New Password</label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
              <input
                required
                type={showResetPassword ? "text" : "password"}
                placeholder="Enter new password (min 6 chars)"
                value={resetPasswordVal}
                onChange={(e) => setResetPasswordVal(e.target.value)}
                className="w-full h-11 pl-10 pr-10 rounded-[12px] bg-[#151C2E] border border-white/5 focus:border-primary focus:ring-4 focus:ring-primary/15 outline-none transition-all text-sm font-semibold text-white placeholder:text-[#8A93A7]"
              />
              <button
                type="button"
                onClick={() => setShowResetPassword(!showResetPassword)}
                aria-label={showResetPassword ? "Hide password" : "Show password"}
                title={showResetPassword ? "Hide password" : "Show password"}
                className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-neutral-400 hover:text-white rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/50 transition-colors"
              >
                {showResetPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
              </button>
            </div>
          </div>
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setResetPasswordMember(null);
                setResetPasswordVal('');
              }}
              className="flex-1 py-3 bg-neutral-800 text-neutral-200 rounded-[12px] font-bold hover:bg-neutral-700 transition-all text-xs uppercase tracking-wider"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isResettingPassword}
              className="flex-1 py-3 bg-primary text-white rounded-[12px] font-bold hover:bg-primary/90 transition-all text-xs uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 shadow-[0_2px_10px_rgba(0,0,0,0.02)]"
            >
              {isResettingPassword ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Resetting...
                </>
              ) : (
                'Reset Password'
              )}
            </button>
          </div>
        </form>
      </Modal>

      <TransferMemberModal
        isOpen={isTransferModalOpen}
        onClose={() => {
          setIsTransferModalOpen(false);
          setTransferMember(null);
        }}
        onConfirm={handleTransferMember}
        members={members}
        chapters={chapters}
        preSelectedMember={transferMember}
      />

    </div>
  );
}
