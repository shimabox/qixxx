// POST /api/scores, exercised through the REAL handler
// (functions/api/scores.ts) with only D1 stubbed. In the Free-tier async-audit version, this handler
// never calls verifyReplay() (see functions/api/scores.ts's own module
// comment); score/stage are the client's claim, duration_ticks is derived
// server-side from an RLE decode-only pass, and an accepted submission is
// stored as `status='pending'`, never resolved to verified/rejected
// synchronously.
//
// Lives here (beside the other ranking unit tests) rather than in
// functions/api/, which is a Pages Functions route directory.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { onRequestPost, isUniqueConstraintViolation } from '../../api/scores';
import { readBodyWithLimit } from '../readBody';
import { CURRENT_SEASON_ID, RULESET_VERSION, REPLAY_FORMAT_VERSION } from './season';
import { computeSubmitterHash } from './submitterToken';
import { computeIpHash } from './ipHash';
import { PENDING_EXPIRY_MS } from './pendingGate';
import { encodeRle, type InputSample } from '../../../src/core/rle';

const SELF_ORIGIN = 'https://zintori.example';
const IP_HASH_KEY = 'test-hmac-key-do-not-use-in-prod';

/** A short but well-formed RLE stream (decodes cleanly; not a real gameplay recording — POST never resimulates it). */
const SAMPLE_RLE: InputSample[] = [
  { dx: 0, dy: 1, drawHeld: true, slow: false },
  { dx: 1, dy: 0, drawHeld: false, slow: false },
];
const SAMPLE_RLE_BASE64 = (() => {
  const bytes = encodeRle(SAMPLE_RLE);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
})();

function validShapedBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    seed: 1264,
    rleBase64: SAMPLE_RLE_BASE64,
    score: 100,
    stage: 2,
    name: 'TESTER',
    rulesetVersion: RULESET_VERSION,
    replayFormatVersion: REPLAY_FORMAT_VERSION,
    ...overrides,
  });
}

function makeRequest(body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = {}): Request {
  return new Request(`${SELF_ORIGIN}/api/scores`, {
    method: 'POST',
    headers: { Origin: SELF_ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.1', ...headers },
    body,
    // Required by undici whenever the body is a stream.
    ...(typeof body === 'string' ? {} : { duplex: 'half' }),
  } as RequestInit);
}

/**
 * Env with an always-allowing rate limiter, a configured ip_hash key, and a
 * D1 whose `prepare(sql).bind(...).run()`/`.first()` behave as configured.
 * `thresholdScore` backs the pre-gate's "verified 10th place" SELECT — -1
 * (the COALESCE default, i.e. "fewer than 10 verified rows") unless
 * overridden.
 */
function makeEnv(opts: {
  runImpl?: (sql: string, args: unknown[]) => Promise<{ meta: { changes: number } }> | { meta: { changes: number } };
  rateLimitRunImpl?: (sql: string, args: unknown[]) => Promise<{ meta: { changes: number } }> | { meta: { changes: number } };
  thresholdScore?: number;
  ipHashKey?: string;
}) {
  const { runImpl, rateLimitRunImpl, thresholdScore = -1, ipHashKey = IP_HASH_KEY } = opts;
  return {
    SHARES: {
      get: vi.fn(async () => null),
      put: vi.fn(async () => undefined),
    },
    DB: {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          // The pre-gate's threshold SELECT, or the "already on file?" probe
          // behind a zero-change INSERT (nothing on file, by default).
          first: async () => (/SELECT 1 AS found/.test(sql) ? null : { threshold: thresholdScore }),
          run: async () => {
            if (/INSERT INTO ranking_rate_limits/.test(sql)) {
              if (rateLimitRunImpl) return rateLimitRunImpl(sql, args);
              return { meta: { changes: 1 } };
            }
            if (!runImpl) return { meta: { changes: 1 } };
            return runImpl(sql, args);
          },
        }),
      }),
    },
    RANKING_IP_HASH_KEY: ipHashKey,
  };
}

/** Env with RANKING_IP_HASH_KEY genuinely absent (not merely undefined-valued) — the shape an un-configured Pages secret actually has. */
function makeEnvMissingIpHashKey() {
  return {
    SHARES: { get: async () => null, put: async () => undefined },
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ threshold: -1 }), run: async () => ({ meta: { changes: 1 } }) }) }) },
  };
}

async function callHandler(request: Request, env: ReturnType<typeof makeEnv> | ReturnType<typeof makeEnvMissingIpHashKey>) {
  type Ctx = Parameters<typeof onRequestPost>[0];
  const response = await onRequestPost({ request, env, params: {} } as unknown as Ctx);
  const body = (await response.json()) as Record<string, unknown>;
  return { response, body };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readBodyWithLimit', () => {
  it('reads a body under the cap intact, including multi-byte characters split across chunks', async () => {
    const encoded = new TextEncoder().encode('{"name":"にほんご"}');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split mid-character on purpose: a naive per-chunk decode would
        // corrupt this into replacement characters.
        controller.enqueue(encoded.slice(0, 12));
        controller.enqueue(encoded.slice(12));
        controller.close();
      },
    });
    const result = await readBodyWithLimit(stream, 1024);
    expect(result).toEqual({ ok: true, text: '{"name":"にほんご"}' });
  });

  it('stops and reports too-large without buffering the whole stream, and cancels it', async () => {
    const cap = 1024;
    let enqueued = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // A body that would be effectively unbounded if fully drained.
        if (enqueued > 5_000_000) return controller.close();
        enqueued += 4096;
        controller.enqueue(new Uint8Array(4096));
      },
      cancel() {
        cancelled = true;
      },
    });

    const result = await readBodyWithLimit(stream, cap);
    expect(result).toEqual({ ok: false, reason: 'too-large' });
    expect(cancelled).toBe(true);
    // Bailed almost immediately rather than reading megabytes first.
    expect(enqueued).toBeLessThan(cap + 4096 * 4);
  });

  it('reports read-failed (not too-large) when the stream errors', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('boom'));
      },
    });
    expect(await readBodyWithLimit(stream, 1024)).toEqual({ ok: false, reason: 'read-failed' });
  });

  it('treats a null body as empty', async () => {
    expect(await readBodyWithLimit(null, 1024)).toEqual({ ok: true, text: '' });
  });
});

