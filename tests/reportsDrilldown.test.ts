import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeContributorsWithRecords,
  computeEntireChapterPerformanceWithRecords,
  computeMeetingSummaryWithRecords,
  computeTopPerformanceOfWeekWithRecords,
  computeWeeklyChapterWithRecords,
  ContributorHelpersContext,
  filterAndPaginatePerformanceRecords,
} from '../src/utils/reportsDrilldown';
import { isExcludedAdminMember } from '../src/utils/adminExclusion';
import { getCleanFullName } from '../src/utils/authUtils';
import { isSameMeetingDate } from '../src/utils/recurringMeetingUtils';

const chapters = [
  { id: 'chap-1', name: 'Malleshwaram Chapter', chapter_name: 'Malleshwaram Chapter', chapter_admin_id: 'admin-1' },
  { id: 'chap-2', name: 'Arjuna Chapter', chapter_name: 'Arjuna Chapter', chapter_admin_id: 'admin-2' },
];

const futureEnd = '2099-12-31';
const pastEnd = '2020-01-01';

// u1 has distinct uid vs id to verify canonical ID alias handling
const users: any[] = [
  {
    id: 'row-u1',
    uid: 'uid-u1',
    name: 'Ananya Rao',
    role: 'MEMBER',
    position: 'president',
    chapter_id: 'chap-1',
    business_name: 'Rao Interiors',
    category: 'Interior Design',
    subscription_end: futureEnd,
  },
  {
    id: 'u2',
    uid: 'u2',
    name: 'Vikram Shetty',
    role: 'MEMBER',
    chapter_id: 'chap-1',
    profile_photo: `https://example.com/v.jpg|||${JSON.stringify({
      companyName: 'Shetty Logistics',
      businessCategory: 'Freight & Supply Chain',
    })}`,
    subscription_end: futureEnd,
  },
  {
    id: 'u3',
    uid: 'u3',
    name: 'Inactive Meera',
    role: 'MEMBER',
    chapter_id: 'chap-1',
    business_name: 'Meera Studio',
    category: 'Branding',
    subscription_end: pastEnd,
  },
  {
    id: 'admin-1',
    uid: 'admin-1',
    name: 'Admin Member',
    role: 'CHAPTER_ADMIN',
    chapter_id: 'chap-1',
    business_name: 'SSK Admin',
    category: 'Administration',
    subscription_end: futureEnd,
  },
  {
    id: 'u-chap2',
    uid: 'u-chap2',
    name: 'Arjun Patel',
    role: 'MEMBER',
    chapter_id: 'chap-2',
    business_name: 'Patel Tech',
    category: 'IT Consulting',
    subscription_end: futureEnd,
  },
];

function buildTestContext(loggedInChapterId: string): ContributorHelpersContext {
  const usersByIdMap = new Map<string, any>();
  users.forEach((u) => {
    if (u.id) usersByIdMap.set(String(u.id).trim(), u);
    if (u.uid) usersByIdMap.set(String(u.uid).trim(), u);
  });

  const chaptersByIdMap = new Map<string, any>();
  chapters.forEach((c) => chaptersByIdMap.set(c.id, c));

  const resolveUserChapterId = (u?: any) => String(u?.chapter_id || u?.chapterId || '').trim();
  const resolveMeetingChapterId = (m: any) =>
    String(m?.chapter_id || m?.chapterId || '').trim() ||
    resolveUserChapterId(usersByIdMap.get(String(m?.adminId || m?.admin_id || '').trim()));

  const scopedChapterMembers = users.filter(
    (u) => resolveUserChapterId(u) === loggedInChapterId && !isExcludedAdminMember(u, chapters)
  );
  const scopedChapterMemberIdsSet = new Set<string>();
  scopedChapterMembers.forEach((u) => {
    if (u.id) scopedChapterMemberIdsSet.add(String(u.id).trim());
    if (u.uid) scopedChapterMemberIdsSet.add(String(u.uid).trim());
  });

  return {
    loggedInChapterId,
    loggedInChapterObj: chaptersByIdMap.get(loggedInChapterId),
    chapters,
    usersByIdMap,
    chaptersByIdMap,
    scopedChapterMembers,
    scopedChapterMemberIdsSet,
    resolveUserChapterId,
    resolveMeetingChapterId,
    resolveMemberName: (id?: string | null, fallback: string = 'Member') => {
      const cleanId = String(id || '').trim();
      const u = cleanId ? usersByIdMap.get(cleanId) : undefined;
      return u ? getCleanFullName(u.name || fallback) : fallback;
    },
    isVisitorConfirmedPresent: (g: any, meeting?: any) => {
      if (!g) return false;
      const gStatus = String(g.attendance_status || g.attendanceStatus || g.status || '')
        .trim()
        .toUpperCase();
      if (gStatus === 'PRESENT' || gStatus === 'ATTENDED') return true;
      if (gStatus === 'ABSENT') return false;
      if (meeting?.attendance && typeof meeting.attendance === 'object') {
        const gid = String(g.id || '').trim();
        const mVal = gid ? String(meeting.attendance[gid] || '').trim().toUpperCase() : '';
        return mVal === 'PRESENT' || mVal === 'YES';
      }
      return false;
    },
  };
}

