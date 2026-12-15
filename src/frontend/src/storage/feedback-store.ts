import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { validFeedbackReference, type FeedbackReport } from '../core/feedback';

interface FeedbackDatabase extends DBSchema {
  reports: {
    key: [string, string];
    value: { account: string; id: string; report: FeedbackReport };
    indexes: { account: string };
  };
}

interface TimedReference {
  value: string;
  recordedAt: number;
}

const referenceLifetime = 7 * 24 * 60 * 60_000;

export class FeedbackStore {
  private database?: Promise<IDBPDatabase<FeedbackDatabase>>;
  private readonly references = new Map<string, TimedReference[]>();

  constructor(private readonly name: string,
    private readonly storage: () => Storage | undefined = () => typeof window === 'undefined' ? undefined : window.localStorage) {}

  private open(): Promise<IDBPDatabase<FeedbackDatabase>> {
    this.database ??= openDB<FeedbackDatabase>(this.name, 1, {
      upgrade(db) {
        const reports = db.createObjectStore('reports', { keyPath: ['account', 'id'] });
        reports.createIndex('account', 'account');
      },
    }).catch((error) => {
      this.database = undefined;
      throw error;
    });
    return this.database;
  }

  async reports(account: string): Promise<FeedbackReport[]> {
    const rows = await (await this.open()).getAllFromIndex('reports', 'account', account);
    return rows.map(({ report }) => report);
  }

  async add(account: string, report: FeedbackReport): Promise<void> {
    await (await this.open()).put('reports', { account, id: report.reportId, report });
  }

  async remove(account: string, id: string): Promise<void> {
    await (await this.open()).delete('reports', [account, id]);
  }

  async close(): Promise<void> {
    (await this.database)?.close();
    this.database = undefined;
  }

  private referenceKey(account: string): string {
    return `${this.name}.recent-references.${account}`;
  }

  private readReferences(account: string, now: number): TimedReference[] {
    let entries = this.references.get(account) ?? [];
    try {
      const stored = JSON.parse(this.storage()?.getItem(this.referenceKey(account)) ?? 'null') as unknown;
      if (Array.isArray(stored)) entries = [...entries, ...stored];
    } catch {
      // Recent references from this app session are also available in memory.
    }
    const references = new Map<string, TimedReference>();
    const valid = entries.filter((entry) => validFeedbackReference(entry?.value)
      && Number.isFinite(entry?.recordedAt) && now - entry.recordedAt >= 0 && now - entry.recordedAt < referenceLifetime)
      .sort((a, b) => b.recordedAt - a.recordedAt);
    for (const entry of valid) {
      if (!references.has(entry.value)) references.set(entry.value, entry);
    }
    return [...references.values()].slice(0, 5);
  }

  rememberReference(account: string, value: string, now = Date.now()): void {
    if (!validFeedbackReference(value)) return;
    const next = [{ value, recordedAt: now }, ...this.readReferences(account, now).filter((entry) => entry.value !== value)].slice(0, 5);
    this.references.set(account, next);
    try {
      this.storage()?.setItem(this.referenceKey(account), JSON.stringify(next));
    } catch {
      // A reference can still be attached from memory.
    }
  }

  recentReferences(account: string, now = Date.now()): string[] {
    return this.readReferences(account, now).map(({ value }) => value);
  }
}
