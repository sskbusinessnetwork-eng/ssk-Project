import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addCalendarYearsYMD,
  buildSyncedSubscriptionPayload,
  computeSubscriptionStatusFromDates,
  diffDaysBetweenYMD,
  formatDateDDMMYYYY,
  formatDateForInputYMD,
  formatDateForStorageDMY,
  getSubscriptionDates,
  getTodayISTYMD,
  parseCalendarDateParts,
  parseDateToYYYYMMDD,
} from '../src/utils/memberStatus';
import { calculateSubscriptionDetails } from '../src/utils/timeUtils';
import { keysToCamel } from '../src/lib/database';

test('parseCalendarDateParts handles DD-MM-YYYY, YYYY-MM-DD, and UTC midnight ISO strings without -1 day shift', () => {
  const fromDmy = parseCalendarDateParts('23-08-2026');
  assert.deepEqual(fromDmy, {
    year: 2026,
    month: 8,
    day: 23,
    ymd: '2026-08-23',
    dmy: '23-08-2026',
  });

  const fromSlash = parseCalendarDateParts('22/08/2027');
  assert.equal(fromSlash?.ymd, '2027-08-22');
  assert.equal(fromSlash?.dmy, '22-08-2027');

  const fromYmd = parseCalendarDateParts('2027-08-22');
  assert.equal(fromYmd?.dmy, '22-08-2027');

  // Critical regression check: UTC midnight ISO must NOT shift to 21-08-2027 in negative UTC offsets
  const fromIsoMidnight = parseCalendarDateParts('2027-08-22T00:00:00.000Z');
  assert.equal(fromIsoMidnight?.ymd, '2027-08-22');
  assert.equal(fromIsoMidnight?.dmy, '22-08-2027');

  // Invalid calendar dates must be rejected instead of rolling over to March
  assert.equal(parseCalendarDateParts('31-02-2026'), null);
  assert.equal(parseCalendarDateParts('Invalid Date'), null);
  assert.equal(parseCalendarDateParts(''), null);
  assert.equal(parseCalendarDateParts(null), null);
});

test('round-trip formatting between <input type="date"> (YYYY-MM-DD) and Supabase/UI (DD-MM-YYYY)', () => {
  const selectedStart = '2026-04-01';
  const selectedEnd = '2027-03-31';

  const storedStart = formatDateForStorageDMY(selectedStart);
  const storedEnd = formatDateForStorageDMY(selectedEnd);
  assert.equal(storedStart, '01-04-2026');
  assert.equal(storedEnd, '31-03-2027');

  assert.equal(formatDateDDMMYYYY(storedStart), '01-04-2026');
  assert.equal(formatDateDDMMYYYY(storedEnd), '31-03-2027');
  assert.equal(formatDateForInputYMD(storedStart), '2026-04-01');
  assert.equal(formatDateForInputYMD(storedEnd), '2027-03-31');

  assert.equal(parseDateToYYYYMMDD('22-08-2027').ymd, '2027-08-22');
});

test('addCalendarYearsYMD handles standard dates and leap day without timezone drift', () => {
  assert.equal(addCalendarYearsYMD('2026-08-23', 1), '2027-08-23');
  assert.equal(addCalendarYearsYMD('23-08-2026', 1), '2027-08-23');
  assert.equal(addCalendarYearsYMD('29-02-2024', 1), '2025-02-28');
  assert.equal(addCalendarYearsYMD('2024-02-29', 4), '2028-02-29');
});

test('keysToCamel does not overwrite populated subscription dates when sibling columns are null', () => {
  const rawDbRow = {
    id: 'user-1',
    subscriptionStart: '23-08-2026',
    subscription_start: null,
    subscriptionStartDate: '23-08-2026',
    subscriptionEnd: null,
    subscription_end: '22-08-2027',
    subscriptionEndDate: null,
  };

  const camel = keysToCamel(rawDbRow);
  assert.equal(camel.subscriptionStart, '23-08-2026');
  assert.equal(camel.subscriptionStartDate, '23-08-2026');
  assert.equal(camel.subscriptionEnd, '22-08-2027');

  const resolved = getSubscriptionDates(camel);
  assert.equal(resolved.startDisplay, '23-08-2026');
  assert.equal(resolved.endDisplay, '22-08-2027');
  assert.equal(resolved.startDateStr, '2026-08-23');
  assert.equal(resolved.endDateStr, '2027-08-22');
});

test('getSubscriptionDates never falls back to createdAt/created_at when subscription dates are missing', () => {
  const memberWithoutSub = {
    id: 'user-no-sub',
    createdAt: '2025-01-10T10:00:00.000Z',
    created_at: '2025-01-10T10:00:00.000Z',
    subscriptionStart: null,
    subscriptionEnd: null,
  };
  const dates = getSubscriptionDates(memberWithoutSub);
  assert.equal(dates.startDateStr, '');
  assert.equal(dates.endDateStr, '');
  assert.equal(dates.startDisplay, '');
  assert.equal(dates.endDisplay, '');
});

test('buildSyncedSubscriptionPayload and status helpers classify Active, Pending, and Expired accurately in IST', () => {
  const fixedNow = new Date('2026-08-25T10:00:00.000Z'); // IST 2026-08-25
  assert.equal(getTodayISTYMD(fixedNow), '2026-08-25');

  const activePayload = buildSyncedSubscriptionPayload('2026-08-01', '2027-07-31', fixedNow);
  assert.equal(activePayload.subscription_start, '01-08-2026');
  assert.equal(activePayload.subscriptionStart, '01-08-2026');
  assert.equal(activePayload.subscriptionStartDate, '01-08-2026');
  assert.equal(activePayload.subscription_end, '31-07-2027');
  assert.equal(activePayload.subscriptionEnd, '31-07-2027');
  assert.equal(activePayload.subscriptionEndDate, '31-07-2027');
  assert.equal(activePayload.subscriptionStatus, 'Active');
  assert.equal(activePayload.membershipStatus, 'ACTIVE');

  assert.equal(computeSubscriptionStatusFromDates('2026-09-01', '2027-08-31', fixedNow), 'Pending');
  assert.equal(computeSubscriptionStatusFromDates('2025-01-01', '2026-08-24', fixedNow), 'Inactive / Expired');
  assert.equal(computeSubscriptionStatusFromDates('2025-01-01', '2026-08-25', fixedNow), 'Active');
  assert.equal(diffDaysBetweenYMD('2026-08-25', '2026-09-24'), 30);

  const todayDmy = formatDateDDMMYYYY(getTodayISTYMD());
  const detailsToday = calculateSubscriptionDetails(todayDmy);
  assert.equal(detailsToday.daysRemaining, 0);
  assert.equal(detailsToday.isExpired, false);
  assert.equal(detailsToday.isExpiring30, true);
});
