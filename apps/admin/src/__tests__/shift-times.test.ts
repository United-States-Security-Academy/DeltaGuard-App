import { keepUnchangedInstants, shiftOccurrences, toZoned } from '@deltaguard/shared';
import { describe, expect, it } from 'vitest';

// Editing a shift: the form sends site-local times without an offset. When DST
// ends, 01:00–01:59 happens twice; an untouched time must keep its saved instant.

const CHICAGO = 'America/Chicago';
// 2027-11-07 in Chicago: clocks go back at 02:00 CDT -> 01:00 CST.
const SECOND_0130 = '2027-11-07T07:30:00.000Z'; // 01:30 CST (the second one)
const FIRST_0130 = '2027-11-07T06:30:00.000Z'; // 01:30 CDT (the first one)
const END = '2027-11-07T15:30:00.000Z'; // 09:30 CST

function edit(form: { date: string; start_time: string; end_time: string }) {
  const [computed] = shiftOccurrences(
    { site_id: 's', officer_id: 'o', notes: null, repeat_weeks: 1, ...form },
    CHICAGO,
  );
  return keepUnchangedInstants({ starts_at: SECOND_0130, ends_at: END }, computed!, CHICAGO);
}

describe('keepUnchangedInstants', () => {
  it('the form values for the saved shift are the ambiguous 01:30', () => {
    expect(toZoned(SECOND_0130, CHICAGO)).toEqual({ date: '2027-11-07', time: '01:30' });
    expect(toZoned(FIRST_0130, CHICAGO)).toEqual({ date: '2027-11-07', time: '01:30' });
  });

  it('keeps both instants when nothing about the times changed (notes-only edit)', () => {
    const r = edit({ date: '2027-11-07', start_time: '01:30', end_time: '09:30' });
    expect(r.starts_at).toBe(SECOND_0130);
    expect(r.ends_at).toBe(END);
  });

  it('keeps the start but recomputes the end when only the end changed', () => {
    const r = edit({ date: '2027-11-07', start_time: '01:30', end_time: '10:00' });
    expect(r.starts_at).toBe(SECOND_0130);
    expect(r.ends_at).toBe('2027-11-07T16:00:00.000Z');
  });

  it('recomputes the start when the user changed it', () => {
    const r = edit({ date: '2027-11-07', start_time: '02:30', end_time: '09:30' });
    expect(r.starts_at).toBe('2027-11-07T08:30:00.000Z');
    expect(r.ends_at).toBe(END);
  });

  it('recomputes both when the date moved', () => {
    const r = edit({ date: '2027-11-08', start_time: '01:30', end_time: '09:30' });
    expect(r.starts_at).toBe('2027-11-08T07:30:00.000Z');
    expect(r.ends_at).toBe('2027-11-08T15:30:00.000Z');
  });
});
