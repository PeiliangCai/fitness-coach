import { openDB } from 'idb';
import type { DBSchema, IDBPDatabase } from 'idb';
import { canRestartAiRequest, mealFailure } from '../core/aiFeedback';
import { newId } from '../core/ids';
import { clearsRecord, keepPostResetFields, resetRecordData, TrainingMealReset } from '../core/training-meal-reset';
import { recordKinds } from '../core/types';
import type {
  CloudRecord, MealConfirmation, MealData, MealDetailAnswer, MealInput, Mutation, MutationResult, RecordChange, RecordConflict,
  RecordEnvelope, RecordKind, Session,
} from '../core/types';
import type { Workout } from '../features/records/types';
import type { TrainingPreferences } from '../features/training/trainingPreferences';
import { exerciseChangeRestSeconds, trainingSettingsId, type TrainingSettings } from '../features/training/trainingSettings';
import { isLegacyEmptyFreeWorkout, restReminder, selectNextExercise, uniquePlannedWorkouts, type WorkoutPreparation } from '../features/training/workout';
import { sameRest, type RestReminder } from '../platform/rest-alert';

interface StoredRecord {
  userId: string;
  kind: RecordKind;
  id: string;
  remote?: CloudRecord;
  outgoing?: Mutation;
  draft?: Mutation;
  conflicted?: boolean;
  savedMealDraftId?: string;
}

interface StoredMeal extends MealData {
  estimationTaskId?: string;
  replacesLegacyEstimation?: true;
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
  confirmation?: MealConfirmation;
  lookupOnly: boolean;
  replacesLegacyEstimation?: true;
  status: 'pending' | 'quota';
}

function queueStatus(status: MealData['status']): MealTask['status'] | undefined {
  if (status === 'pending' || status === 'confirmed_pending') return 'pending';
  if (status === 'quota' || status === 'confirmed_quota') return 'quota';
}

function asMealTask(row: StoredRecord | undefined): MealTask | undefined {
  if (!row || row.outgoing || row.draft || row.conflicted) return;
  const meal = mealValue(row);
  if (!meal || (!meal.confirmation && (meal.status === 'confirmed_pending' || meal.status === 'confirmed_quota'))) return;
  const status = queueStatus(meal.status);
  if (status) return {
    id: row.id, taskId: taskIdFor(row.id, meal), status, date: meal.date,
    revision: meal.revision, mealType: meal.mealType, rows: meal.rows, answers: meal.answers,
    confirmation: meal.confirmation, replacesLegacyEstimation: meal.replacesLegacyEstimation,
    lookupOnly: !meal.confirmation && meal.legacyEstimationAuthorized !== true,
  };
}

type MealCompletion = Pick<MealData, 'status' | 'estimate' | 'estimationFailure'>;

type AccountMeta = Session | TrainingPreferences | { resetGeneration: number };
const trainingPreferencesKey = (userId: string) => `training-preferences:${userId}` as const;
const resetGenerationKey = (userId: string) => `training-meal-reset:${userId}` as const;

interface AccountDatabase extends DBSchema {
  meta: { key: 'session' | ReturnType<typeof trainingPreferencesKey> | ReturnType<typeof resetGenerationKey>; value: AccountMeta };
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
  resetGeneration: number;
  records: Record<RecordKind, RecordEnvelope[]>;
  conflicts: RecordConflict[];
  pending: number;
  savedMealDrafts: Map<string, string>;
}

export class SessionChanged extends Error {
  constructor() {
    super('当前登录账号已变更。');
  }
}

export class RecordChanged extends Error {
  constructor() {
    super('训练记录已在其他窗口更新，请按最新进度操作。');
  }
}

export function emptyView(): AccountView {
  return {
    resetGeneration: 0,
    records: { profile: [], measurement: [], plan: [], workout: [], meal: [], coach: [], run: [] },
    conflicts: [], pending: 0, savedMealDrafts: new Map(),
  };
}

