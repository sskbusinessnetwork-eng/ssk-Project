import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateIndianMobileNumber,
  extractIndianMobileDigits,
  isSameIndianMobile,
  validateMeetingGuestList,
  resolveInviterDisplayName,
  resolveMeetingGuestsForDisplay,
  doesMeetingMatchGuestQuery,
  filterMeetingsByGuestQuery
} from '../src/utils/meetingGuestUtils';

test('validateIndianMobileNumber validates valid Indian mobile numbers and formats consistently', () => {
  assert.deepEqual(validateIndianMobileNumber('9876543210'), {
    valid: true,
    digits10: '9876543210',
    formatted: '9876543210'
  });

  assert.equal(validateIndianMobileNumber('+91 98765-43210').valid, true);
  assert.equal(validateIndianMobileNumber('+91 98765-43210').digits10, '9876543210');

  assert.equal(validateIndianMobileNumber('09876543210').valid, true);
  assert.equal(validateIndianMobileNumber('09876543210').digits10, '9876543210');

  assert.equal(validateIndianMobileNumber('916123456789').valid, true);
  assert.equal(validateIndianMobileNumber('916123456789').digits10, '6123456789');

  assert.equal(validateIndianMobileNumber('tel:7890123456').valid, true);
  assert.equal(validateIndianMobileNumber('tel:7890123456').digits10, '7890123456');
});

test('validateIndianMobileNumber rejects blanks, short/long digits, non-Indian prefixes, and letters', () => {
  assert.equal(validateIndianMobileNumber('').valid, false);
  assert.equal(validateIndianMobileNumber('   ').valid, false);
  assert.equal(validateIndianMobileNumber('987654321').valid, false); // 9 digits
  assert.equal(validateIndianMobileNumber('5876543210').valid, false); // starts with 5
  assert.equal(validateIndianMobileNumber('1234567890').valid, false); // starts with 1
  assert.equal(validateIndianMobileNumber('98765abc10').valid, false); // letters
  assert.equal(validateIndianMobileNumber('9876543210123').valid, false); // >10 digits after stripping
});

test('extractIndianMobileDigits and isSameIndianMobile normalize formatted numbers accurately', () => {
  assert.equal(extractIndianMobileDigits('+91 (987) 654-3210'), '9876543210');
  assert.equal(extractIndianMobileDigits('09876543210'), '9876543210');
  assert.equal(isSameIndianMobile('+91 98765-43210', '9876543210'), true);
  assert.equal(isSameIndianMobile('09876543210', '919876543210'), true);
  assert.equal(isSameIndianMobile('9876543210', '9123456789'), false);
});

test('validateMeetingGuestList enforces required fields and prevents duplicate guests in the same meeting', () => {
  // Missing Guest Name
  const missingName = validateMeetingGuestList([
    { id: 'g1', guest_name: '   ', guest_phone: '9876543210', invited_by: 'u1', invited_by_name: 'Aarav Sharma' }
  ]);
  assert.equal(missingName.valid, false);

  // Invalid Indian Phone
  const badPhone = validateMeetingGuestList([
    { id: 'g1', guest_name: 'Vikram Joshi', guest_phone: '1234567890', invited_by: 'u1', invited_by_name: 'Aarav Sharma' }
  ]);
  assert.equal(badPhone.valid, false);

  // Missing Inviter
  const missingInviter = validateMeetingGuestList([
    { id: 'g1', guest_name: 'Vikram Joshi', guest_phone: '9876543210', invited_by: '', invited_by_name: '' }
  ]);
  assert.equal(missingInviter.valid, false);

  // Duplicate guest phone inside the same draft list (even with +91 formatting)
  const dupWithinDraft = validateMeetingGuestList([
    { id: 'g1', guest_name: 'Vikram Joshi', guest_phone: '9876543210', invited_by: 'u1', invited_by_name: 'Aarav Sharma' },
    { id: 'g2', guest_name: 'Duplicate Guest', guest_phone: '+91 98765-43210', invited_by: 'u2', invited_by_name: 'Priya Patel' }
  ]);
  assert.equal(dupWithinDraft.valid, false);

  // Duplicate guest phone against existing saved guests on the same meeting
  const dupAgainstExisting = validateMeetingGuestList(
    [{ id: 'new-g', guest_name: 'New Guest', guest_phone: '09876543210', invited_by: 'u1', invited_by_name: 'Aarav' }],
    { existingMeetingGuests: [{ id: 'saved-g1', guest_phone: '9876543210' }] }
  );
  assert.equal(dupAgainstExisting.valid, false);

  // Updating the same guest record (matching id) is allowed
  const validUpdate = validateMeetingGuestList(
    [{ id: 'saved-g1', guest_name: 'Vikram Updated', guest_phone: '+91 9876543210', invited_by: 'u1', invited_by_name: 'Aarav Sharma' }],
    { existingMeetingGuests: [{ id: 'saved-g1', guest_phone: '9876543210' }] }
  );
  assert.equal(validUpdate.valid, true);
});

