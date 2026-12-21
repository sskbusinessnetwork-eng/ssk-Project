import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MEETING_UPI_QR_IMAGE_URL,
  isUpiPaymentOption,
  mapSavedPaymentToDropdownOption,
  resolveUpdatePaymentAmount,
  createUpiPaymentRecord,
  upsertUpiPaymentRecord,
  buildSingleMemberUpiPersistencePayload
} from '../src/utils/meetingUpiPayment';

test('MEETING_UPI_QR_IMAGE_URL and UPI option detection match requirements', () => {
  assert.equal(
    MEETING_UPI_QR_IMAGE_URL,
    'https://wfbkgfotpzscjyaanzpx.supabase.co/storage/v1/object/public/profile_photos/QR/Screenshot%202026-12-18%20120249.png'
  );

  assert.equal(isUpiPaymentOption('Paid via UPI'), true);
  assert.equal(isUpiPaymentOption('Paid UPI'), true);
  assert.equal(isUpiPaymentOption('UPI'), true);
  assert.equal(isUpiPaymentOption('Paid Cash'), false);
  assert.equal(isUpiPaymentOption('Wallet'), false);
  assert.equal(isUpiPaymentOption('Not Paid'), false);
  assert.equal(isUpiPaymentOption(''), false);
});

test('mapSavedPaymentToDropdownOption preserves existing saved payment records', () => {
  assert.equal(mapSavedPaymentToDropdownOption('PAID', 'UPI', 'Present'), 'Paid UPI');
  assert.equal(mapSavedPaymentToDropdownOption('PAID', 'CASH', 'Present'), 'Paid Cash');
  assert.equal(mapSavedPaymentToDropdownOption('PAID', 'WALLET', 'Late'), 'Wallet');
  assert.equal(mapSavedPaymentToDropdownOption('NOT PAID', '', 'Present'), 'Not Paid');
  assert.equal(mapSavedPaymentToDropdownOption('', '', 'Pending'), '');
});

test('resolveUpdatePaymentAmount updates dynamically with Update Payment amount changes', () => {
  assert.equal(resolveUpdatePaymentAmount(500, 0), 500);
  assert.equal(resolveUpdatePaymentAmount(750, 500), 750);
  assert.equal(resolveUpdatePaymentAmount(0, 350), 350);
  assert.equal(resolveUpdatePaymentAmount('', 0), 0);
});

test('createUpiPaymentRecord and upsertUpiPaymentRecord save required fields and prevent duplicates', () => {
  const firstRecord = createUpiPaymentRecord({
    meetingId: 'mtg-101',
    memberId: 'mem-1',
    memberName: 'Aarav Sharma',
    amount: 500,
    paymentDate: '2026-12-18',
    transactionReference: '  UTR99887766  ',
    confirmedBy: 'admin-1',
    confirmedByName: 'Chapter Admin'
  });

  assert.equal(firstRecord.paymentKey, 'mtg-101:mem-1');
  assert.equal(firstRecord.memberId, 'mem-1');
  assert.equal(firstRecord.memberName, 'Aarav Sharma');
  assert.equal(firstRecord.amount, 500);
  assert.equal(firstRecord.paymentMethod, 'UPI');
  assert.equal(firstRecord.paymentStatus, 'PAID');
  assert.equal(firstRecord.paymentDate, '2026-12-18');
  assert.equal(firstRecord.transactionReference, 'UTR99887766');

  const firstUpsert = upsertUpiPaymentRecord({}, firstRecord);
  assert.equal(firstUpsert.ok, true);
  assert.equal(firstUpsert.isDuplicateSameRecord, false);
  assert.equal(Object.keys(firstUpsert.records).length, 1);

  // Re-confirming identical payment for same member does not create a second record
  const repeatUpsert = upsertUpiPaymentRecord(firstUpsert.records, firstRecord);
  assert.equal(repeatUpsert.ok, true);
  assert.equal(repeatUpsert.isDuplicateSameRecord, true);
  assert.equal(Object.keys(repeatUpsert.records).length, 1);

  // Using the same transactionReference for a different member is rejected
  const duplicateRefRecord = createUpiPaymentRecord({
    meetingId: 'mtg-101',
    memberId: 'mem-2',
    memberName: 'Priya Patel',
    amount: 500,
    paymentDate: '2026-12-18',
    transactionReference: 'utr99887766'
  });
  const conflictRes = upsertUpiPaymentRecord(firstUpsert.records, duplicateRefRecord);
  assert.equal(conflictRes.ok, false);
  assert.match(conflictRes.error || '', /already recorded/i);
  assert.equal(Object.keys(conflictRes.records).length, 1);

  // Empty transaction reference is allowed for multiple distinct members without conflict
  const secondMemberNoRef = createUpiPaymentRecord({
    meetingId: 'mtg-101',
    memberId: 'mem-2',
    memberName: 'Priya Patel',
    amount: 500,
    paymentDate: '2026-12-18',
    transactionReference: ''
  });
  const validSecondRes = upsertUpiPaymentRecord(firstUpsert.records, secondMemberNoRef);
  assert.equal(validSecondRes.ok, true);
  assert.equal(Object.keys(validSecondRes.records).length, 2);
});

test('buildSingleMemberUpiPersistencePayload preserves existing saved payments for other members', () => {
  const existingMeeting = {
    id: 'mtg-101',
    meetingAmount: 500,
    attendance: { 'mem-0': 'Present' },
    paymentStatus: { 'mem-0': 'PAID' },
    paymentMethods: { 'mem-0': 'CASH' },
    amountCollected: { 'mem-0': 500 },
    memberNotes: {
      __meetingAmount: 500,
      __paymentStatus: { 'mem-0': 'PAID' },
      __paymentMethods: { 'mem-0': 'CASH' },
      __amountCollected: { 'mem-0': 500 }
    }
  };

  const record = createUpiPaymentRecord({
    meetingId: 'mtg-101',
    memberId: 'mem-1',
    memberName: 'Aarav Sharma',
    amount: 500,
    paymentDate: '2026-12-18',
    transactionReference: 'UPI12345'
  });

  const payload = buildSingleMemberUpiPersistencePayload({
    meeting: existingMeeting,
    memberId: 'mem-1',
    attendanceStatus: 'Present',
    record,
    mergedUpiRecords: { 'mem-1': record },
    configuredMeetingAmount: 500
  });

  // Existing member mem-0 stays completely intact
  assert.equal(payload.paymentStatus['mem-0'], 'PAID');
  assert.equal(payload.paymentMethods['mem-0'], 'CASH');
  assert.equal(payload.amountCollected['mem-0'], 500);

  // Confirmed member mem-1 is saved cleanly
  assert.equal(payload.paymentStatus['mem-1'], 'PAID');
  assert.equal(payload.paymentMethods['mem-1'], 'UPI');
  assert.equal(payload.amountCollected['mem-1'], 500);
  assert.equal(payload.memberNotes.__upiPaymentRecords['mem-1'].transactionReference, 'UPI12345');
});