describe('POST /api/scores body size enforcement', () => {
  it('rejects an oversized body with 413 even when Content-Length is absent or understated', async () => {
    // No Content-Length the handler can trust: the body is a stream, and the
    // 300 KiB it produces is past MAX_BODY_BYTES (256 KiB). The streaming
    // read is the only thing standing between this and a buffered 300 KiB.
    const payload = new Uint8Array(300 * 1024).fill(0x20);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    });
    const env = makeEnv({
      runImpl: () => {
        throw new Error('run() must never be reached for an oversized body');
      },
    });
    const { response, body } = await callHandler(makeRequest(stream), env);
    expect(response.status).toBe(413);
    expect(body.error).toBe('request body too large');
  });

  it('still short-circuits on an oversized Content-Length header', async () => {
    const env = makeEnv({
      runImpl: () => {
        throw new Error('run() must never be reached');
      },
    });
    const { response } = await callHandler(makeRequest(validShapedBody(), { 'Content-Length': String(10 * 1024 * 1024) }), env);
    expect(response.status).toBe(413);
  });
});

describe('POST /api/scores ip_hash key gate (fail-closed)', () => {
  it('fails closed with 500 before any D1 operation when RANKING_IP_HASH_KEY is not configured', async () => {
    const env = makeEnvMissingIpHashKey();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(500);
    expect(body.accepted).toBe(false);
    expect(consoleError).toHaveBeenCalled();
  });

  it('also fails closed for an empty-string key', async () => {
    const env = makeEnv({ ipHashKey: '' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(500);
  });
});

describe('POST /api/scores D1 rate limiting', () => {
  it('lets the first 30 requests reach body parsing and rejects the 31st before parsing', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000);
    let count = 0;
    const env = makeEnv({
      rateLimitRunImpl: () => ({ meta: { changes: ++count <= 30 ? 1 : 0 } }),
    });

    for (let request = 1; request <= 30; request++) {
      const { response, body } = await callHandler(makeRequest('{'), env);
      expect(response.status).toBe(400);
      expect(body.error).toBe('invalid JSON body');
    }
    const { response, body } = await callHandler(makeRequest('{'), env);
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('1800');
    expect(body).toEqual({ error: 'rate limit exceeded' });
  });

  it('returns a retryable 429 without accepted and stops before other ranking SQL', async () => {
    const nonRateSql: string[] = [];
    const env = makeEnv({
      rateLimitRunImpl: () => ({ meta: { changes: 0 } }),
      runImpl: (sql) => {
        nonRateSql.push(sql);
        return { meta: { changes: 1 } };
      },
    });
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toMatch(/^\d+$/);
    expect(body).toEqual({ error: 'rate limit exceeded' });
    expect(nonRateSql).toEqual([]);
    expect(env.SHARES.get).not.toHaveBeenCalled();
    expect(env.SHARES.put).not.toHaveBeenCalled();
  });

  it('fails closed with a fixed log when the rate-limit UPSERT throws', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = makeEnv({
      rateLimitRunImpl: () => {
        throw new Error('sensitive D1 detail');
      },
    });
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(500);
    expect(body).toEqual({ error: 'internal error', accepted: false });
    expect(consoleError).toHaveBeenCalledWith('POST /api/scores: D1 rate limit failed');
    expect(JSON.stringify(body)).not.toContain('sensitive');
  });

  it('does not consume a slot for cheap header rejection, but consumes one before invalid JSON is parsed', async () => {
    let consumed = 0;
    const env = makeEnv({
      rateLimitRunImpl: () => {
        consumed++;
        return { meta: { changes: 1 } };
      },
    });

    expect((await callHandler(makeRequest('{}', { Origin: 'https://other.example' }), env)).response.status).toBe(403);
    expect((await callHandler(makeRequest('{}', { 'Content-Type': 'text/plain' }), env)).response.status).toBe(415);
    expect((await callHandler(makeRequest('{}', { 'Content-Length': String(300 * 1024) }), env)).response.status).toBe(413);
    expect(consumed).toBe(0);

    expect((await callHandler(makeRequest('{'), env)).response.status).toBe(400);
    expect(consumed).toBe(1);
  });

  it('binds one HMAC value to both rate limiting and pending storage, never the raw IP or KV', async () => {
    const statements: RecordedStatement[] = [];
    const env = makeEnv({
      rateLimitRunImpl: (sql, args) => {
        statements.push({ sql, args });
        return { meta: { changes: 1 } };
      },
      runImpl: (sql, args) => {
        statements.push({ sql, args });
        return { meta: { changes: 1 } };
      },
    });
    const ip = '203.0.113.1';
    const expectedHash = await computeIpHash(ip, IP_HASH_KEY);
    const ipHashModule = await import('./ipHash');
    const computeSpy = vi.spyOn(ipHashModule, 'computeIpHash');
    const { response } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(200);
    expect(computeSpy).toHaveBeenCalledTimes(1);

    const rate = statements.find((statement) => /INSERT INTO ranking_rate_limits/.test(statement.sql));
    const pending = statements.find((statement) => /INSERT INTO scores/.test(statement.sql));
    expect(rate?.args[0]).toBe(expectedHash);
    expect(pending?.args[13]).toBe(expectedHash);
    expect(statements.flatMap((statement) => statement.args)).not.toContain(ip);
    expect(env.SHARES.get).not.toHaveBeenCalled();
    expect(env.SHARES.put).not.toHaveBeenCalled();
  });

  it('keys ip_hash on the IPv6 /64 prefix, so two addresses in one allocation share a hash', async () => {
    const statements: { sql: string; args: unknown[] }[] = [];
    const env = makeEnv({
      rateLimitRunImpl: (sql, args) => {
        statements.push({ sql, args });
        return { meta: { changes: 1 } };
      },
      runImpl: (sql, args) => {
        statements.push({ sql, args });
        return { meta: { changes: 1 } };
      },
    });
    const expectedHash = await computeIpHash('2001:db8:1:2::/64', IP_HASH_KEY);
    for (const ip of ['2001:db8:1:2:aaaa:bbbb:cccc:dddd', '2001:DB8:0001:0002::1']) {
      statements.length = 0;
      const { response } = await callHandler(makeRequest(validShapedBody(), { 'CF-Connecting-IP': ip }), env);
      expect(response.status).toBe(200);
      const rate = statements.find((statement) => /INSERT INTO ranking_rate_limits/.test(statement.sql));
      const pending = statements.find((statement) => /INSERT INTO scores/.test(statement.sql));
      expect(rate?.args[0]).toBe(expectedHash);
      expect(pending?.args[13]).toBe(expectedHash);
      expect(statements.flatMap((statement) => statement.args)).not.toContain(ip);
    }
  });
});

