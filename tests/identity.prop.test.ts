import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  INITIAL_SESSION_STATE,
  type SessionEvent,
  type SessionState,
  type UserEmail,
  decodeMeResponse,
  encodeMeResponse,
  extractCfAccessToken,
  parseCfAccessJwt,
  parseEmail,
  reduceSession,
} from "../src/domain/identity";

const validLocalPartArb = fc.stringMatching(/^[a-z0-9._+-]{1,32}$/);
const validDomainPartArb = fc.stringMatching(/^[a-z0-9-]{1,24}\.[a-z]{2,8}$/);
const validEmailStringArb = fc
  .tuple(validLocalPartArb, validDomainPartArb)
  .map(([local, domain]) => `${local}@${domain}`);

const validJwtSegmentArb = fc.stringMatching(/^[A-Za-z0-9_-]{4,32}$/);
const validJwtArb = fc
  .tuple(validJwtSegmentArb, validJwtSegmentArb, validJwtSegmentArb)
  .map(([h, p, s]) => `${h}.${p}.${s}`);

describe("Wave-0 Domain Identity Properties (fast-check)", () => {
  it("parseEmail is idempotent and normalizes whitespace + case", () => {
    fc.assert(
      fc.property(validEmailStringArb, (email) => {
        const padded = `  ${email.toUpperCase()} \n`;
        const first = parseEmail(padded);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.value).toBe(email.toLowerCase());

        const second = parseEmail(first.value);
        expect(second).toEqual(first);
      }),
      { numRuns: 200 },
    );
  });

  it("parseEmail never throws on arbitrary unknown inputs and rejects strings > 254 chars or missing @", () => {
    fc.assert(
      fc.property(fc.anything(), (input) => {
        const res = parseEmail(input);
        if (typeof input !== "string") {
          expect(res.ok).toBe(false);
        } else if (input.trim().length > 254 || !input.includes("@")) {
          expect(res.ok).toBe(false);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("encodeMeResponse -> decodeMeResponse is an exact roundtrip", () => {
    fc.assert(
      fc.property(validEmailStringArb, (rawEmail) => {
        const parsed = parseEmail(rawEmail);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;

        const wire = encodeMeResponse({ email: parsed.value });
        const decoded = decodeMeResponse(wire);
        expect(decoded).toEqual({ ok: true, value: { email: parsed.value } });
      }),
      { numRuns: 200 },
    );
  });

  it("decodeMeResponse is total on arbitrary strings and never throws", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const res = decodeMeResponse(raw);
        expect(typeof res.ok).toBe("boolean");
      }),
      { numRuns: 200 },
    );
  });

  it("extractCfAccessToken extracts valid 3-segment JWTs from header or Cookie", () => {
    fc.assert(
      fc.property(validJwtArb, (jwt) => {
        const fromHeader = extractCfAccessToken(jwt, null);
        expect(fromHeader).toEqual({ ok: true, value: jwt });

        const fromCookie = extractCfAccessToken(
          null,
          `theme=dark; CF_Authorization=${jwt}; Path=/`,
        );
        expect(fromCookie).toEqual({ ok: true, value: jwt });

        expect(parseCfAccessJwt("not-a-jwt").ok).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it("reduceSession preserves epoch monotonicity and ignores stale out-of-order responses (DST)", () => {
    const eventArb: fc.Arbitrary<SessionEvent> = fc.oneof(
      fc.constant({ type: "FETCH_START" as const }),
      fc.record({
        type: fc.constant("FETCH_SUCCESS" as const),
        email: validEmailStringArb.map((e) => e as UserEmail),
        epoch: fc.integer({ min: 0, max: 15 }),
      }),
      fc.record({
        type: fc.constant("FETCH_FAILURE" as const),
        reason: fc.string({ minLength: 1, maxLength: 24 }),
        epoch: fc.integer({ min: 0, max: 15 }),
      }),
      fc.constant({ type: "SIGN_OUT" as const }),
    );

    fc.assert(
      fc.property(fc.array(eventArb, { minLength: 1, maxLength: 40 }), (events) => {
        let state: SessionState = INITIAL_SESSION_STATE;
        for (const ev of events) {
          const prev = state;
          state = reduceSession(state, ev);
          // Invariant 1: epoch is monotonically non-decreasing
          expect(state.epoch).toBeGreaterThanOrEqual(prev.epoch);
          // Invariant 2: stale network completions from a different epoch never overwrite current state
          if (
            (ev.type === "FETCH_SUCCESS" || ev.type === "FETCH_FAILURE") &&
            (prev.status !== "loading" || ev.epoch !== prev.epoch)
          ) {
            expect(state).toEqual(prev);
          }
          // Invariant 3: authenticated state always carries a non-empty email
          if (state.status === "authenticated") {
            expect(state.email.length).toBeGreaterThan(0);
          }
        }
      }),
      { numRuns: 200, seed: 20261129 },
    );
  });
});
