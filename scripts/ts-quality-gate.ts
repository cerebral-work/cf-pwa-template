#!/usr/bin/env bun
/**
 * Estate-Wide TypeScript & Web Quality Gate (`~/.local/bin/ts-quality-gate`).
 *
 * Usage:
 *   ts-quality-gate [--break-check] [target-dir]
 *
 * Enforces:
 * 1. `zero-io-domain`: Wave-0 `src/domain/**` and `packages/*-domain/**` cannot import or
 *    reference network, filesystem, DOM, environment, or UI framework globals/modules.
 * 2. `boundary-parse`: Production TypeScript/Svelte files cannot use unvalidated
 *    `JSON.parse(...) as T` or `.json() as Promise<T>`.
 * 3. `no-unsafe-ts`: Production domain/function files cannot use `: any`, `as any`,
 *    `@ts-ignore`, `@ts-nocheck`, or non-null postfix assertions (`foo!.bar`).
 * 4. `design-system-tokens` (`check:ds`): Component styles (`*.svelte`, `*.css`
 *    outside canonical token files `styles.css` / `tokens.css` / `app.css` / `globals.css`)
 *    cannot hardcode raw hex/rgb/hsl color literals.
 * 5. `agent-readiness`: Verifies `static/llms.txt` or `public/llms.txt` when `--require-llms-txt` is passed.
 * 6. `--break-check`: Falsifiable mutation self-test injecting synthetic violations into
 *    each detector in-memory and asserting that all 4 detectors fail closed.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface Violation {
  readonly rule:
    | "zero-io-domain"
    | "boundary-parse"
    | "no-unsafe-ts"
    | "design-system-tokens"
    | "agent-readiness";
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

const FORBIDDEN_DOMAIN_IO_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly re: RegExp;
}> = [
  { label: "fetch()", re: /\bfetch\s*\(/ },
  { label: "XMLHttpRequest", re: /\bXMLHttpRequest\b/ },
  { label: "WebSocket", re: /\bWebSocket\b/ },
  { label: "window", re: /\bwindow\s*\./ },
  { label: "document", re: /\bdocument\s*\./ },
  { label: "localStorage", re: /\blocalStorage\b/ },
  { label: "sessionStorage", re: /\bsessionStorage\b/ },
  { label: "indexedDB", re: /\bindexedDB\b/ },
  { label: "process.env", re: /\bprocess\.env\b/ },
  { label: "node:* import", re: /from\s+["']node:/ },
  { label: "cloudflare:* import", re: /from\s+["']cloudflare:/ },
  { label: "bun import", re: /from\s+["']bun["']/ },
  {
    label: "svelte/react framework import",
    re: /from\s+["'](svelte|react|next)(?:\/|["'])/,
  },
];

const UNVALIDATED_BOUNDARY_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly re: RegExp;
}> = [
  {
    label: "unvalidated `JSON.parse(...) as` cast",
    re: /\bJSON\.parse\s*\([^)]*\)\s+as\b/,
  },
  {
    label: "unvalidated `.json() as` cast",
    re: /\.json\s*\(\s*\)\s+as\b/,
  },
];

const UNSAFE_TS_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly re: RegExp;
}> = [
  { label: "explicit `any` type", re: /(?:[:<]\s*any\b|\bas\s+any\b)/ },
  {
    label: "`@ts-ignore` / `@ts-nocheck` suppression",
    re: /@ts-(?:ignore|nocheck)\b/,
  },
  {
    label: "non-null postfix assertion (`!.`)",
    re: /[A-Za-z0-9_)\]]!\.[A-Za-z_]/,
  },
];

const RAW_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;

function stripLineComment(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
    return "";
  }
  const idx = line.indexOf("//");
  if (idx >= 0 && !line.slice(0, idx).includes("://")) {
    return line.slice(0, idx);
  }
  return line;
}

export function checkDomainZeroIoSource(filePath: string, content: string): Violation[] {
  const out: Violation[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i] ?? "");
    if (!code) continue;
    for (const pat of FORBIDDEN_DOMAIN_IO_PATTERNS) {
      if (pat.re.test(code)) {
        out.push({
          rule: "zero-io-domain",
          file: filePath,
          line: i + 1,
          detail: `Wave-0 domain file references forbidden I/O or runtime symbol: ${pat.label}`,
        });
      }
    }
  }
  return out;
}

export function checkBoundaryParseSource(filePath: string, content: string): Violation[] {
  const out: Violation[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i] ?? "");
    if (!code) continue;
    for (const pat of UNVALIDATED_BOUNDARY_PATTERNS) {
      if (pat.re.test(code)) {
        out.push({
          rule: "boundary-parse",
          file: filePath,
          line: i + 1,
          detail: `Forbidden ${pat.label} — parse at boundary via schema decoder instead`,
        });
      }
    }
  }
  return out;
}

export function checkUnsafeTsSource(filePath: string, content: string): Violation[] {
  const out: Violation[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i] ?? "");
    if (!code) continue;
    for (const pat of UNSAFE_TS_PATTERNS) {
      if (pat.re.test(code)) {
        out.push({
          rule: "no-unsafe-ts",
          file: filePath,
          line: i + 1,
          detail: `Forbidden ${pat.label}`,
        });
      }
    }
  }
  return out;
}

export function checkDesignSystemTokensSource(filePath: string, content: string): Violation[] {
  const normalized = filePath.replace(/\\/g, "/");
  if (
    normalized.endsWith("styles.css") ||
    normalized.endsWith("tokens.css") ||
    normalized.endsWith("app.css") ||
    normalized.endsWith("globals.css")
  ) {
    return [];
  }
  const out: Violation[] = [];
  const isSvelte = normalized.endsWith(".svelte");
  let inStyleBlock = !isSvelte;
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    if (isSvelte) {
      if (/<style\b/i.test(raw)) inStyleBlock = true;
      if (/<\/style>/i.test(raw)) {
        inStyleBlock = false;
        continue;
      }
    }
    if (!inStyleBlock) continue;
    const code = stripLineComment(raw);
    if (!code) continue;
    if (RAW_COLOR_RE.test(code)) {
      out.push({
        rule: "design-system-tokens",
        file: filePath,
        line: i + 1,
        detail: "Raw color literal outside token stylesheet — use `var(--*)` design token",
      });
    }
  }
  return out;
}

export function runBreakCheck(): void {
  const v1 = checkDomainZeroIoSource(
    "src/domain/synthetic.ts",
    'export async function bad() { return await fetch("https://example.com"); }\n',
  );
  if (v1.length === 0) {
    throw new Error("break-check FAILED: zero-io-domain did not reject synthetic fetch()");
  }

  const v2 = checkBoundaryParseSource(
    "src/routes/synthetic.ts",
    "export const u = JSON.parse(raw) as { id: string };\n",
  );
  if (v2.length === 0) {
    throw new Error(
      "break-check FAILED: boundary-parse did not reject synthetic JSON.parse() as T",
    );
  }

  const v3 = checkUnsafeTsSource(
    "src/domain/synthetic.ts",
    "export const bad: any = user!.name;\n",
  );
  if (v3.length < 2) {
    throw new Error("break-check FAILED: no-unsafe-ts did not reject synthetic `any` and `!.`");
  }

  const v4 = checkDesignSystemTokensSource(
    "src/routes/+page.svelte",
    "<style>\n  h1 { color: #ff00ff; }\n</style>\n",
  );
  if (v4.length === 0) {
    throw new Error(
      "break-check FAILED: design-system-tokens did not reject raw hex color in Svelte <style>",
    );
  }
}

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === ".vcscore" ||
      entry.name === ".svelte-kit" ||
      entry.name === ".next" ||
      entry.name === ".wrangler" ||
      entry.name === ".alchemy" ||
      entry.name === ".turbo" ||
      entry.name === ".vercel" ||
      entry.name === "coverage" ||
      entry.name === "build" ||
      entry.name === "dist" ||
      entry.name === "target"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function main(): void {
  const args = process.argv.slice(2);
  const wantBreakCheck = args.includes("--break-check");
  const requireLlmsTxt = args.includes("--require-llms-txt");
  const warnDs = args.includes("--warn-ds");
  const positional = args.filter((a) => !a.startsWith("--"));
  const rootDir = path.resolve(positional[0] ?? process.cwd());

  if (wantBreakCheck) {
    runBreakCheck();
    process.stdout.write("[ts-quality-gate] break-check PASS (4/4 mutation detectors verified)\n");
  }

  const violations: Violation[] = [];
  const dsWarnings: Violation[] = [];
  const files = walkFiles(rootDir);

  for (const absPath of files) {
    const rel = path.relative(rootDir, absPath).replace(/\\/g, "/");
    if (
      rel.startsWith("tests/") ||
      rel.includes("/test/") ||
      rel.includes("/tests/") ||
      rel.endsWith(".test.ts") ||
      rel.endsWith(".spec.ts") ||
      rel.startsWith("scripts/")
    ) {
      continue;
    }
    const isDomain =
      rel.startsWith("src/domain/") ||
      rel.includes("/domain/") ||
      /^packages\/[^/]+-domain\//.test(rel);
    const isTsOrSvelte = /\.(?:ts|tsx|svelte)$/.test(rel);
    const isStyleSurface = /\.(?:svelte|css)$/.test(rel) && rel.startsWith("src/");

    if (!isDomain && !isTsOrSvelte && !isStyleSurface) {
      continue;
    }

    const content = fs.readFileSync(absPath, "utf8");
    if (isDomain) {
      violations.push(...checkDomainZeroIoSource(rel, content));
      violations.push(...checkUnsafeTsSource(rel, content));
    }
    if (isTsOrSvelte) {
      violations.push(...checkBoundaryParseSource(rel, content));
      if (rel.startsWith("functions/") || rel.startsWith("src/domain/")) {
        violations.push(...checkUnsafeTsSource(rel, content));
      }
    }
    if (isStyleSurface) {
      const dsHits = checkDesignSystemTokensSource(rel, content);
      if (warnDs) {
        dsWarnings.push(...dsHits);
      } else {
        violations.push(...dsHits);
      }
    }
  }

  if (requireLlmsTxt) {
    const llmsCandidates = ["static/llms.txt", "public/llms.txt"].map((p) => path.join(rootDir, p));
    const existingLlms = llmsCandidates.find((p) => fs.existsSync(p));
    if (!existingLlms || fs.readFileSync(existingLlms, "utf8").trim().length === 0) {
      violations.push({
        rule: "agent-readiness",
        file: "static/llms.txt",
        line: 1,
        detail:
          "Missing or empty `static/llms.txt` (or `public/llms.txt`) required for Spiderlint agent-readiness",
      });
    }
  }

  if (dsWarnings.length > 0) {
    process.stderr.write(
      `[ts-quality-gate] WARN: ${dsWarnings.length} legacy design-system-tokens literal(s) in ${rootDir} (--warn-ds active)\n`,
    );
  }

  if (violations.length > 0) {
    for (const v of violations) {
      process.stderr.write(`[${v.rule}] ${v.file}:${v.line}: ${v.detail}\n`);
    }
    process.stderr.write(
      `[ts-quality-gate] FAILED with ${violations.length} violation(s) in ${rootDir}\n`,
    );
    process.exit(1);
  }

  process.stdout.write(
    `[ts-quality-gate] PASS (${files.length} files scanned in ${rootDir}; zero-io-domain, boundary-parse, no-unsafe-ts${warnDs ? ` green; check:ds=${dsWarnings.length} warn` : ", check:ds green"})\n`,
  );
}

main();
