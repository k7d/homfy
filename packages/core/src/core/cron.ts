/**
 * Minimal cron expression parser and matcher.
 *
 * Supports 5-field (minute-level) and 6-field (second-level) expressions:
 *   5-field: minute hour dayOfMonth month dayOfWeek
 *   6-field: second minute hour dayOfMonth month dayOfWeek
 *
 * Field syntax: number, star, star-slash-step, range, comma-separated lists.
 * Day-of-week: 0 = Sunday, 1-6 = Mon-Sat (7 also = Sunday).
 */

export interface CronFields {
  seconds: Set<number>;
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

const parseField = (field: string, min: number, max: number): Set<number> => {
  const values = new Set<number>();

  for (const part of field.split(",")) {
    const trimmed = part.trim();

    // */step
    const stepAll = trimmed.match(/^\*\/(\d+)$/);
    if (stepAll) {
      const step = parseInt(stepAll[1], 10);
      if (step <= 0) throw new Error(`Invalid step: ${trimmed}`);
      for (let i = min; i <= max; i += step) values.add(i);
      continue;
    }

    // *
    if (trimmed === "*") {
      for (let i = min; i <= max; i++) values.add(i);
      continue;
    }

    // range: start-end or start-end/step
    const range = trimmed.match(/^(\d+)-(\d+)(?:\/(\d+))?$/);
    if (range) {
      const start = parseInt(range[1], 10);
      const end = parseInt(range[2], 10);
      const step = range[3] ? parseInt(range[3], 10) : 1;
      if (start < min || end > max || start > end || step <= 0) {
        throw new Error(`Invalid range: ${trimmed}`);
      }
      for (let i = start; i <= end; i += step) values.add(i);
      continue;
    }

    // single number
    const num = parseInt(trimmed, 10);
    if (Number.isNaN(num) || num < min || num > max) {
      throw new Error(`Invalid cron field value: ${trimmed} (expected ${min}-${max})`);
    }
    values.add(num);
  }

  return values;
};

/**
 * Parse a cron expression into field sets.
 *
 * @param expression  5-field or 6-field cron expression
 */
export const parseCron = (expression: string): CronFields => {
  const parts = expression.trim().split(/\s+/);

  if (parts.length === 5) {
    // minute hour dayOfMonth month dayOfWeek — implied second 0
    return {
      seconds: new Set([0]),
      minutes: parseField(parts[0], 0, 59),
      hours: parseField(parts[1], 0, 23),
      daysOfMonth: parseField(parts[2], 1, 31),
      months: parseField(parts[3], 1, 12),
      daysOfWeek: normalizeDow(parseField(parts[4], 0, 7)),
    };
  }

  if (parts.length === 6) {
    // second minute hour dayOfMonth month dayOfWeek
    return {
      seconds: parseField(parts[0], 0, 59),
      minutes: parseField(parts[1], 0, 59),
      hours: parseField(parts[2], 0, 23),
      daysOfMonth: parseField(parts[3], 1, 31),
      months: parseField(parts[4], 1, 12),
      daysOfWeek: normalizeDow(parseField(parts[5], 0, 7)),
    };
  }

  throw new Error(`Invalid cron expression: expected 5 or 6 fields, got ${parts.length}`);
};

/** Normalize day-of-week: 7 → 0 (both mean Sunday). */
const normalizeDow = (dow: Set<number>): Set<number> => {
  if (dow.has(7)) {
    dow.add(0);
    dow.delete(7);
  }
  return dow;
};

/**
 * Check if a date matches a parsed cron expression.
 *
 * @param fields  Parsed cron fields
 * @param dt      Date components (local time)
 */
export const matchesCron = (
  fields: CronFields,
  dt: { second: number; minute: number; hour: number; dayOfMonth: number; month: number; dayOfWeek: number },
): boolean =>
  fields.seconds.has(dt.second) &&
  fields.minutes.has(dt.minute) &&
  fields.hours.has(dt.hour) &&
  fields.daysOfMonth.has(dt.dayOfMonth) &&
  fields.months.has(dt.month) &&
  fields.daysOfWeek.has(dt.dayOfWeek);
