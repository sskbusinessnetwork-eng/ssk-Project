import React, { useState, useEffect } from 'react';
import bcrypt from 'bcryptjs';
import { db } from '../lib/database';
import { collection, query, where, getDocs, doc, setDoc, updateDoc, deleteDoc, onSnapshot, addDoc, invalidateDocsCache } from '../lib/database';
import { useAuth } from '../hooks/useAuth';
import { User, Phone, PhoneCall, Mail, CheckCircle, X, Search, ShieldAlert, KeyRound, Check, RefreshCw, Trash2, Edit2 } from 'lucide-react';
import { cn } from '../lib/utils';
import { safeFormat as format } from '../utils/dateUtils';
import { UserProfile, ChapterPosition, Category } from '../types';
import { MemberSuccessPopup } from '../components/members/MemberSuccessPopup';
import { supabase } from '../lib/supabaseClient';
import { normalizePhoneNumber } from '../utils/phoneUtils';
import { databaseService } from '../services/databaseService';
import { showError, showSuccess as triggerSuccessToast, scrollToError } from '../services/toastService';
import { subscriptionService } from '../services/subscriptionService';
import { invalidateDirectoryCache } from '../utils/directoryCache';
import { addCalendarYearsYMD, buildSyncedSubscriptionPayload, getTodayISTYMD } from '../utils/memberStatus';
import { Modal } from '../components/Modal';

