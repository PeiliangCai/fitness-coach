import type { CoachConversation, CoachMessage } from '../features/coach/coachConversation';
import type { RecordChange, RecordKind } from './types';

export class TrainingMealReset extends Error {
  constructor() {
    super('训练与餐食数据已重置，请重新操作。');
  }
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function clearsRecord(kind: RecordKind, id: string, data?: object | null): boolean {
  return kind === 'plan' || kind === 'workout' || kind === 'run' || kind === 'meal' ||
    kind === 'coach' && (id.startsWith('draft-') || objectValue(data)?.type === 'draft');
}

function resetStage(stage: unknown): 'welcome' | 'open' {
  return stage === 'welcome' ? 'welcome' : 'open';
}

function resetMessage<T extends object>(value: T): T {
  const message = objectValue(value);
  if (!message) return value;
  const request = objectValue(message.request);
  const input = objectValue(request?.input);
  const clearsRequest = request && (
    request.kind === 'plan' || request.kind === 'review' || request.kind === 'nutrition' ||
    Boolean(request.previousDraftId || input?.draft || input?.workoutId) ||
    Array.isArray(input?.history) && input.history.length > 0
  );
  if (!('draftId' in message) && !('planIntake' in message) && !clearsRequest) return value;
  const next: Record<string, unknown> = { ...message, omitFromHistory: true };
  delete next.draftId;
  delete next.planIntake;
  if (clearsRequest) delete next.request;
  return next as T;
}

export function resetRecordData<T extends object | null | undefined>(kind: RecordKind, data: T): T {
  const value = objectValue(data);
  if (!value) return data;
  if (kind === 'profile' && 'nutritionTarget' in value) {
    const { nutritionTarget: _removed, ...profile } = value;
    return profile as T;
  }
  if (kind !== 'coach') return data;

  if (value.type === 'message') {
    const message = objectValue(value.message);
    if (message) {
      const cleaned = resetMessage(message);
      if (cleaned !== message) return { ...value, message: cleaned } as T;
    }
  }
  if (value.type === 'settings') {
    const settings = objectValue(value.settings);
    if (settings && ('workout' in settings || settings.stage != null && resetStage(settings.stage) !== settings.stage)) {
      const { workout: _removed, ...rest } = settings;
      return { ...value, settings: { ...rest, ...(settings.stage != null ? { stage: resetStage(settings.stage) } : {}) } } as T;
    }
  }
  return data;
}

export function keepPostResetFields(kind: RecordKind, local: object | null, remote?: object | null): object | null {
  const current = objectValue(remote);
  const edited = objectValue(local);
  if (!current || !edited) return local;
  if (kind === 'profile' && 'nutritionTarget' in current) return { ...edited, nutritionTarget: current.nutritionTarget };

  if (kind === 'coach' && edited.type === 'settings' && current.type === 'settings') {
    const settings = objectValue(edited.settings);
    const saved = objectValue(current.settings);
    if (settings && saved && ('workout' in saved || resetStage(saved.stage) !== saved.stage)) {
      return { ...edited, settings: { ...settings, stage: saved.stage, ...('workout' in saved ? { workout: saved.workout } : {}) } };
    }
  }
  return local;
}

function resetJournal(changes: RecordChange[]): RecordChange[] {
  return changes.flatMap((change) =>
    clearsRecord(change.kind, change.id, change.data) ? [] : [{ ...change, data: resetRecordData(change.kind, change.data) }]);
}

export function resetCoachConversation(saved: CoachConversation): CoachConversation {
  const {
    workout: _workout, askInstead: _askInstead, revision, planIntake: _planIntake,
    nutritionIntake: _nutritionIntake, nutritionRequest: _nutritionRequest, composerDrafts: _composerDrafts, ...conversation
  } = saved;
  const stage = resetStage(conversation.stage);
  const messages = conversation.messages.map((message: CoachMessage) => {
    const cleaned = resetMessage(message);
    // Unsent turns were never written to the account records.
    return message.request && !message.request.started && !cleaned.request ? { ...cleaned, localOnly: true } : cleaned;
  });
  return {
    ...conversation, stage, messages, drafts: [],
    composer: revision || stage !== conversation.stage ? '' : conversation.composer,
    ...(Array.isArray(conversation.journal) ? { journal: resetJournal(conversation.journal) } : {}),
  };
}
