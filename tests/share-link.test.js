import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  SHARE_VERSION, SHARE_HASH_PREFIX, PLAN_DAYS, MAX_HASH_LENGTH,
  validatePayload, encodePlanPayload, decodePlanPayload,
  buildShareHash, parseShareHash,
} from '../js/ui/share-link.js';

const KNOWN_IDS = ['bball-guard', 'soccer-mid', 'track-800m', 'baseball-pitcher'];

// Helper: base64url-encode an arbitrary string the same way the module does,
// so hostile JSON payloads can be crafted for the decoder.
function b64url(str) {
  const bytes = new TextEncoder().encode(str);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += chars[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += chars[b2 & 63];
  }
  return out;
}

const VALID_FULL = {
  v: SHARE_VERSION,
  a: 'bball-guard',
  p: { l: [500, 450, 400, 350, 300, 250, 200], t: 1 },
  c: ['bball-guard', 'track-800m'],
};

describe('share-link: round-trip encode/decode', () => {
  test('athlete-only payload round-trips', () => {
    const payload = { v: SHARE_VERSION, a: 'soccer-mid', p: null, c: null };
    const encoded = encodePlanPayload(payload, KNOWN_IDS);
    assert.equal(typeof encoded, 'string');
    assert.deepEqual(decodePlanPayload(encoded, KNOWN_IDS), payload);
  });

  test('full payload (athlete + planner + compare) round-trips exactly', () => {
    const encoded = encodePlanPayload(VALID_FULL, KNOWN_IDS);
    assert.deepEqual(decodePlanPayload(encoded, KNOWN_IDS), VALID_FULL);
  });

  test('planner overrides preserve all 7 daily loads and the taper flag', () => {
    const payload = { v: SHARE_VERSION, a: 'track-800m', p: { l: [0, 10.5, 20, 30, 40, 50, 60], t: 0 }, c: null };
    const decoded = decodePlanPayload(encodePlanPayload(payload, KNOWN_IDS), KNOWN_IDS);
    assert.deepEqual(decoded.p.l, [0, 10.5, 20, 30, 40, 50, 60]);
    assert.equal(decoded.p.t, 0);
  });

  test('missing taper flag normalizes to 0', () => {
    const decoded = decodePlanPayload(
      encodePlanPayload({ v: SHARE_VERSION, a: 'bball-guard', p: { l: [1, 2, 3, 4, 5, 6, 7] }, c: null }, KNOWN_IDS),
      KNOWN_IDS
    );
    assert.equal(decoded.p.t, 0);
  });

  test('encoding is deterministic: same payload gives the same string', () => {
    assert.equal(
      encodePlanPayload(VALID_FULL, KNOWN_IDS),
      encodePlanPayload(VALID_FULL, KNOWN_IDS)
    );
  });

  test('hash is compact and prefixed with #plan=', () => {
    const hash = buildShareHash(VALID_FULL, KNOWN_IDS);
    assert.ok(hash.startsWith(SHARE_HASH_PREFIX));
    assert.ok(hash.length < 200, `hash too long: ${hash.length}`);
    assert.ok(hash.length <= MAX_HASH_LENGTH + SHARE_HASH_PREFIX.length);
  });

  test('buildShareHash output parses back through parseShareHash', () => {
    const hash = buildShareHash(VALID_FULL, KNOWN_IDS);
    assert.deepEqual(parseShareHash(hash, KNOWN_IDS), VALID_FULL);
  });

  test('parseShareHash ignores unrelated hashes', () => {
    assert.equal(parseShareHash('', KNOWN_IDS), null);
    assert.equal(parseShareHash('#section-2', KNOWN_IDS), null);
    assert.equal(parseShareHash('#main', KNOWN_IDS), null);
  });
});

