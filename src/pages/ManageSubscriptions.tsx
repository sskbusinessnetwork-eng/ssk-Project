import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../hooks/useAuth';
import { databaseService } from '../services/databaseService';
import { where, invalidateDocsCache } from '../lib/database';
import { supabase } from '../lib/supabaseClient';
import { Search, Filter, Shield, Calendar, CreditCard, ChevronDown, Check, X, Building, AlertTriangle, PhoneCall } from 'lucide-react';
import { UserProfile, Chapter } from '../types';
import { addYears, isValid } from 'date-fns';
import { safeFormat as format, parseSafeDate } from '../utils/dateUtils';
import { Modal } from '../components/Modal';
import { notificationService } from '../services/notificationService';
import { isMemberActive, getSubscriptionStatus, getSubscriptionDates, getTodayISTYMD, diffDaysBetweenYMD } from '../utils/memberStatus';
import { subscriptionService } from '../services/subscriptionService';
import { showError, showSuccess, scrollToError } from '../services/toastService';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';

const formatDateForStorage = (dateStr: string) => {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3 && parts[0].length === 4) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return dateStr;
};

export function ManageSubscriptions() {
  const { profile } = useAuth();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [loading, setLoading] = useState(true);
  
  const [search, setSearch] = useState('');
  const [chapterFilter, setChapterFilter] = useState('');
  const [positionFilter, setPositionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);

  const [editForm, setEditForm] = useState({
    subscriptionStart: '',
    subscriptionEnd: '',
    subscriptionStatus: '',
    membershipStatus: ''
  });
  
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!profile) return;
    
    // Fetch chapters dynamically from Supabase
    const loadChapters = async () => {
      const { data, error } = await supabase.from('chapters').select('*');
      if (!error && data) {
        setChapters(data as Chapter[]);
      }
    };
    loadChapters();
    const unsubChapters = databaseService.subscribe<Chapter>('chapters', [], setChapters);

    // Fetch users and merge with member_subscriptions
    const fetchUsersAndSubscriptions = async () => {
      let query = supabase.from('users').select('*');
      if (profile.role !== 'MASTER_ADMIN') {
        // Chapter Admin sees their chapter
        query = query.eq('chapter_id', profile.chapter_id);
      }
      
      const { data: userData, error: userErr } = await query;

      // Also try fetching from member_subscriptions table
      let subQuery = supabase.from('member_subscriptions').select('*');
      if (profile.role !== 'MASTER_ADMIN') {
        subQuery = subQuery.eq('chapter_id', profile.chapter_id);
      }
      const { data: subData } = await subQuery;

      const subMap = new Map<string, any>();
      if (subData) {
        subData.forEach((s: any) => {
          if (s.user_id) subMap.set(s.user_id, s);
        });
      }
      
      if (!userErr && userData) {
        const merged = userData.map((u: any) => {
          const userId = u.id || u.uid;
          const subRec = subMap.get(userId);
          if (subRec) {
            return {
              ...u,
              subscriptionStart: subRec.subscription_start || u.subscriptionStart || u.subscription_start,
              subscriptionEnd: subRec.subscription_end || u.subscriptionEnd || u.subscription_end,
              subscriptionStartDate: subRec.subscription_start || u.subscriptionStartDate || u.subscription_start_date,
              subscriptionEndDate: subRec.subscription_end || u.subscriptionEndDate || u.subscription_end_date,
              membership_status: subRec.membership_status || u.membership_status || u.membershipStatus,
              membershipStatus: subRec.membership_status || u.membershipStatus || u.membership_status,
              account_status: subRec.account_status || u.account_status,
              position: subRec.position_name || u.position || u.role
            };
          }
          return u;
        });
        setUsers(merged as UserProfile[]);
      }
      setLoading(false);
    };

    fetchUsersAndSubscriptions();

    // Listen to changes
    let constraints: any[] = [];
    if (profile.role !== 'MASTER_ADMIN' && profile.chapter_id) {
      constraints = [where('chapter_id', '==', profile.chapter_id)];
    }
    const unsubUsers = databaseService.subscribe<UserProfile>('users', constraints, () => {
      fetchUsersAndSubscriptions();
    });

    return () => {
      unsubChapters();
      unsubUsers();
    };
  }, [profile]);

  const stats = useMemo(() => {
    let active = 0;
    let expired = 0;
    let expiringSoon = 0;
    let renewedThisMonth = 0;
    let inactive = 0;

    const todayYMD = getTodayISTYMD();
    const [curYearStr, curMonthStr] = todayYMD.split('-');
    const currentYear = Number(curYearStr);
    const currentMonth = Number(curMonthStr) - 1;

    users.forEach(u => {
      if (u.role === 'MASTER_ADMIN') return;
      if (u.deleted === true || (u.deleted as any) === 'true' || u.status === 'DELETED' || u.membershipStatus === 'DELETED') return;

      if (isMemberActive(u)) {
        active++;
        const { endDateStr } = getSubscriptionDates(u);
        if (endDateStr) {
          const daysLeft = diffDaysBetweenYMD(todayYMD, endDateStr);
          if (daysLeft !== null && daysLeft >= 0 && daysLeft <= 30) {
            expiringSoon++;
          }
        }
      } else {
        inactive++;
        expired++;
      }

      if (u.renewedAt || (u as any).renewed_at) {
        const renewedDate = parseSafeDate(u.renewedAt || (u as any).renewed_at);
        if (renewedDate && renewedDate.getMonth() === currentMonth && renewedDate.getFullYear() === currentYear) {
          renewedThisMonth++;
        }
      }
    });

    return { active, expired, expiringSoon, renewedThisMonth, inactive };
  }, [users]);


  const filteredUsers = useMemo(() => {
    const todayYMD = getTodayISTYMD();
    return users.filter(u => {
      if (u.role === 'MASTER_ADMIN') return false;
      if (u.deleted === true || (u.deleted as any) === 'true' || u.status === 'DELETED' || u.membershipStatus === 'DELETED') return false;
      
      const matchesSearch = u.name?.toLowerCase().includes(search.toLowerCase()) || 
                            u.phone?.includes(search) || 
                            u.email?.toLowerCase().includes(search.toLowerCase());
      const userChapterId = String(u.chapter_id || (u as any).chapterId || '').trim();
      const matchesChapter = !chapterFilter || userChapterId === chapterFilter;
      const matchesPosition = !positionFilter || (u.role === 'CHAPTER_ADMIN' && positionFilter === 'chapter_admin') || (u.position || 'MEMBER').toLowerCase() === positionFilter.toLowerCase() || (u.role || 'MEMBER').toLowerCase() === positionFilter.toLowerCase();
      
      let computedStatus = 'Expired';
      const subStatus = getSubscriptionStatus(u);
      if (subStatus === 'Active') {
        const { endDateStr } = getSubscriptionDates(u);
        if (endDateStr) {
          const daysLeft = diffDaysBetweenYMD(todayYMD, endDateStr);
          if (daysLeft !== null && daysLeft >= 0 && daysLeft <= 30) {
            computedStatus = 'Expiring Soon';
          } else {
            computedStatus = 'Active';
          }
        } else {
          computedStatus = 'Active';
        }
      } else if (subStatus === 'Pending') {
        computedStatus = 'Pending';
      } else {
        computedStatus = 'Expired';
      }
      
      const matchesStatus = !statusFilter || computedStatus === statusFilter;
      
      return matchesSearch && matchesChapter && matchesPosition && matchesStatus;
    });
  }, [users, search, chapterFilter, positionFilter, statusFilter]);

  const openEditModal = (user: UserProfile) => {
    setSelectedUser(user);
    const { startDate, endDate } = getSubscriptionDates(user);
    setEditForm({
      subscriptionStart: startDate ? format(startDate, 'yyyy-MM-dd') : format(new Date(), 'yyyy-MM-dd'),
      subscriptionEnd: endDate ? format(endDate, 'yyyy-MM-dd') : format(addYears(new Date(), 1), 'yyyy-MM-dd'),
      subscriptionStatus: user.subscriptionStatus || 'Active',
      membershipStatus: user.membershipStatus || 'ACTIVE'
    });
    setError('');
    setEditModalOpen(true);
  };

  const handleSave = async () => {
    if (!selectedUser) return;
    
    setSaving(true);
    setError('');
    
    try {
      const startDateFormatted = formatDateForStorage(editForm.subscriptionStart);
      const endDateFormatted = formatDateForStorage(editForm.subscriptionEnd);
      
      const userId = selectedUser.uid || selectedUser.id;
      const { error: subSaveError } = await supabase.from('users').update({
        subscriptionStart: startDateFormatted,
        subscriptionStartDate: startDateFormatted,
        subscriptionEnd: endDateFormatted,
        subscriptionEndDate: endDateFormatted,
        subscriptionStatus: editForm.subscriptionStatus,
        membershipStatus: editForm.membershipStatus,
        renewedAt: new Date().toISOString(),
        renewedBy: profile?.uid,
        renewalRequested: false
      }).eq('id', userId);

      if (subSaveError) {
        console.error("Failed to save subscription dates to Supabase users table:", subSaveError);
        throw new Error("Failed to save subscription details. Please try again.");
      }

      // Upsert to member_subscriptions table
      const userChapterId = selectedUser.chapter_id || (selectedUser as any).chapterId || null;
      const userChapterName = selectedUser.chapter_name || selectedUser.chapterName || null;
      const userPos = selectedUser.position || selectedUser.chapter_position || selectedUser.role || 'Member';

      const { error: subTableErr } = await subscriptionService.upsertSubscription({
        user_id: userId,
        member_name: selectedUser.name || '',
        chapter_id: userChapterId,
        chapter_name: userChapterName,
        position_name: userPos,
        subscription_start: startDateFormatted,
        subscription_end: endDateFormatted,
        membership_status: editForm.membershipStatus || editForm.subscriptionStatus || 'Active',
        account_status: editForm.membershipStatus || 'Active',
        created_by: profile?.uid || profile?.id || null
      });

      if (subTableErr && subTableErr.code !== 'PGRST205') {
        console.error("Failed to save to member_subscriptions table:", subTableErr);
        throw new Error("Failed to save subscription details. Please try again.");
      }

      await databaseService.update('users', userId, {
        subscriptionStart: startDateFormatted,
        subscriptionStartDate: startDateFormatted,
        subscriptionEnd: endDateFormatted,
        subscriptionEndDate: endDateFormatted,
        subscriptionStatus: editForm.subscriptionStatus,
        membershipStatus: editForm.membershipStatus,
        renewedAt: new Date().toISOString(),
        renewedBy: profile?.uid,
        renewalRequested: false
      });

      try {
        const isApproved = editForm.subscriptionStatus === 'Active';
        await notificationService.sendNotification({
          userId: selectedUser.uid || selectedUser.id,
          role: selectedUser.role || 'MEMBER',
          type: 'SUBSCRIPTION',
          title: isApproved ? 'Subscription Approved' : 'Subscription Status Updated',
          message: isApproved 
            ? `Your membership subscription has been approved and extended until ${editForm.subscriptionEnd}.`
            : `Your membership subscription status was updated to ${editForm.subscriptionStatus}.`,
          link: '/subscriptions'
        });
      } catch (notifErr) {
        console.warn("Notification error:", notifErr);
      }
      
      invalidateDocsCache('users');
      window.dispatchEvent(new Event('members-refresh'));
      window.dispatchEvent(new Event('dashboard-refresh'));
      setEditModalOpen(false);
      setSelectedUser(null);
      showSuccess('Subscription details updated successfully.');
    } catch (err: any) {
      console.error("Subscription update error:", err);
      const errMsg = err.message || 'Failed to save subscription details. Please try again.';
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-white">Loading...</div>;
  }

  return (
    <div className="max-w-7xl mx-auto p-4 md:p-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <h1 className="text-2xl font-bold text-white">Manage Subscriptions</h1>
        <ReportExportMenu
          label="Export Subscriptions"
          variant="dark"
          size="sm"
          getPayload={(): ReportExportPayload => {
            const todayYMD = getTodayISTYMD();
            const activeFilters: { label: string; value: string }[] = [];
            if (search.trim()) activeFilters.push({ label: 'Search', value: search.trim() });
            if (chapterFilter) {
              const chapName = chapters.find((c) => c.id === chapterFilter)?.chapter_name || chapterFilter;
              activeFilters.push({ label: 'Chapter', value: chapName });
            }
            if (positionFilter) activeFilters.push({ label: 'Position', value: positionFilter });
            if (statusFilter) activeFilters.push({ label: 'Status', value: statusFilter });

            return {
              fileName: 'subscriptions_report',
              title: 'Membership Subscriptions Report',
              subtitle: 'Member Subscription Status, Validity & Renewals',
              generatedBy: profile?.name || 'Admin',
              filters: activeFilters,
              summary: [
                { label: 'Active', value: stats.active },
                { label: 'Expired', value: stats.expired },
                { label: 'Expiring Soon', value: stats.expiringSoon },
                { label: 'Renewed This Month', value: stats.renewedThisMonth },
                { label: 'Exported Records', value: filteredUsers.length },
              ],
              sections: [
                {
                  title: 'Member Subscriptions',
                  columns: [
                    { header: 'Member Name', key: 'name' },
                    { header: 'Email', key: 'email' },
                    { header: 'Phone', key: 'phone' },
                    { header: 'Chapter', key: 'chapter' },
                    { header: 'Position', key: 'position' },
                    { header: 'Start Date', key: 'startDate' },
                    { header: 'End Date', key: 'endDate' },
                    { header: 'Days Remaining', key: 'daysLeft' },
                    { header: 'Status', key: 'status' },
                    { header: 'Default Password', key: 'defaultPwd' },
                    { header: 'Last Renewal', key: 'lastRenewal' },
                  ],
                  rows: filteredUsers.map((user) => {
                    const { startDate, endDate, endDateStr } = getSubscriptionDates(user);
                    const daysLeft = endDateStr ? diffDaysBetweenYMD(todayYMD, endDateStr) : null;
                    const subStatus = getSubscriptionStatus(user);
                    const statusLabel =
                      subStatus === 'Active'
                        ? daysLeft !== null && daysLeft <= 30
                          ? 'Expiring Soon'
                          : 'Active'
                        : subStatus === 'Pending'
                        ? 'Pending'
                        : 'Expired';
                    const userChapterId = String(user.chapter_id || (user as any).chapterId || '').trim();
                    const chap = chapters.find((c) => c.id === userChapterId);
                    return {
                      name: user.name || 'Member',
                      email: user.email || '-',
                      phone: user.phone || '-',
                      chapter: user.chapterName || chap?.chapter_name || 'N/A',
                      position: user.position?.replace('_', ' ') || user.role || 'Member',
                      startDate: startDate ? format(startDate, 'MMM d, yyyy') : 'N/A',
                      endDate: endDate ? format(endDate, 'MMM d, yyyy') : 'N/A',
                      daysLeft:
                        endDateStr && daysLeft !== null
                          ? daysLeft >= 0
                            ? `${daysLeft} days left`
                            : 'Expired'
                          : 'N/A',
                      status: statusLabel,
                      defaultPwd: (user as any).must_change_password ? 'Not Changed' : 'Changed',
                      lastRenewal:
                        user.renewedAt || (user as any).renewed_at
                          ? format(user.renewedAt || (user as any).renewed_at, 'MMM d, yyyy')
                          : 'N/A',
                    };
                  }),
                },
              ],
            };
          }}
        />
      </div>
      
      {/* Dashboard Overview */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-8">
        <div className="bg-[#1A1D24] border border-white/5 rounded-2xl p-4">
          <div className="text-emerald-400 font-bold text-2xl">{stats.active}</div>
          <div className="text-xs text-neutral-400 font-medium uppercase tracking-wider mt-1">Active</div>
        </div>
        <div className="bg-[#1A1D24] border border-white/5 rounded-2xl p-4">
          <div className="text-red-400 font-bold text-2xl">{stats.expired}</div>
          <div className="text-xs text-neutral-400 font-medium uppercase tracking-wider mt-1">Expired</div>
        </div>
        <div className="bg-[#1A1D24] border border-white/5 rounded-2xl p-4">
          <div className="text-amber-400 font-bold text-2xl">{stats.expiringSoon}</div>
          <div className="text-xs text-neutral-400 font-medium uppercase tracking-wider mt-1">Expiring Soon</div>
        </div>
        <div className="bg-[#1A1D24] border border-white/5 rounded-2xl p-4">
          <div className="text-blue-400 font-bold text-2xl">{stats.renewedThisMonth}</div>
          <div className="text-xs text-neutral-400 font-medium uppercase tracking-wider mt-1">Renewed This Month</div>
        </div>
        <div className="bg-[#1A1D24] border border-white/5 rounded-2xl p-4">
          <div className="text-neutral-300 font-bold text-2xl">{stats.inactive}</div>
          <div className="text-xs text-neutral-400 font-medium uppercase tracking-wider mt-1">Inactive Members</div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col md:flex-row gap-4 mb-6">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={18} />
          <input
            type="text"
            placeholder="Search by name, phone or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-[#1A1D24] border border-white/10 rounded-xl py-2 pl-10 pr-4 text-white focus:outline-none focus:border-[#E53935]"
          />
        </div>
        
        {profile?.role === 'MASTER_ADMIN' && (
          <select
            value={chapterFilter}
            onChange={(e) => setChapterFilter(e.target.value)}
            className="bg-[#1A1D24] border border-white/10 rounded-xl px-4 py-2 text-white focus:outline-none focus:border-[#E53935] appearance-none"
          >
            <option value="">All Chapters</option>
            {chapters.map(c => (
              <option key={c.id} value={c.id}>{c.chapter_name || (c as any).chapterName}</option>
            ))}
          </select>
        )}

        <select
          value={positionFilter}
          onChange={(e) => setPositionFilter(e.target.value)}
          className="bg-[#1A1D24] border border-white/10 rounded-xl px-4 py-2 text-white focus:outline-none focus:border-[#E53935] appearance-none"
        >
          <option value="">All Positions</option>
          <option value="chapter_admin">Chapter Admin</option>
          <option value="president">President</option>
          <option value="vice_president">Vice President</option>
          <option value="treasurer">Treasurer</option>
          <option value="member">Member</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="bg-[#1A1D24] border border-white/10 rounded-xl px-4 py-2 text-white focus:outline-none focus:border-[#E53935] appearance-none"
        >
          <option value="">All Statuses</option>
          <option value="Active">Active</option>
          <option value="Expired">Expired</option>
          <option value="Expiring Soon">Expiring Soon (30 Days)</option>
        </select>
      </div>

      {/* Table */}
      <div className="bg-[#1A1D24] rounded-2xl border border-white/5 overflow-hidden overflow-x-auto custom-scrollbar">
        <table className="w-full text-left min-w-[800px]">
          <thead className="bg-[#242830]">
            <tr>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Member Name</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Phone Number</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Chapter Name</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Position</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Start Date</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">End Date</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Days Remaining</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Status</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Default Pwd</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider">Last Renewal</th>
              <th className="px-4 py-3 text-xs font-semibold text-neutral-400 uppercase tracking-wider text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {filteredUsers.length === 0 ? (
              <tr>
                <td colSpan={11} className="p-8 text-center text-neutral-400 font-medium">No members found</td>
              </tr>
            ) : (
              filteredUsers.map(user => {
                const { endDateStr } = getSubscriptionDates(user);
                const subEndStr = endDateStr;
                const todayYMD = getTodayISTYMD();
                let daysLeft: number | null = endDateStr ? diffDaysBetweenYMD(todayYMD, endDateStr) : null;
                let statusColor = "text-emerald-400";
                let statusLabel = "Active";
                
                const subStatus = getSubscriptionStatus(user);
                if (subStatus === 'Active') {
                  if (daysLeft !== null && daysLeft <= 30) {
                    statusColor = "text-amber-400";
                    statusLabel = "Expiring Soon";
                  } else {
                    statusColor = "text-emerald-400";
                    statusLabel = "Active";
                  }
                } else if (subStatus === 'Pending') {
                  statusColor = "text-blue-400";
                  statusLabel = "Pending";
                } else {
                  statusColor = "text-red-400";
                  statusLabel = "Expired";
                }
                
                const userChapterId = String(user.chapter_id || (user as any).chapterId || '').trim();
                const chap = chapters.find(c => c.id === userChapterId);
                const userRowId = user.uid || user.id;

                return (
                  <tr key={userRowId} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-white">{user.name}</div>
                      <div className="text-xs text-neutral-400">{user.email}</div>
                    </td>
                    <td className="px-4 py-3 text-sm text-neutral-300">
                      <div className="flex items-center gap-2">
                        {user.phone}
                        {user.phone && (
                          <a href={`tel:${user.phone}`} className="w-6 h-6 rounded-full bg-emerald-500/10 text-emerald-400 flex items-center justify-center hover:bg-emerald-500 hover:text-white transition-colors" title="Call">
                            <PhoneCall size={12} />
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-neutral-300">
                      {user.chapterName || chap?.chapter_name || 'N/A'}
                    </td>
                    <td className="px-4 py-3 text-sm text-neutral-300 capitalize">
                      {user.position?.replace('_', ' ') || user.role}
                    </td>
                    <td className="px-4 py-3 text-sm text-neutral-300">
                      {
                        (function(){
                          const { startDate } = getSubscriptionDates(user);
                          return startDate ? format(startDate, 'MMM d, yyyy') : 'N/A';
                        })()
                      }
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-sm text-neutral-300">
                        {
                        (function(){
                          const { endDate } = getSubscriptionDates(user);
                          return endDate ? format(endDate, 'MMM d, yyyy') : 'N/A';
                        })()
                      }
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-neutral-300">
                      {subEndStr && daysLeft !== null
                        ? (daysLeft >= 0 ? `${daysLeft} days left` : 'Expired')
                        : 'N/A'}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-black/20 ${statusColor}`}>
                        {statusLabel}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {user.must_change_password ? (
                        <span className="text-xs font-medium text-amber-400 bg-amber-400/10 px-2 py-0.5 rounded">Not Changed</span>
                      ) : (
                        <span className="text-xs font-medium text-emerald-400 bg-emerald-400/10 px-2 py-0.5 rounded">Changed</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-neutral-300">
                      {user.renewedAt || (user as any).renewed_at ? format(user.renewedAt || (user as any).renewed_at, 'MMM d, yyyy') : 'N/A'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button 
                        onClick={() => openEditModal(user)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#E53935] hover:bg-red-700 text-white text-xs font-bold rounded-lg transition-colors"
                      >
                        <CreditCard size={14} />
                        Manage
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Modal
        isOpen={editModalOpen}
        onClose={() => setEditModalOpen(false)}
        title="Manage Subscription"
        maxWidth="max-w-md"
      >
        {selectedUser && (
          <div className="space-y-4">
            {error && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
                {error}
              </div>
            )}
            
            <div>
              <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                Member
              </label>
              <div className="p-3 bg-[#11131A] rounded-xl border border-white/10 text-white font-medium">
                {selectedUser.name} ({selectedUser.phone})
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                  Start Date
                </label>
                <input
                  type="date"
                  value={editForm.subscriptionStart}
                  onChange={e => setEditForm({ ...editForm, subscriptionStart: e.target.value })}
                  className="w-full bg-[#11131A] border border-white/10 rounded-xl px-4 py-2 text-white focus:outline-none focus:border-[#E53935]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                  End Date
                </label>
                <input
                  type="date"
                  value={editForm.subscriptionEnd}
                  onChange={e => setEditForm({ ...editForm, subscriptionEnd: e.target.value })}
                  className="w-full bg-[#11131A] border border-white/10 rounded-xl px-4 py-2 text-white focus:outline-none focus:border-[#E53935]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                Subscription Status
              </label>
              <select
                value={editForm.subscriptionStatus}
                onChange={e => setEditForm({ ...editForm, subscriptionStatus: e.target.value })}
                className="w-full bg-[#11131A] border border-white/10 rounded-xl px-4 py-2 text-white focus:outline-none focus:border-[#E53935] appearance-none"
              >
                <option value="Active">Active</option>
                <option value="Expired">Expired</option>
              </select>
            </div>
            
            <div>
              <label className="block text-xs font-bold text-neutral-400 uppercase tracking-wider mb-2">
                Membership Status
              </label>
              <select
                value={editForm.membershipStatus}
                onChange={e => setEditForm({ ...editForm, membershipStatus: e.target.value })}
                className="w-full bg-[#11131A] border border-white/10 rounded-xl px-4 py-2 text-white focus:outline-none focus:border-[#E53935] appearance-none"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="SUSPENDED">SUSPENDED</option>
                <option value="PENDING">PENDING</option>
              </select>
            </div>
            
            <div className="pt-4 flex gap-3">
              <button
                onClick={() => {
                  setEditForm({
                    ...editForm,
                    subscriptionEnd: (editForm.subscriptionEnd && !isNaN(new Date(editForm.subscriptionEnd).getTime())) ? format(addYears(new Date(editForm.subscriptionEnd), 1), 'yyyy-MM-dd') : format(addYears(new Date(), 1), 'yyyy-MM-dd'),
                    subscriptionStatus: 'Active',
                    membershipStatus: 'ACTIVE'
                  });
                }}
                className="flex-1 px-4 py-2 border border-[#E53935] text-[#E53935] hover:bg-[#E53935]/10 font-bold rounded-xl transition-colors text-sm"
              >
                +1 Year
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                className="flex-[2] px-4 py-2 bg-[#E53935] hover:bg-red-700 text-white font-bold rounded-xl transition-colors disabled:opacity-50 text-sm"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
