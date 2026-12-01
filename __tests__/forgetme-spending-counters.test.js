// __tests__/forgetme-spending-counters.test.js
//
// Spec doc/Feature/2026-11-26-no-hours-not-closed-and-erasure-counters.spec.md, Part B and C-2.
//
// /forgetme leaves two per-reader daily spending counters: `fr24:user:<hash>:<day>` (flight credits, fr24.js) and
// `placecard:reader:<hash>:<day>` (place cards, place-card.js). Erasing them would reset that reader's daily limit.
// The operator chose, verbatim, "Keep, and list why (Recommended)": ERASURE_EXEMPT names both, with the reason.
// Nothing /forgetme erases changes.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const { forgetUserData, ERASURE_EXEMPT } = require('../user-data.js');
const { hashId, sgtDay } = require('../place-card.js');

// A SYNTHETIC id (no-owner-chat-id.test.js forbids the real one).
const CHAT = 100000001;
const NAMESPACES = ['fr24:user', 'placecard:reader'];

// A minimal store with exactly what forgetUserData calls.
function fakeRedis(seed) {
  const keys = new Set(seed);
  return {
    isOpen: true,
    keys,
    async connect() { this.isOpen = true; },
    async exists(k) { return keys.has(k) ? 1 : 0; },
    async del(k) {
      let n = 0;
      for (const key of Array.isArray(k) ? k : [k]) if (keys.delete(key)) n++;
      return n;
    },
    async sRem() { return 0; },
    scanIterator({ MATCH }) {
      const re = new RegExp('^' + MATCH.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      const hits = [...keys].filter((k) => re.test(k));
      return (async function* () { for (const k of hits) yield k; })();
    },
  };
}

describe('/forgetme lists the two spending counters it keeps (Part B)', () => {
  it('both namespaces are exempt, with the reason spending-limit-counter', () => {
    for (const ns of NAMESPACES) expect(ERASURE_EXEMPT[ns], ns).toBe('spending-limit-counter');
  });

  // Read from the modules, not retyped: if either module changes its key, this fails.
  it('the keys the two modules write today start with those namespaces', () => {
    const fr24 = readFileSync(new URL('../fr24.js', import.meta.url), 'utf8');
    const card = readFileSync(new URL('../place-card.js', import.meta.url), 'utf8');
    expect(fr24).toMatch(/const userKey = \(id\) => `fr24:user:\$\{hashId\(id\)\}:\$\{sgtDay\(now\(\)\)\}`;/);
    expect(card).toMatch(/const readerKey = \(id\) => `placecard:reader:\$\{hashId\(id\)\}:\$\{sgtDay\(now\(\)\)\}`;/);
  });

  it('a /forgetme run leaves both counters and erases the chat\'s own keys', async () => {
    const day = sgtDay(new Date());
    const counters = NAMESPACES.map((ns) => `${ns}:${hashId(CHAT)}:${day}`);
    const own = [`clip:${CHAT}`, `rating-pref:${CHAT}`, `search-conv:${CHAT}`];
    const r = fakeRedis([...counters, ...own]);
    const res = await forgetUserData(r, CHAT);
    for (const k of counters) expect(r.keys.has(k), k).toBe(true);
    for (const k of own) expect(r.keys.has(k), k).toBe(false);
    expect(res.keys.sort()).toEqual(own.slice().sort());
  });
});