export function OnboardMember() {
  const { profile } = useAuth();
  const isMasterAdmin = profile?.role === 'MASTER_ADMIN';

  const [members, setMembers] = useState<UserProfile[]>([]);
  const [chapters, setChapters] = useState<UserProfile[]>([]);
  const [dbCategories, setDbCategories] = useState<Category[]>([]);
  
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [createdMemberData, setCreatedMemberData] = useState<any>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetConfirmMemberId, setResetConfirmMemberId] = useState<string | null>(null);
  const [deleteConfirmMemberId, setDeleteConfirmMemberId] = useState<string | null>(null);
  
  // Form State
  const [formData, setFormData] = useState({
    fullName: '',
    category: '',
    phone: '',
    whatsapp: '',
    email: '',
    chapterId: '',
    status: 'ACTIVE'
  });

  // Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [chapterFilter, setChapterFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  useEffect(() => {
    if (!isMasterAdmin) return;
    
    // Fetch chapters from chapters table
    getDocs(collection(db, 'chapters'))
      .then((snap: any) => setChapters((snap?.docs || []).map((d: any) => {
        const data = d.data();
        return { id: d.id, uid: d.id, name: data.chapter_name || data.chapterName || data.name || 'SSK Chapter', ...data } as UserProfile;
      })))
      .catch(err => console.warn("OnboardMember fetch chapters notice:", err));
      
    // Fetch categories
    supabase.from('categories').select('id, name').order('name').then(
      ({ data, error }) => {
        if (data && !error) {
          setDbCategories(data as unknown as Category[]);
        }
      },
      err => console.warn("OnboardMember fetch categories notice:", err)
    );
      
    // Subscribe to all members (for simplicity, getting all users)
    const unsub = onSnapshot(collection(db, 'users'), snap => {
      setMembers((snap?.docs || []).map(d => ({ uid: d.id, ...d.data() } as UserProfile)));
    });
    
    return () => unsub();
  }, [isMasterAdmin]);

  const generateMemberId = () => {
    return 'SSK' + Math.floor(10000 + Math.random() * 90000).toString();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      // Validation
      const cleanPhone = normalizePhoneNumber(formData.phone);
      const cleanWhatsapp = formData.whatsapp ? normalizePhoneNumber(formData.whatsapp) : cleanPhone;
      const { data: existingUser, error: checkError } = await supabase
        .from('users')
        .select('id, deleted, status')
        .eq('phone', cleanPhone);

      if (checkError) throw checkError;
      const isDuplicate = (existingUser || []).some(
        (u: any) => !(u.deleted === true || u.deleted === 'true' || u.status === 'DELETED') && u.id !== editingId
      );
      if (isDuplicate) {
        throw new Error('This phone number is already registered. Please use a different phone number.');
      }
      
      if (formData.email) {
        const emailExists = members.some(
          m => !(m.deleted === true || (m.deleted as any) === 'true' || m.status === 'DELETED') &&
               m.email?.toLowerCase() === formData.email.trim().toLowerCase() &&
               (m.uid || m.id) !== editingId
        );
        if (emailExists) throw new Error('Email ID already exists.');
      }

      if (!formData.chapterId) {
        throw new Error('Please select a Chapter for this member. Chapter assignment is required.');
      }

      const selectedChapterObj = chapters.find(c => (c.uid || c.id) === formData.chapterId);
      const selectedChapterName = (selectedChapterObj as any)?.chapter_name || selectedChapterObj?.name || '';

      if (editingId) {
        await updateDoc(doc(db, 'users', editingId), {
          name: formData.fullName.trim(),
          category: formData.category,
          phone: cleanPhone,
          whatsappNumber: cleanWhatsapp,
          email: formData.email,
          chapter_id: formData.chapterId,
          chapter_name: selectedChapterName || undefined,
          chapterName: selectedChapterName || undefined,
          membershipStatus: formData.status,
          status: formData.status,
          membership_status: formData.status,
          account_status: formData.status === 'ACTIVE' ? 'Active' : 'Suspended'
        });
        invalidateDocsCache('users');
        invalidateDirectoryCache();
        window.dispatchEvent(new Event('members-refresh'));
        window.dispatchEvent(new Event('dashboard-refresh'));
      } else {
        const memberId = generateMemberId();
        const defaultPlainPassword = 'Welcometosskbusiness';
        const startYMD = getTodayISTYMD();
        const endYMD = addCalendarYearsYMD(startYMD, 1);
        const syncedSub = buildSyncedSubscriptionPayload(startYMD, endYMD);

        const newMember = {
          memberId,
          name: formData.fullName.trim(),
          category: formData.category,
          phone: cleanPhone,
          whatsappNumber: cleanWhatsapp,
          email: formData.email,
          chapter_id: formData.chapterId,
          chapter_name: selectedChapterName || undefined,
          chapterName: selectedChapterName || undefined,
          role: 'MEMBER',
          position: 'member' as ChapterPosition,
          status: 'ACTIVE',
          membershipStatus: 'ACTIVE' as any,
          account_status: 'ACTIVE',
          accountStatus: 'ACTIVE',
          disabled: false,
          deleted: false,
          blocked: false,
          password: bcrypt.hashSync(defaultPlainPassword, 10),
          password_changed: false,
          passwordChanged: false,
          must_change_password: true,
          mustChangePassword: true,
          ...syncedSub,
          subscriptionType: 'Annual',
          createdAt: new Date().toISOString()
        };

        const createdRef = await addDoc(collection(db, 'users'), newMember);
        const createdUserId = createdRef?.id || '';
        if (createdUserId) {
          await subscriptionService.upsertSubscription({
            user_id: createdUserId,
            member_name: formData.fullName.trim(),
            chapter_id: formData.chapterId,
            chapter_name: selectedChapterName || undefined,
            position_name: 'Member',
            subscription_start: syncedSub.subscription_start,
            subscription_end: syncedSub.subscription_end,
            membership_status: syncedSub.subscriptionStatus,
            account_status: 'Active',
            created_by: profile?.uid || profile?.id || null
          });
        }
        invalidateDocsCache('users');
        invalidateDirectoryCache();
        window.dispatchEvent(new Event('members-refresh'));
        window.dispatchEvent(new Event('dashboard-refresh'));

        setCreatedMemberData({
          name: formData.fullName.trim(),
          userId: createdUserId || memberId,
          phone: cleanPhone,
          password: defaultPlainPassword
        });
      }

      setIsModalOpen(false);
      setEditingId(null);
      setFormData({
        fullName: '',
        category: '',
        phone: '',
        whatsapp: '',
        email: '',
        chapterId: '',
        status: 'ACTIVE'
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const confirmResetPassword = async () => {
    if (!resetConfirmMemberId) return;
    const uid = resetConfirmMemberId;
    try {
      await updateDoc(doc(db, 'users', uid), { 
        must_change_password: true, 
        password_changed: false,
        password: bcrypt.hashSync('Welcometosskbusiness', 10) 
      });
      invalidateDocsCache('users');
      setResetConfirmMemberId(null);
      triggerSuccessToast('Password reset successfully to default.');
    } catch (err: any) {
      console.error(err);
      showError(err?.message || 'Failed to reset password.');
    }
  };

  const confirmDeleteMember = async () => {
    if (!deleteConfirmMemberId) return;
    const uid = deleteConfirmMemberId;
    try {
      await deleteDoc(doc(db, 'users', uid));
      setMembers(prev => prev.filter(m => (m.uid || (m as any).id) !== uid));
      invalidateDocsCache('users');
      invalidateDirectoryCache();
      setDeleteConfirmMemberId(null);
      triggerSuccessToast('Member deleted successfully.');
      window.dispatchEvent(new Event('dashboard-refresh'));
      window.dispatchEvent(new Event('members-refresh'));
    } catch (err: any) {
      console.error(err);
      showError(err?.message || 'Failed to delete member.');
    }
  };
  
  const handleToggleStatus = async (member: UserProfile) => {
    const newStatus = member.membershipStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    const memberId = member.uid || member.id;
    try {
      await updateDoc(doc(db, 'users', memberId), {
        membershipStatus: newStatus,
        status: newStatus,
        membership_status: newStatus,
        account_status: newStatus === 'ACTIVE' ? 'Active' : 'Suspended'
      });
      await supabase
        .from('member_subscriptions')
        .update({
          membership_status: newStatus,
          account_status: newStatus === 'ACTIVE' ? 'Active' : 'Suspended',
          updated_at: new Date().toISOString()
        })
        .eq('user_id', memberId);
      invalidateDocsCache('users');
      invalidateDirectoryCache();
      window.dispatchEvent(new Event('dashboard-refresh'));
      window.dispatchEvent(new Event('members-refresh'));
      triggerSuccessToast(`Member status changed to ${newStatus}.`);
    } catch (err: any) {
      console.error(err);
      showError(err?.message || 'Failed to update member status.');
    }
  };

  if (!isMasterAdmin) {
    return <div className="p-8 text-center">Access Denied. Master Admin only.</div>;
  }

  const filteredMembers = members.filter(m => {
    // Filter out deleted members
    if (m.deleted === true || m.deleted === 'true' || m.status === 'DELETED' || m.membershipStatus === 'DELETED') return false;

    // Basic search by name, phone, memberId
    const searchMatch = !searchTerm || 
      (m.name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (m.phone || '').includes(searchTerm) ||
      (m.memberId || '').toLowerCase().includes(searchTerm.toLowerCase());
      
    const statusMatch = statusFilter === 'ALL' || m.membershipStatus === statusFilter;
    const chapterMatch = chapterFilter === 'ALL' || m.chapter_id === chapterFilter;
    const categoryMatch = categoryFilter === 'ALL' || m.category === categoryFilter;
    
    // Only show members (not master admins)
    return m.role !== 'MASTER_ADMIN' && searchMatch && statusMatch && chapterMatch && categoryMatch;
  });

  return (
    <div className="space-y-6 pb-20">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-bold text-neutral-900">Onboard Member</h1>
          <p className="text-sm text-neutral-500">Create and manage member accounts and passwords.</p>
        </div>
        
        <button
          onClick={() => {
            setError(null);
            setEditingId(null);
            setIsModalOpen(true);
          }}
          className="flex items-center gap-2 px-6 py-3 bg-primary text-white rounded-xl font-bold text-sm shadow-md hover:bg-primary/90 transition-colors"
        >
          <User size={18} />
          Create Member
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white p-6 rounded-[24px] shadow-sm border border-neutral-200">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
            <input
              type="text"
              placeholder="Search Name, Phone, ID..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full h-11 pl-9 pr-4 bg-neutral-50 border border-neutral-200 rounded-[12px] focus:bg-white focus:border-primary outline-none text-sm"
            />
          </div>
          
          <select
            value={chapterFilter}
            onChange={(e) => setChapterFilter(e.target.value)}
            className="w-full h-11 px-4 bg-neutral-50 border border-neutral-200 rounded-[12px] focus:bg-white focus:border-primary outline-none text-sm"
          >
            <option value="ALL">All Chapters</option>
            {chapters.map(c => (
              <option key={c.uid} value={c.uid}>{c.name}</option>
            ))}
          </select>
          
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full h-11 px-4 bg-neutral-50 border border-neutral-200 rounded-[12px] focus:bg-white focus:border-primary outline-none text-sm"
          >
            <option value="ALL">All Statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended / Inactive</option>
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="w-full h-11 px-4 bg-neutral-50 border border-neutral-200 rounded-[12px] focus:bg-white focus:border-primary outline-none text-sm"
          >
            <option value="ALL">All Categories</option>
            {dbCategories.map(c => (
              <option key={c.id} value={c.name}>{c.name}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-[24px] shadow-sm border border-neutral-200 overflow-hidden">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left border-collapse min-w-[1200px]">
            <thead>
              <tr className="bg-neutral-50 border-b border-neutral-200">
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Member ID</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Name</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Contact</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Chapter</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Position</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Status</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {filteredMembers.map(member => (
                <tr key={member.uid} className="hover:bg-neutral-50/50 transition-colors">
                  <td className="p-4 text-sm font-bold text-neutral-900">{member.memberId || 'N/A'}</td>
                  <td className="p-4">
                    <div className="font-bold text-neutral-900 text-sm">{member.name}</div>
                    <div className="text-xs text-neutral-500">{member.category || 'No Category'}</div>
                  </td>
                  <td className="p-4">
                    <div className="flex flex-col gap-2 text-sm text-neutral-600">
                      <div className="flex items-center gap-2">
                        <div className="flex items-center gap-1.5"><Phone size={12}/> {member.phone}</div>
                        {member.phone && (
                          <a href={`tel:${member.phone}`} className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center hover:bg-primary hover:text-white transition-colors" title="Call">
                            <PhoneCall size={10} />
                          </a>
                        )}
                      </div>
                      {member.whatsappNumber && (
                        <div className="flex items-center gap-2">
                          <div className="flex items-center gap-1.5"><Phone size={12} className="text-emerald-500"/> {member.whatsappNumber}</div>
                          <a href={`https://wa.me/${member.whatsappNumber.replace(/\D/g, '')}`} target="_blank" rel="noopener noreferrer" className="w-5 h-5 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center hover:bg-emerald-500 hover:text-white transition-colors" title="WhatsApp">
                            <PhoneCall size={10} />
                          </a>
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="p-4 text-sm text-neutral-600">
                    {chapters.find(c => c.uid === member.chapter_id)?.name || 'None'}
                  </td>
                  <td className="p-4">
                    <span className="inline-flex items-center px-2.5 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider bg-neutral-100 text-neutral-600">
                      {(member.position || 'member').replace('_', ' ')}
                    </span>
                  </td>
                  <td className="p-4">
                    <span className={cn(
                      "inline-flex items-center px-2.5 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider",
                      member.membershipStatus === 'ACTIVE' ? "bg-emerald-100 text-emerald-700" : "bg-red-100 text-red-700"
                    )}>
                      {member.membershipStatus}
                    </span>
                  </td>
                  <td className="p-4 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <button 
                        onClick={() => {
                          setError(null);
                          setEditingId(member.uid || member.id);
                          setFormData({
                            fullName: member.name,
                            category: member.category || '',
                            phone: member.phone || '',
                            whatsapp: member.whatsappNumber || '',
                            email: member.email || '',
                            chapterId: member.chapter_id || '',
                            status: member.membershipStatus
                          });
                          setIsModalOpen(true);
                        }}
                        className="p-2 text-blue-500 hover:bg-blue-50 rounded-lg transition-colors"
                        title="Edit Member"
                      >
                        <Edit2 size={16} />
                      </button>
                      <button 
                        onClick={() => handleToggleStatus(member)}
                        className="p-2 text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors"
                        title={member.membershipStatus === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                      >
                        {member.membershipStatus === 'ACTIVE' ? <X size={16} /> : <Check size={16} />}
                      </button>
                      <button 
                        onClick={() => setResetConfirmMemberId(member.uid || member.id)}
                        className="p-2 text-primary hover:bg-primary/10 rounded-lg transition-colors"
                        title="Reset Password"
                      >
                        <KeyRound size={16} />
                      </button>
                      <button 
                        onClick={() => setDeleteConfirmMemberId(member.uid || member.id)}
                        className="p-2 text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                        title="Delete Member"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredMembers.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-neutral-500">
                    No members found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Member Modal */}
      <MemberSuccessPopup 
        isOpen={!!createdMemberData} 
        onClose={() => setCreatedMemberData(null)} 
        memberData={createdMemberData} 
      />
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-neutral-900/40 backdrop-blur-sm">
          <div className="bg-white w-full max-w-2xl rounded-[24px] shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-neutral-100 flex items-center justify-between">
              <h2 className="text-xl font-bold text-neutral-900">{editingId ? 'Edit Member' : 'Onboard New Member'}</h2>
              <button 
                onClick={() => {
                  setIsModalOpen(false);
                  setEditingId(null);
                  setFormData({
                    fullName: '', category: '', phone: '', whatsapp: '', email: '', chapterId: '', status: 'ACTIVE'
                  });
                }}
                className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-neutral-100 text-neutral-500 transition-colors"
              >
                <X size={20} />
              </button>
            </div>
            
            <div className="p-6 overflow-y-auto">
              {error && (
                <div className="mb-6 p-4 bg-red-50 text-red-600 rounded-xl text-sm flex items-start gap-2">
                  <ShieldAlert size={18} className="shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}
              
              <form id="create-member-form" onSubmit={handleSubmit} className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-neutral-500 uppercase tracking-widest ml-1">Full Name *</label>
                    <input
                      required
                      type="text"
                      value={formData.fullName}
                      onChange={e => setFormData({...formData, fullName: e.target.value})}
                      className="w-full h-12 px-4 bg-neutral-50 border border-neutral-200 rounded-xl focus:bg-white focus:border-primary outline-none transition-all text-sm"
                    />
                  </div>
                  
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-neutral-500 uppercase tracking-widest ml-1">Business Category</label>
                    <select
                      required
                      value={formData.category}
                      onChange={e => setFormData({...formData, category: e.target.value})}
                      className="w-full h-12 px-4 bg-neutral-50 border border-neutral-200 rounded-xl focus:bg-white focus:border-primary outline-none transition-all text-sm appearance-none cursor-pointer"
                    >
                      {dbCategories.length > 0 ? (
                        <>
                          <option value="">Select Category</option>
                          {dbCategories.map(cat => (
                            <option key={cat.id} value={cat.name}>{cat.name}</option>
                          ))}
                        </>
                      ) : (
                        <option value="">No Business Categories Available</option>
                      )}
                    </select>
                  </div>
                  
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-neutral-500 uppercase tracking-widest ml-1">Mobile Number *</label>
                    <div className="relative">
                      <input
                        required
                        type="tel"
                        value={formData.phone}
                        onChange={e => setFormData({...formData, phone: e.target.value})}
                        className="w-full h-12 px-4 bg-neutral-50 border border-neutral-200 rounded-xl focus:bg-white focus:border-primary outline-none transition-all text-sm"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-bold text-neutral-500 uppercase tracking-widest ml-1">WhatsApp Number *</label>
                    <div className="relative">
                      <input
                        required
                        type="tel"
                        value={formData.whatsapp}
                        onChange={e => setFormData({...formData, whatsapp: e.target.value})}
                        className="w-full h-12 px-4 bg-neutral-50 border border-neutral-200 rounded-xl focus:bg-white focus:border-primary outline-none transition-all text-sm"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-bold text-neutral-500 uppercase tracking-widest ml-1">Email (Optional)</label>
                    <input
                      type="email"
                      value={formData.email}
                      onChange={e => setFormData({...formData, email: e.target.value})}
                      className="w-full h-12 px-4 bg-neutral-50 border border-neutral-200 rounded-xl focus:bg-white focus:border-primary outline-none transition-all text-sm"
                    />
                  </div>
                  
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-neutral-500 uppercase tracking-widest ml-1">Chapter *</label>
                    <select
                      required
                      value={formData.chapterId}
                      onChange={e => setFormData({...formData, chapterId: e.target.value})}
                      className="w-full h-12 px-4 bg-neutral-50 border border-neutral-200 rounded-xl focus:bg-white focus:border-primary outline-none transition-all text-sm"
                    >
                      <option value="">Select Chapter</option>
                      {chapters.map(c => (
                        <option key={c.uid} value={c.uid}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  
                  <div className="space-y-2">
                    <label className="text-xs font-bold text-neutral-500 uppercase tracking-widest ml-1">Status</label>
                    <select
                      value={formData.status}
                      onChange={e => setFormData({...formData, status: e.target.value})}
                      className="w-full h-12 px-4 bg-neutral-50 border border-neutral-200 rounded-xl focus:bg-white focus:border-primary outline-none transition-all text-sm"
                    >
                      <option value="ACTIVE">Active</option>
                      <option value="SUSPENDED">Inactive</option>
                    </select>
                  </div>
                </div>
                
                <div className="bg-neutral-50 p-4 rounded-xl border border-neutral-200 mt-6">
                  <h3 className="text-sm font-bold text-neutral-900 mb-2">Login Credentials</h3>
                  <div className="text-sm text-neutral-600 space-y-1">
                    <p><strong>Username:</strong> Mobile Number</p>
                    <p><strong>Default Password:</strong> Welcometosskbusiness</p>
                    <p className="text-xs text-primary mt-2">
                      * The system automatically assigns this default password. The member will be forced to change it on their first login.
                    </p>
                  </div>
                </div>
              </form>
            </div>
            
            <div className="p-6 border-t border-neutral-100 flex items-center justify-end gap-3 bg-neutral-50">
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false);
                  setEditingId(null);
                  setError(null);
                  setFormData({
                    fullName: '', category: '', phone: '', whatsapp: '', email: '', chapterId: '', status: 'ACTIVE'
                  });
                }}
                className="px-6 py-2.5 text-neutral-600 font-bold text-sm hover:bg-neutral-200 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="create-member-form"
                disabled={loading}
                className="px-6 py-2.5 bg-primary text-white font-bold text-sm rounded-xl hover:bg-primary/90 transition-colors disabled:opacity-50 flex items-center gap-2"
              >
                {loading && <RefreshCw size={16} className="animate-spin" />}
                {editingId ? 'Save Changes' : 'Create Member Account'}
              </button>
            </div>
          </div>
        </div>
      )}

      <Modal
        isOpen={!!resetConfirmMemberId}
        onClose={() => setResetConfirmMemberId(null)}
        title="Reset Member Password"
      >
        <div className="space-y-5 py-2">
          <p className="text-sm text-neutral-300">
            Are you sure you want to reset this member&apos;s password to the default password? They will be required to change it on their next login.
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setResetConfirmMemberId(null)}
              className="flex-1 py-2.5 bg-neutral-800 text-neutral-200 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-neutral-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmResetPassword}
              className="flex-1 py-2.5 bg-primary text-white rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-primary/90"
            >
              Reset Password
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={!!deleteConfirmMemberId}
        onClose={() => setDeleteConfirmMemberId(null)}
        title="Delete Member"
      >
        <div className="space-y-5 py-2">
          <p className="text-sm text-neutral-300">
            Are you sure you want to delete this member? This action cannot be undone.
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setDeleteConfirmMemberId(null)}
              className="flex-1 py-2.5 bg-neutral-800 text-neutral-200 rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-neutral-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDeleteMember}
              className="flex-1 py-2.5 bg-red-600 text-white rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-red-700"
            >
              Delete Member
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
