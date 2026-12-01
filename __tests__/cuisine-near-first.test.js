// v0.62.997 — invariants I3 to I6 of doc/Feature/2026-11-28-cuisine-saved-place-near-first.spec.md.
//
// The operator's search at 18:29:26 SGT on 28-11 '26 was centred on Pasir Panjang MRT with radius=20000 (the
// Singapore default) and showed the first 6 of 60 candidates in Google's order, 4 of them 6 to 9 km away. A
// search from a set place now starts at 2 km, keeps only places inside the radius it reports, and widens to 5,
// 10 and 20 km only while fewer than 6 places come back, never past the area it used before.
//
// The helper is CALLED here with a fake discover, so the widening is measured, not read; the last block checks
// that the search route wires it in, which only a source read can see.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const nf = require('../cuisine-near-first.js');

const CENTRE = { lat: 1.2761, lng: 103.7919 };          // Pasir Panjang MRT Station
// A point `km` kilometres due north of the centre (1 degree of latitude is about 111.2 km).
const north = (km, id) => ({ placeId: id, name: id, lat: CENTRE.lat + km / 111.2, lng: CENTRE.lng, rating: 4.5 });

// A fake discover: answers each radius with the places it is given, and records every call.
function fakeDiscover(byRadius) {
  const calls = [];
  const fn = async (opts) => { calls.push(opts); return (byRadius[opts.radius] || []).map((v) => ({ ...v })); };
  fn.calls = calls;
  return fn;
}

describe('constants and the start radius', () => {
  it('starts at 2 km and widens in the steps 5, 10, 20 km while fewer than 6 come back', () => {
    expect(nf.NEAR_START_M).toBe(2000);
    expect([...nf.NEAR_STEPS_M]).toEqual([5000, 10000, 20000]);
    expect(nf.NEAR_MIN).toBe(6);
    expect(nf.NEAR_MAX_FETCHES).toBe(3);
  });
  it('the steps can never outnumber the three-search cap, however wide the ceiling', () => {
    // The cap in widenNear is unreachable while there are three steps (a mutation removing it survived, 30-11 '26);
    // this pins the reason, so a fourth step added to NEAR_STEPS_M fails here instead of quietly lifting the cost bound.
    for (const ceiling of [5000, 20000, 40000, 120000, Infinity]) {
      expect(nf.stepsFor(2000, ceiling).length).toBeLessThanOrEqual(nf.NEAR_MAX_FETCHES);
    }
    expect(nf.NEAR_STEPS_M.length).toBeLessThanOrEqual(nf.NEAR_MAX_FETCHES);
  });
  it('the start never exceeds the area the search used before', () => {
    expect(nf.nearStartRadius(20000)).toBe(2000);
    expect(nf.nearStartRadius(1500)).toBe(1500);
    expect(nf.nearStartRadius(undefined)).toBe(2000);
  });
});

describe('which searches start near', () => {
  it('an ordinary search from the set place does', () => {
    expect(nf.nearFirstApplies({})).toBe(true);
    expect(nf.nearFirstApplies({ clientRadius: undefined, placeAnchor: false, specialMode: null, widen: false, michelin: false })).toBe(true);
  });
  it('a radius sent by the client, a free-text place, a special mode, a widen tap and the Michelin list keep their own', () => {
    expect(nf.nearFirstApplies({ clientRadius: 5000 })).toBe(false);
    expect(nf.nearFirstApplies({ placeAnchor: true })).toBe(false);
    expect(nf.nearFirstApplies({ specialMode: 'durian' })).toBe(false);
    expect(nf.nearFirstApplies({ widen: true })).toBe(false);
    expect(nf.nearFirstApplies({ michelin: true })).toBe(false);
  });
  it('an out-of-range client radius is ignored by the server, so it does not opt out either', () => {
    expect(nf.nearFirstApplies({ clientRadius: 50 })).toBe(true);
  });
});

