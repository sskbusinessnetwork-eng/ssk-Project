import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deduplicateReferrals,
  resolveSlipAmount,
  computeBusinessSummary,
  buildBusinessTransactions,
  findDuplicateReferral,
  getReferralParticipantIds,
  getSlipParticipantIds,
  idsMatch,
  buildUsersLookupMap,
  resolveReferralParticipants,
  resolveSlipDisplayParticipants,
} from '../src/utils/referralAnalytics';
import { filterAndPaginateTransactions } from '../src/components/modals/BusinessValueDetailsModal';
import { deduplicateSlips } from '../src/utils/deduplicateSlips';
import { isNormalReferral } from '../src/types';

const memberA = {
  id: 'user-a-id',
  uid: 'user-a-uid',
  name: 'Aarav Sharma',
  role: 'MEMBER',
  chapter_id: 'chap-1',
};

const memberB = {
  id: 'user-b-id',
  uid: 'user-b-uid',
  name: 'Bhavna Patel',
  role: 'MEMBER',
  chapter_id: 'chap-1',
};

const memberC = {
  id: 'user-c-id',
  uid: 'user-c-uid',
  name: 'Chirag Verma',
  role: 'MEMBER',
  chapter_id: 'chap-1',
};

const chapterAdmin1 = {
  id: 'admin-1-id',
  uid: 'admin-1-uid',
  name: 'Deepak Nair',
  role: 'CHAPTER_ADMIN',
  chapter_id: 'chap-1',
};

const memberOtherChapter = {
  id: 'user-x-id',
  uid: 'user-x-uid',
  name: 'Esha Gupta',
  role: 'MEMBER',
  chapter_id: 'chap-2',
};

const masterAdmin = {
  id: 'master-1',
  uid: 'master-1',
  name: 'Master Admin',
  role: 'MASTER_ADMIN',
};

const users = [memberA, memberB, memberC, chapterAdmin1, memberOtherChapter, masterAdmin];

test('Member A -> Member B referral & Thank You Slip flow matches across both accounts', () => {
  const referralAB = {
    id: '11111111-2222-3333-4444-555555555555',
    sender_id: memberA.id,
    from_user_id: memberA.id,
    receiver_id: memberB.id,
    to_user_id: memberB.id,
    contact_name: 'Rohan Enterprises',
    contact_phone: '+919876543210',
    business_requirement: 'Commercial Solar Installation',
    status: 'Completed',
    chapter_id: 'chap-1',
    created_at: '2026-12-10T09:00:00.000Z',
  };

  const slipFromBToA = {
    id: 'slip-ab-1',
    referral_id: referralAB.id,
    from_user_id: memberB.id,
    sender_id: memberB.id,
    submitted_by: memberB.id,
    to_user_id: memberA.id,
    receiver_id: memberA.id,
    customer_name: 'Rohan Enterprises',
    business_requirement: 'Commercial Solar Installation',
    business_value: 25000,
    notes: 'Closed cleanly',
    chapter_id: 'chap-1',
    created_at: '2026-12-12T10:30:00.000Z',
  };

  // Participant resolution
  const refParts = getReferralParticipantIds(referralAB);
  assert.equal(refParts.senderId, memberA.id);
  assert.equal(refParts.receiverId, memberB.id);

  const slipParts = getSlipParticipantIds(slipFromBToA, referralAB);
  assert.equal(slipParts.businessGivenById, memberA.id);
  assert.equal(slipParts.businessReceivedById, memberB.id);
  assert.equal(slipParts.slipSenderId, memberB.id);
  assert.equal(slipParts.slipReceiverId, memberA.id);

  // Member A dashboard totals
  const summaryA = computeBusinessSummary({
    slips: [slipFromBToA],
    referrals: [referralAB],
    targetUserIds: [memberA.id, memberA.uid],
    referenceNow: new Date('2026-12-18T06:00:00.000Z'),
  });
  assert.equal(summaryA.businessSentTotal, 25000);
  assert.equal(summaryA.businessReceivedTotal, 0);
  assert.equal(summaryA.thankYouSlipsSentCount, 0);
  assert.equal(summaryA.thankYouSlipsReceivedCount, 1);

  // Member B dashboard totals
  const summaryB = computeBusinessSummary({
    slips: [slipFromBToA],
    referrals: [referralAB],
    targetUserIds: [memberB.id, memberB.uid],
    referenceNow: new Date('2026-12-18T06:00:00.000Z'),
  });
  assert.equal(summaryB.businessSentTotal, 0);
  assert.equal(summaryB.businessReceivedTotal, 25000);
  assert.equal(summaryB.thankYouSlipsSentCount, 1);
  assert.equal(summaryB.thankYouSlipsReceivedCount, 0);

  // Transaction details match for both Member A and Member B
  const rowsA = buildBusinessTransactions({
    slips: [slipFromBToA],
    referrals: [referralAB],
    users,
    viewerProfile: memberA,
  });
  const rowsB = buildBusinessTransactions({
    slips: [slipFromBToA],
    referrals: [referralAB],
    users,
    viewerProfile: memberB,
  });

  assert.equal(rowsA.length, 1);
  assert.equal(rowsB.length, 1);
  assert.equal(rowsA[0].directionForUser, 'given');
  assert.equal(rowsB[0].directionForUser, 'received');
  assert.equal(rowsA[0].referralId, rowsB[0].referralId);
  assert.equal(rowsA[0].givenByName, 'Aarav Sharma');
  assert.equal(rowsA[0].receivedByName, 'Bhavna Patel');
  assert.equal(rowsA[0].givenByName, rowsB[0].givenByName);
  assert.equal(rowsA[0].receivedByName, rowsB[0].receivedByName);
  assert.equal(rowsA[0].businessValue, 25000);
  assert.equal(rowsA[0].thankYouSlipAmount, 25000);
  assert.equal(rowsA[0].customerName, 'Rohan Enterprises');
  assert.equal(rowsA[0].businessDescription, 'Commercial Solar Installation');
  assert.equal(rowsA[0].status, 'Completed');
});