function localValue(row: StoredRecord): CloudRecord | undefined {
  const working = row.draft ?? row.outgoing;
  if (!working) return row.remote;
  return {
    kind: row.kind, id: row.id, data: working.data, deleted: working.deleted,
    version: row.remote?.version ?? working.baseVersion,
  };
}

function isLegacyEmptyWorkout(record?: CloudRecord | Mutation): boolean {
  return record?.kind === 'workout' && !record.deleted && isLegacyEmptyFreeWorkout(record.data);
}

function dropLegacyEmptyWorkoutEdits(row: StoredRecord): boolean {
  const emptyDraft = isLegacyEmptyWorkout(row.draft);
  if (emptyDraft) {
    delete row.draft;
    delete row.conflicted;
  }
  const { outgoing, draft, remote } = row;
  const emptyOutgoing = isLegacyEmptyWorkout(outgoing);
  if (outgoing && emptyOutgoing) {
    // A previous upload may already have accepted this shell. Only fast-forward across an empty server value.
    if (draft && !row.conflicted && draft.baseVersion === outgoing.baseVersion
      && remote && remote.version > draft.baseVersion && isLegacyEmptyWorkout(remote)) {
      draft.baseVersion = remote.version;
    }
    delete row.outgoing;
  }
  return emptyDraft || emptyOutgoing;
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

function sameValue(a?: CloudRecord | Mutation, b?: CloudRecord | Mutation): boolean {
  if ((!a || a.deleted) && (!b || b.deleted)) return true;
  return !!a && !!b && a.deleted === b.deleted && canonical(a.data) === canonical(b.data);
}

function resetRow(row: StoredRecord, fresh?: CloudRecord): StoredRecord | undefined {
  const versions = [row.remote, row.outgoing, row.draft];
  if (versions.some((entry) => clearsRecord(row.kind, row.id, entry?.data))) return;
  if (row.kind !== 'profile' && row.kind !== 'coach') return row;

  const base = row.remote && { ...row.remote, data: resetRecordData(row.kind, row.remote.data) };
  const pending = row.draft ?? row.outgoing;
  const data = resetRecordData(row.kind, pending?.data);
  const freshData = resetRecordData(row.kind, fresh?.data);
  const outgoingData = resetRecordData(row.kind, row.outgoing?.data);
  if (base?.data === row.remote?.data && data === pending?.data && outgoingData === row.outgoing?.data &&
    freshData === fresh?.data) return row;

  const { remote: _remote, draft: _draft, outgoing: _outgoing, conflicted: _conflicted, ...identity } = row;
  const remote = fresh ?? base;
  const updated: StoredRecord = { ...identity, remote };
  if (!pending || data === undefined) return remote && updated;

  const working = { ...pending, data };
  const cleanFresh = fresh && { ...fresh, data: freshData ?? null };
  const emptyTarget = row.kind === 'profile' && !base && data && !Object.keys(data).length && data !== pending.data;
  if (emptyTarget || sameValue(working, base) || sameValue(working, cleanFresh)) return remote && updated;

  const canRebase = !row.conflicted && pending.baseVersion === (base?.version ?? 0) && (!fresh || sameValue(base, cleanFresh));
  updated.draft = {
    ...working, operationId: newId(), data: keepPostResetFields(row.kind, data, fresh?.data),
    baseVersion: canRebase ? remote?.version ?? 0 : pending.baseVersion,
  };
  if (!canRebase) updated.conflicted = true;
  return updated;
}

function sessionValue(value: AccountMeta | undefined): Session | undefined {
  return value && 'token' in value ? value : undefined;
}

function generationValue(value: AccountMeta | undefined): number {
  return value && 'resetGeneration' in value ? value.resetGeneration : 0;
}

function preferenceValue(value: AccountMeta | undefined): TrainingPreferences {
  return value && !('token' in value) && !('resetGeneration' in value) ? value : {};
}

function requireSession(value: AccountMeta | undefined, expected: Session): void {
  const current = sessionValue(value);
  if (current?.token !== expected.token || current.userId !== expected.userId) throw new SessionChanged();
}

function mealValue(row: StoredRecord | undefined): StoredMeal | undefined {
  const value = row && localValue(row);
  if (!value?.deleted) return value?.data as StoredMeal | undefined;
}

function taskIdFor(mealId: string, meal: StoredMeal): string {
  return meal.estimationTaskId || `meal-${mealId}-${meal.revision}`;
}

function sameMeal(input: MealInput, meal?: MealData): boolean {
  return !!meal && input.date === meal.date && input.mealType === meal.mealType && input.rows.length === meal.rows.length &&
    input.rows.every(({ food, amount, note }, index) => {
      const previous = meal.rows[index];
      return food === previous.food && amount === (previous.amount ?? '') && note === (previous.note ?? '');
    });
}

function legacyMealPending(meal: StoredMeal): boolean {
  if (meal.confirmation || meal.legacyEstimationAuthorized) return false;
  return meal.status === 'pending' || meal.status === 'quota' ||
    (meal.status === 'awaiting_confirmation' && !!meal.estimationTaskId);
}

function requireMealRevision(previous: MealData | undefined, expected: number | undefined): void {
  if (expected !== undefined && (previous?.revision ?? 0) !== expected) {
    throw new Error('这餐已在其他页面更新。');
  }
}

const legacyDatabase = 'fitness-coach-v1';
const legacyApi = 'http://localhost:8000/api/v1';

export class AccountStore {
  private database?: Promise<IDBPDatabase<AccountDatabase>>;

  constructor(private readonly name = legacyDatabase) {}

  static forEndpoint(endpoint: string): AccountStore {
    const name = endpoint === legacyApi ? legacyDatabase : `${legacyDatabase}:${encodeURIComponent(endpoint)}`;
    return new AccountStore(name);
  }

  storageKey(key: string): string {
    return this.name === legacyDatabase ? key : `${this.name}:${key}`;
  }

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
    return sessionValue(await (await this.open()).get('meta', 'session'));
  }

  async setSession(expected: Session | undefined, next: Session | undefined, revoke = false): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'revocations'], 'readwrite');
    const meta = tx.objectStore('meta');
    const current = sessionValue(await meta.get('session'));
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

  async trainingPreferences(session: Session): Promise<TrainingPreferences> {
    const tx = (await this.open()).transaction('meta');
    requireSession(await tx.store.get('session'), session);
    const saved = await tx.store.get(trainingPreferencesKey(session.userId));
    await tx.done;
    return preferenceValue(saved);
  }

  async saveTrainingPreferences(session: Session, changes: TrainingPreferences): Promise<TrainingPreferences> {
    const tx = (await this.open()).transaction('meta', 'readwrite', { durability: 'strict' });
    requireSession(await tx.store.get('session'), session);
    const key = trainingPreferencesKey(session.userId);
    const saved = await tx.store.get(key);
    const preferences = { ...preferenceValue(saved), ...changes };
    await tx.store.put(preferences, key);
    await tx.done;
    return preferences;
  }

  async view(session: Session): Promise<AccountView> {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records']);
    const meta = tx.objectStore('meta');
    requireSession(await meta.get('session'), session);
    const resetGeneration = generationValue(await meta.get(resetGenerationKey(session.userId)));
    const rows = await tx.objectStore('records').index('account').getAll(session.userId);
    await tx.done;
    const view = emptyView();
    view.resetGeneration = resetGeneration;
    for (const row of rows) {
      dropLegacyEmptyWorkoutEdits(row);
      const local = localValue(row);
      if (local?.data && !local.deleted && !isLegacyEmptyWorkout(local)) view.records[row.kind].push(local as RecordEnvelope);
      if (row.kind === 'meal' && row.savedMealDraftId) view.savedMealDrafts.set(row.id, row.savedMealDraftId);
      if (row.conflicted && local && row.remote) {
        view.conflicts.push({ kind: row.kind, id: row.id, local, remote: row.remote });
      } else if (row.draft || row.outgoing) {
        view.pending += 1;
      }
    }
    return view;
  }

  private async write(session: Session, expectedGeneration?: number) {
    const db = await this.open();
    const tx = db.transaction(['meta', 'records'], 'readwrite');
    const meta = tx.objectStore('meta');
    requireSession(await meta.get('session'), session);
    const resetGeneration = generationValue(await meta.get(resetGenerationKey(session.userId)));
    if (expectedGeneration !== undefined && resetGeneration !== expectedGeneration) throw new TrainingMealReset();
    return { rows: tx.objectStore('records'), meta, resetGeneration, done: tx.done };
  }

  async save(session: Session, changes: readonly RecordChange[], expectedGeneration?: number): Promise<void> {
    const writes = changes.map(({ kind, id, data, expected }) => ({
      kind, id, data: asJson(data), expected: expected === undefined ? undefined : canonical(expected),
    }));
    const { rows, done } = await this.write(session, expectedGeneration);
    for (const { kind, id, expected } of writes) {
      if (expected === undefined) continue;
      const row = await rows.get([session.userId, kind, id]);
      const current = row && localValue(row);
      if (!current || current.deleted || canonical(current.data) !== expected) {
        await done;
        throw new RecordChanged();
      }
    }
    for (const { kind, id, data } of writes) {
      if (!recordKinds.includes(kind) || !id) continue;
      const row = await rows.get([session.userId, kind, id]) ?? { userId: session.userId, kind, id };
      dropLegacyEmptyWorkoutEdits(row);
      addDraft(row, data);
      await rows.put(row);
    }
    await done;
  }

  async prepareWorkout(session: Session, id: string, { date, exerciseId, initial }: WorkoutPreparation,
    expectedGeneration: number): Promise<RestReminder | null | undefined> {
    const { rows, done } = await this.write(session, expectedGeneration);
    let row = await rows.get([session.userId, 'workout', id]);
    if ((!row || localValue(row)?.deleted) && initial?.planId && initial.planCursor !== undefined) {
      const range = IDBKeyRange.bound([session.userId, 'workout'], [session.userId, 'workout', []]);
      const matches = (await rows.getAll(range)).flatMap((stored) => {
        const local = localValue(stored);
        const data = !local?.deleted ? local?.data as Workout | null | undefined : undefined;
        return data && data.planId === initial.planId && data.planCursor === initial.planCursor && Array.isArray(data.exercises)
          ? [{ id: stored.id, data, stored }] : [];
      });
      row = uniquePlannedWorkouts(matches)[0]?.stored ?? row;
    }
    row ??= { userId: session.userId, kind: 'workout', id };
    dropLegacyEmptyWorkoutEdits(row);
    const local = localValue(row);
    const previous = !local?.deleted && local?.data ? local.data as Workout : undefined;
    const workout = previous ?? initial;
    let reminder: RestReminder | null | undefined;
    if (workout?.status === 'inProgress' && Array.isArray(workout.exercises)) {
      const resumed = workout.lastActionDate !== date || workout.pausedUntil
        ? {
          ...workout, lastActionDate: date, pausedUntil: undefined,
          ...(workout.pausedUntil ? { rest: undefined, timingInterrupted: true as const } : {}),
        }
        : workout;
      let prepared = resumed;
      if (exerciseId && !resumed.activeSet) {
        const settingsRow = await rows.get([session.userId, 'profile', trainingSettingsId]);
        const settings = settingsRow && localValue(settingsRow);
        const seconds = exerciseChangeRestSeconds(settings?.data as TrainingSettings | undefined);
        prepared = selectNextExercise(resumed, exerciseId, new Date(), seconds);
      }
      if (prepared !== previous) {
        const nextReminder = restReminder(row.id, prepared);
        if (!sameRest(previous ? restReminder(row.id, previous) : null, nextReminder)) reminder = nextReminder;
        addDraft(row, asJson(prepared));
        await rows.put(row);
      }
    }
    await done;
    return reminder;
  }

  async remove(session: Session, kind: RecordKind, id: string, expectedGeneration?: number): Promise<void> {
    const { rows, done } = await this.write(session, expectedGeneration);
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

  async merge(session: Session, records: CloudRecord[], generation = 0): Promise<void> {
    const { rows, meta, resetGeneration, done } = await this.write(session);
    if (generation < resetGeneration) {
      await done;
      return;
    }
    if (generation > resetGeneration) {
      const incoming = new Map(records.map((record) => [record.kind + ':' + record.id, record]));
      let cursor = await rows.index('account').openCursor(session.userId);
      while (cursor) {
        const row = cursor.value;
        const updated = resetRow(row, incoming.get(row.kind + ':' + row.id));
        if (!updated) await cursor.delete();
        else if (updated !== row) await cursor.update(updated);
        cursor = await cursor.continue();
      }
      await meta.put({ resetGeneration: generation }, resetGenerationKey(session.userId));
    }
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

  async claim(session: Session, includeRuns = true): Promise<{ mutations: Mutation[]; resetGeneration: number }> {
    const { rows, resetGeneration, done } = await this.write(session);
    const mutations: Mutation[] = [];
    const encoder = new TextEncoder();
    let batchBytes = 2;
    let cursor = await rows.index('account').openCursor(session.userId);
    while (cursor && mutations.length < 50) {
      const row = cursor.value;
      if (dropLegacyEmptyWorkoutEdits(row)) await cursor.update(row);
      const mutation = row.outgoing ?? row.draft;
      // A pre-running server would reject the whole batch, including meals and strength sessions.
      if (!row.conflicted && mutation && (includeRuns || mutation.kind !== 'run')) {
        batchBytes += encoder.encode(JSON.stringify(mutation.data)).length + 1;
        if (mutations.length && batchBytes > 1_950_000) break;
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
    return { mutations, resetGeneration };
  }

  async acknowledge(session: Session, results: MutationResult[], generation = 0): Promise<void> {
    const { rows, resetGeneration, done } = await this.write(session);
    if (generation !== resetGeneration) {
      await done;
      return;
    }
    for (const { record, operationId, status } of results) {
      const row = await rows.get([session.userId, record.kind, record.id]);
      if (row?.outgoing?.operationId !== operationId) continue;
      if (!row.remote || row.remote.version <= record.version) row.remote = record;
      if (status === 'reset') {
        delete row.draft;
        delete row.conflicted;
      } else if (status === 'conflict') {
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

  async resolve(session: Session, kind: RecordKind, id: string, choice: 'local' | 'remote', expectedGeneration?: number): Promise<void> {
    const { rows, done } = await this.write(session, expectedGeneration);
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

  async saveMeal(session: Session, id: string, input: MealInput, details: MealDetailAnswer[] = [],
    expectedRevision?: number, draftId?: string, expectedGeneration?: number): Promise<void> {
    const data = asJson({ date: input.date, mealType: input.mealType, rows: input.rows });
    const { rows, done } = await this.write(session, expectedGeneration);
    const row = await rows.get([session.userId, 'meal', id]) ?? { userId: session.userId, kind: 'meal', id };
    const previous = mealValue(row);
    const unchanged = sameMeal(input, previous);
    if (draftId) row.savedMealDraftId = draftId;
    if (unchanged && previous && previous.status !== 'awaiting_confirmation' && !legacyMealPending(previous)) {
      if (draftId) await rows.put(row);
      await done;
      return;
    }
    requireMealRevision(previous, expectedRevision);
    const previousTask = unchanged && previous && legacyMealPending(previous) ? taskIdFor(id, previous) : undefined;
    const meal: StoredMeal = {
      ...data, revision: unchanged && previous ? previous.revision : (previous?.revision ?? 0) + 1,
      status: 'awaiting_confirmation',
      ...(details.length ? { reviewDetails: asJson(details) } : {}),
      ...(previousTask ? { estimationTaskId: previousTask, answers: previous?.answers } : {}),
    };
    addDraft(row, meal);
    await rows.put(row);
    await done;
  }

  async confirmMeal(session: Session, id: string, input: MealInput, confirmation: MealConfirmation,
    expectedRevision?: number, draftId?: string, expectedGeneration?: number): Promise<void> {
    const data = asJson({ date: input.date, mealType: input.mealType, rows: input.rows, confirmation });
    const { rows, done } = await this.write(session, expectedGeneration);
    const row = await rows.get([session.userId, 'meal', id]) ?? { userId: session.userId, kind: 'meal', id };
    const previous = mealValue(row);
    const unchanged = sameMeal(input, previous);
    if (draftId) row.savedMealDraftId = draftId;
    if (unchanged && previous && canonical(previous.confirmation) === canonical(data.confirmation)) {
      if (draftId) await rows.put(row);
      await done;
      return;
    }
    requireMealRevision(previous, expectedRevision);
    const legacy = unchanged && previous && legacyMealPending(previous) ? previous : undefined;
    const meal: StoredMeal = {
      ...data, revision: legacy?.revision ?? (previous?.revision ?? 0) + 1,
      status: 'confirmed_pending', estimationTaskId: legacy ? taskIdFor(id, legacy) : newId(),
      ...(legacy ? { replacesLegacyEstimation: true, answers: legacy.answers } : {}),
    };
    addDraft(row, meal);
    await rows.put(row);
    await done;
  }

  async answerMeal(session: Session, id: string, answers: Record<string, string>, expectedGeneration?: number): Promise<void> {
    const data = asJson(answers);
    const { rows, done } = await this.write(session, expectedGeneration);
    const row = await rows.get([session.userId, 'meal', id]);
    const meal = mealValue(row);
    if (!row || meal?.status !== 'needs_answers') throw new Error('这餐没有可提交的问题。');
    const revised: StoredMeal = {
      date: meal.date, mealType: meal.mealType, rows: meal.rows, answers: { ...meal.answers, ...data },
      revision: meal.revision + 1, status: 'pending', estimationTaskId: newId(), legacyEstimationAuthorized: true,
    };
    addDraft(row, revised);
    await rows.put(row);
    await done;
  }

  async retryMeal(session: Session, id: string, expectedGeneration?: number): Promise<void> {
    const { rows, done } = await this.write(session, expectedGeneration);
    const row = await rows.get([session.userId, 'meal', id]);
    const meal = mealValue(row);
    if (row && meal && (queueStatus(meal.status) === 'quota' || meal.status === 'error')) {
      const fresh = canRestartAiRequest(mealFailure(meal));
      // The server keys estimates by meal revision as well as task id.
      const pending: StoredMeal = {
        date: meal.date, mealType: meal.mealType, rows: meal.rows,
        ...(meal.confirmation ? { confirmation: meal.confirmation } : { legacyEstimationAuthorized: true as const }),
        ...(meal.answers && (!meal.confirmation || !fresh) ? { answers: meal.answers } : {}),
        ...(meal.replacesLegacyEstimation && !fresh ? { replacesLegacyEstimation: true as const } : {}),
        revision: fresh ? meal.revision + 1 : meal.revision,
        status: meal.confirmation ? 'confirmed_pending' : 'pending',
        estimationTaskId: fresh ? newId() : taskIdFor(id, meal),
      };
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

  async finishMeal(session: Session, task: MealTask, result: MealCompletion, recoveredLegacy = false): Promise<boolean> {
    const { rows, done } = await this.write(session);
    const row = await rows.get([session.userId, 'meal', task.id]);
    const meal = mealValue(row);
    if (row && !row.conflicted && meal && meal.revision === task.revision && taskIdFor(task.id, meal) === task.taskId &&
      canonical(meal.confirmation) === canonical(task.confirmation) &&
      queueStatus(meal.status)) {
      const finished: StoredMeal = { ...meal, ...result };
      if (result.status === 'awaiting_confirmation') finished.estimationTaskId = task.taskId;
      if (recoveredLegacy && meal.confirmation) {
        finished.reviewDetails = meal.confirmation.details;
        delete finished.confirmation;
        delete finished.replacesLegacyEstimation;
      }
      if (result.estimate === undefined) delete finished.estimate;
      if (result.estimationFailure === undefined) delete finished.estimationFailure;
      delete finished.error;
      delete finished.errorMessage;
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
