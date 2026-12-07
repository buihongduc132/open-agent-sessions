import { describe, expect, test } from "bun:test";
import { SNIPPET_MAX, buildSnippet, redactSecrets } from "../src/core/snippet";
import type { SessionMessage } from "../src/core/types";

// oas-index-sync RED T1 [U2] [G2]: snippet builder + secret redaction.
// Secrets are assembled at runtime so no literal token sits in the repo.
const GHP = "ghp_" + "a1B2c3D4e5F6".repeat(3);
const SK = "sk-" + "Ab12Cd34Ef56Gh78Ij90Kl12";
const XOXB = "xoxb-" + "1234567890-abcdefABCDEF123456";
const XOXP = "xoxp-" + "9876543210-zyxwvuZYXWVU654321";
const BEARER_TOKEN = "eyJhbGciOiJIUzI1NiJ9abcDEF123456";
const AKIA = "AKIA" + "IOSFODNN7EXAMPLE";

function msg(role: SessionMessage["role"], ...parts: SessionMessage["parts"]): SessionMessage {
  return { id: `m-${Math.random().toString(36).slice(2)}`, role, created_at: "2026-03-01T00:00:00Z", parts };
}
const text = (t: string) => ({ type: "text" as const, text: t });

describe("redactSecrets [G2]", () => {
  test("redacts ghp_ + 36 chars", () => {
    expect(GHP.length).toBe(40);
    const out = redactSecrets(`token is ${GHP} ok`);
    expect(out).not.toContain(GHP);
    expect(out).not.toContain("ghp_a1B2");
    expect(out).toContain("token is");
    expect(out).toContain("ok");
  });

  test("redacts sk-... / xox[bp]-... / Bearer <token> / AKIA...", () => {
    const input = `a ${SK} b ${XOXB} c ${XOXP} d Bearer ${BEARER_TOKEN} e ${AKIA} f`;
    const out = redactSecrets(input);
    for (const secret of [SK, XOXB, XOXP, BEARER_TOKEN, AKIA]) expect(out).not.toContain(secret);
    for (const word of ["a ", " b ", " c ", " d ", " e ", " f"]) expect(out).toContain(word);
  });

  test("non-secret text unchanged", () => {
    const plain = "Please fix the sk learner, the ghp tool and Bearer of bad news in README.md";
    expect(redactSecrets(plain)).toBe(plain);
  });
});

describe("buildSnippet [Q1]", () => {
  test("joins first user text and last assistant text, length <= 500", () => {
    const snippet = buildSnippet([
      msg("user", text("FIRST-USER-ASK")),
      msg("assistant", text("early-assistant")),
      msg("user", text("second-user-ask")),
      msg("assistant", text("LAST-ASSISTANT-REPLY")),
    ]);
    expect(snippet).toContain("FIRST-USER-ASK");
    expect(snippet).toContain("LAST-ASSISTANT-REPLY");
    expect(snippet).not.toContain("early-assistant");
    expect(snippet).not.toContain("second-user-ask");
    expect(snippet.length).toBeLessThanOrEqual(SNIPPET_MAX);
    expect(SNIPPET_MAX).toBe(500);
  });

  test("long texts are cut to <= 500 chars", () => {
    const snippet = buildSnippet([
      msg("user", text("U".repeat(2000))),
      msg("assistant", text("A".repeat(2000))),
    ]);
    expect(snippet.length).toBeGreaterThan(0);
    expect(snippet.length).toBeLessThanOrEqual(500);
  });

  test('returns "" when there is no user text', () => {
    expect(buildSnippet([])).toBe("");
    expect(buildSnippet([msg("assistant", text("only assistant"))])).toBe("");
    expect(buildSnippet([msg("user", { type: "tool", tool: "bash", state: {} })])).toBe("");
  });

  test("text parts only: tool and reasoning parts are skipped", () => {
    const snippet = buildSnippet([
      msg("user", { type: "reasoning", text: "SECRET-REASONING" }, text("visible-user"), { type: "tool", tool: "bash", state: { out: "TOOL-OUT" } }),
      msg("assistant", { type: "reasoning", text: "SECRET-THOUGHT" }, text("visible-assistant")),
    ]);
    expect(snippet).toContain("visible-user");
    expect(snippet).toContain("visible-assistant");
    expect(snippet).not.toContain("SECRET-REASONING");
    expect(snippet).not.toContain("SECRET-THOUGHT");
    expect(snippet).not.toContain("TOOL-OUT");
  });

  test("secret in user or assistant text never survives in the snippet [G2]", () => {
    const snippet = buildSnippet([
      msg("user", text(`use ${GHP} for the push`)),
      msg("assistant", text(`done, key ${AKIA} was used`)),
    ]);
    expect(snippet).not.toContain(GHP);
    expect(snippet).not.toContain(AKIA);
    expect(snippet).toContain("for the push");
  });
});