test('Deduplication collapses duplicate Thank You Slips and duplicate Referrals without inflation', () => {
  const refId = 'ref-dup-1';
  const duplicateReferrals = [
    {
      id: refId,
      sender_id: memberA.id,
      receiver_id: memberB.id,
      contact_name: 'Kiran Foods',
      contact_phone: '+91 98111 22233',
      business_requirement: 'Packaging Design',
      status: 'Pending',
      created_at: '2026-12-01T08:00:00.000Z',
    },
    {
      id: 'ref-dup-2',
      sender_id: memberA.id,
      receiver_id: memberB.id,
      contact_name: 'Kiran Foods',
      contact_phone: '9811122233',
      business_requirement: 'Packaging Design',
      status: 'Completed',
      created_at: '2026-12-01T08:00:05.000Z',
    },
  ];

  const dedupedRefs = deduplicateReferrals(duplicateReferrals);
  assert.equal(dedupedRefs.length, 1);
  assert.equal(dedupedRefs[0].status, 'Completed');

  const duplicateSlips = [
    {
      id: 's1',
      referral_id: refId,
      from_user_id: memberB.id,
      to_user_id: memberA.id,
      business_value: 25000,
      created_at: '2026-12-02T09:00:00.000Z',
    },
    {
      id: 's2',
      referral_id: refId,
      from_user_id: memberB.id,
      to_user_id: memberA.id,
      business_value: 25000,
      created_at: '2026-12-02T09:00:02.000Z',
    },
    {
      id: 's3',
      referral_id: refId,
      from_user_id: memberB.id,
      to_user_id: memberA.id,
      business_value: 25000,
      created_at: '2026-12-02T09:00:05.000Z',
    },
  ];

  const dedupedSlips = deduplicateSlips(duplicateSlips);
  assert.equal(dedupedSlips.length, 1);

  const summary = computeBusinessSummary({
    slips: duplicateSlips,
    referrals: duplicateReferrals,
    targetUserIds: [memberA.id],
    referenceNow: new Date('2026-12-18T06:00:00.000Z'),
  });
  assert.equal(summary.businessSentTotal, 25000);
  assert.equal(summary.businessSentCount, 1);
});

test('Offline marker referrals are excluded from normal referrals but included in business value', () => {
  const offlineRef = {
    id: 'ref-offline-1',
    sender_id: memberA.id,
    receiver_id: memberB.id,
    contact_name: 'Offline Customer',
    business_requirement: 'Offline Referral',
    status: 'Offline',
    created_at: '2026-12-14T10:00:00.000Z',
  };
  const offlineSlip = {
    id: 'slip-offline-1',
    referral_id: offlineRef.id,
    from_user_id: memberB.id,
    to_user_id: memberA.id,
    customer_name: 'Offline Walk-in',
    business_requirement: 'Offline Referral',
    business_value: 15000,
    chapter_id: 'chap-1',
    created_at: '2026-12-14T10:01:00.000Z',
  };

  assert.equal(isNormalReferral(offlineRef), false);

  const rows = buildBusinessTransactions({
    slips: [offlineSlip],
    referrals: [offlineRef],
    users,
    viewerProfile: memberA,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].isOffline, true);
  assert.equal(rows[0].businessValue, 15000);
  assert.equal(rows[0].givenByName, 'Aarav Sharma');
  assert.equal(rows[0].receivedByName, 'Bhavna Patel');
});

