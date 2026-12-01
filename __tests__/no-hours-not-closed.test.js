// __tests__/no-hours-not-closed.test.js
//
// Spec doc/Feature/2026-11-26-no-hours-not-closed-and-erasure-counters.spec.md, Part A and C-1.
//
// A place Google gives no opening hours for, and does not mark open or closed, was labelled "Closed" on its search
// card: the openNow-unknown branch of enrichFast derives a label from the weekly schedule, and with no schedule
// closedTodayString falls through to "Closed". Measured 26-11 '26 by calling the shipped functions. The operator
// chose, verbatim, "Nothing (Recommended)": no hours line in that case.
//
// The functions are CALLED, not read: each case runs enrichFast on a venue and reads the labels it writes.

import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const { enrichFast } = require('../cuisine-enrich.js');
const { currentOpenString } = require('../open-hours.js');

const ctx = {
  csLang: 'en',
  cuisineQueries: [],
  csChatId: null,
  deviceRegion: 'SG',
  humaniseRestaurantType: (display) => display || '',
  enrichPriceRangeDisplay: async () => {},
};

// Open all day, every day, so case (c) gets a label whatever the time the test runs.
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
  open: { day, hour: 0, minute: 0 },
  close: { day, hour: 23, minute: 59 },
}));

const LABELS = ['openClosingLabel', 'closedTodayLabel', 'openClosingByLang', 'closedTodayByLang'];

async function run(venue) {
  const top = [{ placeId: 'P', name: 'Somewhere', ...venue }];
  await enrichFast(top, ctx);
  return top[0];
}

describe('no listed hours and no open state: no hours label (Part A)', () => {
  it('(a) openNow unknown, no periods at all: no label', async () => {
    const v = await run({ openNow: null });
    for (const k of LABELS) expect(v[k], k).toBeUndefined();
    expect(v.openNow).toBe(null);
  });

  it('(b) openNow unknown, empty periods lists: no label', async () => {
    const v = await run({ openNow: null, currentPeriods: [], regularPeriods: [] });
    for (const k of LABELS) expect(v[k], k).toBeUndefined();
    expect(v.openNow).toBe(null);
  });

  it('(c) openNow unknown with a weekly schedule: a label, as before', async () => {
    const v = await run({ openNow: null, regularPeriods: EVERY_DAY });
    expect(v.openClosingLabel || v.closedTodayLabel).toBeTruthy();
    expect(v.openNow).toBe(null);
  });

  it('(d) openNow false with no periods: still "Closed" (Google said so)', async () => {
    const v = await run({ openNow: false });
    expect(v.closedTodayLabel).toBe('Closed');
    expect(v.openNow).toBe(false);
  });

  it('(e) openNow true: unchanged', async () => {
    const v = await run({ openNow: true, regularPeriods: EVERY_DAY });
    expect(v.openClosingLabel).toBe(currentOpenString(EVERY_DAY, new Date(), undefined, 'en'));
    expect(v.closedTodayLabel).toBeUndefined();
    expect(v.openNow).toBe(true);
  });
});
