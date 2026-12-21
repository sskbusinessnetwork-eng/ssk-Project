import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildChapterReportDrilldownDataset,
  filterAndPaginateDrilldownRecords,
  mapCardLabelToDrilldownKey,
} from '../src/utils/chapterReportDrilldown';
import { deduplicateSlips } from '../src/utils/deduplicateSlips';
import { deduplicateReferrals, resolveSlipAmount } from '../src/utils/referralAnalytics';
import { isExcludedAdminMember } from '../src/utils/adminExclusion';
import { isMemberActive } from '../src/utils/memberStatus';
import { isNormalReferral } from '../src/types';
import { getMeetingTimestampInIST, isMeetingCancelled, isMeetingDone } from '../src/utils/recurringMeetingUtils';

const chapters = [
  { id: 'chap-1', chapter_name: 'Malleshwaram Chapter' },
  { id: 'chap-2', chapter_name: 'ARJUNA' },
];

const futureEnd = '2099-12-31';
const pastEnd = '2020-01-01';

const users = [
  {
    id: 'u1',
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
    name: 'Vikram Shetty',
    role: 'MEMBER',
    chapter_id: 'chap-1',
    profile_photo: `https://example.com/a.jpg|||${JSON.stringify({
      companyName: 'Shetty Logistics',
      businessCategory: 'Freight & Supply Chain',
    })}`,
    subscription_end: futureEnd,
  },
  {
    id: 'u3',
    name: 'Meera Nair',
    role: 'MEMBER',
    chapter_id: 'chap-1',
    subscription_end: pastEnd,
  },
  {
    id: 'admin-1',
    name: 'Admin Member',
    role: 'CHAPTER_ADMIN',
    chapter_id: 'chap-1',
    subscription_end: futureEnd,
  },
  {
    id: 'u-other',
    name: 'Arjun Patel',
    role: 'MEMBER',
    chapter_id: 'chap-2',
    business_name: 'Patel Tech',
    category: 'IT Consulting',
    subscription_end: futureEnd,
  },
];

const rawReferrals = [
  {
    id: 'ref-1',
    fromUserId: 'u1',
    toUserId: 'u2',
    contact_name: 'Kiran Builders',
    contact_phone: '+919900112233',
    business_requirement: 'Office Renovation',
    status: 'COMPLETED',
    created_at: '2026-09-10T10:00:00Z',
  },
  {
    id: 'ref-2',
    fromUserId: 'u-other',
    toUserId: 'u1',
    contact_name: 'Sunrise Exports',
    contact_phone: '+919900445566',
    business_requirement: 'Warehouse Design',
    status: 'CONTACTED',
    created_at: '2026-09-12T10:00:00Z',
  },
  {
    id: 'ref-offline',
    fromUserId: 'u1',
    toUserId: 'u2',
    contact_name: 'Offline Referral',
    requirement: 'Offline Referral',
    referral_source: 'offline',
    status: 'Completed',
    created_at: '2026-09-13T10:00:00Z',
  },
];

const rawSlips = [
  {
    id: 'slip-1',
    referral_id: 'ref-1',
    from_user_id: 'u2',
    to_user_id: 'u1',
    fromUserId: 'u2',
    toUserId: 'u1',
    customer_name: 'Kiran Builders',
    business_value: 45000,
    businessValue: 45000,
    notes: 'Closed phase 1',
    created_at: '2026-09-14T10:00:00Z',
  },
  {
    id: 'slip-2',
    referral_id: 'ref-2',
    from_user_id: 'u1',
    to_user_id: 'u-other',
    fromUserId: 'u1',
    toUserId: 'u-other',
    customer_name: 'Sunrise Exports',
    business_value: 30000,
    businessValue: 30000,
    notes: 'Advance settled',
    created_at: '2026-09-15T10:00:00Z',
  },
];