// Reference week window: Mon Oct 12 2026 .. Sun Oct 18 2026 (UTC/IST safe midday timestamps)
const weekStart = new Date('2026-10-12T00:00:00.000Z');
const weekEnd = new Date('2026-10-18T23:59:59.999Z');
const monthStart = new Date('2026-10-01T00:00:00.000Z');
const monthEnd = new Date('2026-10-31T23:59:59.999Z');

const meetings: any[] = [
  {
    id: 'mtg-1',
    title: 'Weekly Chapter Meet #10',
    chapter_id: 'chap-1',
    date: '2026-10-14',
    time: '07:30 AM',
    location: 'Hotel Taj',
    status: 'COMPLETED',
    isCompleted: true,
    attendance: {
      'uid-u1': 'PRESENT',
      u2: 'ABSENT',
      'admin-1': 'PRESENT', // Admin member must be excluded
    },
    amountCollected: {
      'uid-u1': 500,
    },
  },
  {
    id: 'mtg-cancelled',
    title: 'Cancelled Meet',
    chapter_id: 'chap-1',
    date: '2026-10-15',
    status: 'CANCELLED',
    isCancelled: true,
    attendance: { 'uid-u1': 'PRESENT', u2: 'PRESENT' },
  },
  {
    id: 'mtg-chap2',
    title: 'Arjuna Meet',
    chapter_id: 'chap-2',
    date: '2026-10-16',
    status: 'COMPLETED',
    attendance: { 'u-chap2': 'PRESENT' },
  },
];

const guestInvitations: any[] = [
  {
    id: 'guest-1',
    meeting_id: 'mtg-1',
    chapter_id: 'chap-1',
    invited_by_user_id: 'row-u1', // Uses id instead of uid!
    guest_name: 'Kiran Deshmukh',
    guest_phone: '9880011223',
    guest_business: 'Solar EPC',
    attendance_status: 'PRESENT',
  },
  {
    id: 'guest-1', // Duplicate row with same id must be deduplicated
    meeting_id: 'mtg-1',
    chapter_id: 'chap-1',
    invited_by_user_id: 'uid-u1',
    guest_name: 'Kiran Deshmukh',
    guest_phone: '9880011223',
    attendance_status: 'PRESENT',
  },
  {
    id: 'guest-admin',
    meeting_id: 'mtg-1',
    chapter_id: 'chap-1',
    invited_by_user_id: 'admin-1', // Invited by Admin Member -> excluded from Top/Contrib/Global
    guest_name: 'Admin Guest',
    attendance_status: 'PRESENT',
  },
  {
    id: 'guest-cancelled-mtg',
    meeting_id: 'mtg-cancelled',
    chapter_id: 'chap-1',
    invited_by_user_id: 'u2',
    guest_name: 'Cancelled Meet Visitor',
    attendance_status: 'PRESENT',
  },
  {
    id: 'guest-chap2',
    meeting_id: 'mtg-chap2',
    chapter_id: 'chap-2',
    invited_by_user_id: 'u-chap2',
    guest_name: 'Suresh Iyer',
    guest_business: 'Chartered Accountant',
    attendance_status: 'PRESENT',
  },
];