describe('POST /api/scores structural guarantee: verifyReplay() is never invoked', () => {
  it('never calls verifyReplay() on the accept path', async () => {
    const verifyModule = await import('./verifyReplay');
    const spy = vi.spyOn(verifyModule, 'verifyReplay');
    const env = makeEnv({});
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('never calls verifyReplay() on the out-of-range (pre-gate rejected) path', async () => {
    const verifyModule = await import('./verifyReplay');
    const spy = vi.spyOn(verifyModule, 'verifyReplay');
    const env = makeEnv({ thresholdScore: 999_999 }); // nothing can beat this
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 5 })), env);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('never calls verifyReplay() on the 429 (pending cap reached) path', async () => {
    const verifyModule = await import('./verifyReplay');
    const spy = vi.spyOn(verifyModule, 'verifyReplay');
    const env = makeEnv({ runImpl: () => ({ meta: { changes: 0 } }) });
    const { response } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(429);
    expect(spy).not.toHaveBeenCalled();
  });
});

// A Japanese name is a first-class case, not an edge case (this game's
// players type them): nameValidation.ts allows Unicode letters of any script
// and only bans control/invisible characters. Pinned end-to-end through the
// real handler for the submission form's Unicode-input case,
// so "the name survived the form" and "the server stores it verbatim" are
// both covered rather than assumed.
describe('POST /api/scores name/x_handle character handling', () => {
  it('accepts a Japanese name and stores it verbatim (no transliteration, no stripping)', async () => {
    const boundArgs: unknown[][] = [];
    const env = makeEnv({
      runImpl: (_sql, args) => {
        boundArgs.push(args);
        return { meta: { changes: 1 } };
      },
    });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ name: 'しまぶ 太郎' })), env);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
    // The INSERT really carried the name through unchanged.
    expect(boundArgs.some((args) => args.includes('しまぶ 太郎'))).toBe(true);
  });

  it('trims surrounding whitespace but leaves the Japanese text itself alone', async () => {
    const boundArgs: unknown[][] = [];
    const env = makeEnv({
      runImpl: (_sql, args) => {
        boundArgs.push(args);
        return { meta: { changes: 1 } };
      },
    });
    const { response } = await callHandler(makeRequest(validShapedBody({ name: '  しまぶ  ' })), env);
    expect(response.status).toBe(200);
    expect(boundArgs.some((args) => args.includes('しまぶ'))).toBe(true);
  });

  it('rejects a Japanese string used as an X HANDLE, with the reason naming the allowed pattern', async () => {
    // The UI now seeds the handle field from the name, so a Japanese name can
    // reach this field; nothing silently converts it, and this is the
    // rejection the player is shown (src/ui/ranking.ts surfaces `error` as
    // "NOT ACCEPTED (...)").
    const env = makeEnv({});
    const { response, body } = await callHandler(makeRequest(validShapedBody({ name: '', xHandle: 'しまぶ' })), env);
    expect(response.status).toBe(400);
    expect(String(body.error)).toContain('x_handle must match');
  });

  it('rejects a name carrying invisible/control characters (the case that IS filtered)', async () => {
    const env = makeEnv({});
    // U+200B (zero-width space) written as an escape, per nameValidation.ts's
    // own convention — a literal invisible character in source is unreviewable.
    const { response, body } = await callHandler(makeRequest(validShapedBody({ name: 'しまぶ\u200B' })), env);
    expect(response.status).toBe(400);
    expect(String(body.error)).toContain('control or invisible');
  });
});

describe('POST /api/scores score/stage validation', () => {
  it('rejects a negative score', async () => {
    const env = makeEnv({});
    const { response } = await callHandler(makeRequest(validShapedBody({ score: -1 })), env);
    expect(response.status).toBe(400);
  });

  it('rejects a non-integer score', async () => {
    const env = makeEnv({});
    const { response } = await callHandler(makeRequest(validShapedBody({ score: 1.5 })), env);
    expect(response.status).toBe(400);
  });

  it('rejects stage 0 (stage must be >= 1)', async () => {
    const env = makeEnv({});
    const { response } = await callHandler(makeRequest(validShapedBody({ stage: 0 })), env);
    expect(response.status).toBe(400);
  });

  it('accepts score 0 (0 is a valid, if unranked-in-practice, score)', async () => {
    const env = makeEnv({});
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 0 })), env);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
  });
});