const oneToOnes = [
  {
    id: 'o2o-1',
    organizer_id: 'u1',
    receiver_id: 'u2',
    title: 'Weekly Synergies',
    venue: 'Indiranagar Cafe',
    date: '2026-09-11',
    status: 'COMPLETED',
  },
  {
    id: 'o2o-2',
    organizer_id: 'u2',
    receiver_id: 'u-other',
    title: 'Cross Chapter Intro',
    venue: 'Malleshwaram',
    date: '2026-09-20',
    status: 'SCHEDULED',
  },
  {
    id: 'o2o-cancelled',
    organizer_id: 'u1',
    receiver_id: 'u2',
    title: 'Cancelled Meet',
    date: '2026-09-21',
    status: 'CANCELLED',
  },
];

const meetings = [
  {
    id: 'meet-1',
    chapter_id: 'chap-1',
    title: 'Weekly Chapter Meet #10',
    date: '2026-09-05',
    time: '07:45 AM',
    status: 'COMPLETED',
    isCompleted: true,
    location: 'Basaveshwaranagar',
    attendance: { u1: 'Present', u2: 'Present', 'admin-1': 'Absent' },
    amount_collected: { u1: 500, u2: 500, 'admin-1': 999 },
  },
  {
    id: 'meet-2',
    chapter_id: 'chap-1',
    title: 'Upcoming Chapter Meet #11',
    date: '2099-01-15',
    time: '07:45 AM',
    status: 'SCHEDULED',
    isCompleted: false,
    location: 'Basaveshwaranagar',
  },
  {
    id: 'meet-cancelled',
    chapter_id: 'chap-1',
    title: 'Cancelled Meet',
    date: '2099-01-22',
    status: 'CANCELLED',
    is_cancelled: true,
  },
];

const guestInvitations = [
  {
    id: 'g-1',
    chapter_id: 'chap-1',
    invited_by_user_id: 'u1',
    guest_name: 'Suresh Hegde',
    guest_phone: '+919845011223',
    guest_business: 'Printing Solutions',
    meeting_title: 'Weekly Chapter Meet #10',
    meeting_date: '2026-09-05',
    status: 'Present',
    attendance_status: 'Present',
    created_at: '2026-09-01T08:00:00Z',
  },
  {
    id: 'g-2',
    chapter_id: 'chap-1',
    invited_by_user_id: 'u2',
    guest_name: 'Deepak Joshi',
    guest_phone: '+919845099887',
    guest_business: 'Cyber Security',
    meeting_title: 'Upcoming Chapter Meet #11',
    meeting_date: '2099-01-15',
    status: 'Pending',
    attendance_status: 'Pending',
    created_at: '2026-09-16T08:00:00Z',
  },
];

test('mapCardLabelToDrilldownKey maps every Chapter Report card and sub-metric cleanly', () => {
  assert.equal(mapCardLabelToDrilldownKey('Active Members'), 'active_members');
  assert.equal(mapCardLabelToDrilldownKey('Inactive Members'), 'inactive_members');
  assert.equal(mapCardLabelToDrilldownKey('REFERRALS'), 'referrals_sent');
  assert.equal(mapCardLabelToDrilldownKey('REFERRALS - Sent'), 'referrals_sent');
  assert.equal(mapCardLabelToDrilldownKey('REFERRALS - Received'), 'referrals_received');
  assert.equal(mapCardLabelToDrilldownKey('BUSINESS'), 'business_sent');
  assert.equal(mapCardLabelToDrilldownKey('BUSINESS - Sent'), 'business_sent');
  assert.equal(mapCardLabelToDrilldownKey('BUSINESS - Received'), 'business_received');
  assert.equal(mapCardLabelToDrilldownKey('THANK YOU SLIPS - Sent'), 'tys_sent');
  assert.equal(mapCardLabelToDrilldownKey('THANK YOU SLIPS - Received'), 'tys_received');
  assert.equal(mapCardLabelToDrilldownKey('MEETINGS'), 'meetings_all');
  assert.equal(mapCardLabelToDrilldownKey('MEETINGS - Scheduled'), 'meetings_scheduled');
  assert.equal(mapCardLabelToDrilldownKey('MEETINGS - Attended'), 'meetings_attended');
  assert.equal(mapCardLabelToDrilldownKey('ONE-TO-ONE MEETINGS - Scheduled'), 'o2o_scheduled');
  assert.equal(mapCardLabelToDrilldownKey('ONE-TO-ONE MEETINGS - Completed'), 'o2o_completed');
  assert.equal(mapCardLabelToDrilldownKey('GUESTS - Invited'), 'guests_invited');
  assert.equal(mapCardLabelToDrilldownKey('GUESTS - Visitor Attended'), 'visitors_attended');
});

