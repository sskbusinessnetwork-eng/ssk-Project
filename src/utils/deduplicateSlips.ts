import { parseSafeDate } from './dateUtils';

function getSlipTimestamp(slip: any): number {
  if (!slip) return 0;
  return (
    parseSafeDate(slip.updated_at || slip.updatedAt || slip.created_at || slip.createdAt || slip.date)?.getTime() || 0
  );
}

function getSlipCreatedTimestamp(slip: any): number {
  if (!slip) return 0;
  return (
    parseSafeDate(slip.created_at || slip.createdAt || slip.date)?.getTime() || 0
  );
}

export function deduplicateSlips<T extends Record<string, any>>(slips: T[]): T[] {
  if (!slips || !Array.isArray(slips)) return [];

  const byReferralMap = new Map<string, T>();
  const byIdMap = new Map<string, T>();
  const withoutReferral: T[] = [];

  for (const s of slips) {
    if (!s) continue;
    const refId = String(s.referral_id || s.referralId || '').trim();
    const slipId = String(s.id || '').trim();

    if (refId && refId !== 'null' && refId !== 'undefined' && refId !== 'N/A') {
      const refKey = refId.toLowerCase();
      if (!byReferralMap.has(refKey)) {
        byReferralMap.set(refKey, s);
      } else {
        const refExisting = byReferralMap.get(refKey)!;
        const refExistingTime = getSlipTimestamp(refExisting);
        const refCurrentTime = getSlipTimestamp(s);
        if (refCurrentTime >= refExistingTime) {
          byReferralMap.set(refKey, s);
        }
      }
    } else if (slipId) {
      const idKey = slipId.toLowerCase();
      if (!byIdMap.has(idKey)) {
        byIdMap.set(idKey, s);
      } else {
        const idExisting = byIdMap.get(idKey)!;
        const idExistingTime = getSlipTimestamp(idExisting);
        const idCurrentTime = getSlipTimestamp(s);
        if (idCurrentTime >= idExistingTime) {
          byIdMap.set(idKey, s);
        }
      }
    } else {
      withoutReferral.push(s);
    }
  }

  const result = [
    ...Array.from(byReferralMap.values()),
    ...Array.from(byIdMap.values()),
    ...withoutReferral
  ];

  const finalMap = new Map<string, T>();
  let anonCounter = 0;
  for (const item of result) {
    const id = String(item.id || '').trim().toLowerCase();
    if (id) {
      if (!finalMap.has(id)) {
        finalMap.set(id, item);
      } else {
        const existing = finalMap.get(id)!;
        if (getSlipTimestamp(item) >= getSlipTimestamp(existing)) {
          finalMap.set(id, item);
        }
      }
    } else {
      finalMap.set(`__anon_${anonCounter++}`, item);
    }
  }

  return Array.from(finalMap.values()).sort((a, b) => {
    const tA = getSlipCreatedTimestamp(a);
    const tB = getSlipCreatedTimestamp(b);
    return tB - tA;
  });
}
