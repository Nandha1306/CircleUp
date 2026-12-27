import type { Poll } from '../polls-ui/model';
import type { EventInput } from './api';

export type WinnerDraft = {
  title: string;
  place: string;
  date: string;
  time: string;
  timeZone: string;
  reminder: string;
};

export function winningOption(poll: Poll) {
  if (poll.state !== 'closed' || !poll.closedAt || poll.result !== 'winner' || !poll.winnerOptionId) return;
  return poll.options.find(option => option.id === poll.winnerOptionId);
}

export function deviceTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function winnerDraft(poll: Poll, timeZone = deviceTimeZone()): WinnerDraft {
  const winner = winningOption(poll);
  if (!winner) throw new Error('A closed poll with a winner is required.');
  return { title: poll.question, place: winner.label, date: '', time: '', timeZone, reminder: '60' };
}

/** A formatter that reads an instant as wall-clock parts in one IANA zone. */
function zoneFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', era: 'short',
  });
}

/** The reverse of zonedStart: the date and time to show in a form for a saved instant. */
export function zonedFields(startsAt: string, timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    zoneFormatter(timeZone).formatToParts(new Date(startsAt)).map(part => [part.type, part.value]),
  );

  return {
    date: `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

// Interpret the entered civil time in the selected IANA zone. A skipped clock
// time has no matching instant. For a repeated time, use the earlier instant.
export function zonedStart(date: string, time: string, timeZone: string): string {
  const invalid = () => new Error('Enter a valid date and time in the selected timezone.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw invalid();
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const asUtc = (y: number, m: number, d: number, h: number, min: number, sec = 0) => {
    const value = new Date(0);
    value.setUTCFullYear(y, m - 1, d);
    value.setUTCHours(h, min, sec, 0);
    return value.getTime();
  };
  const civil = asUtc(year, month, day, hour, minute);
  const probe = new Date(civil);
  if (year < 1 || probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 ||
      probe.getUTCDate() !== day || hour > 23 || minute > 59) throw invalid();

  let formatter: Intl.DateTimeFormat;
  try {
    if (!timeZone || timeZone.length > 80) throw invalid();
    formatter = zoneFormatter(timeZone);
  } catch {
    throw new Error('Enter a valid IANA timezone, such as Europe/London.');
  }

  const local = (instant: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(part => [part.type, part.value]));
    const y = Number(parts.year);
    return asUtc(parts.era === 'BC' ? 1 - y : y, Number(parts.month), Number(parts.day),
      Number(parts.hour), Number(parts.minute), Number(parts.second));
  };
  const offsets = new Set<number>();
  for (const sample of [civil - 86400000, civil, civil + 86400000]) {
    offsets.add(local(sample) - sample);
  }
  const matches = [...offsets].map(offset => civil - offset).filter(value => local(value) === civil);
  if (!matches.length) throw new Error('That local time does not exist in the selected timezone.');
  const result = new Date(Math.min(...matches));
  if (result.getUTCFullYear() < 1 || result.getUTCFullYear() > 9999) throw invalid();
  return result.toISOString();
}

export function winnerInput(draft: WinnerDraft, sourcePollId: string): EventInput {
  const title = draft.title.trim();
  const place = draft.place.trim();
  if (!title || title.length > 120 || title.includes('\0')) {
    throw new Error('Enter an event title of up to 120 characters.');
  }
  if (!place || place.length > 200 || place.includes('\0')) {
    throw new Error('Enter a place of up to 200 characters.');
  }
  const reminder = draft.reminder.trim();
  if (reminder && (!/^\d+$/.test(reminder) || Number(reminder) > 10080)) {
    throw new Error('Enter reminder minutes from 0 to 10080, or leave blank for none.');
  }
  const timeZone = draft.timeZone.trim();
  return {
    title, place, timeZone, startsAt: zonedStart(draft.date, draft.time, timeZone),
    reminderMinutes: reminder ? [Number(reminder)] : [], sourcePollId,
  };
}