describe('share-link: encode rejects invalid payloads', () => {
  const invalidPayloads = [
    ['null payload', null],
    ['array payload', [1, 2, 3]],
    ['string payload', 'bball-guard'],
    ['missing version', { a: 'bball-guard', p: null, c: null }],
    ['wrong version number', { v: 2, a: 'bball-guard', p: null, c: null }],
    ['string version', { v: '1', a: 'bball-guard', p: null, c: null }],
    ['missing athlete', { v: SHARE_VERSION, p: null, c: null }],
    ['unknown athlete id', { v: SHARE_VERSION, a: 'quidditch-keeper', p: null, c: null }],
    ['uppercase athlete id', { v: SHARE_VERSION, a: 'Bball-Guard', p: null, c: null }],
    ['athlete id with spaces', { v: SHARE_VERSION, a: 'bball guard', p: null, c: null }],
    ['athlete id too long', { v: SHARE_VERSION, a: 'a'.repeat(65), p: null, c: null }],
    ['athlete id with injection chars', { v: SHARE_VERSION, a: 'bball-guard"><script>', p: null, c: null }],
    ['plan loads too short', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [1, 2, 3], t: 0 }, c: null }],
    ['plan loads too long', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [1, 2, 3, 4, 5, 6, 7, 8], t: 0 }, c: null }],
    ['negative load', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [-5, 2, 3, 4, 5, 6, 7], t: 0 }, c: null }],
    ['load above max', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [100001, 2, 3, 4, 5, 6, 7], t: 0 }, c: null }],
    ['Infinity load', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [Infinity, 2, 3, 4, 5, 6, 7], t: 0 }, c: null }],
    ['NaN load', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [NaN, 2, 3, 4, 5, 6, 7], t: 0 }, c: null }],
    ['string load', { v: SHARE_VERSION, a: 'bball-guard', p: { l: ['100', 2, 3, 4, 5, 6, 7], t: 0 }, c: null }],
    ['null load entry', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [null, 2, 3, 4, 5, 6, 7], t: 0 }, c: null }],
    ['taper flag 2', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [1, 2, 3, 4, 5, 6, 7], t: 2 }, c: null }],
    ['taper flag string', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [1, 2, 3, 4, 5, 6, 7], t: '1' }, c: null }],
    ['plan extra key', { v: SHARE_VERSION, a: 'bball-guard', p: { l: [1, 2, 3, 4, 5, 6, 7], t: 0, evil: true }, c: null }],
    ['compare too short', { v: SHARE_VERSION, a: 'bball-guard', p: null, c: ['track-800m'] }],
    ['compare too long', { v: SHARE_VERSION, a: 'bball-guard', p: null, c: ['track-800m', 'soccer-mid', 'baseball-pitcher'] }],
    ['compare unknown id', { v: SHARE_VERSION, a: 'bball-guard', p: null, c: ['track-800m', 'nobody'] }],
    ['compare non-string', { v: SHARE_VERSION, a: 'bball-guard', p: null, c: [1, 2] }],
    ['extra top-level key', { v: SHARE_VERSION, a: 'bball-guard', p: null, c: null, admin: true }],
    ['proto pollution key', JSON.parse('{"v":1,"a":"bball-guard","__proto__":{"polluted":"yes"}}')],
  ];

  for (const [label, payload] of invalidPayloads) {
    test(`encode returns null for ${label}`, () => {
      assert.equal(encodePlanPayload(payload, KNOWN_IDS), null);
      assert.equal(buildShareHash(payload, KNOWN_IDS), null);
    });
  }

  test('proto pollution attempt does not pollute Object.prototype', () => {
    encodePlanPayload(JSON.parse('{"v":1,"a":"bball-guard","__proto__":{"polluted":"yes"}}'), KNOWN_IDS);
    assert.equal({}.polluted, undefined);
  });
});

