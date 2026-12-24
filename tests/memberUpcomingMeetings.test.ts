import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getMeetingTimestampInIST,
  sortMemberUpcomingAndPendingMeetings,
  isMemberUpcomingDashboardRole,
  getMemberUpcomingMeetingsDisplay
} from '../src/utils/recurringMeetingUtils';

test('sortMemberUpcomingAndPendingMeetings places nearest future upcoming meeting first and preserves all pending meetings', () => {
  const nowMs = getMeetingTimestampInIST('2026-12-23', '10:00 AM');

  const meetings = [
    { id: 'pending-old', date: '2026-11-01', time: '07:45 AM', status: 'UPCOMING' },
    { id: 'upcoming-far', date: '2027-01-10', time: '07:45 AM', status: 'UPCOMING' },
    { id: 'pending-recent', date: '2026-12-20', time: '07:45 AM', status: 'PENDING' },
    { id: 'upcoming-nearest', date: '2026-12-27', time: '07:45 AM', status: 'UPCOMING' },
    { id: 'upcoming-mid', date: '2027-01-03', time: '07:45 AM', status: 'UPCOMING' },
    { id: 'pending-mid', date: '2026-12-13', time: '07:45 AM', status: 'UPCOMING' }
  ];

  const sorted = sortMemberUpcomingAndPendingMeetings(meetings, nowMs);

  assert.equal(sorted.length, meetings.length);
  assert.deepEqual(
    sorted.map(m => m.id),
    [
      'upcoming-nearest',
      'upcoming-mid',
      'upcoming-far',
      'pending-recent',
      'pending-mid',
      'pending-old'
    ]
  );

  // Collapsed -> 1 meeting, Expanded -> all 6 meetings, Collapsed again -> 1 meeting
  const collapsedInitial = getMemberUpcomingMeetingsDisplay(sorted, false);
  assert.equal(collapsedInitial.length, 1);
  assert.equal(collapsedInitial[0].id, 'upcoming-nearest');

  const expanded = getMemberUpcomingMeetingsDisplay(sorted, true);
  assert.equal(expanded.length, meetings.length);
  assert.deepEqual(expanded.map(m => m.id), sorted.map(m => m.id));

  const collapsedAgain = getMemberUpcomingMeetingsDisplay(sorted, false);
  assert.equal(collapsedAgain.length, 1);
  assert.equal(collapsedAgain[0].id, 'upcoming-nearest');
});

test('sortMemberUpcomingAndPendingMeetings handles pending-only lists and explicit PENDING status accurately', () => {
  const nowMs = getMeetingTimestampInIST('2026-12-23', '10:00 AM');

  const pendingOnly = [
    { id: 'p1', date: '2026-11-28', time: '07:45 AM', status: 'PENDING' },
    { id: 'p2', date: '2026-12-19', time: '07:45 AM', status: 'UPCOMING' },
    { id: 'p3', date: '2026-12-12', time: '07:45 AM', status: 'PENDING' }
  ];

  const sortedPending = sortMemberUpcomingAndPendingMeetings(pendingOnly, nowMs);
  assert.deepEqual(sortedPending.map(m => m.id), ['p2', 'p3', 'p1']);
  assert.equal(getMemberUpcomingMeetingsDisplay(sortedPending, false).length, 1);
  assert.equal(getMemberUpcomingMeetingsDisplay(sortedPending, true).length, 3);

  const withExplicitPendingFutureDate = [
    { id: 'explicit-pending', date: '2026-12-24', time: '07:45 AM', status: 'PENDING' },
    { id: 'true-upcoming', date: '2026-12-27', time: '07:45 AM', status: 'UPCOMING' }
  ];

  const sortedMixed = sortMemberUpcomingAndPendingMeetings(withExplicitPendingFutureDate, nowMs);
  assert.deepEqual(sortedMixed.map(m => m.id), ['true-upcoming', 'explicit-pending']);
});

test('isMemberUpcomingDashboardRole applies to Member accounts (including position holders) and excludes Master/Chapter Admins', () => {
  assert.equal(isMemberUpcomingDashboardRole({ role: 'MEMBER', position: 'member' }), true);
  assert.equal(isMemberUpcomingDashboardRole({ role: 'MEMBER', position: 'president' }), true);
  assert.equal(isMemberUpcomingDashboardRole({ role: 'MEMBER', position: 'vice_president' }), true);
  assert.equal(isMemberUpcomingDashboardRole({ role: 'MEMBER', position: 'treasurer' }), true);
  assert.equal(isMemberUpcomingDashboardRole({ role: 'CHAPTER_ADMIN', position: 'chapter_admin' }), false);
  assert.equal(isMemberUpcomingDashboardRole({ role: 'MEMBER', position: 'chapter_admin' }), false);
  assert.equal(isMemberUpcomingDashboardRole({ role: 'MASTER_ADMIN' }), false);
});
