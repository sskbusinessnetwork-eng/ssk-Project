import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isExcludedAdminMember,
  resolveMemberCompanyAndCategory,
  assignCompetitionRanks,
  unpackMemberMetadata,
} from '../src/utils/adminExclusion';

test('isExcludedAdminMember excludes administrative accounts while preserving office bearers and regular members', () => {
  const chapters = [
    {
      id: '02641a97-aa87-47eb-9641-7d5e1551540e',
      chapter_name: 'Malleshwaram Chapter',
      chapter_admin_id: '78f42eb6-7be8-4edb-8371-1b275100c01b',
    },
    {
      id: '5c7e8423-4cdd-4daa-b26d-de0a1b756ddd',
      chapter_name: 'ARJUNA',
      chapter_admin_id: '4f62eb8e-8f20-48ab-ac05-6233822e9c98',
    },
  ];

  // Must EXCLUDE Admin Member accounts
  assert.equal(
    isExcludedAdminMember(
      {
        id: '78f42eb6-7be8-4edb-8371-1b275100c01b',
        name: 'Member Admin',
        role: 'CHAPTER_ADMIN',
        position: 'chapter_admin',
      },
      chapters
    ),
    true
  );

  assert.equal(
    isExcludedAdminMember(
      {
        id: '4f62eb8e-8f20-48ab-ac05-6233822e9c98',
        name: 'Arjuna Chapter',
        role: 'CHAPTER_ADMIN',
        position: 'chapter_admin',
      },
      chapters
    ),
    true
  );

  assert.equal(
    isExcludedAdminMember(
      {
        id: 'master-1',
        name: 'Master Admin',
        role: 'MASTER_ADMIN',
      },
      chapters
    ),
    true
  );

  assert.equal(
    isExcludedAdminMember(
      {
        id: 'named-admin',
        name: 'Admin Member',
        role: 'MEMBER',
      },
      chapters
    ),
    true
  );

  // Must KEEP regular office bearers (President, Vice President, Treasurer, Secretary) & ordinary members
  assert.equal(
    isExcludedAdminMember(
      {
        id: 'pres-1',
        name: 'Kishore B.S',
        role: 'MEMBER',
        position: 'president',
      },
      chapters
    ),
    false
  );

  assert.equal(
    isExcludedAdminMember(
      {
        id: 'vp-1',
        name: 'Sudarshan S Vagale',
        role: 'MEMBER',
        position: 'vice_president',
      },
      chapters
    ),
    false
  );

  assert.equal(
    isExcludedAdminMember(
      {
        id: 'treas-1',
        name: 'Gururaj Harihar',
        role: 'MEMBER',
        position: 'treasurer',
      },
      chapters
    ),
    false
  );

  assert.equal(
    isExcludedAdminMember(
      {
        id: 'sec-1',
        name: 'Regular Secretary',
        role: 'MEMBER',
        position: 'secretary',
      },
      chapters
    ),
    false
  );

  assert.equal(
    isExcludedAdminMember(
      {
        id: 'mem-1',
        name: 'Arjun Rao',
        role: 'MEMBER',
        position: 'member',
      },
      chapters
    ),
    false
  );
});

test('unpackMemberMetadata & resolveMemberCompanyAndCategory extract company and category from profile_photo metadata and fallback cleanly', () => {
  const userWithDelimiter = {
    id: 'u-1',
    name: 'Kishore',
    profile_photo:
      'https://cdn.example.com/photo.jpg|||{"businessName":"A1 Interiors","category":"Interior Design"}',
  };
  assert.deepEqual(unpackMemberMetadata(userWithDelimiter), {
    businessName: 'A1 Interiors',
    category: 'Interior Design',
  });
  assert.deepEqual(resolveMemberCompanyAndCategory(userWithDelimiter), {
    companyName: 'A1 Interiors',
    businessCategory: 'Interior Design',
  });

  const userWithRawJson = {
    id: 'u-2',
    name: 'Priya',
    profile_photo: '{"extra":{"business_name":"Priya Tax","business_category":"Chartered Accountant"}}',
  };
  assert.deepEqual(resolveMemberCompanyAndCategory(userWithRawJson), {
    companyName: 'Priya Tax',
    businessCategory: 'Chartered Accountant',
  });

  assert.deepEqual(resolveMemberCompanyAndCategory({ id: 'u-3', name: 'No Details' }), {
    companyName: 'Not Available',
    businessCategory: 'Not Available',
  });
});

test('assignCompetitionRanks handles ties accurately for Top 5 leaderboards', () => {
  const items = [
    { name: 'Alice', score: 100 },
    { name: 'Bob', score: 100 },
    { name: 'Carol', score: 85 },
    { name: 'Dave', score: 70 },
    { name: 'Eve', score: 70 },
    { name: 'Frank', score: 50 },
  ];

  const ranked = assignCompetitionRanks(items, (x) => x.score);
  assert.deepEqual(
    ranked.slice(0, 5).map((r) => ({ name: r.name, rank: r.rank })),
    [
      { name: 'Alice', rank: 1 },
      { name: 'Bob', rank: 1 },
      { name: 'Carol', rank: 3 },
      { name: 'Dave', rank: 4 },
      { name: 'Eve', rank: 4 },
    ]
  );
  assert.equal(ranked[5].rank, 6);
});
