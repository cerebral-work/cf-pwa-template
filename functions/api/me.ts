import { encodeMeResponse } from "../../src/domain/identity";
import type { AccessData, Env } from "../lib/access";

/**
 * GET /api/me — returns the authenticated user's branded `UserEmail`.
 */
export const onRequestGet: PagesFunction<Env, string, AccessData> = async (ctx) => {
  return new Response(encodeMeResponse({ email: ctx.data.email }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
};
