import React, { useState, useEffect, useMemo } from 'react';
import {  collection, query, onSnapshot, getDocs, doc, getDoc  } from '../lib/database';
import { db } from '../lib/database';
import { Testimonial, UserProfile } from '../types';
import { isValid } from 'date-fns';
import { safeFormat as format } from '../utils/dateUtils';
import { Star } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { getCleanFullName } from '../utils/authUtils';
import { ReportExportMenu } from '../components/ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';
import { deduplicateById, isDeletedOrArchivedUser } from '../utils/referralAnalytics';

export function TestimonialReports() {
  const [testimonials, setTestimonials] = useState<Testimonial[]>([]);
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<Record<string, UserProfile>>({});
  const [chaptersMap, setChaptersMap] = useState<Record<string, string>>({});
  const { profile } = useAuth();
  const isMasterAdmin = profile?.role === 'MASTER_ADMIN';
  const userChapterId = String(profile?.chapter_id || (profile as any)?.chapterId || '').trim();

  useEffect(() => {
    // Fetch members & chapters for lookup
    const fetchMembersAndChapters = async () => {
      const [snapshot, chaptersSnap] = await Promise.all([
        getDocs(query(collection(db, 'users'))),
        getDocs(query(collection(db, 'chapters')))
      ]);

      const chapMap: Record<string, string> = {};
      chaptersSnap.forEach(docSnap => {
        const c = docSnap.data() as any;
        const cName = c.chapter_name || c.name || '';
        if (cName) {
          chapMap[docSnap.id.toLowerCase()] = cName;
          if (c.id) chapMap[String(c.id).toLowerCase()] = cName;
        }
      });
      setChaptersMap(chapMap);

      const membersMap: Record<string, UserProfile> = {};
      snapshot.forEach(docSnap => {
        const u = docSnap.data() as UserProfile;
        if (isDeletedOrArchivedUser(u)) {
          return;
        }
        membersMap[docSnap.id.toLowerCase()] = u;
        if (u.uid) membersMap[String(u.uid).toLowerCase()] = u;
        if ((u as any).id) membersMap[String((u as any).id).toLowerCase()] = u;
      });
      setMembers(membersMap);
    };

    fetchMembersAndChapters();

    const testimonialsQuery = query(collection(db, 'testimonials'));
    const unsubscribe = onSnapshot(testimonialsQuery, (snapshot) => {
      const ts = (snapshot?.docs || []).map(docSnap => ({
        id: docSnap.id,
        ...docSnap.data()
      } as Testimonial));
      setTestimonials(deduplicateById(ts));
      setLoading(false);
    });

    return () => unsubscribe();
  }, []);

  const getMember = (id: string) => {
    if (!id) return undefined;
    return members[id.trim().toLowerCase()];
  };

  const resolveChapterName = (t: any, authorObj?: UserProfile, receiverObj?: UserProfile) => {
    const cId = String(t.chapter_id || t.chapterId || receiverObj?.chapter_id || (receiverObj as any)?.chapterId || authorObj?.chapter_id || (authorObj as any)?.chapterId || '').trim().toLowerCase();
    if (cId && chaptersMap[cId]) return chaptersMap[cId];
    return (receiverObj as any)?.chapterName || (receiverObj as any)?.chapter_name || (authorObj as any)?.chapterName || (authorObj as any)?.chapter_name || 'N/A';
  };

  const scopedTestimonials = useMemo(() => {
    const deduped = deduplicateById(testimonials);
    if (isMasterAdmin || !userChapterId) return deduped;
    const targetChap = userChapterId.toLowerCase();
    return deduped.filter((t: any) => {
      const tChap = String(t.chapter_id || t.chapterId || '').trim().toLowerCase();
      if (tChap) return tChap === targetChap;
      const authId = String(t.authorMemberId || t.author_id || t.sender_id || t.from_user_id || t.fromUserId || t.giver_id || '').trim();
      const recId = String(t.receiverMemberId || t.receiver_id || t.recipient_id || t.to_user_id || t.toUserId || '').trim();
      return (
        String(getMember(authId)?.chapter_id || '').trim().toLowerCase() === targetChap ||
        String(getMember(recId)?.chapter_id || '').trim().toLowerCase() === targetChap
      );
    });
  }, [testimonials, isMasterAdmin, userChapterId, members]);

  if (loading) {
    return <div className="p-8 text-center text-neutral-500">Loading reports...</div>;
  }

  const buildTestimonialsExportPayload = (): ReportExportPayload => ({
    title: 'Testimonials Report',
    subtitle: isMasterAdmin ? 'All Chapters Testimonials' : 'Chapter Testimonials Summary',
    fileName: 'testimonials_report',
    generatedBy: profile?.name || 'Admin',
    orientation: 'landscape',
    summary: [{ label: 'Total Testimonials', value: scopedTestimonials.length }],
    sections: [
      {
        title: 'Testimonials',
        columns: [
          { key: 'id', header: 'Testimonial ID' },
          { key: 'date', header: 'Date' },
          { key: 'givenBy', header: 'Given By' },
          { key: 'receivedBy', header: 'Received By' },
          { key: 'chapter', header: 'Chapter' },
          { key: 'rating', header: 'Rating', align: 'center' },
          { key: 'status', header: 'Status', align: 'center' },
          { key: 'testimonial', header: 'Testimonial' },
        ],
        rows: scopedTestimonials.map((t: any) => {
          const authId = String(t.authorMemberId || t.author_id || t.sender_id || t.from_user_id || t.fromUserId || t.giver_id || '');
          const recId = String(t.receiverMemberId || t.receiver_id || t.recipient_id || t.to_user_id || t.toUserId || '');
          const authorObj = getMember(authId);
          const receiverObj = getMember(recId);
          const author = getCleanFullName(authorObj?.name) || 'Unknown';
          const receiver = getCleanFullName(receiverObj?.name) || 'Unknown';
          const chapter = resolveChapterName(t, authorObj, receiverObj);
          return {
            id: t.id || '',
            date: format(t.createdAt || t.created_at, 'dd MMM yyyy'),
            givenBy: author,
            receivedBy: receiver,
            chapter,
            rating: Number(t.rating || 5),
            status: t.status || 'PENDING',
            testimonial: t.testimonial || '',
          };
        }),
        emptyMessage: 'No testimonials found.',
      },
    ],
  });

  return (
    <div className="space-y-6">
      <div className="bg-white p-6 rounded-[24px] shadow-sm border border-neutral-200">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <h2 className="text-xl font-bold text-neutral-900 mb-1">Testimonials Report</h2>
            <p className="text-sm text-neutral-500">Read-only view of all testimonials across chapters.</p>
          </div>
          <ReportExportMenu
            getPayload={buildTestimonialsExportPayload}
            variant="light"
            label="Export Report"
            size="md"
          />
        </div>
        
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left border-collapse min-w-[1000px]">
            <thead>
              <tr className="bg-neutral-50 border-b border-neutral-200">
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Testimonial ID</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Date</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Given By</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Received By</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Chapter</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Rating</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Status</th>
                <th className="p-4 text-xs font-semibold text-neutral-600 uppercase tracking-wider">Testimonial</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {scopedTestimonials.map((t: any) => {
                const authId = String(t.authorMemberId || t.author_id || t.sender_id || t.from_user_id || t.fromUserId || t.giver_id || '');
                const recId = String(t.receiverMemberId || t.receiver_id || t.recipient_id || t.to_user_id || t.toUserId || '');
                const authorObj = getMember(authId);
                const receiverObj = getMember(recId);
                const author = getCleanFullName(authorObj?.name) || 'Unknown';
                const receiver = getCleanFullName(receiverObj?.name) || 'Unknown';
                const chapter = resolveChapterName(t, authorObj, receiverObj);
                
                return (
                  <tr key={t.id} className="hover:bg-neutral-50/50 transition-colors">
                    <td className="p-4 text-xs font-mono text-neutral-500 truncate max-w-[100px]">{t.id}</td>
                    <td className="p-4 text-sm text-neutral-900 whitespace-nowrap">
                      {format(t.createdAt || t.created_at, 'dd MMM yyyy')}
                    </td>
                    <td className="p-4 text-sm font-medium text-neutral-900">{author}</td>
                    <td className="p-4 text-sm font-medium text-neutral-900">{receiver}</td>
                    <td className="p-4 text-sm text-neutral-600">{chapter}</td>
                    <td className="p-4">
                      <div className="flex items-center gap-1 text-amber-400">
                        <Star size={14} className="fill-current" />
                        <span className="text-sm font-bold text-neutral-900 ml-1">{t.rating}</span>
                      </div>
                    </td>
                    <td className="p-4">
                      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium uppercase tracking-wider ${
                        t.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' :
                        t.status === 'REJECTED' ? 'bg-red-100 text-red-800' :
                        'bg-amber-100 text-amber-800'
                      }`}>
                        {t.status || 'PENDING'}
                      </span>
                    </td>
                    <td className="p-4 text-sm text-neutral-600 max-w-xs truncate" title={t.testimonial}>
                      {t.testimonial}
                    </td>
                  </tr>
                );
              })}
              {scopedTestimonials.length === 0 && (
                <tr>
                  <td colSpan={8} className="p-8 text-center text-neutral-500">
                    No testimonials found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