test('buildChapterReportDrilldownDataset matches all summary card counts & amounts 1:1 and resolves Company/Category', () => {
  const allReferrals = deduplicateReferrals(rawReferrals);
  const allSlips = deduplicateSlips(rawSlips);

  const chapterUsers = users.filter(
    (u) => !isExcludedAdminMember(u, chapters) && u.chapter_id === 'chap-1'
  );
  const chapterUserIdSet = new Set(chapterUsers.map((u) => u.id));
  const expectedActive = chapterUsers.filter(isMemberActive).length;
  const expectedInactive = chapterUsers.filter((u) => !isMemberActive(u)).length;

  const activeDs = buildChapterReportDrilldownDataset({
    category: 'active_members',
    userChapterId: 'chap-1',
    chapterNameFallback: 'Malleshwaram Chapter',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  assert.equal(activeDs.totalCount, expectedActive);
  assert.equal(activeDs.records.some((r) => r.memberName === 'Admin Member'), false);
  const vikram = activeDs.records.find((r) => r.memberName === 'Vikram Shetty');
  assert.equal(vikram?.companyName, 'Shetty Logistics');
  assert.equal(vikram?.businessCategory, 'Freight & Supply Chain');
  assert.equal(vikram?.chapterName, 'Malleshwaram Chapter');

  const inactiveDs = buildChapterReportDrilldownDataset({
    category: 'inactive_members',
    userChapterId: 'chap-1',
    chapterNameFallback: 'Malleshwaram Chapter',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  assert.equal(inactiveDs.totalCount, expectedInactive);
  assert.equal(inactiveDs.records[0].companyName, 'Not Available');
  assert.equal(inactiveDs.records[0].businessCategory, 'Not Available');

  // Referrals parity
  const normalChapterRefs = allReferrals.filter(
    (r) =>
      isNormalReferral(r) &&
      (chapterUserIdSet.has(r.fromUserId) || chapterUserIdSet.has(r.toUserId))
  );
  const expectedRefSent = normalChapterRefs.filter((r) => chapterUserIdSet.has(r.fromUserId)).length;
  const expectedRefRec = normalChapterRefs.filter((r) => chapterUserIdSet.has(r.toUserId)).length;

  const refSentDs = buildChapterReportDrilldownDataset({
    category: 'referrals_sent',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  const refRecDs = buildChapterReportDrilldownDataset({
    category: 'referrals_received',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  assert.equal(refSentDs.totalCount, expectedRefSent);
  assert.equal(refRecDs.totalCount, expectedRefRec);

  // Business Sent / Received & Thank You Slips parity
  const refMap = new Map(allReferrals.map((r) => [r.id, r]));
  const expectedBizSentTotal = allSlips.reduce((sum, s) => {
    const ref = refMap.get(s.referral_id);
    const sender = ref ? ref.fromUserId : s.toUserId;
    return chapterUserIdSet.has(sender) ? sum + resolveSlipAmount(s, ref) : sum;
  }, 0);
  const expectedBizRecTotal = allSlips.reduce((sum, s) => {
    const ref = refMap.get(s.referral_id);
    const rec = ref ? ref.toUserId : s.fromUserId;
    return chapterUserIdSet.has(rec) ? sum + resolveSlipAmount(s, ref) : sum;
  }, 0);

  const bizSentDs = buildChapterReportDrilldownDataset({
    category: 'business_sent',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  const bizRecDs = buildChapterReportDrilldownDataset({
    category: 'business_received',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  const tysSentDs = buildChapterReportDrilldownDataset({
    category: 'tys_sent',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  const tysRecDs = buildChapterReportDrilldownDataset({
    category: 'tys_received',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });

  assert.equal(bizSentDs.totalAmount, expectedBizSentTotal);
  assert.equal(
    bizSentDs.records.reduce((s, r) => s + (r.amount || 0), 0),
    expectedBizSentTotal
  );
  assert.equal(bizRecDs.totalAmount, expectedBizRecTotal);
  assert.equal(
    bizRecDs.records.reduce((s, r) => s + (r.amount || 0), 0),
    expectedBizRecTotal
  );
  assert.equal(tysSentDs.totalCount, bizRecDs.totalCount);
  assert.equal(tysSentDs.totalAmount, expectedBizRecTotal);
  assert.equal(tysRecDs.totalCount, bizSentDs.totalCount);
  assert.equal(tysRecDs.totalAmount, expectedBizSentTotal);

  // Meetings parity (excludes cancelled, separates scheduled vs attended, ignores admin fee)
  const expectedAttended = meetings.filter(
    (m) => m.chapter_id === 'chap-1' && !isMeetingCancelled(m) && (m.status === 'COMPLETED' || m.isCompleted)
  ).length;
  const nowMs = Date.now();
  const expectedScheduled = meetings.filter((m) => {
    if (m.chapter_id !== 'chap-1' || isMeetingCancelled(m) || isMeetingDone(m)) return false;
    const ts = getMeetingTimestampInIST(m.date, m.time);
    return ts !== null && ts >= nowMs;
  }).length;

  const meetSchDs = buildChapterReportDrilldownDataset({
    category: 'meetings_scheduled',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  const meetAttDs = buildChapterReportDrilldownDataset({
    category: 'meetings_attended',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  assert.equal(meetSchDs.totalCount, expectedScheduled);
  assert.equal(meetAttDs.totalCount, expectedAttended);
  // Admin Member's 999 amount_collected must be excluded -> 500 + 500 = 1000
  assert.equal(meetAttDs.records[0].amount, 1000);

  // O2O & Guests parity
  const o2oSchDs = buildChapterReportDrilldownDataset({
    category: 'o2o_scheduled',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  const o2oCompDs = buildChapterReportDrilldownDataset({
    category: 'o2o_completed',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  assert.equal(o2oSchDs.totalCount, 2);
  assert.equal(o2oCompDs.totalCount, 1);

  const guestInvDs = buildChapterReportDrilldownDataset({
    category: 'guests_invited',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  const guestAttDs = buildChapterReportDrilldownDataset({
    category: 'visitors_attended',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals,
    allSlips,
    oneToOnes,
    meetings,
    guestInvitations,
    activeDateRange: null,
  });
  assert.equal(guestInvDs.totalCount, 2);
  assert.equal(guestAttDs.totalCount, 1);
  assert.ok(guestAttDs.records[0].details.includes('Suresh Hegde'));
});

test('filterAndPaginateDrilldownRecords searches across Company, Category, Details and paginates accurately', () => {
  const ds = buildChapterReportDrilldownDataset({
    category: 'active_members',
    userChapterId: 'chap-1',
    allUsersList: users,
    chapters,
    allReferrals: [],
    allSlips: [],
    oneToOnes: [],
    meetings: [],
    guestInvitations: [],
    activeDateRange: null,
  });

  const filtered = filterAndPaginateDrilldownRecords(ds.records, {
    searchQuery: 'Freight',
    page: 1,
    pageSize: 10,
  });
  assert.equal(filtered.totalCount, 1);
  assert.equal(filtered.paginated[0].memberName, 'Vikram Shetty');

  const paged = filterAndPaginateDrilldownRecords(ds.records, {
    page: 2,
    pageSize: 1,
  });
  assert.equal(paged.totalPages, 2);
  assert.equal(paged.currentPage, 2);
  assert.equal(paged.startIndex, 2);
  assert.equal(paged.endIndex, 2);
});