const referrals: any[] = [
  {
    id: 'ref-1',
    fromUserId: 'row-u1', // alias id
    toUserId: 'u2',
    chapter_id: 'chap-1',
    contact_name: 'Apex Builders',
    contact_phone: '9900112233',
    business_requirement: 'Interior Architecture',
    status: 'CONVERTED',
    created_at: '2026-10-13T10:00:00.000Z',
  },
  {
    id: 'ref-1', // duplicate
    fromUserId: 'uid-u1',
    toUserId: 'u2',
    chapter_id: 'chap-1',
    contact_name: 'Apex Builders',
    created_at: '2026-10-13T10:00:00.000Z',
  },
  {
    id: 'ref-2',
    fromUserId: 'u2',
    toUserId: 'uid-u1',
    chapter_id: 'chap-1',
    contact_name: 'Metro Warehousing',
    business_requirement: 'Freight Contract',
    status: 'NEW',
    created_at: '2026-10-15T09:00:00.000Z',
  },
  {
    id: 'ref-admin',
    fromUserId: 'admin-1',
    toUserId: 'u2',
    chapter_id: 'chap-1',
    contact_name: 'Admin Lead',
    created_at: '2026-10-15T11:00:00.000Z',
  },
  {
    id: 'ref-offline',
    fromUserId: 'uid-u1',
    toUserId: 'u2',
    chapter_id: 'chap-1',
    referral_source: 'offline',
    requirement: 'Offline Referral',
    created_at: '2026-10-15T12:00:00.000Z',
  },
  {
    id: 'ref-prior-week',
    fromUserId: 'uid-u1',
    toUserId: 'u2',
    chapter_id: 'chap-1',
    contact_name: 'Early Oct Client',
    business_requirement: 'Turnkey Villa',
    created_at: '2026-10-05T10:00:00.000Z',
  },
  {
    id: 'ref-chap2',
    fromUserId: 'u-chap2',
    toUserId: 'uid-u1',
    chapter_id: 'chap-2',
    contact_name: 'Deccan FinServ',
    business_requirement: 'Cloud Migration',
    created_at: '2026-10-14T10:00:00.000Z',
  },
];

const thankYouSlips: any[] = [
  {
    id: 'slip-1',
    referral_id: 'ref-1',
    from_user_id: 'u2',
    to_user_id: 'row-u1',
    customer_name: 'Apex Builders',
    business_value: 120000,
    created_at: '2026-10-14T12:00:00.000Z',
  },
  {
    id: 'slip-1', // duplicate
    referral_id: 'ref-1',
    from_user_id: 'u2',
    to_user_id: 'uid-u1',
    customer_name: 'Apex Builders',
    business_value: 120000,
    created_at: '2026-10-14T12:00:00.000Z',
  },
  {
    id: 'slip-direct-u2',
    from_user_id: 'uid-u1',
    to_user_id: 'u2',
    chapter_id: 'chap-1',
    customer_name: 'Global Imports',
    business_value: 45000,
    created_at: '2026-10-16T12:00:00.000Z',
  },
  {
    id: 'slip-prior-week',
    referral_id: 'ref-prior-week',
    from_user_id: 'u2',
    to_user_id: 'uid-u1',
    customer_name: 'Early Oct Client',
    business_value: 30000,
    created_at: '2026-10-06T12:00:00.000Z',
  },
  {
    id: 'slip-admin',
    from_user_id: 'u2',
    to_user_id: 'admin-1',
    chapter_id: 'chap-1',
    business_value: 99999,
    created_at: '2026-10-16T12:00:00.000Z',
  },
  {
    id: 'slip-chap2',
    referral_id: 'ref-chap2',
    from_user_id: 'uid-u1',
    to_user_id: 'u-chap2',
    chapter_id: 'chap-2',
    customer_name: 'Deccan FinServ',
    business_value: 80000,
    created_at: '2026-10-16T14:00:00.000Z',
  },
];

const oneToOnes: any[] = [
  {
    id: 'o2o-1',
    sender_id: 'row-u1',
    receiver_id: 'u2',
    chapter_id: 'chap-1',
    scheduled_date: '2026-10-15',
    title: 'Synergy Meet',
    status: 'COMPLETED',
  },
  {
    id: 'o2o-1', // duplicate
    sender_id: 'uid-u1',
    receiver_id: 'u2',
    chapter_id: 'chap-1',
    scheduled_date: '2026-10-15',
    status: 'COMPLETED',
  },
  {
    id: 'o2o-cancelled',
    sender_id: 'uid-u1',
    receiver_id: 'u2',
    chapter_id: 'chap-1',
    scheduled_date: '2026-10-16',
    status: 'CANCELLED',
  },
  {
    id: 'o2o-prior-week',
    sender_id: 'uid-u1',
    receiver_id: 'u2',
    chapter_id: 'chap-1',
    scheduled_date: '2026-10-04',
    status: 'COMPLETED',
  },
];

