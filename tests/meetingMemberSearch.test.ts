import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterMeetingMembers,
  normalizePhoneDigits,
  SearchableMeetingMember
} from '../src/utils/meetingMemberSearch';

const sampleMembers: SearchableMeetingMember[] = [
  {
    mId: 'uid-101',
    memberName: 'Aarav Sharma',
    mobileNumber: '+91 98765 43210',
    memberCode: 'SSK-001',
    roleLabel: 'PRESIDENT'
  },
  {
    mId: 'uid-102',
    memberName: 'Priya Patel',
    mobileNumber: '9123456789',
    memberCode: 'SSK-002',
    roleLabel: 'TREASURER'
  },
  {
    mId: 'uid-103',
    memberName: 'Rohan Deshmukh',
    mobileNumber: '+91-99887-76655',
    memberCode: 'SSK-015',
    roleLabel: ''
  }
];

test('normalizePhoneDigits strips non-digit characters cleanly', () => {
  assert.equal(normalizePhoneDigits('+91 98765-43210'), '919876543210');
  assert.equal(normalizePhoneDigits(''), '');
});

test('filterMeetingMembers matches case-insensitive partial names, mobile numbers, and member IDs', () => {
  // Empty / whitespace returns all members
  assert.equal(filterMeetingMembers(sampleMembers, '').length, 3);
  assert.equal(filterMeetingMembers(sampleMembers, '   ').length, 3);

  // Case-insensitive partial name search
  const byName = filterMeetingMembers(sampleMembers, 'aarav');
  assert.equal(byName.length, 1);
  assert.equal(byName[0].mId, 'uid-101');

  const byLastNameUpper = filterMeetingMembers(sampleMembers, 'PATEL');
  assert.equal(byLastNameUpper.length, 1);
  assert.equal(byLastNameUpper[0].mId, 'uid-102');

  // Partial mobile number search across formatted numbers
  const byMobileDigits = filterMeetingMembers(sampleMembers, '99887');
  assert.equal(byMobileDigits.length, 1);
  assert.equal(byMobileDigits[0].memberName, 'Rohan Deshmukh');

  const byMobileSuffix = filterMeetingMembers(sampleMembers, '43210');
  assert.equal(byMobileSuffix.length, 1);
  assert.equal(byMobileSuffix[0].mId, 'uid-101');

  // Member ID / code search
  const byMemberCode = filterMeetingMembers(sampleMembers, 'ssk-015');
  assert.equal(byMemberCode.length, 1);
  assert.equal(byMemberCode[0].mId, 'uid-103');

  const byUid = filterMeetingMembers(sampleMembers, 'uid-102');
  assert.equal(byUid.length, 1);
  assert.equal(byUid[0].memberName, 'Priya Patel');

  // No matches returns empty array
  const noMatches = filterMeetingMembers(sampleMembers, 'nonexistent-member');
  assert.equal(noMatches.length, 0);
});
