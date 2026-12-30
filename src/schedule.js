// When an IPTV list is read, as one short text: the times, and only if it is not every day, a slash with the days (1 = Monday, 7 = Sunday).
// "16:00", "07:00,19:30", "16:00/67" (weekends), or "off" (only with the button). Times are those of the server.

const MAX_TIMES = 4; // a provider blocks whoever asks too often

export const DEFAULT = '16:00';

// Puts such a text in order ("9:05, 7:00/71" -> "07:00,09:05/17"), or returns '' if it is not one.
export function normalizeSchedule(v) {
  const s = String(v ?? '').replace(/\s/g, '').toLowerCase();
  if (s === 'off') return s;
  const m = /^([\d:,]+)(?:\/([1-7]{1,7}))?$/.exec(s);
  if (!m) return '';
  const times = m[1].split(',').map((x) => /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(x));
  if (times.some((x) => !x) || times.length > MAX_TIMES) return '';
  const days = [...new Set(m[2] || '')].sort().join('');
  const text = [...new Set(times.map((x) => `${x[1].padStart(2, '0')}:${x[2]}`))].sort().join(',');
  return days && days.length < 7 ? `${text}/${days}` : text;
}

// The moments (ms) at which the list should be read, from `from` up to `to` days away from now.
function moments(schedule, now, from, to) {
  const s = normalizeSchedule(schedule) || DEFAULT;
  if (s === 'off') return [];
  const [times, days = '1234567'] = s.split('/');
  const out = [];
  for (let i = from; i <= to; i++) {
    for (const time of times.split(',')) {
      const d = new Date(now);
      d.setDate(d.getDate() + i);
      const [h, m] = time.split(':').map(Number);
      d.setHours(h, m, 0, 0);
      if (days.includes(String(d.getDay() || 7))) out.push(d.getTime());
    }
  }
  return out.sort((a, b) => a - b);
}

// The last moment that has gone by, and the first one to come (null = never).
export const lastSlot = (schedule, now = Date.now()) => moments(schedule, now, -7, 0).filter((x) => x <= now).pop() ?? null;
export const nextSlot = (schedule, now = Date.now()) => moments(schedule, now, 0, 7).find((x) => x > now) ?? null;