test('Role-based authorization prevents unrelated members or other chapters from seeing private transactions', () => {
  const chap1Slip = {
    id: 'slip-c1',
    referral_id: 'ref-c1',
    from_user_id: memberB.id,
    to_user_id: memberA.id,
    business_value: 12000,
    chapter_id: 'chap-1',
    created_at: '2026-12-15T10:00:00.000Z',
  };
  const chap2Slip = {
    id: 'slip-c2',
    referral_id: 'ref-c2',
    from_user_id: memberOtherChapter.id,
    to_user_id: memberOtherChapter.id,
    business_value: 40000,
    chapter_id: 'chap-2',
    created_at: '2026-12-15T11:00:00.000Z',
  };

  // Member C (not participant) sees 0 rows
  const memberCRows = buildBusinessTransactions({
    slips: [chap1Slip, chap2Slip],
    referrals: [],
    users,
    viewerProfile: memberC,
  });
  assert.equal(memberCRows.length, 0);

  // Chapter Admin viewing chap-1 report sees chap-1 only
  const adminChap1Rows = buildBusinessTransactions({
    slips: [chap1Slip, chap2Slip],
    referrals: [],
    users,
    viewerProfile: chapterAdmin1,
    scopedChapterId: 'chap-1',
  });
  assert.equal(adminChap1Rows.length, 1);
  assert.equal(adminChap1Rows[0].businessValue, 12000);

  // Master Admin sees all authorized rows across chapters
  const masterRows = buildBusinessTransactions({
    slips: [chap1Slip, chap2Slip],
    referrals: [],
    users,
    viewerProfile: masterAdmin,
  });
  assert.equal(masterRows.length, 2);
});

test('filterAndPaginateTransactions supports search, IST date filtering, direction scope, and pagination', () => {
  const sampleSlips = Array.from({ length: 12 }, (_, idx) => ({
    id: `slip-${idx + 1}`,
    referral_id: `ref-${idx + 1}`,
    from_user_id: idx % 2 === 0 ? memberB.id : memberA.id,
    to_user_id: idx % 2 === 0 ? memberA.id : memberB.id,
    customer_name: idx === 0 ? 'Zenith Interiors' : `Client ${idx + 1}`,
    business_requirement: idx === 0 ? 'Office Fitout' : 'Consulting',
    business_value: 10000 + idx * 1000,
    chapter_id: 'chap-1',
    created_at: `2026-12-${String(idx + 1).padStart(2, '0')}T10:00:00.000Z`,
  }));

  const allRows = buildBusinessTransactions({
    slips: sampleSlips,
    referrals: [],
    users,
    viewerProfile: memberA,
  });

  // Page 1 & Page 2
  const page1 = filterAndPaginateTransactions(allRows, { page: 1, pageSize: 10 });
  const page2 = filterAndPaginateTransactions(allRows, { page: 2, pageSize: 10 });
  assert.equal(page1.totalCount, 12);
  assert.equal(page1.totalPages, 2);
  assert.equal(page1.paginated.length, 10);
  assert.equal(page2.paginated.length, 2);

  // Search filter
  const searchRes = filterAndPaginateTransactions(allRows, { searchQuery: 'zenith' });
  assert.equal(searchRes.totalCount, 1);
  assert.equal(searchRes.totalBusinessValue, 10000);

  // Direction filter
  const givenOnly = filterAndPaginateTransactions(allRows, { direction: 'given' });
  assert.equal(givenOnly.totalCount, 6);

  // IST date range filter
  const dateFiltered = filterAndPaginateTransactions(allRows, {
    startDate: '2026-12-10',
    endDate: '2026-12-12',
  });
  assert.equal(dateFiltered.totalCount, 3);
});

test('findDuplicateReferral prevents duplicate active referrals and resolveSlipAmount prioritizes linked referral amount', () => {
  const existing = [
    {
      id: 'ref-1',
      sender_id: memberA.id,
      receiver_id: memberB.id,
      contact_name: 'Suresh Mehta',
      contact_phone: '+919820012345',
      business_requirement: 'ERP Implementation',
      status: 'Pending',
    },
    {
      id: 'ref-rejected',
      sender_id: memberA.id,
      receiver_id: memberB.id,
      contact_name: 'Old Contact',
      contact_phone: '+919820099999',
      business_requirement: 'Website Audit',
      status: 'Rejected',
    },
  ];

  const dup = findDuplicateReferral(existing, {
    senderId: memberA.id,
    receiverId: memberB.id,
    contactName: 'Suresh Mehta',
    contactPhone: '9820012345',
    requirement: 'erp implementation',
  });
  assert.ok(dup);

  const notDupDiffReq = findDuplicateReferral(existing, {
    senderId: memberA.id,
    receiverId: memberB.id,
    contactName: 'Suresh Mehta',
    contactPhone: '9820012345',
    requirement: 'Cloud Migration',
  });
  assert.equal(notDupDiffReq, undefined);

  const notDupRejected = findDuplicateReferral(existing, {
    senderId: memberA.id,
    receiverId: memberB.id,
    contactName: 'Old Contact',
    contactPhone: '9820099999',
    requirement: 'Website Audit',
  });
  assert.equal(notDupRejected, undefined);

  assert.equal(resolveSlipAmount({ business_value: 5000 }, { business_amount: 12000 }), 12000);
  assert.equal(resolveSlipAmount({ business_value: 5000 }, undefined), 5000);
  assert.equal(idsMatch('USER-A', ' user-a '), true);
});

