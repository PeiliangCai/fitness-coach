export const feedbackPages = ['login', 'training', 'running', 'plans', 'meals', 'coach', 'account'] as const;
export type FeedbackPage = typeof feedbackPages[number];

export const feedbackActivities = [
  'idle', 'run_recording', 'run_history', 'training_today', 'training_free', 'training_session', 'training_rest',
  'plan_edit', 'exercise_library', 'meal_edit', 'meal_review', 'meal_estimate',
  'coach_chat', 'coach_generating', 'training_draft', 'nutrition_draft',
  'account_settings', 'body_records', 'updates', 'reminders', 'login', 'other',
] as const;
export type FeedbackActivity = typeof feedbackActivities[number];

export interface FeedbackContext {
  page: FeedbackPage;
  activity: FeedbackActivity;
  appVersion: string | null;
  pageVersion: number | null;
  online: boolean;
  errorReferences: string[];
}

export interface FeedbackReport {
  reportId: string;
  description: string;
  context: FeedbackContext;
}

export interface FeedbackReceipt {
  reportId: string;
  receivedAt: string;
}

const versionFormat = /^\d{1,6}(?:\.\d{1,6}){0,3}$/;
const referenceFormat = /^[0-9A-F]{12}$/;

export function validFeedbackReference(value: unknown): value is string {
  return typeof value === 'string' && referenceFormat.test(value);
}

export function feedbackContext({
  page, activity, appVersion, pageVersion, online, errorReferences,
}: {
  page: FeedbackPage;
  activity?: string;
  appVersion?: string;
  pageVersion?: number | string;
  online: boolean;
  errorReferences: readonly string[];
}): FeedbackContext {
  const version = typeof pageVersion === 'string' && /^\d+$/.test(pageVersion) ? Number(pageVersion) : pageVersion;
  return {
    page,
    activity: feedbackActivities.includes(activity as FeedbackActivity) ? activity as FeedbackActivity : 'idle',
    appVersion: typeof appVersion === 'string' && versionFormat.test(appVersion) ? appVersion : null,
    pageVersion: typeof version === 'number' && Number.isInteger(version) && version >= 0 && version <= 2_147_483_647
      ? version : null,
    online,
    errorReferences: [...new Set(errorReferences.filter(validFeedbackReference))].slice(0, 5),
  };
}
