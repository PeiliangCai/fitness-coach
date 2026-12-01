import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';
import { newId } from '../core/ids';
import { recordKinds } from '../core/types';
import type {
  CloudRecord, MealData, MealInput, Mutation, MutationResult, RecordChange, RecordConflict,
  RecordEnvelope, RecordKind, Session,
} from '../core/types';

interface StoredRecord {
  userId: string;
  kind: RecordKind;
  id: string;
  remote?: CloudRecord;
  outgoing?: Mutation;
  draft?: Mutation;
  conflicted?: boolean;
}

interface StoredMeal extends MealData {
  estimationTaskId?: string;
}

export interface PendingWechatOrder {
  userId: string;
  productId: string;
  requestId: string;
  orderId?: string;
}

export interface MealTask extends MealInput {
  id: string;
  revision: number;
  taskId: string;
  answers?: Record<string, string>;
  status: MealData['status'];
}

function asMealTask(row: StoredRecord | undefined): MealTask | undefined {
  if (!row || row.outgoing || row.draft || row.conflicted) return;
  const meal = mealValue(row);
  if (meal?.status === 'pending' || meal?.status === 'quota') return {
    id: row.id, taskId: taskIdFor(row.id, meal), status: meal.status, date: meal.date,
    revision: meal.revision, mealType: meal.mealType, rows: meal.rows, answers: meal.answers,
  };
}

type MealCompletion = Pick<MealData, 'status' | 'estimate' | 'error'>;

interface AccountDatabase extends DBSchema {
  meta: { key: 'session'; value: Session };
  revocations: { key: string; value: Session };
  records: {
    key: [string, RecordKind, string];
    value: StoredRecord;
    indexes: { account: string };
  };
  wechatOrders: {
    key: [string, string];
    value: PendingWechatOrder;
    indexes: { account: string };
  };
}

export interface AccountView {
  records: Record<RecordKind, RecordEnvelope[]>;
  conflicts: RecordConflict[];
  pending: number;
}

export class SessionChanged extends Error {
  constructor() {
    super('当前登录账号已变更。');
  }
}

export function emptyView(): AccountView {
  return { records: { profile: [], measurement: [], plan: [], workout: [], meal: [] }, conflicts: [], pending: 0 };
}

function localValue(row: StoredRecord): CloudRecord | undefined {
  const working = row.draft ?? row.outgoing;
  if (!working) return row.remote;
  return {
    kind: row.kind, id: row.id, data: working.data, deleted: working.deleted,
    version: row.remote?.version ?? working.baseVersion,
  };
}

function asJson<T extends object>(data: T): T {
  return JSON.parse(JSON.stringify(data)) as T;
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]]));
  });
}

function matchesRemote(row: StoredRecord): boolean {
  const { draft, remote } = row;
  if (!draft || !remote || draft.deleted !== remote.deleted) return false;
  return draft.deleted || canonical(draft.data) === canonical(remote.data);
}

function addDraft(row: StoredRecord, data: object | null, deleted = false): void {
  row.draft = {
    operationId: newId(), kind: row.kind, id: row.id, data, deleted,
    baseVersion: row.draft?.baseVersion ?? row.outgoing?.baseVersion ?? row.remote?.version ?? 0,
  };
  if (!row.outgoing && matchesRemote(row)) {
    delete row.draft;
    delete row.conflicted;
  }
}

function requireSession(current: Session | undefined, expected: Session): void {
  if (current?.token !== expected.token || current.userId !== expected.userId) throw new SessionChanged();
}

function mealValue(row: StoredRecord | undefined): StoredMeal | undefined {
  const value = row && localValue(row);
  if (!value?.deleted) return value?.data as StoredMeal | undefined;
}

function taskIdFor(mealId: string, meal: StoredMeal): string {
  return meal.estimationTaskId || `meal-${mealId}-${meal.revision}`;
}

export class AccountStore {
  private database?: Promise<IDBPDatabase<AccountDatabase>>;

  constructor(private readonly name = 'fitness-coach-v1') {}

  private open(): Promise<IDBPDatabase<AccountDatabase>> {
    this.database ??= openDB<AccountDatabase>(this.name, 2, {
      upgrade(db, oldVersion) {
        if (oldVersion < 1) {
          db.createObjectStore('meta');
          db.createObjectStore('revocations');
          const records = db.createObjectStore('records', { keyPath: ['userId', 'kind', 'id'] });
          records.createIndex('account', 'userId');
        }
        if (oldVersion < 2) {
          const orders = db.createObjectStore('wechatOrders', { keyPath: ['userId', 'productId'] });
          orders.createIndex('account', 'userId');
        }
      },
    }).catch((error) => {
      this.database = undefined;
      throw error;
    });
    return this.database;
  }

  async close(): Promise<void> {
    (await this.database)?.close();
    this.database = undefined;
  }

  async session(): Promise<Session | undefined> {
    return (await this.open()).get('meta', 'session');
  }