describe('withinRadius keeps only places inside the radius', () => {
  it('drops a place 2.5 km away from a 2 km circle and keeps one 1.5 km away, measuring distance when missing', () => {
    const kept = nf.withinRadius([north(1.5, 'near'), north(2.5, 'far')], CENTRE, 2000);
    expect(kept.map((v) => v.placeId)).toEqual(['near']);
    expect(kept[0].distanceM).toBeGreaterThan(1400);
    expect(kept[0].distanceM).toBeLessThan(1600);
  });
  it('trusts a distance the pipeline already measured', () => {
    const v = { placeId: 'x', lat: CENTRE.lat, lng: CENTRE.lng, distanceM: 9000 };
    expect(nf.withinRadius([v], CENTRE, 2000)).toEqual([]);
  });
  it('drops a place with no coordinates, which cannot be shown to be inside', () => {
    expect(nf.withinRadius([{ placeId: 'nowhere' }], CENTRE, 2000)).toEqual([]);
  });
});

describe('widenNear', () => {
  const base = { center: CENTRE, startM: 2000, ceilingM: 20000, seeds: [], regionCode: 'SG', lang: 'en' };

  it('six or more already found: no extra search and no widening', async () => {
    const discoverFn = fakeDiscover({});
    const r = await nf.widenNear({ ...base, have: 6, discoverFn });
    expect(discoverFn.calls.length).toBe(0);
    expect(r).toMatchObject({ venues: [], finalRadiusM: 2000, widened: false, fetches: 0 });
  });

  it('two found: searches at 5 km, stops once it has 6, and reports 5 km', async () => {
    const discoverFn = fakeDiscover({ 5000: [1, 2, 3, 4].map((i) => north(3 + i * 0.3, `p${i}`)) });
    const r = await nf.widenNear({ ...base, have: 2, discoverFn });
    expect(discoverFn.calls.map((c) => c.radius)).toEqual([5000]);
    expect(r.venues.length).toBe(4);
    expect(r).toMatchObject({ finalRadiusM: 5000, widened: true, fetches: 1 });
  });

  it('a place Google returns outside the step\'s circle is not kept at that step', async () => {
    const discoverFn = fakeDiscover({ 5000: [north(4, 'in'), north(7, 'out')], 10000: [], 20000: [] });
    const r = await nf.widenNear({ ...base, have: 0, discoverFn });
    expect(r.venues.map((v) => v.placeId)).toEqual(['in']);
  });

  it('every place it returns lies within the radius it reports', async () => {
    const discoverFn = fakeDiscover({
      5000: [north(4.9, 'a'), north(9, 'b')],
      10000: [north(9, 'b'), north(15, 'c')],
      20000: [north(15, 'c'), north(19.5, 'd'), north(25, 'e')],
    });
    const r = await nf.widenNear({ ...base, have: 0, discoverFn });
    expect(r.finalRadiusM).toBe(20000);
    for (const v of r.venues) expect(v.distanceM).toBeLessThanOrEqual(r.finalRadiusM);
    expect(r.venues.map((v) => v.placeId).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never more than three extra searches, even on an empty area', async () => {
    const discoverFn = fakeDiscover({});
    const r = await nf.widenNear({ ...base, ceilingM: 40000, have: 0, discoverFn });
    expect(discoverFn.calls.length).toBe(3);
    expect(r).toMatchObject({ finalRadiusM: 20000, fetches: 3 });
  });

  it('never past the ceiling: a 15 km city cap widens to 5, 10, then 15 km', async () => {
    const discoverFn = fakeDiscover({});
    const r = await nf.widenNear({ ...base, ceilingM: 15000, have: 0, discoverFn });
    expect(discoverFn.calls.map((c) => c.radius)).toEqual([5000, 10000, 15000]);
    expect(r.finalRadiusM).toBe(15000);
  });

  it('a ceiling at or below the start: no widening at all', async () => {
    const discoverFn = fakeDiscover({});
    const r = await nf.widenNear({ ...base, startM: 1500, ceilingM: 1500, have: 0, discoverFn });
    expect(discoverFn.calls.length).toBe(0);
    expect(r.widened).toBe(false);
  });

  it('skips places already held, and runs each step\'s new places through the caller\'s filter', async () => {
    const discoverFn = fakeDiscover({ 5000: [north(3, 'held'), north(3.5, 'low'), north(4, 'ok')] });
    const r = await nf.widenNear({
      ...base, have: 5, discoverFn,
      existingPlaceIds: ['held'],
      prepare: (list) => list.filter((v) => v.placeId !== 'low'),
    });
    expect(r.venues.map((v) => v.placeId)).toEqual(['ok']);
  });

  it('passes the seeds, region and language to every search', async () => {
    const discoverFn = fakeDiscover({});
    await nf.widenNear({ ...base, seeds: ['thai'], regionCode: 'SG', lang: 'ko', have: 0, discoverFn });
    for (const c of discoverFn.calls) {
      expect(c).toMatchObject({ lat: CENTRE.lat, lng: CENTRE.lng, cuisines: ['thai'], regionCode: 'SG', lang: 'ko' });
    }
  });
});

// v0.62.997 — the Codex review of #1942 (30-11 '26), both findings verified against the code before fixing:
// P1, widened places skipped the open-now, price, home-based, new and pet-friendly filters (and the cuisine match and
// the cross-border scope) that the first search applies; P2, the three widening searches had no time limit between
// steps, so a slow area could run the request into its 20-second deadline and return an empty degraded page.
describe('the active filters are one set of checks, shared by the first search and the widening (Codex P1)', () => {
  const PRICE = (range) => ({ '$': 1, '$$': 2, '$$$': 3 }[range] ?? null);
  const preds = (filters) => nf.activeFilterPredicates(filters, { priceTierFromRange: PRICE });
  const pass = (filters, v) => preds(filters).every((p) => p.test(v));

  it('no filter on: there are no checks', () => {
    expect(preds({}).length).toBe(0);
  });
  it('open now: a place Google marks closed is dropped; unknown passes, as in the first search', () => {
    expect(pass({ openNow: true }, { openNow: false })).toBe(false);
    expect(pass({ openNow: true }, { openNow: true })).toBe(true);
    expect(pass({ openNow: true }, {})).toBe(true);
  });
  it('price: the tier shown decides, Google\'s level is the fallback, and no price signal is dropped', () => {
    expect(pass({ prices: ['$$'] }, { priceRange: '$$' })).toBe(true);
    expect(pass({ prices: ['$$'] }, { priceRange: '$$$' })).toBe(false);
    expect(pass({ prices: ['$'] }, { priceLevel: 1 })).toBe(true);
    expect(pass({ prices: ['$'] }, {})).toBe(false);
  });
  it('home-based: a takeaway type or a home-kitchen signal in the name or area passes; a restaurant does not', () => {
    expect(pass({ homeBased: true }, { primaryType: 'meal_takeaway', name: 'X' })).toBe(true);
    expect(pass({ homeBased: true }, { name: 'Ah Ma Home Cooked' })).toBe(true);
    expect(pass({ homeBased: true }, { name: 'Plain Restaurant', area: 'Orchard Rd' })).toBe(false);
  });
  it('pet-friendly: allowsDogs or a pet-friendly name passes; anything else is dropped', () => {
    expect(pass({ petFriendly: true }, { allowsDogs: true, name: 'A' })).toBe(true);
    expect(pass({ petFriendly: true }, { name: 'Dog-Friendly Cafe' })).toBe(true);
    expect(pass({ petFriendly: true }, { name: 'Plain Cafe' })).toBe(false);
  });
  it('several filters on: a place must pass all of them', () => {
    expect(pass({ openNow: true, prices: ['$'] }, { openNow: true, priceRange: '$$' })).toBe(false);
    expect(pass({ openNow: true, prices: ['$'] }, { openNow: true, priceRange: '$' })).toBe(true);
  });
});

describe('widening awaits an async filter, and keeps to a time limit (Codex P1, P2)', () => {
  const base = { center: CENTRE, startM: 2000, ceilingM: 20000, seeds: [], regionCode: 'SG', lang: 'en' };

  it('an async filter is awaited, so a check that needs a lookup (the "new" rule) can run on widened places', async () => {
    const discoverFn = fakeDiscover({ 5000: [north(3, 'keep'), north(4, 'drop')] });
    const r = await nf.widenNear({
      ...base, have: 5, discoverFn,
      prepare: async (list) => { await new Promise((ok) => setTimeout(ok, 5)); return list.filter((v) => v.placeId === 'keep'); },
    });
    expect(r.venues.map((v) => v.placeId)).toEqual(['keep']);
  });

  it('no time left before a step: no search is made at all', async () => {
    const discoverFn = fakeDiscover({});
    const r = await nf.widenNear({ ...base, have: 0, discoverFn, timeLeftMs: () => 500 });
    expect(discoverFn.calls.length).toBe(0);
    expect(r).toMatchObject({ fetches: 0, widened: false, stoppedForTime: true });
  });

  it('time runs out after the first step: it stops there and keeps what it found', async () => {
    let left = 10000;
    const discoverFn = fakeDiscover({ 5000: [north(3, 'a')] });
    const timed = async (opts) => { const out = await discoverFn(opts); left = 1000; return out; };
    const r = await nf.widenNear({ ...base, have: 0, discoverFn: timed, timeLeftMs: () => left });
    expect(discoverFn.calls.map((c) => c.radius)).toEqual([5000]);
    expect(r.venues.map((v) => v.placeId)).toEqual(['a']);
    expect(r).toMatchObject({ finalRadiusM: 5000, stoppedForTime: true });
  });

  it('a search slower than the time left is abandoned: the step adds nothing and widening stops', async () => {
    const slow = () => new Promise((ok) => setTimeout(() => ok([north(3, 'late')]), 400));
    // 1,550 ms left and a 1,500 ms reserve: the search gets 50 ms, then is abandoned.
    const r = await nf.widenNear({ ...base, have: 0, discoverFn: slow, timeLeftMs: () => 1550 });
    expect(r.venues).toEqual([]);
    expect(r.stoppedForTime).toBe(true);
    expect(r.fetches).toBe(1);
  });

  // Third Codex review of #1942 (eaefc9f, 01-12 '26): the caller adds curated new eateries per step, so its filter
  // is told the step's radius, and is called even when Google returns nothing at that step.
  it('the filter is given each step\'s radius, and runs even when a step finds nothing on Google', async () => {
    const seenRadii = [];
    const prepare = async (list, opts) => { seenRadii.push([list.length, opts && opts.radiusM]); return list; };
    await nf.widenNear({ ...base, have: 0, discoverFn: fakeDiscover({}), prepare });
    expect(seenRadii).toEqual([[0, 5000], [0, 10000], [0, 20000]]);
  });
});

describe('the search route uses it', () => {
  // Comments masked, so a sentence about the code cannot satisfy an assertion about the code.
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');

  it('decides near-first from the client radius, the free-text place, the special mode, the widen tap and Michelin', () => {
    expect(src).toMatch(/nearFirst\.nearFirstApplies\(\{[^}]*clientRadius[^}]*placeAnchor: !!detectedPlaceAnchor[^}]*specialMode[^}]*widen: wantWiden[^}]*michelin/s);
  });
  it('starts the discovery at the near radius and keeps the old radius as the ceiling', () => {
    expect(src).toMatch(/const nearCeilingM = searchRadius;/);
    expect(src).toMatch(/if \(nearActive\) \{[^}]*searchRadius = nearFirst\.nearStartRadius\(nearCeilingM\)/s);
  });
  it('keeps only places within the start radius, then widens while the unseen pool is under the minimum', () => {
    expect(src).toMatch(/if \(nearActive\) \{[^}]*venues = nearFirst\.withinRadius\(venues, searchCenter, searchRadius\)/s);
    // 01-12 '26: the count is `nearHeld` (the unseen pool, or 0 when it holds only the New fall-back); see below.
    expect(src).toMatch(/if \(nearActive && nearHeld < nearFirst\.NEAR_MIN/);
    expect(src).toMatch(/nearFirst\.widenNear\(\{/);
  });
  it('the old outer-ring re-fetch does not run on a near-first search, so nothing is added past the reported radius', () => {
    expect(src).toMatch(/if \(!nearActive && !skipCacheForShuffle && !specialMode && isFirstBatch && trulyUnseen\.length < FIRST_TAP_SLICE\)/);
  });
  it('tells the client the radius and whether it widened', () => {
    expect(src).toMatch(/payload\.nearRadiusM = nearRadiusM/);
    expect(src).toMatch(/if \(nearWidenedToM\) payload\.nearWidenedToM = nearWidenedToM/);
  });
  // Codex P1: the first search and the widening apply the SAME active-filter checks, built once.
  it('the first search filters with the shared checks (open now, price, home-based, pet-friendly)', () => {
    expect(src).toMatch(/const activeChecks = nearFirst\.activeFilterPredicates\(filters, \{ priceTierFromRange: require\('\.\/currency-format'\)\.priceTierFromRange \}\);/);
    for (const name of ['openNow', 'prices', 'homeBased', 'petFriendly']) {
      expect(src).toMatch(new RegExp(`venues = venues\\.filter\\(activeCheck\\('${name}'\\)\\)`));
    }
    expect(src).not.toMatch(/const HBB_PATTERNS = /);
    expect(src).not.toMatch(/const PET_NAME_RX = /);
  });
  it('widened places pass the shared checks, the cuisine match, the cross-border scope with no fall-back, and the new rule', () => {
    const block = src.slice(src.indexOf('if (nearActive && nearHeld < nearFirst.NEAR_MIN'), src.indexOf('if (!nearActive && !skipCacheForShuffle'));
    expect(block.length).toBeGreaterThan(200);
    expect(block).toMatch(/activeChecks\.every\(\(c\) => c\.test\(v\)\)/);
    expect(block).toMatch(/venueMatchesAnyCuisine\(v, gatedNames\)/);
    expect(block).toMatch(/scopeVenuesByRegion\(\{[^}]*demoteNeverEmpty: \(keptNear\) => keptNear/s);
    expect(block).toMatch(/if \(filters\.newlyOpened && kept\.length\)/);
    expect(block).toMatch(/applyNewnessRule\(kept, \{ redis \}\)/);
  });
  // Codex P2: the widening is bounded by what is left of the route's budget.
  it('the widening is given the time left before the route\'s 14-second widening budget', () => {
    expect(src).toMatch(/timeLeftMs: \(\) => 14000 - _elapsed\(\)/);
  });
  // Second Codex review of #1942 (ad3600a, 01-12 '26), both P2 and both verified in the code before fixing.
  const widenBlock = () => src.slice(src.indexOf('if (nearActive && nearHeld < nearFirst.NEAR_MIN'), src.indexOf('if (!nearActive && !skipCacheForShuffle'));
  // P2: after widening the list was re-sorted by distance alone, so 3-6 month "fill" places could page ahead of
  // strict new ones found farther out. One comparator now orders the unseen list both times.
  it('the unseen list is ordered by one comparator, before and after widening (recency band before distance)', () => {
    // The band must decide the order before distance does; mentioning it is not enough (a mutation that computed the
    // band and then ignored it survived the first version of this line, 01-12 '26).
    expect(src).toMatch(/const unseenOrder = \(a, b\) => \{[\s\S]*?_recencyBand === 'fill'[\s\S]*?if \(ba !== bb\) return ba - bb;\s*return \(a\.distanceM \|\| 0\) - \(b\.distanceM \|\| 0\);\s*\};/);
    expect((src.match(/trulyUnseen\.sort\(unseenOrder\)/g) || []).length).toBeGreaterThanOrEqual(2);
    const block = widenBlock();
    expect(block).toMatch(/trulyUnseen\.sort\(unseenOrder\)/);
    expect(block).not.toMatch(/trulyUnseen\.sort\(\(a, b\) => \(a\.distanceM/);
  });
  // P2: with nothing provably new inside the start radius, the "new" rule keeps established places as a fall-back
  // and raises noProvenNew. When widening then finds provably new places, the fall-back and the flag go.
  it('provably new places found by widening replace the established fall-back and clear noProvenNew', () => {
    const block = widenBlock();
    expect(block).toMatch(/const preWiden = new Set\(venues\)/);
    expect(block).toMatch(/if \(filters\.newlyOpened && noProvenNew && nr\.venues\.length\) \{/);
    expect(block).toMatch(/noProvenNew = false;/);
    for (const list of ['venues', 'unseenInCriteria', 'trulyUnseen']) {
      expect(block).toMatch(new RegExp(`dropFallback\\(${list}\\)`));
    }
  });
  // Third Codex review of #1942 (eaefc9f, 01-12 '26), both P2 and both verified in the code before fixing.
  // P2: an established fall-back counted as held, so widening stopped after one new place (which then replaced the
  // fall-back) or never started. On a New search with only the fall-back, nothing is held.
  it('on a New search holding only the established fall-back, widening counts nothing as held', () => {
    expect(src).toMatch(/const nearHeld = \(filters\.newlyOpened && noProvenNew\) \? 0 : trulyUnseen\.length;/);
    expect(src).toMatch(/if \(nearActive && nearHeld < nearFirst\.NEAR_MIN && _elapsed\(\) < 14000\)/);
    expect(widenBlock()).toMatch(/have: nearHeld,/);
  });
  // P2: curated new eateries were gathered only within the 2 km start radius, so ones 2 to 20 km out were lost
  // even when the search widened. Each step now adds the curated ones within its own radius, and they face the
  // pet-friendly check, as in the first search.
  it('each widening step adds the curated new eateries within its radius', () => {
    const block = widenBlock();
    expect(block).toMatch(/prepare: async \(list, \{ radiusM \} = \{\}\) =>/);
    expect(block).toMatch(/if \(filters\.newlyOpened && Number\.isFinite\(radiusM\)\) \{[\s\S]*?externalEateries\.forNewSearch\(kept, \{ redis, center: searchCenter, radiusM, filters, cuisines,/);
    expect(block).toMatch(/kept = kept\.filter\(activeCheck\('petFriendly'\)\);/);
  });
  // Fourth Codex review of #1942 (c8c50f9, 01-12 '26), P2, verified in the code before fixing: widening skipped the
  // cuisine verification (cached "unrelated" verdicts, then the online check of the unlabelled) that the first pool
  // gets for single-cuisine searches such as Japanese, and could bring back a place that check had just removed.
  it('one cuisine verification serves the first pool (with its floor) and each widening step (without it)', () => {
    expect(src).toMatch(/async function verifyCuisine\(list, \{ floor = false \} = \{\}\) \{/);
    expect(src).toMatch(/out = floor \? require\('\.\/pool-floor'\)\.demoteNeverEmpty\(kept, prefilter\) : kept;/);
    expect(src).toMatch(/if \(geminiCacheKey\) \{\s*venues = await verifyCuisine\(venues, \{ floor: true \}\);\s*\}/);
    expect(widenBlock()).toMatch(/if \(geminiCacheKey && kept\.length\) kept = await verifyCuisine\(kept, \{ floor: false \}\);/);
  });
  it('a place the verification rejected is not offered again by widening', () => {
    expect((src.match(/cuisineRejectedIds\.add\(v\.placeId\)/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(src).toMatch(/const nearSkipIds = new Set\(\[[^\]]*\.\.\.cuisineRejectedIds/);
  });
});