describe('POST /api/scores duration_ticks server derivation', () => {
  it('derives duration_ticks from the RLE sample count, not any client-supplied value', async () => {
    const env = makeEnv({});
    // The client never even has a duration field to lie with — ScoreSubmission
    // has none — but assert the *value* is what the RLE actually decodes to.
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(200);
    expect(body.durationTicks).toBe(SAMPLE_RLE.length);
  });

  it('rejects malformed RLE data with 400, before ever reaching D1', async () => {
    let dbTouched = false;
    const env = makeEnv({ runImpl: () => ((dbTouched = true), { meta: { changes: 1 } }) });
    // 200 is not a valid sample code (src/core/rle.ts's decodeSampleByte()).
    const malformedBase64 = btoa(String.fromCharCode(200, 1));
    const { response, body } = await callHandler(makeRequest(validShapedBody({ rleBase64: malformedBase64 })), env);
    expect(response.status).toBe(400);
    expect(body.accepted).toBe(false);
    expect(dbTouched).toBe(false);
  });
});

describe('POST /api/scores pre-pending gate (out-of-range submissions are never stored)', () => {
  it('accepts unconditionally when fewer than 10 verified rows exist (threshold -1)', async () => {
    const env = makeEnv({ thresholdScore: -1 });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 0 })), env);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
  });

  it('rejects (without storing) a score equal to the verified 10th place — a tie is out of range', async () => {
    let dbTouched = false;
    const env = makeEnv({ thresholdScore: 100, runImpl: () => ((dbTouched = true), { meta: { changes: 1 } }) });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 100 })), env);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(false);
    expect(dbTouched).toBe(false);
  });

  it('accepts a score that strictly exceeds the verified 10th place', async () => {
    const env = makeEnv({ thresholdScore: 99 });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 100 })), env);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
  });
});

describe('POST /api/scores D1 failure classification', () => {
  it('classifies a UNIQUE constraint violation as 409 duplicate replay, with no detail leaked', async () => {
    const env = makeEnv({
      runImpl: () => {
        throw new Error('D1_ERROR: UNIQUE constraint failed: scores.replay_hash');
      },
    });
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(409);
    expect(body.error).toBe('duplicate replay');
    expect(body.accepted).toBe(false);
    expect(body.detail).toBeUndefined(); // no raw D1 message echoed back
  });

  it('classifies any other D1 failure as a generic 500 that leaks nothing, and logs it server-side', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dbError = new Error('D1_ERROR: no such table: scores at offset 13');
    const env = makeEnv({
      runImpl: () => {
        throw dbError;
      },
    });
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(500);
    expect(body.error).toBe('internal error');
    expect(body.detail).toBeUndefined();
    // Nothing about the schema reaches the client...
    expect(JSON.stringify(body)).not.toMatch(/no such table|scores|offset/i);
    // ...but the operator can still see it.
    expect(consoleError).toHaveBeenCalledWith('POST /api/scores: D1 insert failed', dbError);
  });

  it('returns 429 (not deleting existing pending rows) when the atomic insert reports zero changes', async () => {
    const env = makeEnv({ runImpl: () => ({ meta: { changes: 0 } }) });
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env);
    expect(response.status).toBe(429);
    expect(body.accepted).toBe(false);
  });
});

describe('POST /api/scores success response', () => {
  it('returns accepted:true, status:pending, and echoes score/stage/durationTicks', async () => {
    const env = makeEnv({});
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 250, stage: 3 })), env);
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ accepted: true, status: 'pending', score: 250, stage: 3 });
    expect(typeof body.id).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// Pending self-replacement.
//
// The MECHANICS of the replacement — which row is chosen, and above all the
// structural guarantee that a DELETE can never match unless the INSERT in the
// same transaction is bound to succeed — are exercised against a real D1 in
// functions/_lib/ranking/pendingSelfReplace.test.ts. What can only be checked
// HERE, with a recording stub, is what the handler actually SENDS: the
// absent/invalid/valid three-way split, and the exact bind values the two
// statements of the batch carry.
// ---------------------------------------------------------------------------

const VALID_TOKEN = '0123456789abcdef0123456789abcdef';

interface RecordedStatement {
  sql: string;
  args: unknown[];
}

/**
 * D1 stub that records every prepared statement and every batch, and lets a
 * test drive the first INSERT's `changes` and the batch's outcome.
 *
 * `advanceClockOnFirstInsert` moves a Date.now() spy forward the moment the
 * first (non-batch) INSERT runs — reproducing the real gap between the first
 * attempt and the retry batch, which is exactly the window in which the 72h
 * cutoff can shift.
 */
function makeRecordingEnv(opts: {
  firstInsertChanges: number;
  batchChanges?: [number, number];
  batchThrows?: unknown;
  advanceClockOnFirstInsert?: number;
  clockStart?: number;
}) {
  const prepared: RecordedStatement[] = [];
  const rateLimits: RecordedStatement[] = [];
  const batches: RecordedStatement[][] = [];
  let now = opts.clockStart ?? 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);

  const env = {
    SHARES: { get: async () => null, put: async () => undefined },
    DB: {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          sql,
          args,
          first: async () => (/SELECT 1 AS found/.test(sql) ? null : { threshold: -1 }),
          run: async () => {
            if (/INSERT INTO ranking_rate_limits/.test(sql)) {
              rateLimits.push({ sql, args });
              return { meta: { changes: 1 } };
            }
            prepared.push({ sql, args });
            if (opts.advanceClockOnFirstInsert) now += opts.advanceClockOnFirstInsert;
            return { meta: { changes: opts.firstInsertChanges } };
          },
        }),
      }),
      batch: async (statements: { sql: string; args: unknown[] }[]) => {
        batches.push(statements.map((s) => ({ sql: s.sql, args: s.args })));
        if (opts.batchThrows !== undefined) throw opts.batchThrows;
        const [deleteChanges, insertChanges] = opts.batchChanges ?? [1, 1];
        return [{ meta: { changes: deleteChanges } }, { meta: { changes: insertChanges } }];
      },
    },
    RANKING_IP_HASH_KEY: IP_HASH_KEY,
  };
  return { env, prepared, rateLimits, batches, clock: () => now };
}

