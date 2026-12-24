import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import { Plus, Shield, Phone, PhoneCall, Edit2, Trash2, Search, Lock, UserPlus, Check, X, Mail, ChevronRight, Building2, AlertCircle, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { safeFormat as format } from '../utils/dateUtils';
import { useNavigate } from 'react-router-dom';
import { databaseService } from '../services/databaseService';
import { UserProfile } from '../types';
import { Modal } from '../components/Modal';
import { useAuth } from '../hooks/useAuth';
import { cn } from '../lib/utils';
import { normalizePhoneNumber } from '../utils/phoneUtils';
import { PositionManagement } from '../components/positions/PositionManagement';
import { safeFetch } from '../utils/apiUtils';
import { supabase } from '../lib/supabaseClient';
import bcrypt from 'bcryptjs';
import { invalidateDocsCache } from '../lib/database';
import { invalidateDirectoryCache } from '../utils/directoryCache';
import { addCalendarYearsYMD, buildSyncedSubscriptionPayload, getTodayISTYMD } from '../utils/memberStatus';
import { showError, showSuccess as triggerSuccessToast } from '../services/toastService';

export function Admins() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'admins' | 'positions'>('admins');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAdmin, setEditingAdmin] = useState<UserProfile | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  // Form state
  const [formData, setFormData] = useState({
    name: '',
    phone: '',
    email: '',
    chapterName: '',
    businessName: '',
    password: '',
    membershipStatus: 'ACTIVE' as UserProfile['membershipStatus']
  });

  useEffect(() => {
    const unsubscribeUsers = databaseService.subscribe<UserProfile>('users', [], (data) => {
      setUsers(data);
      setLoading(false);
    });

    return () => {
      unsubscribeUsers();
    };
  }, []);

  const isDeletedUser = (u: any) =>
    u?.deleted === true || u?.deleted === 'true' || u?.status === 'DELETED' || u?.membershipStatus === 'DELETED';

  const admins = users.filter(u => !isDeletedUser(u) && u.role === 'CHAPTER_ADMIN');
  const memberCounts = admins.reduce((acc, admin) => {
    const adminKey = admin.uid || admin.id;
    const adminChapId = admin.chapter_id || (admin as any).chapterId;
    const count = users.filter(user => {
      if (isDeletedUser(user) || user.role !== 'MEMBER') return false;
      if (adminChapId && user.chapter_id) {
        return String(user.chapter_id) === String(adminChapId);
      }
      return String(user.adminId || (user as any).admin_id || '') === String(adminKey);
    }).length;
    if (adminKey) acc[adminKey] = count;
    return acc;
  }, {} as Record<string, number>);

  const handleOpenModal = (admin?: UserProfile) => {
    setError(null);
    setSuccess(null);
    if (admin) {
      setEditingAdmin(admin);
      setFormData({
        name: admin.name,
        phone: admin.phone || '',
        email: admin.email || '',
        chapterName: admin.chapterName || '',
        businessName: admin.businessName || '',
        password: '', // Don't show password
        membershipStatus: admin.membershipStatus
      });
    } else {
      setEditingAdmin(null);
      setFormData({
        name: '',
        phone: '',
        email: '',
        chapterName: '',
        businessName: '',
        password: '',
        membershipStatus: 'ACTIVE'
      });
    }
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      const normalizedPhone = normalizePhoneNumber(formData.phone);
      const editingId = editingAdmin?.uid || editingAdmin?.id;
      
      // Check if phone number already exists in Supabase (excluding current admin if editing and deleted users)
      const { data: dbExisting, error: dbErr } = await supabase
        .from('users')
        .select('id, deleted, status')
        .eq('phone', normalizedPhone);

      if (dbErr) throw dbErr;
      const isDuplicate = (dbExisting || []).some((row: any) => {
        if (row.deleted === true || row.deleted === 'true' || row.status === 'DELETED') return false;
        return String(row.id) !== String(editingId || '');
      });
      if (isDuplicate) {
        throw new Error('This phone number is already registered. Please use a different phone number.');
      }

      const trimmedChapterName = formData.chapterName.trim();
      let resolvedChapterId: string | undefined = (editingAdmin?.chapter_id || (editingAdmin as any)?.chapterId) || undefined;

      if (trimmedChapterName) {
        const { data: existingChap } = await supabase
          .from('chapters')
          .select('id, chapter_name')
          .ilike('chapter_name', trimmedChapterName)
          .limit(1)
          .maybeSingle();

        if (existingChap?.id) {
          resolvedChapterId = existingChap.id;
        } else if (resolvedChapterId) {
          await supabase
            .from('chapters')
            .update({ chapter_name: trimmedChapterName, updated_at: new Date().toISOString() })
            .eq('id', resolvedChapterId);
        } else {
          const newChapId = typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `chap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          const { error: chInsertErr } = await supabase.from('chapters').insert({
            id: newChapId,
            chapter_name: trimmedChapterName,
            meeting_venue: trimmedChapterName,
            status: 'ACTIVE',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          });
          if (!chInsertErr) {
            resolvedChapterId = newChapId;
          }
        }
      }

      if (editingAdmin && editingId) {
        const updateData: Record<string, any> = {
          name: formData.name.trim(),
          phone: normalizedPhone,
          email: formData.email.trim(),
          chapterName: trimmedChapterName,
          chapter_name: trimmedChapterName,
          ...(resolvedChapterId ? { chapter_id: resolvedChapterId } : {}),
          businessName: formData.businessName.trim(),
          membershipStatus: formData.membershipStatus,
          status: formData.membershipStatus
        };

        if (formData.password && formData.password.trim()) {
          if (formData.password.trim().length < 6) {
            throw new Error('Password must be at least 6 characters long.');
          }
          updateData.password = bcrypt.hashSync(formData.password.trim(), 10);
          updateData.password_changed = false;
          updateData.passwordChanged = false;
          updateData.must_change_password = true;
          updateData.mustChangePassword = true;
        }

        await databaseService.update('users', editingId, updateData);
        if (resolvedChapterId) {
          await supabase
            .from('chapters')
            .update({ chapter_admin_id: editingId, updated_at: new Date().toISOString() })
            .eq('id', resolvedChapterId);
        }
        invalidateDocsCache('users');
        invalidateDocsCache('chapters');
        invalidateDirectoryCache();
        window.dispatchEvent(new Event('dashboard-refresh'));
        window.dispatchEvent(new Event('members-refresh'));
        setSuccess('Admin updated successfully!');
      } else {
        if (!formData.password || formData.password.trim().length < 6) {
          throw new Error('Password must be at least 6 characters long.');
        }

        const startYMD = getTodayISTYMD();
        const endYMD = addCalendarYearsYMD(startYMD, 1);

        const newAdmin: any = {
          name: formData.name.trim(),
          phone: normalizedPhone,
          email: formData.email.trim(),
          chapterName: trimmedChapterName,
          chapter_name: trimmedChapterName,
          ...(resolvedChapterId ? { chapter_id: resolvedChapterId } : {}),
          businessName: formData.businessName.trim(),
          password: bcrypt.hashSync(formData.password.trim(), 10),
          role: 'CHAPTER_ADMIN',
          position: 'chapter_admin',
          status: formData.membershipStatus || 'ACTIVE',
          membershipStatus: formData.membershipStatus || 'ACTIVE',
          account_status: formData.membershipStatus || 'ACTIVE',
          accountStatus: formData.membershipStatus || 'ACTIVE',
          disabled: false,
          deleted: false,
          blocked: false,
          password_changed: false,
          passwordChanged: false,
          must_change_password: true,
          mustChangePassword: true,
          ...buildSyncedSubscriptionPayload(startYMD, endYMD),
          subscriptionType: 'Annual',
          renewalRequested: false,
          createdAt: new Date().toISOString()
        };
        const createdAdmin: any = await databaseService.create('users', newAdmin);
        const createdAdminId = typeof createdAdmin === 'string' ? createdAdmin : (createdAdmin?.id || createdAdmin?.uid);
        if (resolvedChapterId && createdAdminId) {
          await supabase
            .from('chapters')
            .update({ chapter_admin_id: createdAdminId, updated_at: new Date().toISOString() })
            .eq('id', resolvedChapterId);
        }
        invalidateDocsCache('users');
        invalidateDocsCache('chapters');
        invalidateDirectoryCache();
        window.dispatchEvent(new Event('dashboard-refresh'));
        window.dispatchEvent(new Event('members-refresh'));
        setSuccess('Admin created successfully!');
      }

      setTimeout(() => {
        setIsModalOpen(false);
        setSuccess(null);
      }, 2000);
    } catch (err: any) {
      console.error("Error: ", err.message);
      setError(err.message || 'Failed to process admin account');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (uid: string) => {
    try {
      await databaseService.delete('users', uid);
      invalidateDocsCache('users');
      invalidateDocsCache('chapters');
      invalidateDirectoryCache();
      window.dispatchEvent(new Event('dashboard-refresh'));
      window.dispatchEvent(new Event('members-refresh'));
      setDeleteConfirmId(null);
      triggerSuccessToast('Admin account deleted successfully.');
    } catch (error: any) {
      console.error("Error deleting admin: ", error.message);
      showError(error?.message || 'Failed to delete admin account.');
    }
  };

  const filteredAdmins = admins.filter(admin => 
    admin.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    admin.phone?.includes(searchQuery)
  );

  return (
    <div className="space-y-8">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-neutral-900 tracking-tight">Chapter Management</h1>
          <p className="text-neutral-600 mt-1">Manage administrators and positions for the network.</p>
        </div>
        {activeTab === 'admins' && (
          <button
            onClick={() => handleOpenModal()}
            className="flex items-center justify-center gap-2 px-6 py-3 bg-emerald-600 text-white rounded-[12px] font-semibold hover:bg-emerald-700 transition-all shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-emerald-500/20"
          >
            <Plus size={20} />
            <span>Add Admin</span>
          </button>
        )}
      </header>

      <div className="flex gap-2 p-1 bg-neutral-100 rounded-[12px] w-fit">
        <button 
          onClick={() => setActiveTab('admins')}
          className={cn(
            "px-6 py-2 text-xs font-bold rounded-lg transition-all",
            activeTab === 'admins' ? "bg-white text-emerald-600 shadow-sm" : "text-neutral-500 hover:bg-white/50"
          )}
        >
          Chapter Admins
        </button>
        <button 
          onClick={() => setActiveTab('positions')}
          className={cn(
            "px-6 py-2 text-xs font-bold rounded-lg transition-all",
            activeTab === 'positions' ? "bg-white text-emerald-600 shadow-sm" : "text-neutral-500 hover:bg-white/50"
          )}
        >
          Position Section
        </button>
      </div>

      {activeTab === 'admins' ? (
        <div className="bg-white rounded-[24px] border border-neutral-200 shadow-sm overflow-hidden">
          <div className="p-6 border-b border-neutral-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" size={18} />
              <input
                type="text"
                placeholder="Search admins by name or phone..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2.5 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
              />
            </div>
          </div>

          {/* Desktop Table View */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-200">
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-500 uppercase tracking-widest">Name</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-500 uppercase tracking-widest">Email</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-500 uppercase tracking-widest">Role</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-500 uppercase tracking-widest">Chapter</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-500 uppercase tracking-widest text-center">Members</th>
                  <th className="px-6 py-4 text-[10px] font-bold text-neutral-500 uppercase tracking-widest text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-8 text-center">
                      <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-emerald-500 mx-auto"></div>
                    </td>
                  </tr>
                ) : filteredAdmins.length > 0 ? (
                  filteredAdmins.map((admin) => {
                    const adminId = admin.uid || admin.id;
                    return (
                      <tr 
                        key={adminId} 
                        className="hover:bg-neutral-50 transition-colors group cursor-pointer"
                        onClick={() => navigate(`/profile?id=${adminId}`)}
                      >
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 bg-emerald-50 rounded-[12px] flex items-center justify-center text-emerald-600">
                              <Shield size={20} />
                            </div>
                            <div>
                              <span className="font-bold text-neutral-900 block">{admin.name}</span>
                              <div className="flex items-center gap-1.5 mt-0.5">
                                <span className="text-[10px] text-neutral-600 font-bold uppercase tracking-widest">
                                  {admin.phone}
                                </span>
                                {admin.phone && (
                                  <a
                                    href={`tel:${admin.phone}`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center hover:bg-emerald-500 hover:text-white transition-colors"
                                    title="Call"
                                  >
                                    <PhoneCall size={10} />
                                  </a>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2 text-xs text-neutral-600">
                            <Mail size={12} className="text-neutral-500" />
                            <span>{admin.email || 'N/A'}</span>
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <span className="px-2.5 py-1 bg-neutral-100 text-neutral-600 rounded-lg text-[10px] font-bold uppercase tracking-widest">
                            {admin.role.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="px-6 py-4">
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-2 text-xs text-neutral-900 font-bold">
                              <Building2 size={12} className="text-primary" />
                              <span>{admin.chapterName || 'N/A'}</span>
                            </div>
                            {admin.businessName && (
                              <div className="flex items-center gap-2 text-[10px] text-neutral-500 font-medium">
                                <span className="ml-5 italic">{admin.businessName}</span>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-center">
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-neutral-100 text-neutral-900 rounded-lg text-xs font-bold">
                            <UserPlus size={14} className="text-neutral-500" />
                            {memberCounts[adminId] || 0}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-right">
                          <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                            <button 
                              onClick={() => handleOpenModal(admin)}
                              className="p-2 text-neutral-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-all"
                            >
                              <Edit2 size={18} />
                            </button>
                            <button 
                              onClick={() => setDeleteConfirmId(adminId)}
                              className="p-2 text-neutral-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-all"
                            >
                              <Trash2 size={18} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={6} className="px-6 py-20 text-center">
                      <div className="w-16 h-16 bg-neutral-50 rounded-full flex items-center justify-center mx-auto mb-4 text-neutral-300">
                        <Shield size={32} />
                      </div>
                      <h3 className="text-lg font-bold text-neutral-900">No admins found</h3>
                      <p className="text-neutral-600 mt-1">Try adjusting your search or add a new admin.</p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden divide-y divide-neutral-100">
            {loading ? (
              <div className="p-12 text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-emerald-500 mx-auto"></div>
              </div>
            ) : filteredAdmins.length > 0 ? (
              filteredAdmins.map((admin) => {
                const adminId = admin.uid || admin.id;
                return (
                <div 
                  key={adminId}
                  className="p-4 space-y-4 active:bg-neutral-50 transition-colors"
                  onClick={() => navigate(`/profile?id=${adminId}`)}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 bg-emerald-50 rounded-[12px] flex items-center justify-center text-emerald-600">
                        <Shield size={20} />
                      </div>
                      <div>
                        <h3 className="font-bold text-neutral-900">{admin.name}</h3>
                        <p className="text-[10px] text-neutral-500 font-bold uppercase tracking-widest">
                          {admin.role.replace('_', ' ')}
                        </p>
                      </div>
                    </div>
                    <ChevronRight size={18} className="text-neutral-300" />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Email</p>
                      <p className="text-xs font-bold text-neutral-700 truncate">{admin.email || 'N/A'}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Phone</p>
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-bold text-neutral-700">{admin.phone || 'N/A'}</p>
                        {admin.phone && (
                          <a
                            href={`tel:${admin.phone}`}
                            onClick={(e) => e.stopPropagation()}
                            className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center hover:bg-emerald-500 hover:text-white transition-colors shrink-0"
                            title="Call"
                          >
                            <PhoneCall size={10} />
                          </a>
                        )}
                      </div>
                    </div>
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Chapter</p>
                      <p className="text-xs font-bold text-neutral-700 truncate">{admin.chapterName || 'N/A'}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest">Members</p>
                      <p className="text-xs font-bold text-neutral-700">{memberCounts[adminId] || 0}</p>
                    </div>
                  </div>

                  <div className="flex gap-2 pt-2" onClick={(e) => e.stopPropagation()}>
                    <button 
                      onClick={() => handleOpenModal(admin)}
                      className="flex-1 py-2 bg-neutral-100 text-neutral-600 rounded-lg text-[10px] font-bold uppercase tracking-widest hover:bg-emerald-50 hover:text-emerald-600 transition-all"
                    >
                      Edit
                    </button>
                    <button 
                      onClick={() => setDeleteConfirmId(adminId)}
                      className="flex-1 py-2 bg-neutral-100 text-neutral-600 rounded-lg text-[10px] font-bold uppercase tracking-widest hover:bg-red-50 hover:text-red-600 transition-all"
                    >
                      Delete
                    </button>
                  </div>
                </div>
                );
              })
            ) : (
              <div className="p-12 text-center">
                <Shield size={32} className="text-neutral-300 mx-auto mb-4" />
                <h3 className="text-lg font-bold text-neutral-900">No admins found</h3>
              </div>
            )}
          </div>
        </div>
      ) : (
        <PositionManagement isMasterAdmin={true} />
      )}

      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          if (!isSubmitting) {
            setIsModalOpen(false);
            setError(null);
            setSuccess(null);
          }
        }}
        title={editingAdmin ? "Edit Admin" : "Add New Admin"}
      >
        {success ? (
          <div className="py-8 text-center space-y-4">
            <div className="w-20 h-20 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto mb-6">
              <CheckCircle2 size={48} />
            </div>
            <h3 className="text-2xl font-bold text-navy uppercase tracking-tight">{success}</h3>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6">
            {error && (
              <div className="p-4 bg-red-50 border border-red-100 text-red-600 rounded-[12px] text-sm font-bold flex items-center gap-2">
                <AlertCircle size={18} />
                {error}
              </div>
            )}
            <div className="bg-neutral-50 p-4 rounded-[16px] border border-neutral-100 space-y-4">
            <h3 className="text-sm font-bold text-neutral-900 uppercase tracking-wider flex items-center gap-2">
              <Shield size={16} className="text-emerald-600" />
              Admin Profile
            </h3>
            
            <div className="space-y-2">
              <label className="text-sm font-bold text-neutral-900 uppercase tracking-wider">Full Name</label>
              <input
                required
                type="text"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="Enter admin's full name"
                className="w-full px-4 py-3 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-bold text-neutral-900 uppercase tracking-wider">Phone Number</label>
                <div className="relative">
                  <input
                    required
                    type="tel"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    placeholder="e.g. 9876543210"
                    className="w-full px-4 py-3 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-bold text-neutral-900 uppercase tracking-wider">Email Address</label>
                <input
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  placeholder="admin@example.com"
                  className="w-full px-4 py-3 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-neutral-900 uppercase tracking-wider">Chapter Name <span className="text-red-500">*</span></label>
              <input
                required
                type="text"
                value={formData.chapterName}
                onChange={(e) => setFormData({ ...formData, chapterName: e.target.value })}
                placeholder="e.g. SSK Mumbai Central"
                className="w-full px-4 py-3 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-neutral-900 uppercase tracking-wider">Business Name (Optional)</label>
              <input
                type="text"
                value={formData.businessName}
                onChange={(e) => setFormData({ ...formData, businessName: e.target.value })}
                placeholder="Enter business name"
                className="w-full px-4 py-3 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
              />
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-neutral-900 uppercase tracking-wider">
                {editingAdmin ? "New Password (Optional)" : "Password"}
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500" size={18} />
                <input
                  required={!editingAdmin}
                  type={showPassword ? "text" : "password"}
                  value={formData.password}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                  placeholder={editingAdmin ? "Leave blank to keep current" : "Minimum 6 characters"}
                  minLength={6}
                  className="w-full pl-10 pr-10 py-3 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  title={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-neutral-400 hover:text-neutral-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/50 transition-colors"
                >
                  {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
            </div>
          </div>

          <div className="bg-neutral-50 p-4 rounded-[16px] border border-neutral-100 space-y-4">
            <div className="space-y-2">
              <label className="text-sm font-bold text-neutral-900 uppercase tracking-wider">Account Status</label>
              <select
                required
                value={formData.membershipStatus}
                onChange={(e) => setFormData({ ...formData, membershipStatus: e.target.value as UserProfile['membershipStatus'] })}
                className="w-full px-4 py-3 rounded-[12px] border border-neutral-200 focus:ring-2 focus:ring-emerald-500 outline-none transition-all bg-white"
              >
                <option value="ACTIVE">Active</option>
                <option value="PENDING">Pending</option>
                <option value="SUSPENDED">Suspended</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-4 bg-emerald-600 text-white rounded-[12px] font-bold hover:bg-emerald-700 transition-all shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-emerald-500/20 disabled:opacity-50"
          >
            {isSubmitting ? (
              <div className="flex items-center justify-center gap-2">
                <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-b-2 border-white"></div>
                <span>Processing...</span>
              </div>
            ) : (
              editingAdmin ? "Update Admin Account" : "Create Admin Account"
            )}
          </button>
        </form>
      )}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={!!deleteConfirmId}
        onClose={() => setDeleteConfirmId(null)}
        title="Delete Admin Account"
      >
        <div className="space-y-6 py-4">
          <div className="w-16 h-16 bg-red-50 text-red-600 rounded-full flex items-center justify-center mx-auto">
            <Trash2 size={32} />
          </div>
          <div className="text-center">
            <h3 className="text-xl font-bold text-neutral-900">Are you sure?</h3>
            <p className="text-neutral-500 mt-2">
              This will permanently delete the admin's authentication account and their profile. This cannot be undone.
            </p>
          </div>
          <div className="flex gap-3">
            <button
              onClick={() => setDeleteConfirmId(null)}
              className="flex-1 py-3 bg-neutral-100 text-neutral-600 rounded-[12px] font-bold hover:bg-neutral-200 transition-all"
            >
              Cancel
            </button>
            <button
              onClick={() => deleteConfirmId && handleDelete(deleteConfirmId)}
              className="flex-1 py-3 bg-red-600 text-white rounded-[12px] font-bold hover:bg-red-700 transition-all shadow-[0_2px_10px_rgba(0,0,0,0.02)] shadow-red-500/20"
            >
              Delete Account
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
