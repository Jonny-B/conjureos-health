import { describe, it, expect, vi, beforeEach } from "vitest";

const files = new Map<string, string>();
let failWrites = false;
let failReads = false;
/** While set, every write waits for it, as an OPFS write waits for close(). */
let heldWrites: Promise<void> | null = null;

vi.mock("../bridge/vfs", () => ({
  readJson: async <T,>(path: string, fallback: T): Promise<T> => {
    const raw = files.get(path);
    if (raw === undefined) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },
  removeFile: async (path: string) => void files.delete(path),
  writeJsonOrThrow: async (path: string, value: unknown): Promise<void> => {
    if (heldWrites) await heldWrites;
    if (failWrites) throw new Error("vfs down");
    files.set(path, JSON.stringify(value));
  },
  vfs: {
    rm: async (path: string): Promise<void> => void files.delete(path),
    read: async (path: string): Promise<string> => {
      const raw = files.get(path);
      if (failReads || raw === undefined) throw new Error(`cannot read ${path}`);
      return raw;
    },
  },
}));

import {
  HEALTH_CONSENT_VERSION,
  healthConsentGranted,
  loadHealthConsent,
  recordHealthConsent,
  withdrawHealthConsent,
} from "./healthConsent";
import { CONSENT_BODY } from "./healthConsentCopy";

beforeEach(() => {
  files.clear();
  failWrites = false;
  failReads = false;
  heldWrites = null;
});

/** A new session: the module as it is at startup, nothing in memory. */
async function freshSession() {
  vi.resetModules();
  return import("./healthConsent");
}

describe("consent to collect health data", () => {
  it("is absent until agreed", async () => {
    expect(await loadHealthConsent()).toBe(false);
    expect(healthConsentGranted()).toBe(false);
  });

  it("survives a reload once recorded", async () => {
    expect(await recordHealthConsent()).toBe(true);
    expect(await loadHealthConsent()).toBe(true);
    expect(healthConsentGranted()).toBe(true);
  });

  it("fails closed on an unreadable or old-version record", async () => {
    files.set("health-consent.json", "{not json");
    expect(await loadHealthConsent()).toBe(false);
    files.set("health-consent.json", JSON.stringify({ acceptedAt: "2026-01-01T00:00:00Z", version: HEALTH_CONSENT_VERSION - 1 }));
    expect(await loadHealthConsent()).toBe(false);
  });

  it("lets the person in for the session when the record can't be written, and asks again next time", async () => {
    failWrites = true;
    expect(await recordHealthConsent()).toBe(false);
    expect(healthConsentGranted()).toBe(true);
    expect(await loadHealthConsent()).toBe(false);
  });

  it("stops at once on withdrawal", async () => {
    await recordHealthConsent();
    await withdrawHealthConsent();
    expect(healthConsentGranted()).toBe(false);
    expect(await loadHealthConsent()).toBe(false);
  });
});

/**
 * A withdrawal clears the file, and that write can fail. Collection stops for
 * the session either way, but the next session reads the file, so a failure
 * the caller never hears about leaves the old agreement in force after a
 * reload (found in the ConjureOS #1156 review). The caller has to be told.
 */
describe("a withdrawal says whether it was saved", () => {
  it("reports a saved withdrawal, and the next session finds no agreement", async () => {
    const c = await freshSession();
    await c.recordHealthConsent();
    expect(await c.withdrawHealthConsent()).toBe(true);
    const next = await freshSession();
    expect(await next.loadHealthConsent()).toBe(false);
  });

  it("reports one it could not save, which the next session would not see", async () => {
    const c = await freshSession();
    await c.recordHealthConsent();
    failWrites = true;
    expect(await c.withdrawHealthConsent()).toBe(false);
    // Stopped for this session all the same.
    expect(c.healthConsentGranted()).toBe(false);
    expect(await c.healthConsentOnFile()).toBe(false);
    // What a reload would find: the agreement, still on file.
    const next = await freshSession();
    expect(await next.loadHealthConsent()).toBe(true);
  });

  it("saves on a retry once the write goes through", async () => {
    const c = await freshSession();
    await c.recordHealthConsent();
    failWrites = true;
    expect(await c.withdrawHealthConsent()).toBe(false);
    failWrites = false;
    expect(await c.withdrawHealthConsent()).toBe(true);
    expect(c.healthConsentGranted()).toBe(false);
    const next = await freshSession();
    expect(await next.loadHealthConsent()).toBe(false);
  });
});

/** ConjureOS #1230: the summary Chat reads is health data kept under this agreement. */
describe("a withdrawal takes away the summary ConjureOS may read", () => {
  it("removes nutrition-summary.json", async () => {
    const c = await freshSession();
    await c.recordHealthConsent();
    files.set("nutrition-summary.json", "{}");
    await c.withdrawHealthConsent();
    expect(files.has("nutrition-summary.json")).toBe(false);
  });
});

/**
 * ConjureOS #1156: the cross-app actions are registered at startup, before the
 * gate has read the file, so their guard must read it rather than refuse a
 * person who agreed long ago.
 */