/** The delete/insert halves of a recorded replacement batch, by SQL shape rather than by index, so a reordering would fail loudly instead of silently asserting on the wrong statement. */
function splitBatch(batch: RecordedStatement[]) {
  const del = batch.find((s) => /^\s*DELETE FROM scores/.test(s.sql));
  const ins = batch.find((s) => /^\s*INSERT INTO scores/.test(s.sql));
  expect(del).toBeDefined();
  expect(ins).toBeDefined();
  return { del: del!, ins: ins! };
}

describe('POST /api/scores submitterToken validation', () => {
  it('rejects a malformed token with 400 and never touches D1', async () => {
    for (const bad of [null, 'nope', '0123456789ABCDEF0123456789ABCDEF', '0'.repeat(31), '0'.repeat(33), 42, {}]) {
      const { env, prepared, batches } = makeRecordingEnv({ firstInsertChanges: 1 });
      const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: bad })), env as never);
      expect(response.status).toBe(400);
      expect(String(body.error)).toContain('submitterToken');
      // Not one statement ran — not even the pre-gate's threshold SELECT is
      // reached, since the token check sits with the other body validations.
      expect(prepared).toHaveLength(0);
      expect(batches).toHaveLength(0);
      vi.restoreAllMocks();
    }
  });

  // An explicit null ATTACHES the field, so it is a
  // malformed token (400), not the "old client sent nothing" case (which
  // must keep working). Given its own test rather than only a row in the
  // loop above because the thing that makes it a 400 — the key being
  // physically present in the JSON — is invisible at the parse boundary and
  // has to be asserted on the wire itself.
  it('rejects an explicitly-null token with 400: the key IS on the wire, so it was attached', async () => {
    const rawBody = validShapedBody({ submitterToken: null });
    expect(rawBody).toContain('"submitterToken":null'); // not silently dropped by JSON.stringify

    const { env, prepared, batches } = makeRecordingEnv({ firstInsertChanges: 1 });
    const { response, body } = await callHandler(makeRequest(rawBody), env as never);
    expect(response.status).toBe(400);
    expect(String(body.error)).toContain('submitterToken');
    expect(prepared).toHaveLength(0);
    expect(batches).toHaveLength(0);
  });

  // The counterpart that must NOT move: omitting the key entirely is still
  // an ordinary accepted submission with submitter_hash left NULL.
  it('still accepts a body with no submitterToken key at all, storing a NULL submitter_hash', async () => {
    const rawBody = validShapedBody();
    expect(rawBody).not.toContain('submitterToken');

    const { env, prepared } = makeRecordingEnv({ firstInsertChanges: 1 });
    const { response, body } = await callHandler(makeRequest(rawBody), env as never);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
    expect(prepared[0].args[17]).toBeNull(); // ?18 = submitter_hash
  });

  it('treats an ABSENT token as an old client: normal accept, and no self-replace batch on a 429', async () => {
    const { env, batches } = makeRecordingEnv({ firstInsertChanges: 0 });
    const { response, body } = await callHandler(makeRequest(validShapedBody()), env as never);
    expect(response.status).toBe(429);
    expect(body.accepted).toBe(false);
    expect(batches).toHaveLength(0); // the pre-replacement behavior, exactly
  });

  it('stores SHA-256 of the token bytes, and never the raw token, in any bound value', async () => {
    const { env, prepared } = makeRecordingEnv({ firstInsertChanges: 1 });
    const { response } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), env as never);
    expect(response.status).toBe(200);

    const expectedHash = await computeSubmitterHash(VALID_TOKEN);
    const allArgs = prepared.flatMap((s) => s.args);
    expect(allArgs).toContain(expectedHash);
    // The raw token reaches no column, in no form.
    expect(allArgs).not.toContain(VALID_TOKEN);
    expect(allArgs.some((a) => typeof a === 'string' && a.includes(VALID_TOKEN))).toBe(false);
    expect(expectedHash).not.toBe(VALID_TOKEN);
  });
});