const testimonials: any[] = [
  {
    id: 'test-1',
    author_id: 'uid-u1',
    receiver_id: 'u2',
    chapter_id: 'chap-1',
    content: 'Fast and reliable logistics partner!',
    created_at: '2026-10-17T10:00:00.000Z',
  },
];

test('Section 1: computeMeetingSummaryWithRecords enforces count parity & admin/cancelled exclusion', () => {
  const ctx = buildTestContext('chap-1');
  const res = computeMeetingSummaryWithRecords({
    ctx,
    meetings,
    guestInvitations,
    rangeStart: weekStart,
    rangeEnd: weekEnd,
    rangeLabel: '12 Oct - 18 Oct',
    isInvalid: false,
  });

  // Present: only uid-u1 (admin-1 excluded, mtg-cancelled excluded)
  assert.equal(res.presentCount, 1);
  assert.equal(res.presentRecords.length, res.presentCount);
  assert.equal(res.presentRecords[0].memberName, 'Ananya Rao');
  assert.equal(res.presentRecords[0].companyName, 'Rao Interiors');
  assert.equal(res.presentRecords[0].amount, 500);

  // Absent: only u2
  assert.equal(res.absentCount, 1);
  assert.equal(res.absentRecords.length, res.absentCount);
  assert.equal(res.absentRecords[0].memberName, 'Vikram Shetty');
  assert.equal(res.absentRecords[0].companyName, 'Shetty Logistics');

  // Meetings: only mtg-1
  assert.equal(res.totalMeetings, 1);
  assert.equal(res.meetingRecords.length, res.totalMeetings);

  // Guests: guest-1 (deduped) + guest-admin (if guest-admin has meeting_id mtg-1, notice summary counts chapter meeting guests while excluding cancelled meetings)
  assert.equal(res.guestRecords.length, res.guestCount);
  assert.ok(!res.guestRecords.some((r) => r.details.includes('Cancelled Meet Visitor')));
  assert.ok(isSameMeetingDate('2026-10-14', '2026-10-14'));
});

test('Section 2: computeContributorsWithRecords matches card counts, ₹ totals, aliases, and member filter', () => {
  const ctx = buildTestContext('chap-1');
  const allRes = computeContributorsWithRecords({
    ctx,
    referrals,
    thankYouSlips,
    meetings,
    guestInvitations,
    selectedAssociateId: 'ALL',
    rangeStart: monthStart,
    rangeEnd: monthEnd,
    rangeLabel: '01 Oct - 31 Oct',
    isInvalid: false,
  });

  // Totals match exact underlying record arrays
  assert.equal(allRes.referralRecords.length, allRes.totals.totalReferrals);
  assert.equal(allRes.businessSlipRecords.length, allRes.totals.totalSlips);
  assert.equal(allRes.visitorRecords.length, allRes.totals.totalVisitors);

  const slipSum = allRes.businessSlipRecords.reduce((s, r) => s + (r.amount || 0), 0);
  assert.equal(Math.round(slipSum), Math.round(allRes.totals.totalAmount));

  // Verify Ananya Rao (uid-u1) got both ref-1 (via row-u1 alias) and ref-prior-week = 2 referrals, Vikram (u2) = 1
  const ananyaContrib = allRes.allMemberContributions.find((m) => m.memberId === 'uid-u1');
  const vikramContrib = allRes.allMemberContributions.find((m) => m.memberId === 'u2');
  assert.ok(ananyaContrib);
  assert.ok(vikramContrib);
  assert.equal(ananyaContrib.referralsCount, 2);
  assert.equal(ananyaContrib.slipsCount, 2);
  assert.equal(ananyaContrib.contributionAmount, 150000);
  assert.equal(ananyaContrib.visitorsCount, 1);

  assert.equal(vikramContrib.referralsCount, 1);
  assert.equal(vikramContrib.slipsCount, 1);
  assert.equal(vikramContrib.contributionAmount, 45000);
  assert.equal(vikramContrib.visitorsCount, 0);

  // Admin Member must never appear in contributors or cards
  assert.ok(!allRes.allMemberContributions.some((m) => m.memberId === 'admin-1'));
  assert.ok(!allRes.referralRecords.some((r) => r.memberId === 'admin-1'));
  assert.ok(!allRes.businessSlipRecords.some((r) => r.memberId === 'admin-1'));

  // Associate filter restricts records + totals to Vikram only
  const vikramOnly = computeContributorsWithRecords({
    ctx,
    referrals,
    thankYouSlips,
    meetings,
    guestInvitations,
    selectedAssociateId: 'u2',
    rangeStart: monthStart,
    rangeEnd: monthEnd,
    rangeLabel: '01 Oct - 31 Oct',
    isInvalid: false,
  });
  assert.equal(vikramOnly.referralRecords.length, 1);
  assert.equal(vikramOnly.totals.totalReferrals, 1);
  assert.equal(vikramOnly.businessSlipRecords.length, 1);
  assert.equal(vikramOnly.totals.totalAmount, 45000);
});