test('resolveInviterDisplayName and resolveMeetingGuestsForDisplay merge DB and fallback guests without duplicates', () => {
  const usersMap = {
    'u-1': { name: 'Aarav Sharma' },
    'U-2': { displayName: 'Priya Patel' }
  };

  assert.equal(resolveInviterDisplayName({ invited_by: 'u-1', invited_by_name: 'Old Name' }, usersMap), 'Aarav Sharma');
  assert.equal(resolveInviterDisplayName({ invited_by: 'u-2', invited_by_name: 'Fallback' }, usersMap), 'Priya Patel');
  assert.equal(resolveInviterDisplayName({ invited_by: 'u-missing', invited_by_name: 'Rohan Deshmukh' }, usersMap), 'Rohan Deshmukh');

  const meeting = {
    id: 'm-101',
    memberNotes: {
      __guests: [
        { id: 'g-1', guest_name: 'Karan Mehta', guest_phone: '9876543210', invited_by: 'u-1', invited_by_name: 'Aarav' },
        { id: 'g-2', guest_name: 'Neha Verma', guest_phone: '9123456789', invited_by: 'u-2', invited_by_name: 'Priya' }
      ]
    }
  };

  const dbGuestsByMeeting = {
    'm-101': [
      { id: 'g-1', guest_name: 'Karan Mehta', guest_phone: '9876543210', invited_by: 'u-1', invited_by_name: 'Aarav Sharma', status: 'Present' }
    ]
  };

  const resolved = resolveMeetingGuestsForDisplay(meeting, dbGuestsByMeeting, usersMap);
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].guestName, 'Karan Mehta');
  assert.equal(resolved[0].inviterName, 'Aarav Sharma');
  assert.equal(resolved[0].status, 'Present');
  assert.equal(resolved[1].guestName, 'Neha Verma');
  assert.equal(resolved[1].inviterName, 'Priya Patel');
});

test('filterMeetingsByGuestQuery searches accurately by Guest Name, Guest Phone Number, and Inviter Name', () => {
  const usersMap = {
    'u-1': { name: 'Aarav Sharma' },
    'u-2': { name: 'Priya Patel' }
  };

  const meetings = [
    { id: 'm-1', memberNotes: {} },
    { id: 'm-2', memberNotes: {} },
    { id: 'm-3', memberNotes: {} }
  ];

  const guestsByMeeting = {
    'm-1': [
      { id: 'g-1', guest_name: 'Suresh Raina', guest_phone: '9876543210', invited_by: 'u-1', invited_by_name: 'Aarav Sharma' }
    ],
    'm-2': [
      { id: 'g-2', guest_name: 'Ananya Rao', guest_phone: '+91 87654-32109', invited_by: 'u-2', invited_by_name: 'Priya Patel' }
    ]
  };

  // Empty query preserves all meetings
  assert.equal(filterMeetingsByGuestQuery(meetings, '', guestsByMeeting, usersMap).length, 3);
  assert.equal(filterMeetingsByGuestQuery(meetings, '   ', guestsByMeeting, usersMap).length, 3);

  // Guest Name search (case-insensitive)
  const byGuestName = filterMeetingsByGuestQuery(meetings, 'suresh', guestsByMeeting, usersMap);
  assert.deepEqual(byGuestName.map(m => m.id), ['m-1']);

  // Guest Phone search (partial digits across formatted phone)
  const byPhone = filterMeetingsByGuestQuery(meetings, '32109', guestsByMeeting, usersMap);
  assert.deepEqual(byPhone.map(m => m.id), ['m-2']);

  // Inviter Name search
  const byInviter = filterMeetingsByGuestQuery(meetings, 'PRIYA', guestsByMeeting, usersMap);
  assert.deepEqual(byInviter.map(m => m.id), ['m-2']);

  // No match returns empty list
  assert.equal(filterMeetingsByGuestQuery(meetings, 'Zebra', guestsByMeeting, usersMap).length, 0);

  // Direct helper check
  assert.equal(
    doesMeetingMatchGuestQuery(resolveMeetingGuestsForDisplay(meetings[0], guestsByMeeting, usersMap), 'aarav'),
    true
  );
});