describe('POST /api/scores self-replacement batch', () => {
  it('runs ONE batch of a DELETE followed by the capped INSERT when the cap is hit with a token attached', async () => {
    const { env, batches } = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [1, 1] });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), env as never);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(2);
    expect(batches[0][0].sql).toMatch(/^\s*DELETE FROM scores/);
    expect(batches[0][1].sql).toMatch(/^\s*INSERT INTO scores/);
  });

  // The retry batch's cutoff must be evaluated exactly once. The clock moves
  // between the first INSERT attempt and the batch (as it always does in
  // reality), and the two statements of the batch must still be bound to ONE
  // cutoff — the batch's own, not the stale first-attempt one, and not two
  // separately-computed values.
  it('binds the SAME, freshly-evaluated cutoff into both statements of the batch', async () => {
    const clockStart = 1_800_000_000_000;
    const advance = 5 * 60 * 1000;
    const { env, prepared, batches } = makeRecordingEnv({
      firstInsertChanges: 0,
      batchChanges: [1, 1],
      clockStart,
      advanceClockOnFirstInsert: advance,
    });
    await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), env as never);

    const { del, ins } = splitBatch(batches[0]);
    // Positional: the DELETE binds cutoff as ?1, the INSERT as ?15.
    const deleteCutoff = del.args[0];
    const insertCutoff = ins.args[14];
    expect(deleteCutoff).toBe(insertCutoff);

    // ...and it really is the batch's own evaluation, not the first
    // attempt's — otherwise this assertion would pass vacuously on a build
    // that simply reused one stale value everywhere.
    const firstAttemptCutoff = prepared[0].args[14];
    expect(firstAttemptCutoff).toBe(clockStart - PENDING_EXPIRY_MS);
    expect(deleteCutoff).toBe(clockStart + advance - PENDING_EXPIRY_MS);
    expect(deleteCutoff).not.toBe(firstAttemptCutoff);
  });

  it('binds the new claim\'s score, this request\'s ip_hash and submitter_hash, and both caps into the DELETE', async () => {
    const { env, prepared, batches } = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [1, 1] });
    await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN, score: 4321 })), env as never);

    const { del, ins } = splitBatch(batches[0]);
    const expectedHash = await computeSubmitterHash(VALID_TOKEN);
    // ?2 submitter_hash, ?3 score, ?4 ip_hash, ?5 per-IP cap, ?6 global cap.
    expect(del.args[1]).toBe(expectedHash);
    expect(del.args[2]).toBe(4321);
    expect(del.args[3]).toBe(ins.args[13]); // the same ip_hash the INSERT counts against
    expect(del.args[4]).toBe(3);
    expect(del.args[5]).toBe(200);
    // The batch's INSERT is byte-identical in shape to the first attempt's —
    // same caps, same row — so a cap can never be quietly relaxed on the
    // retry path.
    expect(ins.sql).toBe(prepared[0].sql);
    expect(ins.args[15]).toBe(200);
    expect(ins.args[16]).toBe(3);
    expect(del.args).not.toContain(VALID_TOKEN);
  });

  it('answers 429 when the batch\'s INSERT reports no change (no candidate was replaceable)', async () => {
    const { env } = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [0, 0] });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), env as never);
    expect(response.status).toBe(429);
    expect(body.accepted).toBe(false);
  });

  it('reports a UNIQUE violation inside the batch as 409 (D1 rolls the whole batch back, so the old row survives)', async () => {
    const { env } = makeRecordingEnv({
      firstInsertChanges: 0,
      batchThrows: new Error('D1_ERROR: UNIQUE constraint failed: scores.replay_hash'),
    });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), env as never);
    expect(response.status).toBe(409);
    expect(body.error).toBe('duplicate replay');
    expect(body.detail).toBeUndefined();
  });

  it('reports any other batch failure as a leak-free 500, logged server-side', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const batchError = new Error('D1_ERROR: no such column: submitter_hash');
    const { env } = makeRecordingEnv({ firstInsertChanges: 0, batchThrows: batchError });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), env as never);
    expect(response.status).toBe(500);
    expect(body.error).toBe('internal error');
    expect(JSON.stringify(body)).not.toMatch(/submitter_hash|no such column/i);
    expect(consoleError).toHaveBeenCalledWith('POST /api/scores: D1 self-replace batch failed', batchError);
  });

  it('never reaches the batch at all when the first INSERT succeeded', async () => {
    const { env, batches } = makeRecordingEnv({ firstInsertChanges: 1 });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), env as never);
    expect(response.status).toBe(200);
    expect(body.accepted).toBe(true);
    expect(batches).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// RANKING_AUDIT_MODE.
//
// The audited mode is the regression baseline: its statements are pinned
// below byte-for-byte as they were before the mode existed, so any edit to
// them fails here rather than silently changing production SQL. The
// audit-free mode's statements are checked against the same baseline with
// only the documented differences applied. Cap BOUNDARIES (what the COUNTs
// actually count) are exercised against a real D1 in
// auditDisabledCaps.test.ts.
// ---------------------------------------------------------------------------

/** The capped INSERT exactly as this endpoint sent it before RANKING_AUDIT_MODE existed. */
const BASELINE_CAPPED_INSERT_SQL = `INSERT INTO scores
         (id, season_id, ruleset_version, replay_format_version, score, stage, name, x_handle, seed, inputs, duration_ticks, replay_hash, created_at, status, ip_hash, audit_attempts, next_attempt_at, submitter_hash, rng_key)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'pending', ?14, 0, NULL, ?18, ?19
       WHERE (SELECT COUNT(*) FROM scores WHERE status = 'pending' AND created_at > ?15) < ?16
         AND (SELECT COUNT(*) FROM scores WHERE status = 'pending' AND ip_hash = ?14 AND created_at > ?15) < ?17`;

/** The self-replacement DELETE exactly as this endpoint sent it before RANKING_AUDIT_MODE existed. */
const BASELINE_SELF_REPLACE_DELETE_SQL = `DELETE FROM scores
       WHERE rank_seq = (
         SELECT c.rank_seq FROM scores AS c
         WHERE c.status = 'pending'
           AND c.created_at > ?1
           AND c.submitter_hash = ?2
           AND c.score < ?3
           AND c.rng_key <> ?7
           AND (
             (
               (SELECT COUNT(*) FROM scores WHERE status = 'pending' AND ip_hash = ?4 AND created_at > ?1) = ?5
               AND (SELECT COUNT(*) FROM scores WHERE status = 'pending' AND created_at > ?1) <= ?6
               AND c.ip_hash = ?4
             )
             OR
             (
               (SELECT COUNT(*) FROM scores WHERE status = 'pending' AND ip_hash = ?4 AND created_at > ?1) < ?5
               AND (SELECT COUNT(*) FROM scores WHERE status = 'pending' AND created_at > ?1) = ?6
             )
           )
         ORDER BY c.score ASC, c.rank_seq DESC
         LIMIT 1
       )`;

/** The audit-free INSERT is the baseline with exactly two documented edits: the stored status, and status-agnostic COUNTs. */
const EXPECTED_DISABLED_CAPPED_INSERT_SQL = BASELINE_CAPPED_INSERT_SQL.replace("?13, 'pending', ?14", "?13, 'verified', ?14").replaceAll("WHERE status = 'pending' AND ", 'WHERE ');

/** The audit-free DELETE is the baseline with one predicate removed in all six places: the candidate's status check and the four COUNTs'. */
const EXPECTED_DISABLED_SELF_REPLACE_DELETE_SQL = BASELINE_SELF_REPLACE_DELETE_SQL.replace("WHERE c.status = 'pending'\n           AND c.created_at > ?1", 'WHERE c.created_at > ?1').replaceAll(
  "WHERE status = 'pending' AND ",
  'WHERE '
);

function withAuditMode<T extends object>(env: T, mode: string | undefined): T & { RANKING_AUDIT_MODE?: string } {
  return mode === undefined ? env : { ...env, RANKING_AUDIT_MODE: mode };
}