  async setSession(expected: Session | undefined, next: Session | undefined, revoke = false): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'revocations'], 'readwrite');
    const meta = tx.objectStore('meta');
    const current = await meta.get('session');
    if (current?.token !== expected?.token) {
      await tx.done;
      return false;
    }
    if (next) await meta.put(next, 'session');
    else await meta.delete('session');
    if (revoke && current) await tx.objectStore('revocations').put(current, current.token);
    await tx.done;
    return true;
  }

  async revocations(): Promise<Session[]> {
    return (await this.open()).getAll('revocations');
  }

  async removeRevocation(token: string): Promise<void> {
    await (await this.open()).delete('revocations', token);
  }

  async view(session: Session): Promise<AccountView> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records']);
    requireSession(await tx.objectStore('meta').get('session'), session);
    const rows = await tx.objectStore('records').index('account').getAll(session.userId);
    await tx.done;
    const view = emptyView();
    for (const row of rows) {
      const local = localValue(row);
      if (local?.data && !local.deleted) view.records[row.kind].push(local as RecordEnvelope);
      if (row.conflicted && local && row.remote) {
        view.conflicts.push({ kind: row.kind, id: row.id, local, remote: row.remote });
      } else if (row.draft || row.outgoing) {
        view.pending += 1;
      }
    }
    return view;
  }

  private async write(session: Session) {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records'], 'readwrite');
    requireSession(await tx.objectStore('meta').get('session'), session);
    return { rows: tx.objectStore('records'), done: tx.done };
  }

  async save(session: Session, changes: readonly RecordChange[]): Promise<void> {
    const writes = changes.map(({ kind, id, data }) => ({ kind, id, data: asJson(data) }));
    const { rows, done } = await this.write(session);
    for (const { kind, id, data } of writes) {
      if (!recordKinds.includes(kind) || !id) continue;
      const row = await rows.get([session.userId, kind, id]) ?? { userId: session.userId, kind, id };
      addDraft(row, data);
      await rows.put(row);
    }
    await done;
  }

  async remove(session: Session, kind: RecordKind, id: string): Promise<void> {
    const { rows, done } = await this.write(session);
    const row = await rows.get([session.userId, kind, id]);
    if (row && !localValue(row)?.deleted) {
      if (row.remote || row.outgoing) {
        addDraft(row, null, true);
        await rows.put(row);
      } else {
        await rows.delete([session.userId, kind, id]);
      }
    }
    await done;
  }

  async merge(session: Session, records: CloudRecord[]): Promise<void> {
    const { rows, done } = await this.write(session);
    for (const remote of records) {
      const { kind, id } = remote;
      const row = await rows.get([session.userId, kind, id]);
      if (!row || !row.remote || row.remote.version < remote.version) {
        const updated = { userId: session.userId, kind, id, ...row, remote };
        if (updated.conflicted && matchesRemote(updated)) {
          delete updated.draft;
          delete updated.conflicted;
        }
        await rows.put(updated);
      }
    }
    await done;
  }

  async claim(session: Session): Promise<Mutation[]> {
    const { rows, done } = await this.write(session);
    const mutations: Mutation[] = [];
    let cursor = await rows.index('account').openCursor(session.userId);
    while (cursor && mutations.length < 50) {
      const row = cursor.value;
      if (!row.conflicted) {
        if (!row.outgoing && row.draft) {
          // Freeze the payload before sending it so every retry has the original version and body.
          row.outgoing = row.draft;
          delete row.draft;
          await cursor.update(row);
        }
        if (row.outgoing) mutations.push(row.outgoing);
      }
      cursor = await cursor.continue();
    }
    await done;
    return mutations;
  }

  async acknowledge(session: Session, results: MutationResult[]): Promise<void> {
    const { rows, done } = await this.write(session);
    for (const { record, operationId, status } of results) {
      const row = await rows.get([session.userId, record.kind, record.id]);
      if (row?.outgoing?.operationId !== operationId) continue;
      if (!row.remote || row.remote.version <= record.version) row.remote = record;
      if (status === 'conflict') {
        row.draft ??= row.outgoing;
        row.conflicted = true;
      } else if (row.draft) {
        row.draft.baseVersion = record.version;
      }
      delete row.outgoing;
      if (matchesRemote(row)) {
        delete row.draft;
        delete row.conflicted;
      }
      await rows.put(row);
    }
    await done;
  }

  async resolve(session: Session, kind: RecordKind, id: string, choice: 'local' | 'remote'): Promise<void> {
    const { rows, done } = await this.write(session);
    const row = await rows.get([session.userId, kind, id]);
    if (row?.conflicted && row.draft) {
      const { data, deleted } = row.draft;
      delete row.draft;
      delete row.conflicted;
      if (choice === 'local') addDraft(row, data, deleted);
      await rows.put(row);
    }
    await done;
  }

  async saveMeal(session: Session, id: string, input: MealInput): Promise<void> {
    const data = asJson({ date: input.date, mealType: input.mealType, rows: input.rows });
    const { rows, done } = await this.write(session);
    const row = await rows.get([session.userId, 'meal', id]) ?? { userId: session.userId, kind: 'meal', id };
    const meal: StoredMeal = {
      ...data, revision: (mealValue(row)?.revision ?? 0) + 1, status: 'pending', estimationTaskId: newId(),
    };
    addDraft(row, meal);
    await rows.put(row);
    await done;
  }

  async answerMeal(session: Session, id: string, answers: Record<string, string>): Promise<void> {
    const data = asJson(answers);
    const { rows, done } = await this.write(session);
    const row = await rows.get([session.userId, 'meal', id]);
    const meal = mealValue(row);
    if (!row || meal?.status !== 'needs_answers') throw new Error('这餐没有可提交的问题。');
    const revised: StoredMeal = {
      date: meal.date, mealType: meal.mealType, rows: meal.rows, answers: { ...meal.answers, ...data },
      revision: meal.revision + 1, status: 'pending', estimationTaskId: newId(),
    };
    addDraft(row, revised);
    await rows.put(row);
    await done;
  }

  async retryMeal(session: Session, id: string): Promise<void> {
    const { rows, done } = await this.write(session);
    const row = await rows.get([session.userId, 'meal', id]);
    const meal = mealValue(row);
    if (row && meal && (meal.status === 'quota' || meal.status === 'error')) {
      const pending: StoredMeal = { ...meal, status: 'pending' };
      delete pending.error;
      addDraft(row, pending);
      await rows.put(row);
    }
    await done;
  }

  async mealTasks(session: Session): Promise<MealTask[]> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records']);
    requireSession(await tx.objectStore('meta').get('session'), session);
    const rows = await tx.objectStore('records').getAll(
      IDBKeyRange.bound([session.userId, 'meal'], [session.userId, 'meal', []]),
    );
    await tx.done;
    return rows.map(asMealTask).filter((task): task is MealTask => task !== undefined);
  }

  async mealTask(session: Session, id: string): Promise<MealTask | undefined> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records']);
    requireSession(await tx.objectStore('meta').get('session'), session);
    const row = await tx.objectStore('records').get([session.userId, 'meal', id]);
    await tx.done;
    return asMealTask(row);
  }

  async finishMeal(session: Session, task: MealTask, result: MealCompletion): Promise<boolean> {
    const { rows, done } = await this.write(session);
    const row = await rows.get([session.userId, 'meal', task.id]);
    const meal = mealValue(row);
    if (row && !row.conflicted && meal && meal.revision === task.revision && taskIdFor(task.id, meal) === task.taskId &&
      (meal.status === 'pending' || meal.status === 'quota')) {
      const finished: StoredMeal = { ...meal, ...result };
      if (result.estimate === undefined) delete finished.estimate;
      if (result.error === undefined) delete finished.error;
      addDraft(row, finished);
      await rows.put(row);
      await done;
      return true;
    }
    await done;
    return false;
  }

  async canShare(session: Session, planId: string): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records']);
    requireSession(await tx.objectStore('meta').get('session'), session);
    const plan = await tx.objectStore('records').get([session.userId, 'plan', planId]);
    await tx.done;
    return !!plan?.remote && !plan.remote.deleted && !plan.draft && !plan.outgoing && !plan.conflicted;
  }

  async hasAiConsent(session: Session, synced: boolean): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records']);
    requireSession(await tx.objectStore('meta').get('session'), session);
    const profile = await tx.objectStore('records').get([session.userId, 'profile', 'main']);
    await tx.done;

    const granted = (record?: CloudRecord) => !record?.deleted &&
      (record?.data as { aiConsent?: boolean } | null | undefined)?.aiConsent === true;
    return !!profile && granted(localValue(profile)) && (!synced || !profile.conflicted && granted(profile.remote));
  }

  async openWechatOrder(session: Session, productId: string): Promise<PendingWechatOrder> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'wechatOrders'], 'readwrite');
    requireSession(await tx.objectStore('meta').get('session'), session);
    const rows = tx.objectStore('wechatOrders');
    let order = await rows.get([session.userId, productId]);
    if (!order) {
      order = { userId: session.userId, productId, requestId: newId() };
      await rows.put(order);
    }
    await tx.done;
    return order;
  }

  async updateWechatOrder(session: Session, order: PendingWechatOrder, orderId: string, complete: boolean): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'wechatOrders'], 'readwrite');
    requireSession(await tx.objectStore('meta').get('session'), session);
    const rows = tx.objectStore('wechatOrders');
    const key: [string, string] = [session.userId, order.productId];
    const current = await rows.get(key);
    if (current?.requestId === order.requestId) {
      if (complete) await rows.delete(key);
      else await rows.put({ ...current, orderId });
    }
    await tx.done;
  }

  async wechatOrders(session: Session): Promise<PendingWechatOrder[]> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'wechatOrders']);
    requireSession(await tx.objectStore('meta').get('session'), session);
    const orders = await tx.objectStore('wechatOrders').index('account').getAll(session.userId);
    await tx.done;
    return orders;
  }
}
