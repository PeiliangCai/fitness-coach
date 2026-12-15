import type { AiFailure } from './aiFeedback';

export const recordKinds = ['profile', 'measurement', 'plan', 'workout', 'meal', 'coach', 'run'] as const;
export type RecordKind = typeof recordKinds[number];

export interface Session {
  token: string;
  userId: string;
  phone: string;
}

export type AuthIntent = 'login' | 'register';

export interface SmsChallenge {
  requestId: string;
  expiresIn: number;
  devCode?: string;
}

export interface RecordEnvelope<T = object> {
  kind: RecordKind;
  id: string;
  data: T;
  version: number;
  deleted: boolean;
}

export type CloudRecord = RecordEnvelope<object | null>;

export interface Mutation {
  operationId: string;
  kind: RecordKind;
  id: string;
  baseVersion: number;
  data: object | null;
  deleted: boolean;
}

export interface MutationResult {
  operationId: string;
  status: 'applied' | 'conflict' | 'reset';
  record: CloudRecord;
}

export interface RecordReset {
  generation: number;
  cutoff: string | null;
}

export interface RecordSnapshot {
  records: CloudRecord[];
  reset?: RecordReset;
  runSync?: boolean;
}

export interface SyncReceipt {
  results: MutationResult[];
  reset?: RecordReset;
}

export interface RecordChange {
  kind: RecordKind;
  id: string;
  data: object;
  expected?: object;
}

export interface RecordConflict {
  kind: RecordKind;
  id: string;
  local: CloudRecord;
  remote: CloudRecord;
}

export interface PlanExercise {
  id: string;
  name: string;
  sets: number;
  repsMin: number;
  repsMax: number;
  weightKg: number;
  restSeconds: number;
  progression: string;
}

export type CourseSide = 'left' | 'right' | 'both';

export type CourseActionStep = {
  id: string;
  name: string;
  catalogId?: string;
  side?: CourseSide;
  weightKg?: number | null;
} & (
  | { kind: 'reps'; reps: number }
  | { kind: 'duration'; seconds: number }
  | { kind: 'open' }
);

export interface CourseRestStep {
  id: string;
  kind: 'rest';
  seconds: number;
}

export type CourseStep = CourseActionStep | CourseRestStep;

export interface CourseSection {
  id: string;
  title: string;
  steps: CourseStep[];
}

export interface CoursePlan {
  sections: CourseSection[];
}

export interface PlanDay {
  title: string;
  type: 'train' | 'rest';
  exercises: PlanExercise[];
  course?: CoursePlan;
}

export interface PlanTemplate {
  name: string;
  days: PlanDay[];
  repeatCount?: number;
}

export interface MealRow {
  food: string;
  amount: string;
  note: string;
}

export interface MealInput {
  date: string;
  mealType: string;
  rows: MealRow[];
}

export type MealDetailKind = 'portion' | 'ingredients' | 'preparation';

export interface MealDetailAnswer {
  rowIndex: number;
  kind: MealDetailKind;
  answer: string;
}

export interface MealConfirmation {
  details: MealDetailAnswer[];
}

export type MealRanges = Record<'kcal' | 'protein' | 'carbs' | 'fat', [number, number]>;

export interface MealQuestion {
  id: string;
  prompt: string;
  options: string[];
}

export interface MealEstimate {
  ranges: MealRanges;
  questions: MealQuestion[];
  assumptions: string[];
}

export interface MealData extends MealInput {
  revision: number;
  status: 'awaiting_confirmation' | 'confirmed_pending' | 'confirmed_quota' | 'pending' | 'estimated' | 'needs_answers' | 'quota' | 'error';
  reviewDetails?: MealDetailAnswer[];
  confirmation?: MealConfirmation;
  legacyEstimationAuthorized?: true;
  estimate?: MealEstimate;
  answers?: Record<string, string>;
  error?: string;
  errorMessage?: string;
  estimationFailure?: AiFailure;
}

export interface Wallet {
  giftCny: number;
  paidCny: number;
  autoPaidMeals: boolean;
}

export interface PurchaseProduct {
  id: string;
  name: string;
  displayPrice: string;
  creditedCny: number;
}

export type PurchaseOutcome =
  | { status: 'credited'; creditedCny: number }
  | { status: 'pending' }
  | { status: 'cancelled' };

export interface PurchaseCredit {
  transactionId: string;
  creditedCny: number;
  wallet: Wallet;
}

export type PurchaseCatalogItem = { platform: 'ios'; productId: string; creditedCny: number } |
  { platform: 'android'; productId: string; creditedCny: number; priceCny: number; title: string };

export interface WechatPayment {
  appId: string;
  partnerId: string;
  prepayId: string;
  packageValue: string;
  nonceStr: string;
  timeStamp: string;
  sign: string;
}

export interface WechatOrder {
  orderId: string;
  status: 'pending' | 'paid' | 'closed';
  priceCny: number;
  creditedCny: number;
  wallet?: Wallet;
  payment?: WechatPayment;
}

export type AiKind = 'plan' | 'review' | 'nutrition' | 'meal' | 'chat' | 'plan_import';
export type AiTier = 'basic' | 'premium';
export type CoachMode = 'fixed' | 'live' | 'unavailable';

export interface AiResult<T = object> {
  output: T;
  costCny: number;
  wallet: Wallet;
}
