/**
 * A device of one account, for the tests that need two of them. Each has its own
 * localStorage and its own copy of the account's files, synced the way ConjureOS
 * does it: whole file, last writer wins, the loser kept beside it as
 * store.json.conflict.<ms>. The clock is the test's (vi.useFakeTimers), and only
 * tests import this file.
 */
import { vi } from "vitest";
import { MockRepository } from "./mockRepository";

const LOCAL_KEY = "conjure-fitness:store:v2";

export type Cloud = Map<string, { text: string; version: number }>;

export class Device {
  readonly storage = new Map<string, string>();
  readonly files = new Map<string, string>();
  /** When its files changed, where ConjureOS says so. */
  changed: Map<string, number> | null = null;
  private synced = new Map<string, number>();
  private dirty = new Set<string>();
  repo!: MockRepository;
  /** How far this device's clock is ahead. */
  clock = 0;
  /** What a read answers instead of the file. */
  readFails = false;
  /** Nothing can be written to its files, or to its localStorage. */
  writeFails = false;
  storageFails = false;
  /** Holds up every read of store.json. */
  slow: Promise<void> | null = null;
  online = true;
  /** The agreement to keep health data, and what waits for it. */
  agreed = true;
  given = () => {};
  writes = 0;
  reads = 0;
  lists = 0;
  private handlers = new Map<string, ((e?: unknown) => void)[]>();

  constructor(private cloud: Cloud) {}

  /** Everything the app does happens on the device it runs on. */
  async on<T>(fn: (repo: MockRepository) => Promise<T>): Promise<T> {
    const real = Date.now();
    vi.setSystemTime(real + this.clock);
    const map = this.storage;
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (this.storageFails) throw new Error("QuotaExceededError");
          map.set(k, v);
        },
        removeItem: (k: string) => void map.delete(k),
      },
      addEventListener: (type: string, fn: () => void) =>
        void this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]),
      __vfs: {
        read: async (p: string) => {
          if (p === "store.json") {
            this.reads++;
            await this.slow;
          }
          if (this.readFails) throw new Error("vfs.read timed out");
          const text = this.files.get(p);
          if (text === undefined) throw new Error(`Not a file: "${p}"`);
          return text;
        },
        write: async (p: string, text: string) => {
          if (this.writeFails) throw new Error("vfs.write timed out");
          this.writes++;
          this.put(p, text);
          this.dirty.add(p);
        },
        stat: async (p: string) => {
          if (!this.changed || !this.files.has(p)) throw new Error("vfs.stat");
          return { size: this.files.get(p)!.length, modifiedAt: new Date(this.changed.get(p) ?? 0).toISOString() };
        },
        exists: async (p: string) => this.files.has(p),
        ls: async () => {
          this.lists++;
          return [...this.files.keys()];
        },
        mkdir: async () => {},
        rm: async (p: string) => {
          this.files.delete(p);
          this.dirty.add(p);
        },
      },
    };
    vi.stubGlobal("document", {
      visibilityState: "visible",
      addEventListener: (globalThis as unknown as { window: Window }).window.addEventListener,
    });
    vi.stubGlobal("navigator", { onLine: this.online });
    try {
      return await fn(this.repo);
    } finally {
      vi.setSystemTime(real);
    }
  }

  async open(): Promise<void> {
    this.handlers.clear();
    this.repo = this.another();
    await this.on((r) => r.init());
  }

  /** The app in one more tab. */
  another(): MockRepository {
    return new MockRepository({ holds: async () => this.agreed, onGiven: (fn) => void (this.given = fn) });
  }

  private put(path: string, text: string): void {
    this.files.set(path, text);
    this.changed?.set(path, Date.now());
  }

  /** Something the browser tells the app, and all it does about it. */
  async hear(...types: string[]): Promise<void> {
    await this.on(async () => {
      for (const type of types) for (const fn of this.handlers.get(type) ?? []) fn({ key: LOCAL_KEY });
      await new Promise((done) => setTimeout(done));
    });
  }

  /** The app stays in front for a while. */
  async stay(ms: number): Promise<void> {
    for (let t = 0; t < ms; t += 15_000) {
      later(15_000);
      await this.hear("focus");
    }
  }

  /** What ConjureOS does when this device is online. */
  sync(): void {
    for (const [path, row] of this.cloud) {
      if (this.synced.get(path) === row.version) continue;
      const mine = this.files.get(path);
      if (this.dirty.has(path) && mine !== undefined && mine !== row.text) {
        // Both changed: the later one (this device's) stands, the other is kept.
        this.put(`${path}.conflict.${Date.now()}`, row.text);
        this.dirty.add(`${path}.conflict.${Date.now()}`);
      } else if (!this.dirty.has(path)) {
        this.put(path, row.text);
      }
      this.synced.set(path, row.version);
    }
    for (const path of this.synced.keys()) {
      if (this.cloud.has(path) || this.dirty.has(path)) continue;
      this.files.delete(path);
      this.synced.delete(path);
    }
    for (const path of this.dirty) {
      const text = this.files.get(path);
      if (text === undefined) {
        this.cloud.delete(path);
        this.synced.delete(path);
        continue;
      }
      const version = (this.cloud.get(path)?.version ?? 0) + 1;
      this.cloud.set(path, { text, version });
      this.synced.set(path, version);
    }
    this.dirty.clear();
  }
}

/** Time goes by, everywhere. */
export const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** One device after the other opens the app online, then the first again. */
export async function settle(...devices: Device[]): Promise<void> {
  for (const d of [...devices, ...devices]) {
    later(1000);
    d.sync();
    await d.open();
    d.sync();
  }
}
