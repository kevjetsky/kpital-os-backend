import { vi } from "vitest";

vi.mock("../services/emailService.js", () => ({
  sendVerificationEmail: vi.fn(async () => {}),
  sendPasswordResetEmail: vi.fn(async () => {})
}));

const { Settings } = await import("../models/Settings.js");
const { checkPendingCode, clearPendingCode, issueVerificationCode, MAX_CODES_PER_HOUR, MAX_CODE_FAILURES_PER_HOUR } =
  await import("../auth/verificationCode.js");

function account() {
  const settings = new Settings({ email: "owner@example.com", passwordHash: "x" });
  settings.save = vi.fn(async () => settings);
  return settings;
}

describe("verification code guard", () => {
  it("stops sending codes after the hourly limit, and starts again an hour later", async () => {
    const settings = account();
    const now = Date.parse("2026-12-16T10:00:00Z");
    for (let i = 0; i < MAX_CODES_PER_HOUR; i++) {
      expect(await issueVerificationCode(settings, "reset", { now: now + i * 1000 })).toBe(true);
    }
    expect(await issueVerificationCode(settings, "reset", { now: now + 60_000 })).toBe(false);
    expect(await issueVerificationCode(settings, "reset", { now: now + 61 * 60_000 })).toBe(true);
  });

  it("counts wrong codes across fresh codes", async () => {
    const settings = account();
    const now = Date.parse("2026-12-16T10:00:00Z");
    let wrong = 0;
    // Five tries per code, a fresh code each time: the hourly cap still ends it.
    for (let round = 0; round < 3 && wrong < MAX_CODE_FAILURES_PER_HOUR; round++) {
      await issueVerificationCode(settings, "reset", { now });
      for (let i = 0; i < 5 && wrong < MAX_CODE_FAILURES_PER_HOUR; i++) {
        const result = await checkPendingCode(settings, "not-it", "reset", { now });
        expect(result.status).toBe(401);
        wrong += 1;
      }
    }
    expect(wrong).toBe(MAX_CODE_FAILURES_PER_HOUR);
    await issueVerificationCode(settings, "reset", { now });
    expect((await checkPendingCode(settings, "not-it", "reset", { now })).status).toBe(429);
    // An hour later the account can try again.
    expect((await checkPendingCode(settings, "not-it", "reset", { now: now + 61 * 60_000 })).status).toBe(401);
  });

  it("clears the wrong-code count once a code is used", async () => {
    const settings = account();
    const now = Date.now();
    await issueVerificationCode(settings, "email", { now });
    await checkPendingCode(settings, "nope", "email", { now });
    expect(settings.codeGuard.failures).toBe(1);
    clearPendingCode(settings);
    expect(settings.codeGuard.failures).toBe(0);
  });
});