describe('POST /api/scores RANKING_AUDIT_MODE: audited mode is unchanged', () => {
  // Unset is the default production state; 'enabled' and an unknown value
  // must be indistinguishable from it.
  it.each([
    ['unset', undefined],
    ['enabled', 'enabled'],
    ['an unknown value', 'maybe'],
  ])('sends the baseline capped INSERT and answers status:pending when the mode is %s', async (_label, mode) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { env, prepared } = makeRecordingEnv({ firstInsertChanges: 1, clockStart: 1_800_000_000_000 });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 250, stage: 3 })), withAuditMode(env, mode) as never);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ accepted: true, status: 'pending', message: 'provisionally accepted — pending verification', score: 250, stage: 3 });
    expect(prepared).toHaveLength(1);
    expect(prepared[0].sql).toBe(BASELINE_CAPPED_INSERT_SQL);
    const args = prepared[0].args;
    expect(args).toHaveLength(19);
    expect(args.slice(1, 4)).toEqual([CURRENT_SEASON_ID, RULESET_VERSION, REPLAY_FORMAT_VERSION]);
    expect(args.slice(4, 9)).toEqual([250, 3, 'TESTER', null, 1264]);
    expect(args[10]).toBe(SAMPLE_RLE.length);
    expect(args[12]).toBe(1_800_000_000_000);
    expect(args[13]).toBe(await computeIpHash('203.0.113.1', IP_HASH_KEY));
    expect(args.slice(14, 18)).toEqual([1_800_000_000_000 - PENDING_EXPIRY_MS, 200, 3, null]);
  });

  it('sends the baseline DELETE and INSERT, with the baseline binds, in the self-replacement batch', async () => {
    const { env, batches } = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [1, 1], clockStart: 1_800_000_000_000 });
    await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN, score: 4321 })), withAuditMode(env, 'enabled') as never);

    const { del, ins } = splitBatch(batches[0]);
    expect(del.sql).toBe(BASELINE_SELF_REPLACE_DELETE_SQL);
    expect(ins.sql).toBe(BASELINE_CAPPED_INSERT_SQL);
    const cutoff = 1_800_000_000_000 - PENDING_EXPIRY_MS;
    expect(del.args).toEqual([cutoff, await computeSubmitterHash(VALID_TOKEN), 4321, ins.args[13], 3, 200, ins.args[18]]);
    expect(ins.args[14]).toBe(cutoff);
    expect(ins.args[17]).toBe(await computeSubmitterHash(VALID_TOKEN));
  });
});

describe('POST /api/scores RANKING_AUDIT_MODE=disabled', () => {
  it.each([['disabled'], ['DISABLED'], ['  disabled  ']])('stores a verified row and answers status:verified for %j', async (mode) => {
    const { env, prepared } = makeRecordingEnv({ firstInsertChanges: 1 });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 250, stage: 3 })), withAuditMode(env, mode) as never);

    expect(response.status).toBe(200);
    expect(body).toEqual({ accepted: true, id: body.id, status: 'verified', message: 'accepted', score: 250, stage: 3, durationTicks: SAMPLE_RLE.length });
    expect(typeof body.id).toBe('string');
    expect(prepared[0].sql).toBe(EXPECTED_DISABLED_CAPPED_INSERT_SQL);
    expect(prepared[0].sql).toContain("'verified'");
    expect(prepared[0].sql).not.toContain("'pending'");
  });

  it('binds exactly the values the audited mode binds — the mode changes the SQL, never the bind order', async () => {
    const clockStart = 1_800_000_000_000;
    const audited = makeRecordingEnv({ firstInsertChanges: 1, clockStart });
    await callHandler(makeRequest(validShapedBody()), audited.env as never);
    const auditedArgs = audited.prepared[0].args;
    vi.restoreAllMocks();

    const free = makeRecordingEnv({ firstInsertChanges: 1, clockStart });
    await callHandler(makeRequest(validShapedBody()), withAuditMode(free.env, 'disabled') as never);
    const freeArgs = free.prepared[0].args;

    // Everything but the random public id is identical: same row, same
    // 72h cutoff (?15), same caps (?16 = 200, ?17 = 3).
    expect(freeArgs.slice(1)).toEqual(auditedArgs.slice(1));
    expect(freeArgs[14]).toBe(clockStart - PENDING_EXPIRY_MS);
    expect(freeArgs[15]).toBe(200);
    expect(freeArgs[16]).toBe(3);
  });

  it('keeps submitter_hash on the verified row, so a later self-replacement can find it', async () => {
    const { env, prepared } = makeRecordingEnv({ firstInsertChanges: 1 });
    const { response } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), withAuditMode(env, 'disabled') as never);
    expect(response.status).toBe(200);
    expect(prepared[0].args[17]).toBe(await computeSubmitterHash(VALID_TOKEN));
    expect(prepared[0].args).not.toContain(VALID_TOKEN);
  });

  it('runs the self-replacement batch with BOTH statements in audit-free form, bound exactly as in audited mode', async () => {
    const clockStart = 1_800_000_000_000;
    const audited = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [1, 1], clockStart, advanceClockOnFirstInsert: 60_000 });
    await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN, score: 4321 })), audited.env as never);
    const auditedBatch = splitBatch(audited.batches[0]);
    vi.restoreAllMocks();

    const free = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [1, 1], clockStart, advanceClockOnFirstInsert: 60_000 });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN, score: 4321 })), withAuditMode(free.env, 'disabled') as never);
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ accepted: true, status: 'verified' });

    const { del, ins } = splitBatch(free.batches[0]);
    expect(del.sql).toBe(EXPECTED_DISABLED_SELF_REPLACE_DELETE_SQL);
    expect(ins.sql).toBe(EXPECTED_DISABLED_CAPPED_INSERT_SQL);
    expect(ins.sql).toBe(free.prepared[0].sql); // the retry never relaxes or switches the INSERT
    expect(del.args).toEqual(auditedBatch.del.args);
    expect(ins.args.slice(1)).toEqual(auditedBatch.ins.args.slice(1));
    // One fresh cutoff shared by both statements, as in audited mode.
    expect(del.args[0]).toBe(clockStart + 60_000 - PENDING_EXPIRY_MS);
    expect(ins.args[14]).toBe(del.args[0]);
  });

  it('answers 429 when the audit-free batch finds no candidate, with the audited body', async () => {
    const { env } = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [0, 0] });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), withAuditMode(env, 'disabled') as never);
    expect(response.status).toBe(429);
    expect(body).toEqual({ error: 'pending submission limit reached, try again later', accepted: false });
  });

  it('answers the cap, duplicate and failure cases with the same bodies as the audited mode', async () => {
    const cases: { opts: Parameters<typeof makeEnv>[0]; status: number; body: Record<string, unknown> }[] = [
      { opts: { runImpl: () => ({ meta: { changes: 0 } }) }, status: 429, body: { error: 'pending submission limit reached, try again later', accepted: false } },
      {
        opts: {
          runImpl: () => {
            throw new Error('D1_ERROR: UNIQUE constraint failed: scores.rng_key');
          },
        },
        status: 409,
        body: { error: 'duplicate replay', accepted: false },
      },
      {
        opts: {
          runImpl: () => {
            throw new Error('D1_ERROR: something else');
          },
        },
        status: 500,
        body: { error: 'internal error', accepted: false },
      },
    ];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const c of cases) {
      const audited = await callHandler(makeRequest(validShapedBody()), makeEnv(c.opts));
      const free = await callHandler(makeRequest(validShapedBody()), withAuditMode(makeEnv(c.opts), 'disabled'));
      expect(audited.response.status).toBe(c.status);
      expect(free.response.status).toBe(c.status);
      expect(audited.body).toEqual(c.body);
      expect(free.body).toEqual(c.body);
    }
  });

  it('still derives duration_ticks server-side and never calls verifyReplay()', async () => {
    const verifyModule = await import('./verifyReplay');
    const spy = vi.spyOn(verifyModule, 'verifyReplay');
    const { response, body } = await callHandler(makeRequest(validShapedBody()), withAuditMode(makeEnv({}), 'disabled'));
    expect(response.status).toBe(200);
    expect(body.durationTicks).toBe(SAMPLE_RLE.length);
    expect(spy).not.toHaveBeenCalled();
  });

  it('applies the same pre-gate (verified 10th place) as the audited mode', async () => {
    let dbTouched = false;
    const env = withAuditMode(makeEnv({ thresholdScore: 100, runImpl: () => ((dbTouched = true), { meta: { changes: 1 } }) }), 'disabled');
    const { response, body } = await callHandler(makeRequest(validShapedBody({ score: 100 })), env);
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ accepted: false, reason: 'out-of-range' });
    expect(dbTouched).toBe(false);
  });
});

