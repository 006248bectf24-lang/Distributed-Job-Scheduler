import cronParser from 'cron-parser';
import { JobType } from './types.js';

const INTERVAL_UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/**
 * Parses an interval schedule string such as "30s", "5m", "1h", or raw milliseconds ("60000").
 */
export function parseIntervalMs(schedule: string): number {
  const trimmed = schedule.trim();
  if (/^\d+$/.test(trimmed)) {
    const ms = Number(trimmed);
    if (!Number.isFinite(ms) || ms < 1_000) {
      throw new Error('Interval must be at least 1000ms (1 second)');
    }
    return ms;
  }

  const match = /^(\d+)\s*(ms|s|m|h|d)$/i.exec(trimmed);
  if (!match) {
    throw new Error('Invalid interval format. Use e.g. "30s", "5m", "1h", "1d", or milliseconds.');
  }

  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const ms = value * INTERVAL_UNIT_MS[unit];

  if (!Number.isFinite(ms) || ms < 1_000) {
    throw new Error('Interval must be at least 1 second');
  }
  return ms;
}

/**
 * Validates an IANA timezone string using Intl.DateTimeFormat.
 */
export function isValidTimezone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export interface ScheduleValidationResult {
  valid: boolean;
  error?: string;
  nextRunAt?: Date | null;
}

/**
 * Validates cron, interval, or one-off schedule definitions on the server
 * and returns the initial nextRunAt timestamp in UTC.
 */
export function validateSchedule(
  type: JobType,
  schedule: string,
  timezone = 'UTC',
  now = new Date(),
): ScheduleValidationResult {
  if (!schedule || typeof schedule !== 'string') {
    return { valid: false, error: 'Schedule is required' };
  }

  if (!isValidTimezone(timezone)) {
    return { valid: false, error: `Invalid IANA timezone: ${timezone}` };
  }

  try {
    if (type === 'cron') {
      const expr = cronParser.parseExpression(schedule.trim(), {
        currentDate: now,
        tz: timezone,
      });
      return { valid: true, nextRunAt: expr.next().toDate() };
    }

    if (type === 'interval') {
      const intervalMs = parseIntervalMs(schedule);
      return { valid: true, nextRunAt: new Date(now.getTime() + intervalMs) };
    }

    if (type === 'one-off') {
      const target = new Date(schedule.trim());
      if (Number.isNaN(target.getTime())) {
        return { valid: false, error: 'One-off schedule must be a valid ISO timestamp' };
      }
      return { valid: true, nextRunAt: target };
    }

    return { valid: false, error: `Unsupported job type: ${String(type)}` };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid schedule expression',
    };
  }
}

/**
 * Computes the next scheduled UTC run time after `fromDate`.
 * Returns null for one-off jobs (which only execute once).
 */
export function computeNextRunAt(
  type: JobType,
  schedule: string,
  timezone = 'UTC',
  fromDate = new Date(),
): Date | null {
  if (type === 'one-off') {
    return null;
  }

  if (type === 'interval') {
    const intervalMs = parseIntervalMs(schedule);
    return new Date(fromDate.getTime() + intervalMs);
  }

  const expr = cronParser.parseExpression(schedule.trim(), {
    currentDate: fromDate,
    tz: timezone,
  });
  return expr.next().toDate();
}
