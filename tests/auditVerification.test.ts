import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTodayISTYMD,
  diffDaysBetweenYMD,
  getSubscriptionStatus,
  parseDateToYYYYMMDD
} from '../src/utils/memberStatus';
import { calculateSubscriptionDetails } from '../src/utils/timeUtils';
import {
  extractWalletTransactionsFromUserRow,
  calculateWalletSummary
} from '../src/services/walletService';
import { deduplicateSlips } from '../src/utils/deduplicateSlips';
import {
  calculateMemberGrowthScoreData,
  getISTDateString,
  getISTDayBounds
} from '../src/utils/growthScore';
import { isNormalReferral, isOfflineReferral } from '../src/types';
import {
  extractCleanPhotoUrl,
  extractMemberExtraData
} from '../src/components/OfflineReferralMemberSelect';

test('IST date helpers handle UTC midnight rollover accurately', () => {
  // 2026-12-16 19:00:00Z is already 2026-12-17 00:30:00 IST (UTC+05:30)
  const utcEvening = new Date('2026-12-16T19:00:00.000Z');
  assert.equal(getTodayISTYMD(utcEvening), '2026-12-17');
  assert.equal(getISTDateString(utcEvening), '2026-12-17');

  // 2026-12-16 18:00:00Z is 2026-12-16 23:30:00 IST
  const utcAfternoon = new Date('2026-12-16T18:00:00.000Z');
  assert.equal(getTodayISTYMD(utcAfternoon), '2026-12-16');

  const bounds = getISTDayBounds('2026-12-17T00:15:00+05:30');
  assert.equal(bounds.start.toISOString(), '2026-12-16T18:30:00.000Z');
  assert.equal(bounds.end.toISOString(), '2026-12-17T18:29:59.999Z');

  assert.equal(diffDaysBetweenYMD('2026-12-10', '2026-12-17'), 7);
  assert.equal(diffDaysBetweenYMD('2026-12-17', '2026-12-15'), -2);
  assert.equal(diffDaysBetweenYMD('', '2026-12-15'), null);
});

test('getSubscriptionStatus evaluates Active, Pending, Expired, and MASTER_ADMIN', () => {
  const todayIST = getTodayISTYMD();
  const futureDays = (offset: number) => {
    const [y, m, d] = todayIST.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().split('T')[0];
  };

  assert.equal(getSubscriptionStatus({ role: 'MASTER_ADMIN' }), 'Active');
  assert.equal(
    getSubscriptionStatus({
      subscriptionStart: futureDays(-10),
      subscriptionEnd: futureDays(10)
    }),
    'Active'
  );
  // End date equal to today in IST remains Active (inclusive)
  assert.equal(
    getSubscriptionStatus({
      subscriptionStart: futureDays(-30),
      subscriptionEnd: todayIST
    }),
    'Active'
  );
  assert.equal(
    getSubscriptionStatus({
      subscriptionStart: futureDays(-30),
      subscriptionEnd: futureDays(-1)
    }),
    'Inactive / Expired'
  );
  assert.equal(
    getSubscriptionStatus({
      subscriptionStart: futureDays(5),
      subscriptionEnd: futureDays(365)
    }),
    'Pending'
  );

  assert.equal(parseDateToYYYYMMDD('24/07/2027').ymd, '2027-07-24');
  assert.equal(parseDateToYYYYMMDD('2027-07-24').ymd, '2027-07-24');
});

