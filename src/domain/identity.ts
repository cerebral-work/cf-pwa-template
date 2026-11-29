/**
 * Wave-0 Zero-I/O Domain Module (`src/domain/identity.ts`).
 *
 * Invariants:
 * 1. Zero network, filesystem, DOM, environment, or framework imports.
 * 2. Branded primitive types make unvalidated strings unrepresentable.
 * 3. Total boundary parsing ("parse, do not validate"): never throws on untrusted input.
 */

export type Brand<T, B extends string> = T & { readonly __brand: B };

/** Validated, normalized lowercase email address (`<= 254` chars). */
export type UserEmail = Brand<string, "UserEmail">;

/** Validated Cloudflare Access JWT token string (`3` base64url segments). */
export type CfAccessJwt = Brand<string, "CfAccessJwt">;

export type DomainResult<T, E = DomainError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type DomainErrorCode =
  | "empty_email"
  | "email_too_long"
  | "invalid_email_format"
  | "missing_token"
  | "malformed_jwt"
  | "invalid_wire_payload";

export interface DomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Parse and normalize an untrusted email string into a branded `UserEmail`.
 * Idempotent: `parseEmail(email).value === parseEmail(parseEmail(email).value).value`.
 */
export function parseEmail(raw: unknown): DomainResult<UserEmail> {
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: { code: "invalid_email_format", message: "email must be a string" },
    };
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) {
    return {
      ok: false,
      error: { code: "empty_email", message: "email must not be empty" },
    };
  }
  if (normalized.length > 254) {
    return {
      ok: false,
      error: { code: "email_too_long", message: "email exceeds 254 characters" },
    };
  }
  if (!EMAIL_RE.test(normalized)) {
    return {
      ok: false,
      error: { code: "invalid_email_format", message: "email format is invalid" },
    };
  }
  return { ok: true, value: normalized as UserEmail };
}

/**
 * Parse an untrusted string into a structurally valid 3-segment `CfAccessJwt`.
 */
export function parseCfAccessJwt(raw: unknown): DomainResult<CfAccessJwt> {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return {
      ok: false,
      error: { code: "missing_token", message: "CF Access token is missing" },
    };
  }
  const trimmed = raw.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0 || !BASE64URL_SEGMENT_RE.test(p))) {
    return {
      ok: false,
      error: { code: "malformed_jwt", message: "CF Access token is not a 3-segment JWT" },
    };
  }
  return { ok: true, value: trimmed as CfAccessJwt };
}

/**
 * Pure extraction of a Cloudflare Access JWT from `Cf-Access-Jwt-Assertion` or `Cookie` header values.
 */
export function extractCfAccessToken(
  assertionHeader: string | null | undefined,
  cookieHeader: string | null | undefined,
): DomainResult<CfAccessJwt> {
  if (typeof assertionHeader === "string" && assertionHeader.trim().length > 0) {
    return parseCfAccessJwt(assertionHeader);
  }
  if (typeof cookieHeader === "string" && cookieHeader.length > 0) {
    for (const part of cookieHeader.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim();
      if (key === "CF_Authorization") {
        return parseCfAccessJwt(val);
      }
    }
  }
  return {
    ok: false,
    error: { code: "missing_token", message: "No CF Access token in header or cookie" },
  };
}

/** Typed wire payload for `GET /api/me`. */
export interface MeWireResponse {
  readonly email: UserEmail;
}

export function encodeMeResponse(res: MeWireResponse): string {
  return JSON.stringify({ email: res.email });
}

export function decodeMeResponse(rawJson: string): DomainResult<MeWireResponse> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      error: { code: "invalid_wire_payload", message: "invalid JSON syntax" },
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: { code: "invalid_wire_payload", message: "payload must be a JSON object" },
    };
  }
  const emailField = (parsed as Record<string, unknown>)["email"];
  const emailResult = parseEmail(emailField);
  if (!emailResult.ok) {
    return emailResult;
  }
  return { ok: true, value: { email: emailResult.value } };
}

/**
 * Deterministic Session State Machine (`idle | loading | authenticated | unauthenticated`).
 * Makes illegal boolean combinations (`isLoading && isAuthenticated`) unrepresentable.
 */
export type SessionState =
  | { readonly status: "idle"; readonly epoch: number }
  | { readonly status: "loading"; readonly epoch: number }
  | { readonly status: "authenticated"; readonly epoch: number; readonly email: UserEmail }
  | { readonly status: "unauthenticated"; readonly epoch: number; readonly reason: string };

export type SessionEvent =
  | { readonly type: "FETCH_START" }
  | { readonly type: "FETCH_SUCCESS"; readonly email: UserEmail; readonly epoch: number }
  | { readonly type: "FETCH_FAILURE"; readonly reason: string; readonly epoch: number }
  | { readonly type: "SIGN_OUT" };

export const INITIAL_SESSION_STATE: SessionState = { status: "idle", epoch: 0 };

/**
 * Pure, monotonic session reducer. Stale responses (`event.epoch !== state.epoch`) are ignored.
 */
export function reduceSession(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case "FETCH_START":
      return { status: "loading", epoch: state.epoch + 1 };
    case "FETCH_SUCCESS":
      if (state.status !== "loading" || event.epoch !== state.epoch) {
        return state;
      }
      return { status: "authenticated", epoch: state.epoch, email: event.email };
    case "FETCH_FAILURE":
      if (state.status !== "loading" || event.epoch !== state.epoch) {
        return state;
      }
      return {
        status: "unauthenticated",
        epoch: state.epoch,
        reason: event.reason.trim() || "unauthorized",
      };
    case "SIGN_OUT":
      return { status: "unauthenticated", epoch: state.epoch + 1, reason: "signed_out" };
  }
}
