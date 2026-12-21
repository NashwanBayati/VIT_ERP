const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Baghdad',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function zonedParts(date: Date) {
  const parts = formatter.formatToParts(date);
  const number = (type: Intl.DateTimeFormatPartTypes) => {
    const value = parts.find((part) => part.type === type)?.value;
    if (!value) throw new Error('Unable to calculate Baghdad time');
    return Number(value);
  };
  return {
    year: number('year'),
    month: number('month'),
    day: number('day'),
    hour: number('hour'),
    minute: number('minute'),
    second: number('second'),
  };
}

function localMidnight(year: number, month: number, day: number): Date {
  const desired = Date.UTC(year, month - 1, day);
  let timestamp = desired;
  for (let i = 0; i < 4; i += 1) {
    const parts = zonedParts(new Date(timestamp));
    const represented = Date.UTC(
      parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second,
    );
    const next = desired - (represented - timestamp);
    if (next === timestamp) break;
    timestamp = next;
  }
  const result = new Date(timestamp);
  const parts = zonedParts(result);
  const expected = new Date(desired);
  if (
    parts.year !== expected.getUTCFullYear() ||
    parts.month !== expected.getUTCMonth() + 1 ||
    parts.day !== expected.getUTCDate() ||
    parts.hour !== 0 || parts.minute !== 0 || parts.second !== 0
  ) {
    throw new Error('Unable to calculate Baghdad midnight');
  }
  return result;
}

export function salesWindow(now: Date): { start: Date; end: Date } {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid current time');
  const { year, month, day } = zonedParts(now);
  return {
    start: localMidnight(year, month, day - 1),
    end: localMidnight(year, month, day + 1),
  };
}