test('calculateSubscriptionDetails computes IST remaining days and flags', () => {
  const todayIST = getTodayISTYMD();
  const addDaysYMD = (offset: number) => {
    const [y, m, d] = todayIST.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().split('T')[0];
  };

  const expiringSoon = calculateSubscriptionDetails(addDaysYMD(15));
  assert.equal(expiringSoon.daysRemaining, 15);
  assert.equal(expiringSoon.isExpired, false);
  assert.equal(expiringSoon.isExpiring30, true);

  const activeLong = calculateSubscriptionDetails(addDaysYMD(120));
  assert.equal(activeLong.daysRemaining, 120);
  assert.equal(activeLong.isExpired, false);
  assert.equal(activeLong.isExpiring30, false);

  const expired = calculateSubscriptionDetails(addDaysYMD(-3));
  assert.equal(expired.daysRemaining, -3);
  assert.equal(expired.isExpired, true);
  assert.equal(expired.isExpiring30, false);
  assert.equal(expired.monthsRemaining, 0);

  // DD-MM-YYYY formatting support
  const [y, m, d] = addDaysYMD(5).split('-');
  const ddmmyyyy = calculateSubscriptionDetails(`${d}-${m}-${y}`);
  assert.equal(ddmmyyyy.daysRemaining, 5);
  assert.equal(ddmmyyyy.isExpiring30, true);

  const invalid = calculateSubscriptionDetails('not-a-date');
  assert.equal(invalid.daysRemaining, 0);
  assert.equal(invalid.isExpired, false);
});

test('walletService extracts JSON & delimiter transactions, deduplicates, and rounds balances cleanly', () => {
  const txList = [
    { id: 't1', type: 'CREDIT', amount: 1000.125, paymentType: 'UPI', date: '2026-12-01' },
    { id: 't1', type: 'CREDIT', amount: 1000.125, paymentType: 'UPI', date: '2026-12-01' }, // duplicate
    { id: 't2', type: 'DEBIT', amount: 300.004, paymentType: 'WALLET', date: '2026-12-02', meetingId: 'm1' }
  ];

  const jsonUser = {
    id: 'u1',
    profile_photo: JSON.stringify({
      url: 'https://example.com/photo.jpg',
      extra: { wallet_transactions: txList }
    })
  };
  const extractedJson = extractWalletTransactionsFromUserRow(jsonUser);
  assert.equal(extractedJson.length, 2);

  const pipeUser = {
    id: 'u1',
    profile_photo: `https://example.com/photo.jpg|||${JSON.stringify({ wallet_transactions: txList })}`
  };
  const extractedPipe = extractWalletTransactionsFromUserRow(pipeUser);
  assert.equal(extractedPipe.length, 2);

  const summary = calculateWalletSummary('u1', extractedJson);
  assert.equal(summary.totalCredits, 1000.13);
  assert.equal(summary.totalDebits, 300);
  assert.equal(summary.availableBalance, 700.13);

  const overDebited = calculateWalletSummary('u1', [
    { id: 'c1', memberId: 'u1', type: 'CREDIT', amount: 100, paymentType: 'CASH', date: '2026-12-01', reason: 'Deposit', description: '', createdAt: '2026-12-01T00:00:00Z' },
    { id: 'd1', memberId: 'u1', type: 'DEBIT', amount: 250, paymentType: 'WALLET', date: '2026-12-02', reason: 'Fee', description: '', createdAt: '2026-12-02T00:00:00Z' }
  ]);
  assert.equal(overDebited.availableBalance, 0);
});

test('deduplicateSlips keeps latest slip per referral_id and preserves non-referral slips', () => {
  const slips = [
    { id: 's1', referral_id: 'r1', business_value: 1000, created_at: '2026-12-01T10:00:00Z' },
    { id: 's2', referral_id: 'r1', business_value: 2500, created_at: '2026-12-02T10:00:00Z' },
    { id: 's3', referral_id: '', business_value: 5000, created_at: '2026-12-03T10:00:00Z' },
    { id: 's4', referral_id: null, business_value: 1500, created_at: '2026-12-04T10:00:00Z' }
  ];

  const deduped = deduplicateSlips(slips);
  assert.equal(deduped.length, 3);
  const forR1 = deduped.find((s) => s.referral_id === 'r1');
  assert.equal(forR1?.id, 's2');
  assert.equal(forR1?.business_value, 2500);
});

