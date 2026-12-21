import { Avatar } from '../components/Avatar';
import React, { useState, useEffect } from 'react';
import { db, updateMemberPositionDirectly, invalidateDocsCache } from '../lib/database';
import { collection, query, where, getDocs, doc, addDoc, onSnapshot } from '../lib/database';
import { UserProfile, ChapterPosition, Chapter } from '../types';
import { useAuth } from '../hooks/useAuth';
import { cn, getMemberPositionKey } from '../lib/utils';
import { Search, User, Phone, PhoneCall, Mail, Clock, ArrowRight, ChevronDown } from 'lucide-react';
import { isValid } from 'date-fns';
import { safeFormat as format } from '../utils/dateUtils';
import { supabase } from '../lib/supabaseClient';
import { showError, showSuccess, scrollToError } from '../services/toastService';
import { fetchWithTimeout, invalidateDirectoryCache } from '../utils/directoryCache';

const POSITIONS: { key: ChapterPosition; label: string }[] = [
  { key: 'member', label: 'Member' },
  { key: 'president', label: 'President' },
  { key: 'vice_president', label: 'Vice President' },
  { key: 'treasurer', label: 'Treasurer' },
  { key: 'chapter_admin', label: 'Chapter Admin' },
];

export function Positions() {
  const { profile } = useAuth();
  const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
  
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [selectedChapterId, setSelectedChapterId] = useState<string>('');
  
  const [members, setMembers] = useState<UserProfile[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

    // Load chapters
  useEffect(() => {
    const fetchChapters = () => {
      if (isMasterAdmin) {
        const allChaptersQuery = query(collection(db, 'chapters'));
        getDocs(allChaptersQuery).then((snap: any) => {
          setChapters((snap?.docs || []).map((d: any) => ({ id: d.id, ...d.data() } as Chapter)));
        }).catch(err => {
          console.warn("Positions load all chapters notice:", err);
        });
      } else if (profile?.uid || profile?.id) {
        const myChapId = profile?.chapter_id || (profile as any)?.chapterId;
        const myCandidateIds = new Set([profile.uid, profile.id].filter(Boolean).map(String));
        const allChaptersQuery = query(collection(db, 'chapters'));
        getDocs(allChaptersQuery).then((snap: any) => {
          const allChaps = (snap?.docs || []).map((d: any) => ({ id: d.id, ...d.data() } as any));
          const found = allChaps.filter((c: any) =>
            (myChapId && String(c.id) === String(myChapId)) ||
            myCandidateIds.has(String(c.chapter_admin_id || '')) ||
            myCandidateIds.has(String(c.president_id || '')) ||
            myCandidateIds.has(String(c.vice_president_id || '')) ||
            myCandidateIds.has(String(c.treasurer_id || ''))
          ) as Chapter[];
          setChapters(found);
          if (found.length > 0 && !selectedChapterId) {
            setSelectedChapterId(found[0].id);
          }
        }).catch(err => {
          console.warn("Positions load my chapter notice:", err);
        });
      }
    };
    fetchChapters();
    
    const handleRefresh = () => fetchChapters();
    window.addEventListener('dashboard-refresh', handleRefresh);
    return () => window.removeEventListener('dashboard-refresh', handleRefresh);
  }, [isMasterAdmin, profile?.uid, profile?.id, profile?.chapter_id]);

  // Load members of selected chapter
  useEffect(() => {
    if (!selectedChapterId) {
      setMembers([]);
      setHistory([]);
      return;
    }

    setLoading(true);
    
    // Subscribe to members
    const qMembers = query(collection(db, 'users'), where('chapter_id', '==', selectedChapterId));
    const unsub1 = onSnapshot(qMembers, (snap) => {
      setMembers((snap?.docs || []).map(d => {
        const data = d.data();
        const uId = d.id || data.id || data.uid;
        return { ...data, id: uId, uid: uId } as UserProfile;
      }));
      setLoading(false);
    });

    // Subscribe to history
    const qHistory = query(collection(db, 'position_history'), where('chapter_id', '==', selectedChapterId));
    const unsubHistory = onSnapshot(qHistory, (snap) => {
      const hist = (snap?.docs || []).map(d => ({ id: d.id, ...d.data() } as any));
      hist.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      setHistory(hist);
    });

    return () => {
      unsub1();
      unsubHistory();
    };
  }, [selectedChapterId]);

  const handleAssignPosition = async (userId: string, newPosition: ChapterPosition) => {
    if (!isMasterAdmin) {
      const msg = "Only the Master Admin can assign or change positions.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    if (!selectedChapterId || !profile) {
      const msg = "Please select a chapter first.";
      setError(msg);
      showError(msg);
      scrollToError();
      return;
    }

    setUpdatingId(userId);
    setError(null);

    try {
      const updatePromise = (async () => {
        let success = false;
        
        try {
          const { data: sessionResult } = await supabase.auth.getSession();
          const token = sessionResult?.session?.access_token;

          const res = await fetchWithTimeout('/api/admin/update-position', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'Authorization': `Bearer ${token}` } : {})
            },
            body: JSON.stringify({
              targetUserId: userId,
              newPosition: newPosition,
              chapterId: selectedChapterId,
              callerId: profile.id || profile.uid
            })
          }, 8_000);

          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const data = await res.json();
            if (data.success) {
              success = true;
            } else {
              throw new Error(data.error || 'Failed to update position via API');
            }
          }
        } catch (err: any) {
          console.warn("API fetch failed or returned error, trying direct database update:", err);
        }

        if (!success) {
          // Direct Supabase update fallback
          await updateMemberPositionDirectly(
            userId,
            newPosition,
            selectedChapterId,
            profile.id || profile.uid
          );
        }
      })();

      // Prevent infinite loading with a timeout
      await Promise.race([
        updatePromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Update request timed out after 10 seconds')), 10000))
      ]);

      invalidateDocsCache('users');
      invalidateDocsCache('chapters');
      invalidateDirectoryCache();
      showSuccess('Position updated successfully.');
      // Trigger realtime updates across all pages
      window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      window.dispatchEvent(new CustomEvent('users-updated'));
    } catch (error: any) {
      console.error("Error updating position:", error);
      const errMsg = error.message || "Failed to update position. Please try again.";
      setError(errMsg);
      showError(errMsg);
      scrollToError();
    } finally {
      setUpdatingId(null);
    }
  };

  const filteredMembers = members.filter(m => {
    if (m.deleted === true || m.deleted === 'true' || m.status === 'DELETED' || m.membershipStatus === 'DELETED') return false;
    return (
      (m.name || m.displayName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (m.category || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (m.businessName || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (m.email || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      (m.phone || '').toLowerCase().includes(searchTerm.toLowerCase())
    );
  });

  return (
    <div className="space-y-6">
      <div className="bg-[#161B22] border border-white/[0.08] rounded-[20px] shadow-[0_15px_40px_rgba(0,0,0,0.35)] p-6 space-y-6">
        
        {/* Top Filters */}
        <div className="flex flex-col sm:flex-row gap-4">
          {error && (
            <div className="w-full bg-red-500/10 border border-red-500/20 text-red-400 p-3 rounded-xl text-sm font-semibold flex items-center justify-between">
              <span>{error}</span>
              <button onClick={() => setError(null)} className="text-red-400 hover:text-red-300">×</button>
            </div>
          )}
          {isMasterAdmin && (
            <div className="flex-1">
              <label className="text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px] ml-1 mb-2 block">Select Chapter</label>
              <div className="relative">
                <select
                  value={selectedChapterId}
                  onChange={(e) => setSelectedChapterId(e.target.value)}
                  className={`w-full h-[50px] px-4 bg-[#0F172A] border border-white/10 rounded-[14px] focus:bg-[#0F172A] focus:border-primary focus:shadow-[0_0_0_3px_rgba(239,68,68,0.18)] outline-none transition-all text-sm font-semibold cursor-pointer appearance-none ${selectedChapterId ? 'text-white' : 'text-gray-400'}`}
                >
                  <option value="" className="bg-[#161B22] text-gray-400">Choose a Chapter...</option>
                  {chapters.map(chapter => (
                    <option key={chapter.id} value={chapter.id} className="bg-[#161B22] text-white">{chapter.chapter_name || (chapter as any).chapterName}</option>
                  ))}
                </select>
                <ChevronDown className="absolute right-4 top-1/2 -translate-y-1/2 text-white/50 pointer-events-none" size={16} />
              </div>
            </div>
          )}
          
          <div className="flex-1">
            <label className="text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px] ml-1 mb-2 block">Search Member</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 group-hover:text-primary transition-colors" size={16} />
              <input
                type="text"
                placeholder="Search by name or email..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full h-[50px] pl-10 pr-4 bg-[#0F172A] border border-white/10 rounded-[14px] focus:bg-[#0F172A] focus:border-primary focus:shadow-[0_0_0_3px_rgba(239,68,68,0.18)] outline-none text-white placeholder-white/50 text-sm transition-all"
              />
            </div>
          </div>
        </div>

        {/* Table */}
        {!selectedChapterId ? (
          <div className="py-12 text-center text-neutral-500">
            {isMasterAdmin ? "Select a chapter to view members." : "Loading..."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[800px]">
              <thead>
                <tr className="bg-[#0F172A] border-b border-white/[0.06]">
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px] w-12">Profile</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Member Name</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Email</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Phone</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Current Position</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Assign Position</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredMembers.map(member => {
                  const currentPos = getMemberPositionKey(member);

                  return (
                    <tr key={member.uid} className="hover:bg-white/5 even:bg-white/[0.02] border-b border-white/[0.06] transition-colors">
                      <td className="p-4">
                        <Avatar src={member.photoURL} name={member.name} size="w-10 h-10" className="border border-white/10" fallbackClassName="border border-white/10" />
                      </td>
                      <td className="p-4">
                        <div className="font-bold text-white text-sm">{member.name || member.displayName}</div>
                        <div className="text-xs text-neutral-400">Category: {member.category || member.businessName || 'No Category'}</div>
                      </td>
                      <td className="p-4">
                        <div className="flex items-center gap-1.5 text-sm text-neutral-400">
                          <Mail size={14} className="text-neutral-500" />
                          {member.email || 'N/A'}
                        </div>
                      </td>
                      <td className="p-4">
                        <div className="flex items-center gap-2 text-sm text-neutral-400">
                          <div className="flex items-center gap-1.5">
                            <Phone size={14} className="text-neutral-500" />
                            {member.phone || 'N/A'}
                          </div>
                          {member.phone && (
                            <a href={`tel:${member.phone}`} className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center hover:bg-primary hover:text-white transition-colors">
                              <PhoneCall size={12} />
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="p-4">
                        <span className={cn(
                          "inline-flex items-center px-2.5 py-1 rounded-md text-[10px] font-bold uppercase tracking-[0.5px]",
                          currentPos === 'member' ? "bg-[#0F172A] text-neutral-400 border border-white/10" : "bg-primary/10 text-primary border border-primary/20"
                        )}>
                          {currentPos === 'chapter_admin' ? 'CHAPTER ADMIN' : currentPos.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="p-4">
                        <div className="flex items-center gap-2">
                          <select
                            value={currentPos}
                            onChange={(e) => handleAssignPosition(member.uid || member.id, e.target.value as ChapterPosition)}
                            disabled={!isMasterAdmin || updatingId === (member.uid || member.id)}
                            className="h-9 px-3 bg-[#0F172A] border border-white/10 rounded-lg focus:border-primary outline-none text-xs font-semibold text-white cursor-pointer disabled:opacity-50 min-w-[140px] appearance-none transition-colors"
                          >
                            {POSITIONS.map(pos => {
                              if (!isMasterAdmin && pos.key === 'chapter_admin' && currentPos !== 'chapter_admin') {
                                return null;
                              }
                              return (
                                <option key={pos.key} value={pos.key} className="bg-[#161B22] text-white">{pos.label}</option>
                              );
                            })}
                          </select>
                          {updatingId === (member.uid || member.id) && (
                            <div className="w-4 h-4 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredMembers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-neutral-500">
                      No members found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedChapterId && (
        <div className="bg-[#161B22] border border-white/[0.08] rounded-[20px] shadow-[0_15px_40px_rgba(0,0,0,0.35)] p-6 space-y-6 mt-8">
          <div className="flex items-center gap-2 mb-4 border-b border-white/[0.08] pb-4">
            <Clock size={20} className="text-primary" />
            <h2 className="text-lg font-bold text-white uppercase tracking-[0.5px]">Position History</h2>
          </div>
          
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[700px]">
              <thead>
                <tr className="bg-[#0F172A] border-b border-white/[0.06]">
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Date</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Changed By</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Member</th>
                  <th className="p-4 text-xs font-semibold text-[#E5E7EB] uppercase tracking-[0.5px]">Change</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {history.map(item => (
                  <tr key={item.id} className="hover:bg-white/5 even:bg-white/[0.02] border-b border-white/[0.06] transition-colors">
                    <td className="p-4 text-sm text-neutral-400 whitespace-nowrap">
                      {format(item.date, 'dd MMM yyyy, h:mm a')}
                    </td>
                    <td className="p-4 text-sm font-medium text-white">
                      {item.changedByName}
                    </td>
                    <td className="p-4 text-sm font-medium text-white">
                      {item.memberName}
                    </td>
                    <td className="p-4">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-neutral-400 bg-[#0F172A] border border-white/10 px-2 py-0.5 rounded capitalize">
                          {item.oldPosition.replace('_', ' ')}
                        </span>
                        <ArrowRight size={14} className="text-neutral-500" />
                        <span className="text-xs font-bold text-primary bg-primary/10 border border-primary/20 px-2 py-0.5 rounded capitalize">
                          {item.newPosition.replace('_', ' ')}
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
                {history.length === 0 && (
                  <tr>
                    <td colSpan={4} className="p-8 text-center text-neutral-500">
                      No history recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