test('Section 3: computeEntireChapterPerformanceWithRecords aggregates across all chapters & excludes Admin Member', () => {
  const ctx = buildTestContext('chap-1');
  // Deduplicate refs & slips as Reports.tsx does before passing in
  const uniqueRefs = Array.from(new Map(referrals.map((r) => [r.id, r])).values());
  const uniqueSlips = Array.from(new Map(thankYouSlips.map((s) => [s.id, s])).values());

  const res = computeEntireChapterPerformanceWithRecords({
    ctx,
    referrals: uniqueRefs,
    thankYouSlips: uniqueSlips,
    meetings,
    guestInvitations,
    rangeStart: monthStart,
    rangeEnd: monthEnd,
    monthsCount: 1,
    rangeLabel: '01 Oct - 31 Oct',
    isInvalid: false,
  });

  // Referrals: ref-1, ref-2, ref-prior-week, ref-chap2 = 4 (excludes ref-admin and ref-offline)
  assert.equal(res.totalReferrals, 4);
  assert.equal(res.referralRecords.length, res.totalReferrals);

  // Business Given: slip-1 (120k) + slip-direct-u2 (45k) + slip-prior-week (30k) + slip-chap2 (80k) = 275k (excludes slip-admin)
  assert.equal(res.totalBusinessGiven, 275000);
  const slipSum = res.businessSlipRecords.reduce((s, r) => s + (r.amount || 0), 0);
  assert.equal(slipSum, res.totalBusinessGiven);

  // Visitors: guest-1 (chap-1) + guest-chap2 (chap-2) = 2 (excludes guest-admin and guest-cancelled-mtg)
  assert.equal(res.totalVisitorsGotIn, 2);
  assert.equal(res.visitorRecords.length, res.totalVisitorsGotIn);
  assert.ok(res.visitorRecords.some((v) => v.chapterName === 'Arjuna Chapter'));
});

test('Section 4: computeWeeklyChapterWithRecords matches period-filtered counts, amounts & excludes Admin/Cancelled', () => {
  const ctx = buildTestContext('chap-1');
  const res = computeWeeklyChapterWithRecords({
    ctx,
    referrals,
    thankYouSlips,
    oneToOnes,
    guestInvitations,
    meetings,
    testimonials,
    rangeStart: weekStart,
    rangeEnd: weekEnd,
    rangeLabel: '12 Oct - 18 Oct',
    isInvalid: false,
  });

  // Referrals in weekStart..weekEnd for chap-1: ref-1 (deduped) + ref-2 = 2 (excludes ref-prior-week, ref-offline, ref-admin, ref-chap2)
  assert.equal(res.totalReferrals, 2);
  assert.equal(res.referralRecords.length, res.totalReferrals);

  // Business in weekStart..weekEnd for chap-1: slip-1 (120k) + slip-direct-u2 (45k) = 165k (excludes slip-prior-week, slip-admin, slip-chap2)
  assert.equal(res.totalBusiness, 165000);
  const bizSum = res.businessRecords.reduce((s, r) => s + (r.amount || 0), 0);
  assert.equal(bizSum, res.totalBusiness);

  // 1-to-1s: o2o-1 (deduped) = 1 (excludes o2o-cancelled and o2o-prior-week)
  assert.equal(res.totalOneToOnes, 1);
  assert.equal(res.oneToOneRecords.length, res.totalOneToOnes);

  // Visitors: guest-1 = 1 (excludes guest-admin, guest-cancelled-mtg, guest-chap2)
  assert.equal(res.totalVisitors, 1);
  assert.equal(res.visitorRecords.length, res.totalVisitors);

  // Testimonials: test-1 = 1
  assert.equal(res.totalTestimonials, 1);
  assert.equal(res.testimonialRecords.length, res.totalTestimonials);
});

