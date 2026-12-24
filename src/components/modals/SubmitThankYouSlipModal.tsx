import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { supabase } from '../../lib/supabaseClient';
import { databaseService } from '../../services/databaseService';
import { notificationService } from '../../services/notificationService';
import { Modal } from '../Modal';
import { IndianRupee, AlertCircle, CheckCircle2, Award, FileText, User, Calendar } from 'lucide-react';
import { showError, showSuccess, scrollToError } from '../../services/toastService';
import { safeFormat as format } from '../../utils/dateUtils';
import { invalidateDocsCache } from '../../lib/database';
import { cn } from '../../lib/utils';
import { isOfflineReferral } from '../../types';
import {
  OfflineReferralMemberSelect,
  NormalizedMemberOption,
  normalizeMemberOption,
} from '../OfflineReferralMemberSelect';
import { getDirectorySnapshot, withTimeout } from '../../utils/directoryCache';
import { getCandidateUserIds, idsMatch, isDeletedOrArchivedUser, normalizeId } from '../../utils/referralAnalytics';
import { isExcludedAdminMember } from '../../utils/adminExclusion';

interface SubmitThankYouSlipModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  initialReferralId?: string;
  senderUser?: any | null;
  editingSlip?: any | null;
}

export function SubmitThankYouSlipModal({
  isOpen,
  onClose,
  onSuccess,
  initialReferralId,
  senderUser,
  editingSlip
}: SubmitThankYouSlipModalProps) {
  const { profile } = useAuth();
  const effectiveSender = senderUser || profile;
  const effectiveSenderId = String(effectiveSender?.uid || (effectiveSender as any)?.id || '');
  const currentUserId = effectiveSenderId;

  const [referrals, setReferrals] = useState<any[]>([]);
  const [allUsersList, setAllUsersList] = useState<any[]>([]);
  const [chapterMap, setChapterMap] = useState<Map<string, string>>(new Map());
  const [categoryMap, setCategoryMap] = useState<Map<string, string>>(new Map());
  const [usersMap, setUsersMap] = useState<Record<string, any>>({});
  const [formData, setFormData] = useState({
    referralId: initialReferralId || '',
    customerName: '',
    contactPhone: '',
    businessRequirement: '',
    senderName: '',
    senderId: '',
    referralDate: '',
    businessValue: '',
    notes: ''
  });

  const [isOffline, setIsOffline] = useState(false);
  const [offlineMemberId, setOfflineMemberId] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const isEditMode = Boolean(editingSlip?.id);

  useEffect(() => {
    if (!isOpen) {
      setError(null);
      return;
    }

    if (editingSlip) {
      const refId = String(editingSlip.referralId || editingSlip.referral_id || '').trim();
      const rawToId = String(editingSlip.toUserId || editingSlip.to_user_id || editingSlip.receiver_id || '').trim();
      const slipIsOffline =
        !refId ||
        refId === 'N/A' ||
        refId.startsWith('offline_') ||
        String(editingSlip.businessRequirement || editingSlip.business_requirement || '').toLowerCase() === 'offline referral';
      setIsOffline(slipIsOffline);
      setOfflineMemberId(slipIsOffline ? rawToId : '');
      const createdAtVal = editingSlip.createdAt || editingSlip.created_at;
      setFormData({
        referralId: slipIsOffline ? '' : refId,
        customerName: String(editingSlip.customerName || editingSlip.customer_name || editingSlip.contact_name || ''),
        contactPhone: String(editingSlip.contactPhone || editingSlip.contact_phone || ''),
        businessRequirement: String(editingSlip.businessRequirement || editingSlip.business_requirement || ''),
        senderName: String(editingSlip.receiverName || editingSlip.toUserName || ''),
        senderId: rawToId,
        referralDate: createdAtVal ? format(createdAtVal, 'dd MMM yyyy') : '',
        businessValue: String(
          editingSlip.businessValue ?? editingSlip.business_value ?? editingSlip.amount ?? ''
        ),
        notes: String(editingSlip.notes || editingSlip.thank_you_message || '')
      });
    } else {
      setIsOffline(false);
      setOfflineMemberId('');
      setFormData({
        referralId: initialReferralId || '',
        customerName: '',
        contactPhone: '',
        businessRequirement: '',
        senderName: '',
        senderId: '',
        referralDate: '',
        businessValue: '',
        notes: ''
      });
    }

    let isMounted = true;
    const loadReferrals = async () => {
      try {
        const uId = effectiveSenderId;
        if (!uId) return;

        // Fetch directory snapshot, existing slips, and received referrals in parallel
        const [snapshot, slipsRes, refRes] = await withTimeout(
          Promise.all([
            getDirectorySnapshot(),
            supabase.from('thank_you_slips').select('referral_id'),
            supabase
              .from('referrals')
              .select('*')
              .or(`receiver_id.eq.${uId},to_user_id.eq.${uId}`)
              .order('created_at', { ascending: false })
          ]),
          12_000,
          'Loading thank you slip data'
        );

        const chapMap = new Map<string, string>();
        if (snapshot.chapters) {
          snapshot.chapters.forEach((c: any) => {
            if (c.id) {
              chapMap.set(String(c.id).trim().toLowerCase(), c.chapter_name || '');
            }
          });
        }
        if (isMounted) setChapterMap(chapMap);

        const catMap = new Map<string, string>();
        if (snapshot.categories) {
          snapshot.categories.forEach((cat: any) => {
            if (cat.id && cat.name) {
              catMap.set(String(cat.id).trim().toLowerCase(), String(cat.name));
            }
          });
        }
        if (isMounted) setCategoryMap(catMap);

        const activeUsersData = snapshot.users || [];
        const allLookupUsers = snapshot.allUsers || activeUsersData;
        const uMap: Record<string, any> = {};
        if (activeUsersData) {
          if (isMounted) setAllUsersList(activeUsersData);
        }
        allLookupUsers.forEach((u: any) => {
          if (u.id) uMap[String(u.id).toLowerCase()] = u;
          if (u.uid) uMap[String(u.uid).toLowerCase()] = u;
        });
        if (isMounted) setUsersMap(uMap);

        if (editingSlip) {
          const rawToId = String(editingSlip.toUserId || editingSlip.to_user_id || editingSlip.receiver_id || '').trim();
          const refObj = rawToId ? uMap[rawToId.toLowerCase()] : null;
          if (isMounted && refObj) {
            const rawName = String(refObj.name || refObj.displayName || refObj.full_name || '').trim();
            const resolved = rawName
              ? (isDeletedOrArchivedUser(refObj) ? `${rawName} (Unavailable)` : rawName)
              : 'Unavailable Member';
            setFormData(prev => ({
              ...prev,
              senderName: resolved
            }));
          }
          return;
        }

        const slipsData = slipsRes.data;
        const thankedRefIds = new Set<string>();
        if (slipsData) {
          slipsData.forEach((s: any) => {
            const rId = s.referral_id || s.referralId;
            if (rId) thankedRefIds.add(String(rId));
          });
        }

        const { data: refData, error: refErr } = refRes;
        if (refErr) throw refErr;

        if (isMounted && refData) {
          const eligible = refData
            .filter((r: any) => {
              if (thankedRefIds.has(String(r.id)) || isOfflineReferral(r)) return false;
              const st = String(r.status || '').toUpperCase().trim();
              if (['REJECTED', 'NOT_CONVERTED', 'COMPLETED', 'CONVERTED', 'CLOSED'].includes(st)) return false;
              return true;
            })
            .map((r: any) => {
              const sId = r.sender_id || r.from_user_id || '';
              const senderObj = uMap[String(sId).toLowerCase()];
              const rawSName = String(senderObj?.name || senderObj?.displayName || senderObj?.full_name || r.sender_name || '').trim();
              const sName = senderObj && isDeletedOrArchivedUser(senderObj)
                ? (rawSName ? `${rawSName} (Unavailable)` : 'Unavailable Member')
                : (rawSName || 'Unavailable Member');
              return {
                id: r.id,
                contactName: r.contact_name || r.customer_name || 'Client',
                contactPhone: r.contact_phone || r.customer_mobile || '',
                requirement: r.business_requirement || r.requirement || '',
                senderId: sId,
                senderName: sName,
                createdAt: r.created_at || r.createdAt || new Date().toISOString()
              };
            });

          if (initialReferralId && !eligible.some(r => String(r.id) === String(initialReferralId))) {
            const { data: specificRef } = await supabase
              .from('referrals')
              .select('*')
              .eq('id', initialReferralId)
              .maybeSingle();

            if (specificRef) {
              const sId = specificRef.sender_id || specificRef.from_user_id || '';
              const senderObj = uMap[String(sId).toLowerCase()];
              const sName = senderObj?.name || senderObj?.displayName || specificRef.sender_name || 'Member';
              const specificItem = {
                id: specificRef.id,
                contactName: specificRef.contact_name || specificRef.customer_name || 'Client',
                contactPhone: specificRef.contact_phone || specificRef.customer_mobile || '',
                requirement: specificRef.business_requirement || specificRef.requirement || '',
                senderId: sId,
                senderName: sName,
                createdAt: specificRef.created_at || specificRef.createdAt || new Date().toISOString()
              };
              eligible.unshift(specificItem);
            }
          }

          setReferrals(eligible);

          if (initialReferralId) {
            const target = eligible.find(r => String(r.id) === String(initialReferralId));
            if (target) {
              setFormData(prev => ({
                ...prev,
                referralId: target.id,
                customerName: target.contactName,
                contactPhone: target.contactPhone,
                businessRequirement: target.requirement,
                senderName: target.senderName,
                senderId: target.senderId,
                referralDate: target.createdAt ? format(target.createdAt, 'dd MMM yyyy') : ''
              }));
            }
          }
        }
      } catch (err: any) {
        console.warn('Error loading referrals for slip modal:', err);
      }
    };

    loadReferrals();
    return () => { isMounted = false; };
  }, [isOpen, effectiveSenderId, initialReferralId, editingSlip]);

  const handleReferralSelect = (selectedId: string) => {
    const selected = referrals.find(r => String(r.id) === String(selectedId));
    if (selected) {
      setFormData(prev => ({
        ...prev,
        referralId: selected.id,
        customerName: selected.contactName || '',
        contactPhone: selected.contactPhone || '',
        businessRequirement: selected.requirement || '',
        senderName: selected.senderName || 'Member',
        senderId: selected.senderId || '',
        referralDate: selected.createdAt ? format(selected.createdAt, 'dd MMM yyyy') : ''
      }));
    } else {
      setFormData(prev => ({
        ...prev,
        referralId: '',
        customerName: '',
        contactPhone: '',
        businessRequirement: '',
        senderName: '',
        senderId: '',
        referralDate: ''
      }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveSender || isSubmitting || isSubmittingRef.current) return;

    if (!isEditMode && !isOffline && !formData.referralId) {
      const msg = 'Please select an eligible referral.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (isOffline && !offlineMemberId) {
      const msg = 'Please select the member who provided the offline referral.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (!formData.businessValue || Number(formData.businessValue) <= 0) {
      const msg = 'Please enter a valid transaction value in ₹.';
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setError(null);

    try {
      const currentAuthId = String(effectiveSenderId);
      if (isEditMode && editingSlip?.id) {
        const viewerIdSet = new Set(getCandidateUserIds(profile).map((id) => normalizeId(id)));
        const { data: existingSlipRow, error: fetchOwnerError } = await withTimeout<any>(
          supabase
            .from('thank_you_slips')
            .select('id, from_user_id, sender_id, submitted_by')
            .eq('id', editingSlip.id)
            .single(),
          10_000,
          'Verifying thank you slip ownership'
        );

        if (fetchOwnerError || !existingSlipRow) {
          throw new Error('Could not verify Thank You Slip ownership. Please try again.');
        }

        const ownerIds = [
          existingSlipRow.from_user_id,
          existingSlipRow.sender_id,
          existingSlipRow.submitted_by
        ]
          .filter(Boolean)
          .map((id) => normalizeId(id));
        const isActualSender = ownerIds.some((id) => viewerIdSet.has(id));

        if (!isActualSender) {
          throw new Error('Only the sender can edit this Thank You Slip.');
        }

        const customerName = formData.customerName?.trim() || '';
        const contactPhone = formData.contactPhone?.trim() || '';
        const businessRequirement = formData.businessRequirement?.trim() || '';
        const notesText = formData.notes ? formData.notes.trim() : '';
        const updatedReceiverId = isOffline
          ? String(offlineMemberId)
          : String(editingSlip.toUserId || editingSlip.to_user_id || editingSlip.receiver_id || '');

        if (isOffline && updatedReceiverId && idsMatch(updatedReceiverId, currentAuthId)) {
          throw new Error('You cannot submit a Thank You Slip for yourself.');
        }

        const updatePayload: Record<string, any> = {
          business_value: Number(formData.businessValue),
          amount: Number(formData.businessValue),
          notes: notesText,
          thank_you_message: notesText,
          contact_name: customerName,
          customer_name: customerName,
          contact_phone: contactPhone,
          business_requirement: businessRequirement,
        };
        if (isOffline && updatedReceiverId) {
          updatePayload.receiver_id = updatedReceiverId;
          updatePayload.to_user_id = updatedReceiverId;
        }

        const { error: updateErr } = await withTimeout<any>(
          supabase
            .from('thank_you_slips')
            .update(updatePayload)
            .eq('id', editingSlip.id),
          12_000,
          'Updating thank you slip'
        );

        if (updateErr) throw updateErr;

        // If this was an offline slip backed by a real referral row, keep it synced
        const linkedRefId = String(editingSlip.referralId || editingSlip.referral_id || '').trim();
        if (isOffline && linkedRefId && linkedRefId !== 'N/A' && !linkedRefId.startsWith('offline_')) {
          const refUpdate: Record<string, any> = {
            contact_name: customerName || 'Offline Customer',
            customer_name: customerName || 'Offline Customer',
            contact_phone: contactPhone,
            customer_mobile: contactPhone,
            notes: notesText ? `[Offline Referral] ${notesText}` : '[Offline Referral] Direct offline referral',
            updated_at: new Date().toISOString()
          };
          if (updatedReceiverId) {
            refUpdate.from_user_id = updatedReceiverId;
            refUpdate.sender_id = updatedReceiverId;
          }
          await supabase.from('referrals').update(refUpdate).eq('id', linkedRefId);
        }

        invalidateDocsCache('thank_you_slips');
        invalidateDocsCache('referrals');
        showSuccess('Thank You Slip updated successfully!');
        window.dispatchEvent(new CustomEvent('slips-updated'));
        window.dispatchEvent(new CustomEvent('referrals-updated'));
        window.dispatchEvent(new CustomEvent('dashboard-refresh'));

        if (onSuccess) onSuccess();
        onClose();
        return;
      }
      let targetReferrerId = '';
      let effectiveReferralId = '';
      let customerName = formData.customerName?.trim() || '';
      let contactPhone = formData.contactPhone?.trim() || '';
      let businessRequirement = formData.businessRequirement?.trim() || '';

      if (isOffline) {
        targetReferrerId = String(offlineMemberId);
        if (idsMatch(targetReferrerId, currentAuthId)) {
          throw new Error('You cannot submit a Thank You Slip for yourself.');
        }
        customerName = customerName || 'Offline Customer';
        businessRequirement = businessRequirement || 'Offline Referral';

        // 1. Create offline referral record in database
        const offlineRefPayload = {
          from_user_id: targetReferrerId,
          sender_id: targetReferrerId,
          to_user_id: currentAuthId,
          receiver_id: currentAuthId,
          contact_name: customerName,
          customer_name: customerName,
          contact_phone: contactPhone,
          customer_mobile: contactPhone,
          requirement: 'Offline Referral',
          business_requirement: 'Offline Referral',
          notes: formData.notes?.trim() ? `[Offline Referral] ${formData.notes.trim()}` : '[Offline Referral] Direct offline referral',
          status: 'Offline',
          chapter_id: effectiveSender.chapter_id || (effectiveSender as any).chapterId || profile?.chapter_id || null,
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
        effectiveReferralId = String(formData.referralId);
        targetReferrerId = String(formData.senderId || '');

        if (targetReferrerId && idsMatch(targetReferrerId, currentAuthId)) {
          throw new Error('You cannot submit a Thank You Slip for yourself.');
        }

        // Prevent duplicate Thank You Slip for the same referral
        const { data: existingSlips } = await supabase
          .from('thank_you_slips')
          .select('id')
          .eq('referral_id', effectiveReferralId)
          .limit(1);

        if (existingSlips && existingSlips.length > 0) {
          throw new Error('A Thank You Slip has already been submitted for this referral.');
        }
      }

      const cleanDbPayload = {
        referral_id: effectiveReferralId,
        sender_id: currentAuthId,
        receiver_id: targetReferrerId || null,
        submitted_by: currentAuthId,
        from_user_id: currentAuthId,
        to_user_id: targetReferrerId || null,
        contact_name: customerName,
        customer_name: customerName,
        contact_phone: contactPhone,
        business_requirement: businessRequirement,
        business_value: Number(formData.businessValue),
        amount: Number(formData.businessValue),
        chapter_id: effectiveSender?.chapter_id || (effectiveSender as any)?.chapterId || profile?.chapter_id || null,
        notes: formData.notes ? formData.notes.trim() : '',
        thank_you_message: formData.notes ? formData.notes.trim() : '',
        created_at: new Date().toISOString()
      };

      const { error: directSlipErr } = await supabase
        .from('thank_you_slips')
        .insert([cleanDbPayload]);

      if (directSlipErr) {
        if (directSlipErr.code === '23505' || directSlipErr.message?.toLowerCase().includes('unique') || directSlipErr.message?.toLowerCase().includes('duplicate')) {
          throw new Error('A Thank You Slip has already been submitted for this referral.');
        }
        throw directSlipErr;
      }

      if (!isOffline && formData.referralId) {
        // Update referral status to Completed
        const { error: refUpdateErr } = await supabase
          .from('referrals')
          .update({
            status: 'Completed',
            updated_at: new Date().toISOString()
          })
          .eq('id', formData.referralId);
        if (refUpdateErr) {
          console.warn('Warning updating referral status:', refUpdateErr);
        }
      }

      // Send notification to referrer
      if (targetReferrerId) {
        try {
          const senderDisplayName = effectiveSender?.name || effectiveSender?.displayName || effectiveSender?.full_name || 'a member';
          await notificationService.sendNotification({
            userId: targetReferrerId,
            role: 'MEMBER',
            type: 'THANKYOU',
            title: isOffline ? 'Thank You Slip Received (Offline Referral)' : 'Thank You Slip Received',
            message: `You received a Thank You Slip of ₹${Number(formData.businessValue).toLocaleString('en-IN')} from ${senderDisplayName}.`,
            relatedUserId: currentAuthId,
            link: '/activity'
          });
        } catch (nErr) {
          console.warn('Thank you slip notification notice:', nErr);
        }
      }

      invalidateDocsCache('thank_you_slips');
      invalidateDocsCache('referrals');
      showSuccess('Thank You Slip submitted successfully!');
      window.dispatchEvent(new CustomEvent('slips-updated'));
      window.dispatchEvent(new CustomEvent('referrals-updated'));
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));

      setFormData({
        referralId: '',
        customerName: '',
        contactPhone: '',
        businessRequirement: '',
        senderName: '',
        senderId: '',
        referralDate: '',
        businessValue: '',
        notes: ''
      });
      setIsOffline(false);
      setOfflineMemberId('');

      if (onSuccess) onSuccess();
      onClose();
    } catch (err: any) {
      console.error('Submit slip error:', err);
      const errMsg = err?.message || 'Failed to submit thank you slip. Please try again.';
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const eligibleMembersList = useMemo<NormalizedMemberOption[]>(() => {
    const normalizedSelfId = String(effectiveSenderId || '').trim().toLowerCase();
    return allUsersList
      .filter((u) => {
        if (u.deleted === true || u.deleted === 'true' || String(u.status || '').toUpperCase() === 'DELETED' || String(u.membership_status || u.membershipStatus || '').toUpperCase() === 'DELETED') {
          return false;
        }
        const uId = String(u.uid || u.id || '').trim().toLowerCase();
        return Boolean(uId) && uId !== normalizedSelfId && !isExcludedAdminMember(u);
      })
      .map((u) => normalizeMemberOption(u, chapterMap, categoryMap))
      .filter((m): m is NormalizedMemberOption => Boolean(m))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }));
  }, [allUsersList, effectiveSenderId, chapterMap, categoryMap]);

  const effectiveUserChapterId = String(
    effectiveSender?.chapter_id || (effectiveSender as any)?.chapterId || profile?.chapter_id || (profile as any)?.chapterId || ''
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!isSubmitting) onClose();
      }}
      title={
        isEditMode
          ? "Edit Thank You Slip"
          : senderUser
            ? `Submit Thank You Slip (On Behalf of Member)`
            : "Submit Thank You Slip"
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {senderUser && (
          <div className="p-3.5 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-primary/20 flex items-center justify-center shrink-0 text-primary font-bold text-xs">
                TYS
              </div>
              <div className="min-w-0">
                <p className="text-[10px] uppercase font-bold text-neutral-400 tracking-wider">
                  Sender (On Behalf of Member)
                </p>
                <p className="text-sm font-bold text-white truncate">
                  {senderUser.name || senderUser.displayName || senderUser.full_name || 'Member'}
                </p>
              </div>
            </div>
            {senderUser.chapter_name || senderUser.chapterName ? (
              <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-white/5 border border-white/10 text-neutral-300 shrink-0">
                {senderUser.chapter_name || senderUser.chapterName}
              </span>
            ) : null}
          </div>
        )}

        {error && (
          <div className="p-4 bg-red-500/10 border border-red-500/20 text-red-400 rounded-xl text-xs font-semibold flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Referral Selection (hidden when editing an existing slip) */}
        {!isEditMode && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider">
              Select Converted Referral {!isOffline && <span className="text-red-400">*</span>}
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
                      senderId: '',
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
              "w-full px-3.5 py-3 rounded-xl border transition-all text-sm font-medium",
              isOffline
                ? "border-white/5 bg-[#111827]/60 text-neutral-500 cursor-not-allowed"
                : "border-white/10 bg-[#151C2E] text-white focus:ring-2 focus:ring-primary outline-none"
            )}
          >
            <option value="" className="bg-[#111827]">
              {isOffline ? "Offline Referral selected (no referral required)" : "Choose an eligible converted referral..."}
            </option>
            {!isOffline && referrals.map((r) => {
              const dateStr = r.createdAt ? format(new Date(r.createdAt), 'dd MMM yyyy') : '';
              return (
                <option key={r.id} value={r.id} className="bg-[#111827]">
                  {r.contactName} - {r.requirement || 'Requirement'} {dateStr ? `(${dateStr})` : ''} [From: {r.senderName}]
                </option>
              );
            })}
          </select>
          {!isOffline && (
            <p className="text-[11px] text-neutral-400">
              {senderUser
                ? `Only referrals received by ${senderUser.name || 'this member'} that haven't received a slip will appear here.`
                : "Only referrals received by you that haven't received a slip will appear here."}
            </p>
          )}
        </div>
        )}

        {/* Offline Referral Inputs */}
        {isOffline && (
          <div className="p-4 rounded-xl bg-[#151C2E]/90 border border-primary/20 space-y-3">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-primary animate-pulse" />
              <p className="text-[11px] font-bold text-primary uppercase tracking-wider">
                Offline Referral Details
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2 space-y-1">
                <label className="text-neutral-400 block text-[10px] uppercase font-semibold">
                  Referral Given By (Member) <span className="text-red-400">*</span>
                </label>
                <OfflineReferralMemberSelect
                  members={eligibleMembersList}
                  value={offlineMemberId}
                  userChapterId={effectiveUserChapterId}
                  onChange={(mId, memberObj) => {
                    setOfflineMemberId(mId);
                    const mName = memberObj?.displayName || 'Member';
                    setFormData(prev => ({
                      ...prev,
                      senderName: mName,
                      senderId: mId
                    }));
                  }}
                />
              </div>

              <div className="space-y-1">
                <label className="text-neutral-400 block text-[10px] uppercase font-semibold">Customer Name</label>
                <input
                  type="text"
                  value={formData.customerName}
                  onChange={(e) => setFormData({ ...formData, customerName: e.target.value })}
                  placeholder="e.g. Client Name"
                  className="w-full px-3 py-2 rounded-lg border border-white/10 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-1">
                <label className="text-neutral-400 block text-[10px] uppercase font-semibold">Customer Mobile</label>
                <div className="relative">
                  <input
                    type="tel"
                    value={formData.contactPhone}
                    onChange={(e) => setFormData({ ...formData, contactPhone: e.target.value })}
                    placeholder="e.g. +91 98765 43210"
                    className="w-full px-3 py-2 rounded-lg border border-white/10 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                  />
                </div>
              </div>

              <div className="sm:col-span-2 space-y-1">
                <label className="text-neutral-400 block text-[10px] uppercase font-semibold">Business Requirement</label>
                <input
                  type="text"
                  value={formData.businessRequirement}
                  onChange={(e) => setFormData({ ...formData, businessRequirement: e.target.value })}
                  placeholder="e.g. Offline Client Project"
                  className="w-full px-3 py-2 rounded-lg border border-white/10 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                />
              </div>
            </div>
          </div>
        )}

        {/* Editable details (Normal Edit Mode) */}
        {!isOffline && formData.referralId && (
          <div className="p-3.5 rounded-xl bg-[#151C2E]/80 border border-white/10 space-y-3">
            <p className="text-[11px] font-bold text-primary uppercase tracking-wider">
              Referral Information
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-neutral-400 block text-[10px] uppercase font-semibold">Given By (Thank You Slip)</span>
                <span className="text-white font-bold">
                  {String(effectiveSender?.name || (effectiveSender as any)?.full_name || (effectiveSender as any)?.displayName || 'Unavailable Member')}
                </span>
              </div>
              <div>
                <span className="text-neutral-400 block text-[10px] uppercase font-semibold">Received By (Referred By)</span>
                <span className="text-white font-bold">{formData.senderName || 'Unavailable Member'}</span>
              </div>
              <div className="sm:col-span-2">
                <span className="text-neutral-400 block text-[10px] uppercase font-semibold">
                  {isEditMode ? 'Slip Date' : 'Referral Date'}
                </span>
                <span className="text-neutral-300 font-medium">{formData.referralDate || 'N/A'}</span>
              </div>
              {isEditMode ? (
                <>
                  <div className="space-y-1">
                    <label className="text-neutral-400 block text-[10px] uppercase font-semibold">Customer Name</label>
                    <input
                      type="text"
                      value={formData.customerName}
                      onChange={(e) => setFormData({ ...formData, customerName: e.target.value })}
                      placeholder="Customer Name"
                      className="w-full px-3 py-2 rounded-lg border border-white/10 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-neutral-400 block text-[10px] uppercase font-semibold">Customer Mobile</label>
                    <input
                      type="tel"
                      value={formData.contactPhone}
                      onChange={(e) => setFormData({ ...formData, contactPhone: e.target.value })}
                      placeholder="Customer Mobile"
                      className="w-full px-3 py-2 rounded-lg border border-white/10 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                    />
                  </div>
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-neutral-400 block text-[10px] uppercase font-semibold">Business Requirement</label>
                    <input
                      type="text"
                      value={formData.businessRequirement}
                      onChange={(e) => setFormData({ ...formData, businessRequirement: e.target.value })}
                      placeholder="Business Requirement"
                      className="w-full px-3 py-2 rounded-lg border border-white/10 bg-[#111827] text-white text-xs outline-none focus:border-primary"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <span className="text-neutral-400 block text-[10px] uppercase font-semibold">Customer Name</span>
                    <span className="text-white font-bold">{formData.customerName || 'N/A'}</span>
                  </div>
                  <div>
                    <span className="text-neutral-400 block text-[10px] uppercase font-semibold">Requirement</span>
                    <span className="text-neutral-300 font-medium">{formData.businessRequirement || 'N/A'}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Transaction Value */}
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider">
            Transaction Value (₹) <span className="text-red-400">*</span>
          </label>
          <div className="relative">
            <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400">
              <IndianRupee size={16} />
            </div>
            <input
              required
              type="number"
              min="1"
              step="any"
              value={formData.businessValue}
              onChange={(e) => setFormData({ ...formData, businessValue: e.target.value })}
              placeholder="e.g. 50000"
              className="w-full pl-9 pr-4 py-3 rounded-xl border border-white/10 bg-[#151C2E] text-white focus:ring-2 focus:ring-primary outline-none text-sm font-semibold"
            />
          </div>
        </div>

        {/* Thank You Note */}
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider">
            Thank You Message (Optional)
          </label>
          <textarea
            value={formData.notes}
            onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
            placeholder="Write a brief thank you note to the referrer..."
            rows={3}
            className="w-full px-3.5 py-3 rounded-xl border border-white/10 bg-[#151C2E] text-white placeholder-neutral-500 focus:ring-2 focus:ring-primary outline-none resize-none text-sm"
          />
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3.5 bg-primary text-white rounded-xl font-bold uppercase tracking-wider text-xs hover:bg-primary/90 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shadow-lg shadow-primary/25 flex items-center justify-center gap-2"
          >
            {isSubmitting ? (
              <>
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                <span>{isEditMode ? 'Saving Changes...' : 'Submitting Slip...'}</span>
              </>
            ) : (
              isEditMode ? 'Save Changes' : 'Submit Thank You Slip'
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