describe('POST /api/scores resolves RANKING_AUDIT_MODE once per request', () => {
  it('reads the variable once, before any D1 statement, and builds the whole batch for that one value', async () => {
    const { env, prepared, rateLimits, batches } = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [1, 1] });
    const reads: number[] = [];
    // A value that changes on every read: if the handler re-read it between
    // the first INSERT and the batch, the two would disagree.
    const flipping = Object.defineProperty({ ...env }, 'RANKING_AUDIT_MODE', {
      get() {
        reads.push(rateLimits.length + prepared.length);
        return reads.length === 1 ? 'enabled' : 'disabled';
      },
    });
    const { response } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), flipping as never);

    expect(response.status).toBe(200);
    expect(reads).toEqual([0]); // once, and before the rate-limit UPSERT
    const { del, ins } = splitBatch(batches[0]);
    expect(prepared[0].sql).toBe(BASELINE_CAPPED_INSERT_SQL);
    expect(ins.sql).toBe(BASELINE_CAPPED_INSERT_SQL);
    expect(del.sql).toBe(BASELINE_SELF_REPLACE_DELETE_SQL);
  });

  it('holds just as well the other way round: a first read of "disabled" keeps the whole batch audit-free', async () => {
    const { env, prepared, batches } = makeRecordingEnv({ firstInsertChanges: 0, batchChanges: [1, 1] });
    let reads = 0;
    const flipping = Object.defineProperty({ ...env }, 'RANKING_AUDIT_MODE', {
      get() {
        reads++;
        return reads === 1 ? 'disabled' : 'enabled';
      },
    });
    const { response, body } = await callHandler(makeRequest(validShapedBody({ submitterToken: VALID_TOKEN })), flipping as never);

    expect(response.status).toBe(200);
    expect(body.status).toBe('verified');
    expect(reads).toBe(1);
    const { del, ins } = splitBatch(batches[0]);
    expect(prepared[0].sql).toBe(EXPECTED_DISABLED_CAPPED_INSERT_SQL);
    expect(ins.sql).toBe(EXPECTED_DISABLED_CAPPED_INSERT_SQL);
    expect(del.sql).toBe(EXPECTED_DISABLED_SELF_REPLACE_DELETE_SQL);
  });
});

describe('isUniqueConstraintViolation', () => {
  it('matches D1/SQLite UNIQUE failures', () => {
    expect(isUniqueConstraintViolation(new Error('UNIQUE constraint failed: scores.replay_hash'))).toBe(true);
    expect(isUniqueConstraintViolation(new Error('D1_ERROR: unique constraint FAILED: scores.id'))).toBe(true);
  });

  it('does not match unrelated failures (which must surface as 500, not a false duplicate)', () => {
    for (const err of [
      new Error('no such table: scores'),
      new Error('D1_ERROR: network error'),
      new Error('CHECK constraint failed'),
      'not an error object',
      undefined,
    ]) {
      expect(isUniqueConstraintViolation(err)).toBe(false);
    }
  });
});