describe("the cross-app actions' check", () => {
  it("reads an agreement the gate has not loaded yet", async () => {
    const c = await freshSession();
    files.set("health-consent.json", JSON.stringify({ acceptedAt: "2026-01-01T00:00:00Z", version: HEALTH_CONSENT_VERSION }));
    expect(c.healthConsentGranted()).toBe(false);
    expect(await c.healthConsentOnFile()).toBe(true);
    // Its own read settles nothing: only the gate, an agreement or a withdrawal does.
    expect(c.healthConsentGranted()).toBe(false);
  });

  it("says yes for the session after an agreement whose record could not be written", async () => {
    const c = await freshSession();
    failWrites = true;
    await c.recordHealthConsent();
    expect(await c.healthConsentOnFile()).toBe(true);
  });

  it("refuses with nothing on file, and at once after a withdrawal", async () => {
    const c = await freshSession();
    expect(await c.healthConsentOnFile()).toBe(false);
    await c.recordHealthConsent();
    expect(await c.healthConsentOnFile()).toBe(true);
    await c.withdrawHealthConsent();
    expect(await c.healthConsentOnFile()).toBe(false);
  });

  /**
   * The withdrawal clears the file too, and that write can fail. The old
   * agreement still in the file must not switch collection back on.
   */
  it("stays refused after a withdrawal whose record could not be cleared", async () => {
    const c = await freshSession();
    await c.recordHealthConsent();
    failWrites = true;
    await c.withdrawHealthConsent();
    expect(await c.healthConsentOnFile()).toBe(false);
    expect(c.healthConsentGranted()).toBe(false);
    expect(await c.healthConsentOnFile()).toBe(false);
    expect(await c.loadHealthConsent()).toBe(false);
    expect(await c.healthConsentOnFile()).toBe(false);
  });

  it("refuses while the withdrawal is still being written, and after it lands", async () => {
    const c = await freshSession();
    await c.recordHealthConsent();
    let land!: () => void;
    heldWrites = new Promise<void>((resolve) => (land = resolve));
    const withdrawing = c.withdrawHealthConsent();
    expect(await c.healthConsentOnFile()).toBe(false);
    expect(c.healthConsentGranted()).toBe(false);
    land();
    await withdrawing;
    expect(files.get("health-consent.json")).toBe("null");
    expect(await c.healthConsentOnFile()).toBe(false);
    expect(c.healthConsentGranted()).toBe(false);
  });

  it("takes the person's agreement after a withdrawal", async () => {
    const c = await freshSession();
    await c.recordHealthConsent();
    await c.withdrawHealthConsent();
    await c.recordHealthConsent();
    expect(await c.healthConsentOnFile()).toBe(true);
    expect(await c.loadHealthConsent()).toBe(true);
  });
});

/**
 * The gate's wording names Ask Health where it named the same feature as "the
 * food coach", and puts every feature that sends to the AI behind its own
 * agreement (2026-10-29). Neither is a material change to what is collected
 * (see the note on HEALTH_CONSENT_VERSION), so agreements already given still
 * count. Read that note before changing either half of this.
 */
describe("the gate's wording", () => {
  it("puts every feature that sends to the AI behind its own agreement, and names no coach", () => {
    const body = CONSENT_BODY.join(" ");
    expect(body).toContain(
      "Some features send part of it to an AI to work: building a plan, adding food from a description or a photo, food estimates for ConjureOS's assistant and other apps, Find patterns and Ask Health. They send nothing without a separate agreement.",
    );
    expect(body).not.toMatch(/coach|ask about food/i);
    expect(body).not.toMatch(/\b(now|no longer|yet)\b/i);
  });

  it("stays on the version agreements were given under", () => {
    expect(HEALTH_CONSENT_VERSION).toBe(1);
  });
});

/** What the store asks before it exchanges anything with the account (bug hunt D8, merge review M2). */
describe("whether the store may be sent, and take in what others sent", () => {
  const HEALTH = "health-consent.json";
  const agreed = JSON.stringify({ acceptedAt: "2026-01-01T00:00:00Z", version: HEALTH_CONSENT_VERSION });

  it("only with an agreement to this wording that can be read, before the gate has read any", async () => {
    const { storeAgreement } = await freshSession();
    expect(await storeAgreement.holds()).toBe(false);
    for (const other of ["null", "{not json", JSON.stringify({ acceptedAt: "2026-01-01T00:00:00Z", version: 0 })]) {
      files.set(HEALTH, other);
      expect(await storeAgreement.holds(), other).toBe(false);
    }
    files.set(HEALTH, agreed);
    failReads = true;
    expect(await storeAgreement.holds()).toBe(false);
    failReads = false;
    expect(await storeAgreement.holds()).toBe(true);
  });

  it("not once it was withdrawn on another device, but still when the file cannot be read for a moment", async () => {
    files.set(HEALTH, agreed);
    const c = await freshSession();
    await c.loadHealthConsent();
    failReads = true;
    expect(await c.storeAgreement.holds()).toBe(true);
    failReads = false;
    files.set(HEALTH, "null");
    expect(await c.storeAgreement.holds()).toBe(false);
    // Agreed to again there.
    files.set(HEALTH, agreed);
    expect(await c.storeAgreement.holds()).toBe(true);
  });

  it("not after a withdrawal here, whatever the file says, and the store hears when it is given again", async () => {
    const c = await freshSession();
    const heard = vi.fn(() => void expect(files.get(HEALTH)).toContain("acceptedAt"));
    c.storeAgreement.onGiven(heard);
    await c.recordHealthConsent();
    expect(heard).toHaveBeenCalledTimes(1);
    failWrites = true;
    await c.withdrawHealthConsent();
    expect(files.get(HEALTH)).toContain("acceptedAt");
    expect(await c.storeAgreement.holds()).toBe(false);
    await c.recordHealthConsent();
    expect(await c.storeAgreement.holds()).toBe(true);
    failWrites = false;
    await c.withdrawHealthConsent();
    await c.recordHealthConsent();
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("not when it is withdrawn while the file is read", async () => {
    files.set(HEALTH, agreed);
    const c = await freshSession();
    await c.loadHealthConsent();
    const asked = c.storeAgreement.holds();
    void c.withdrawHealthConsent();
    expect(await asked).toBe(false);
  });
});