test('Section 5: computeTopPerformanceOfWeekWithRecords isolates members, weekly scope & matches counts 1:1', () => {
  const ctx = buildTestContext('chap-1');
  const res = computeTopPerformanceOfWeekWithRecords({
    ctx,
    referrals,
    thankYouSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    testimonials,
    rangeStart: weekStart,
    rangeEnd: weekEnd,
    dateLabel: '12 Oct - 18 Oct',
  });

  // Inactive u3 and Admin admin-1 and other-chapter u-chap2 must not appear
  const ids = res.topPerformers.map((p) => p.memberId);
  assert.ok(!ids.includes('admin-1'));
  assert.ok(!ids.includes('u3'));
  assert.ok(!ids.includes('u-chap2'));
  assert.equal(res.topPerformers.length, 2);

  const ananya = res.topPerformers.find((p) => p.memberId === 'uid-u1');
  const vikram = res.topPerformers.find((p) => p.memberId === 'u2');
  assert.ok(ananya);
  assert.ok(vikram);

  // Ananya's last-week only stats (ref-prior-week / slip-prior-week / o2o-prior-week excluded!)
  assert.equal(ananya.referralsCount, 1);
  assert.equal(ananya.referralRecords.length, 1);
  assert.equal(ananya.businessSlipsCount, 1);
  assert.equal(ananya.businessRecords.length, 1);
  assert.equal(ananya.businessAmount, 120000);
  assert.equal(ananya.oneToOnesCount, 1);
  assert.equal(ananya.oneToOneRecords.length, 1);
  assert.equal(ananya.visitorsCount, 1);
  assert.equal(ananya.visitorRecords.length, 1);
  assert.ok(ananya.taskRecords.length >= 1);
  assert.equal(
    ananya.taskRecords.filter((t) => t.status === 'Completed').length,
    ananya.completedTasks
  );

  // Vikram's isolated stats (no Ananya records leaked into Vikram!)
  assert.equal(vikram.referralsCount, 1);
  assert.equal(vikram.referralRecords.length, 1);
  assert.ok(vikram.referralRecords.every((r) => r.memberId === 'u2'));
  assert.equal(vikram.businessSlipsCount, 1);
  assert.equal(vikram.businessAmount, 45000);
  assert.ok(vikram.businessRecords.every((r) => r.memberId === 'u2'));
  assert.equal(vikram.oneToOnesCount, 1);
  assert.equal(vikram.visitorsCount, 0);
  assert.equal(vikram.visitorRecords.length, 0);
});

test('filterAndPaginatePerformanceRecords handles search filtering, amount totals, and multi-page slices', () => {
  const sampleRecords = Array.from({ length: 15 }, (_, idx) => ({
    id: `rec-${idx + 1}`,
    memberId: `m-${(idx % 2) + 1}`,
    memberName: idx % 2 === 0 ? 'Ananya Rao' : 'Vikram Shetty',
    companyName: idx % 2 === 0 ? 'Rao Interiors' : 'Shetty Logistics',
    businessCategory: idx % 2 === 0 ? 'Interior Design' : 'Freight',
    chapterName: 'Malleshwaram Chapter',
    directionStatus: 'Business Given',
    details: `Deal #${idx + 1}`,
    dateStr: '15-10-2026',
    rawDateMs: 1760500000000,
    status: 'Completed',
    amount: 1000 * (idx + 1),
    performancePeriod: 'Last Week',
  }));

  const page1 = filterAndPaginatePerformanceRecords(sampleRecords, { page: 1, pageSize: 12 });
  assert.equal(page1.totalCount, 15);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.paginated.length, 12);
  assert.equal(page1.startIndex, 1);
  assert.equal(page1.endIndex, 12);

  const page2 = filterAndPaginatePerformanceRecords(sampleRecords, { page: 2, pageSize: 12 });
  assert.equal(page2.paginated.length, 3);
  assert.equal(page2.startIndex, 13);
  assert.equal(page2.endIndex, 15);

  const searched = filterAndPaginatePerformanceRecords(sampleRecords, {
    searchQuery: 'Shetty Logistics',
    page: 1,
    pageSize: 12,
  });
  assert.equal(searched.totalCount, 7);
  assert.equal(
    searched.filteredTotalAmount,
    sampleRecords
      .filter((r) => r.companyName === 'Shetty Logistics')
      .reduce((s, r) => s + (r.amount || 0), 0)
  );
});