test('referral classification and growth score calculation stay consistent', () => {
  assert.equal(isOfflineReferral({ id: 'offline_123', status: 'Pending' }), true);
  assert.equal(isOfflineReferral({ id: 'r1', is_offline: true }), true);
  assert.equal(isOfflineReferral({ id: 'r2', referral_type: 'offline' }), true);
  assert.equal(isOfflineReferral({ id: 'r3', status: 'OFFLINE' }), true);
  assert.equal(isNormalReferral({ id: 'r4', status: 'Pending', requirement: 'Web Design' }), true);
  assert.equal(isNormalReferral({ id: 'r5', notes: 'Customer need [Offline Referral]' }), false);

  const day = getTodayISTYMD();
  const result = calculateMemberGrowthScoreData({
    profile: {
      uid: 'u1',
      id: 'u1',
      name: 'Test Member',
      phone: '+919876543210',
      category: 'IT',
      businessName: 'SSK Tech',
      chapter_id: 'c1',
      state: 'Maharashtra',
      city: 'Pune',
      area: 'Kothrud',
      address: '123 Main Rd',
      updated_at: `${day}T09:00:00+05:30`
    },
    allReferrals: [
      { id: 'r1', fromUserId: 'u1', toUserId: 'u2', status: 'Pending', created_at: `${day}T10:00:00+05:30` },
      { id: 'r_off', fromUserId: 'u1', toUserId: 'u2', is_offline: true, status: 'CONVERTED', created_at: `${day}T11:00:00+05:30` }
    ],
    oneToOnes: [
      { id: 'o1', sender_id: 'u1', receiver_id: 'u2', status: 'COMPLETED', scheduled_date: day, date: day }
    ],
    guestInvitations: [
      { id: 'g1', invited_by: 'u1', status: 'Pending', created_at: `${day}T12:00:00+05:30`, meeting_date: day }
    ],
    allSlips: [
      { id: 's1', fromUserId: 'u1', toUserId: 'u2', referral_id: 'r1', business_value: 10000, created_at: `${day}T13:00:00+05:30` }
    ],
    testimonials: [
      { id: 't1', author_id: 'u1', receiver_id: 'u2', referral_id: 'r1', created_at: `${day}T14:00:00+05:30` }
    ],
    meetings: [
      { id: 'm1', date: day, attendance: { u1: 'PRESENT' } }
    ],
    allUsers: [
      { id: 'u1', uid: 'u1', name: 'Test Member' },
      { id: 'u2', uid: 'u2', name: 'Other Member' }
    ],
    activeDateRange: {
      start: new Date(`${day}T00:00:00+05:30`),
      end: new Date(`${day}T23:59:59+05:30`)
    }
  });

  assert.equal(Number.isFinite(result.score), true);
  assert.equal(result.score > 0 && result.score <= 100, true);
  assert.equal(result.analysed_days, 1);
  assert.equal(Array.isArray(result.tasks), true);
  assert.equal(result.tasks.length > 0, true);
});

test('extractCleanPhotoUrl and extractMemberExtraData handle JSON, delimiter, plain, and malformed formats', () => {
  const jsonPacked = JSON.stringify({
    url: 'https://cdn.example.com/a.png',
    extra: { businessName: 'Alpha Co', category: 'Design' }
  });
  assert.equal(extractCleanPhotoUrl(jsonPacked), 'https://cdn.example.com/a.png');
  assert.deepEqual(extractMemberExtraData(jsonPacked), { businessName: 'Alpha Co', category: 'Design' });

  const pipePacked = 'https://cdn.example.com/b.png|||{"phone":"+919999999999"}';
  assert.equal(extractCleanPhotoUrl(pipePacked), 'https://cdn.example.com/b.png');
  assert.deepEqual(extractMemberExtraData(pipePacked), { phone: '+919999999999' });

  assert.equal(extractCleanPhotoUrl('https://cdn.example.com/c.png'), 'https://cdn.example.com/c.png');
  assert.deepEqual(extractMemberExtraData('not-json|||{bad-json'), {});
  assert.equal(extractCleanPhotoUrl('{bad-json'), '');
});
