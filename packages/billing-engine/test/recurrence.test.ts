import { describe, expect, it } from 'vitest';
import {
  addDays,
  firstOccurrence,
  nextOccurrence,
  occurrenceOnOrAfter,
  upcoming,
} from '../src/recurrence.js';

describe('recurrence dates (IMP-31, SR-13)', () => {
  it('monthly on the 31st clamps to month end and returns to the anchor', () => {
    expect(upcoming('2027-01-31', { unit: 'MONTH', count: 1, anchorDay: 31 }, 5)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
    ]);
  });

  it('handles leap years', () => {
    expect(nextOccurrence('2028-01-30', { unit: 'MONTH', count: 1, anchorDay: 30 })).toBe(
      '2028-02-29',
    );
    expect(nextOccurrence('2028-02-29', { unit: 'YEAR', count: 1, anchorDay: 29 })).toBe(
      '2029-02-28',
    );
    expect(nextOccurrence('2029-02-28', { unit: 'YEAR', count: 1, anchorDay: 29 })).toBe(
      '2030-02-28',
    );
  });

  it('quarterly crosses year ends', () => {
    expect(upcoming('2026-11-15', { unit: 'MONTH', count: 3 }, 3)).toEqual([
      '2026-11-15',
      '2027-02-15',
      '2027-05-15',
    ]);
  });

  it('days and weeks', () => {
    expect(nextOccurrence('2026-12-30', { unit: 'WEEK', count: 1 })).toBe('2027-01-06');
    expect(nextOccurrence('2026-12-30', { unit: 'DAY', count: 10 })).toBe('2027-01-09');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
  });

  it('first occurrence moves the start onto the anchor', () => {
    const c = { unit: 'MONTH', count: 1, anchorDay: 5 } as const;
    expect(firstOccurrence('2027-01-03', c)).toBe('2027-01-05');
    expect(firstOccurrence('2027-01-05', c)).toBe('2027-01-05');
    expect(firstOccurrence('2027-01-20', c)).toBe('2027-02-05');
    expect(firstOccurrence('2027-02-10', { unit: 'MONTH', count: 1, anchorDay: 31 })).toBe(
      '2027-02-28',
    );
  });

  it('walks to the first occurrence on or after a date (resume)', () => {
    const c = { unit: 'MONTH', count: 1, anchorDay: 31 } as const;
    expect(occurrenceOnOrAfter('2027-01-31', '2027-04-01', c)).toBe('2027-04-30');
    expect(occurrenceOnOrAfter('2027-01-31', '2027-01-31', c)).toBe('2027-01-31');
  });

  it('rejects bad cadences and dates', () => {
    expect(() => nextOccurrence('2027-01-01', { unit: 'MONTH', count: 0 })).toThrow(RangeError);
    expect(() => nextOccurrence('2027-01-01', { unit: 'MONTH', count: 1, anchorDay: 32 })).toThrow(
      RangeError,
    );
    expect(() => nextOccurrence('01/01/2027', { unit: 'DAY', count: 1 })).toThrow(RangeError);
  });
});
