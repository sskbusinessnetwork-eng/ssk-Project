export function parseTimeTo24h(timeStr: string): { hours: number; minutes: number } {
  if (!timeStr) return { hours: 7, minutes: 30 };

  const cleaned = timeStr.trim();
  const isPM = cleaned.toUpperCase().includes('PM');
  const isAM = cleaned.toUpperCase().includes('AM');

  // Strip AM/PM and split by colon
  const onlyTimePart = cleaned.replace(/(AM|PM)/gi, '').trim();
  const parts = onlyTimePart.split(':');
  let hours = parseInt(parts[0], 10);
  let minutes = parts[1] ? parseInt(parts[1], 10) : 0;

  if (isNaN(hours)) hours = 7;
  if (isNaN(minutes)) minutes = 30;

  if (isPM || isAM) {
    if (isPM && hours < 12) {
      hours += 12;
    } else if (isAM && hours === 12) {
      hours = 0;
    }
  }

  return { hours, minutes };
}

export function formatTime12h(timeStr: string): string {
  if (!timeStr) return '07:30 AM';
  const { hours, minutes } = parseTimeTo24h(timeStr);
  const period = hours >= 12 ? 'PM' : 'AM';
  let hours12 = hours % 12;
  if (hours12 === 0) hours12 = 12;
  const padHours = String(hours12).padStart(2, '0');
  const padMinutes = String(minutes).padStart(2, '0');
  return `${padHours}:${padMinutes} ${period}`;
}

export function parseTo12hParts(timeStr: string): { time: string; ampm: 'AM' | 'PM' | '' } {
  if (!timeStr) return { time: ':', ampm: '' };
  
  const cleaned = timeStr.trim();
  const isPM = cleaned.toUpperCase().includes('PM');
  const isAM = cleaned.toUpperCase().includes('AM');
  
  const onlyTimePart = cleaned.replace(/(AM|PM)/gi, '').trim();
  const parts = onlyTimePart.split(':');
  let hours = parseInt(parts[0], 10);
  let minutes = parts[1] ? parseInt(parts[1], 10) : 0;
  
  if (isNaN(hours)) hours = 7;
  if (isNaN(minutes)) minutes = 30;
  
  let period: 'AM' | 'PM' = 'AM';
  if (isPM) {
    period = 'PM';
  } else if (isAM) {
    period = 'AM';
  } else {
    if (hours >= 12) {
      period = 'PM';
    } else {
      period = 'AM';
    }
  }
  
  let hours12 = hours % 12;
  if (hours12 === 0) hours12 = 12;
  
  const formattedTime = `${String(hours12).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  return { time: formattedTime, ampm: period };
}

export function calculateSubscriptionDetails(endDateStr?: string) {
  if (!endDateStr) return { daysRemaining: 0, monthsRemaining: 0, isExpired: false, isExpiring30: false };
  
  let end = new Date(endDateStr);

  const strVal = String(endDateStr).trim();
  const match1 = strVal.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const match2 = strVal.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
  
  if (match1) {
    end = new Date(`${match1[1]}-${match1[2]}-${match1[3]}T12:00:00`);
  } else if (match2) {
    end = new Date(`${match2[3]}-${match2[2]}-${match2[1]}T12:00:00`);
  } else if (isNaN(end.getTime())) {
    return { daysRemaining: 0, monthsRemaining: 0, isExpired: false, isExpiring30: false };
  }

  const istToday = new Date(Date.now() + 19_800_000);
  
  // Set time of both to midnight to count pure full calendar days safely in IST
  const endUtc = Date.UTC(end.getFullYear(), end.getMonth(), end.getDate());
  const todayUtc = Date.UTC(istToday.getUTCFullYear(), istToday.getUTCMonth(), istToday.getUTCDate());
  
  const diffTime = endUtc - todayUtc;
  const daysRemaining = Math.round(diffTime / (1000 * 60 * 60 * 24));
  
  const monthsRemaining = Math.max(0, Math.round(daysRemaining / 30.4));
  
  return {
    daysRemaining,
    monthsRemaining: daysRemaining < 0 ? 0 : monthsRemaining,
    isExpired: daysRemaining < 0,
    isExpiring30: daysRemaining >= 0 && daysRemaining <= 30
  };
}