describe('share-link: decode survives 40+ hostile fuzz inputs with null and zero throws', () => {
  const validEncoded = encodePlanPayload(VALID_FULL, KNOWN_IDS);

  const hostileInputs = [
    ['empty string', ''],
    ['bare prefix', SHARE_HASH_PREFIX],
    ['missing hash marker', 'plan=abc'],
    ['unrelated hash', '#other=abc'],
    ['null', null],
    ['undefined', undefined],
    ['number', 42],
    ['object', { plan: 'abc' }],
    ['array', ['abc']],
    ['overlong input', SHARE_HASH_PREFIX + 'A'.repeat(10000)],
    ['invalid base64 chars', SHARE_HASH_PREFIX + '!!!invalid!!!'],
    ['padding char inside', SHARE_HASH_PREFIX + 'abc=def'],
    ['length mod 4 == 1', SHARE_HASH_PREFIX + 'abcde'],
    ['valid b64 of non-JSON', SHARE_HASH_PREFIX + b64url('not json at all')],
    ['valid b64 of JSON null', SHARE_HASH_PREFIX + b64url('null')],
    ['valid b64 of JSON array', SHARE_HASH_PREFIX + b64url('[1,2,3]')],
    ['valid b64 of JSON string', SHARE_HASH_PREFIX + b64url('"bball-guard"')],
    ['valid b64 of JSON number', SHARE_HASH_PREFIX + b64url('123')],
    ['valid b64 of JSON bool', SHARE_HASH_PREFIX + b64url('true')],
    ['missing athlete key', SHARE_HASH_PREFIX + b64url('{"v":1,"p":null,"c":null}')],
    ['missing version key', SHARE_HASH_PREFIX + b64url('{"a":"bball-guard","p":null,"c":null}')],
    ['wrong version', SHARE_HASH_PREFIX + b64url('{"v":99,"a":"bball-guard"}')],
    ['string version', SHARE_HASH_PREFIX + b64url('{"v":"1","a":"bball-guard"}')],
    ['unknown athlete', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"unknown-athlete"}')],
    ['invalid athlete format', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"Bball Guard!"}')],
    ['overlong athlete id', SHARE_HASH_PREFIX + b64url(`{"v":1,"a":"${'a'.repeat(200)}"}`)],
    ['XSS in athlete id', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"<img src=x onerror=alert(1)>"}')],
    ['SQL injection in athlete id', SHARE_HASH_PREFIX + b64url("{\"v\":1,\"a\":\"x' OR '1'='1\"}")],
    ['loads array too short', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":[1,2,3],"t":0}}')],
    ['loads array too long', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":[1,2,3,4,5,6,7,8,9],"t":0}}')],
    ['negative load in JSON', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":[-1,2,3,4,5,6,7],"t":0}}')],
    ['overflowing load (1e999 -> Infinity)', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":[1e999,2,3,4,5,6,7],"t":0}}')],
    ['string load in JSON', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":["100",2,3,4,5,6,7],"t":0}}')],
    ['null load in JSON', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":[null,2,3,4,5,6,7],"t":0}}')],
    ['nested array load', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":[[1],2,3,4,5,6,7],"t":0}}')],
    ['taper flag out of range', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","p":{"l":[1,2,3,4,5,6,7],"t":5}}')],
    ['compare wrong length', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","c":["track-800m"]}')],
    ['compare unknown ids', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","c":["ghost","phantom"]}')],
    ['extra top-level key', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","debug":true}')],
    ['proto pollution key', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","__proto__":{"polluted":"yes"}}')],
    ['constructor key', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","constructor":{"prototype":{"polluted":"yes"}}}')],
    ['unicode emoji athlete', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"\\uD83C\\uDFC8"}')],
    ['invalid UTF-8 bytes', SHARE_HASH_PREFIX + '_w'],
    ['double hash', SHARE_HASH_PREFIX + validEncoded + '#plan=' + validEncoded],
    ['query string appended', SHARE_HASH_PREFIX + validEncoded + '&admin=true'],
    ['whitespace padded', SHARE_HASH_PREFIX + ' ' + validEncoded],
    ['newline injected', SHARE_HASH_PREFIX + validEncoded + '\n'],
    ['valid-format athlete not in known list', SHARE_HASH_PREFIX + b64url('{"v":1,"a":"rugby-7s"}')],
  ];

  assert.ok(hostileInputs.length >= 40, `expected 40+ hostile inputs, got ${hostileInputs.length}`);

  for (const [label, input] of hostileInputs) {
    test(`fuzz: ${label} decodes to null without throwing`, () => {
      let result;
      assert.doesNotThrow(() => {
        result = parseShareHash(input, KNOWN_IDS);
      });
      assert.equal(result, null);
    });
  }

  test('fuzz: valid payload with a different known-id list is rejected', () => {
    const hash = buildShareHash(VALID_FULL, KNOWN_IDS);
    assert.equal(parseShareHash(hash, ['soccer-mid']), null);
  });

  test('fuzz: proto pollution via decode does not pollute Object.prototype', () => {
    parseShareHash(SHARE_HASH_PREFIX + b64url('{"v":1,"a":"bball-guard","__proto__":{"polluted":"yes"}}'), KNOWN_IDS);
    assert.equal({}.polluted, undefined);
  });

  test('fuzz: decodePlanPayload directly also never throws', () => {
    for (const [, input] of hostileInputs) {
      const encoded = typeof input === 'string' && input.startsWith(SHARE_HASH_PREFIX)
        ? input.slice(SHARE_HASH_PREFIX.length)
        : input;
      assert.doesNotThrow(() => decodePlanPayload(encoded, KNOWN_IDS));
    }
  });
});

describe('share-link: validatePayload normalization', () => {
  test('accepts a minimal valid payload', () => {
    const out = validatePayload({ v: SHARE_VERSION, a: 'bball-guard' }, KNOWN_IDS);
    assert.deepEqual(out, { v: SHARE_VERSION, a: 'bball-guard', p: null, c: null });
  });

  test('rejects non-object input', () => {
    assert.equal(validatePayload(null, KNOWN_IDS), null);
    assert.equal(validatePayload(undefined, KNOWN_IDS), null);
    assert.equal(validatePayload('x', KNOWN_IDS), null);
    assert.equal(validatePayload(7, KNOWN_IDS), null);
    assert.equal(validatePayload([], KNOWN_IDS), null);
  });

  test('works without a known-id list (format check only)', () => {
    const out = validatePayload({ v: SHARE_VERSION, a: 'any-valid-id' });
    assert.equal(out.a, 'any-valid-id');
    assert.equal(validatePayload({ v: SHARE_VERSION, a: 'NOT VALID' }), null);
  });

  test('PLAN_DAYS is 7', () => {
    assert.equal(PLAN_DAYS, 7);
  });
});