test('resolveReferralParticipants & resolveSlipDisplayParticipants map sender/receiver IDs accurately across chapters and handle unavailable members', () => {
  const crossChapterMember = {
    id: 'user-cross-id',
    uid: 'user-cross-uid',
    name: 'Kavya Nair',
    role: 'MEMBER',
    chapter_id: 'chap-2',
  };
  const deletedMember = {
    id: 'user-deleted-id',
    uid: 'user-deleted-uid',
    name: 'Rohan Joshi',
    role: 'MEMBER',
    chapter_id: 'chap-1',
    status: 'DELETED',
    deleted: true,
  };

  const usersMap = buildUsersLookupMap([
    memberA,
    memberB,
    crossChapterMember,
    deletedMember,
  ]);

  // Same-chapter referral: Aarav refers to Bhavna (never swapped)
  const refSame = {
    id: 'ref-same',
    sender_id: memberA.id,
    receiver_id: memberB.id,
    senderName: 'Member',
    receiverName: 'Member',
  };
  const resolvedSame = resolveReferralParticipants(refSame, usersMap);
  assert.equal(resolvedSame.referredByName, 'Aarav Sharma');
  assert.equal(resolvedSame.referredToName, 'Bhavna Patel');
  assert.equal(resolvedSame.isReferredByUnavailable, false);
  assert.equal(resolvedSame.isReferredToUnavailable, false);

  // Cross-chapter referral & deleted receiver
  const refCrossDeleted = {
    id: 'ref-cross-deleted',
    from_user_id: crossChapterMember.uid,
    to_user_id: deletedMember.id,
  };
  const resolvedCross = resolveReferralParticipants(refCrossDeleted, usersMap);
  assert.equal(resolvedCross.referredByName, 'Kavya Nair');
  assert.equal(resolvedCross.referredToName, 'Rohan Joshi (Unavailable)');
  assert.equal(resolvedCross.isReferredByUnavailable, false);
  assert.equal(resolvedCross.isReferredToUnavailable, true);

  // Missing user ID gracefully falls back to Unavailable Member
  const refMissing = {
    id: 'ref-missing',
    sender_id: 'non-existent-id',
    receiver_id: memberA.uid,
  };
  const resolvedMissing = resolveReferralParticipants(refMissing, usersMap);
  assert.equal(resolvedMissing.referredByName, 'Unavailable Member');
  assert.equal(resolvedMissing.referredToName, 'Aarav Sharma');
  assert.equal(resolvedMissing.isReferredByUnavailable, true);
  assert.equal(resolvedMissing.isReferredToUnavailable, false);

  // Thank You Slip: Bhavna (from_user_id) sends TYS to Kavya (to_user_id)
  const slipCross = {
    id: 'slip-cross',
    from_user_id: memberB.id,
    to_user_id: crossChapterMember.uid,
  };
  const resolvedSlip = resolveSlipDisplayParticipants(slipCross, usersMap);
  assert.equal(resolvedSlip.givenByName, 'Bhavna Patel');
  assert.equal(resolvedSlip.receivedByName, 'Kavya Nair');
  assert.equal(resolvedSlip.isGivenByUnavailable, false);
  assert.equal(resolvedSlip.isReceivedByUnavailable, false);

  // Thank You Slip involving deleted/missing member never shows "Member" or swaps sides
  const slipDeleted = {
    id: 'slip-deleted',
    submitted_by: deletedMember.uid,
    to_user_id: 'missing-receiver-id',
  };
  const resolvedSlipDeleted = resolveSlipDisplayParticipants(slipDeleted, usersMap);
  assert.equal(resolvedSlipDeleted.givenByName, 'Rohan Joshi (Unavailable)');
  assert.equal(resolvedSlipDeleted.receivedByName, 'Unavailable Member');
  assert.equal(resolvedSlipDeleted.isGivenByUnavailable, true);
  assert.equal(resolvedSlipDeleted.isReceivedByUnavailable, true);
});

