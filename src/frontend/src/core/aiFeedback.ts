import { ApiError } from './api';
import type { MealData } from './types';

export type AiFailureReason =
  | 'quota' | 'consent' | 'offline' | 'processing' | 'checking' | 'released'
  | 'input' | 'planSize' | 'workout' | 'service' | 'session' | 'unknown';

export interface AiFailure {
  reason: AiFailureReason;
  reference?: string;
}

const reasons: Readonly<Record<string, AiFailureReason | undefined>> = {
  INSUFFICIENT_FUNDS: 'quota',
  AI_CONSENT_REQUIRED: 'consent',
  OFFLINE: 'offline',
  NETWORK_ERROR: 'service',
  AI_TASK_IN_PROGRESS: 'processing',
  AI_USAGE_PENDING: 'checking',
  AI_TASK_RELEASED: 'released',
  AI_OUTPUT_INVALID: 'released',
  AI_OUTPUT_TRUNCATED: 'released',
  INVALID_AI_INPUT: 'input',
  PLAN_REVISION_TOO_LARGE: 'planSize',
  MEAL_CONFIRMATION_REQUIRED: 'input',
  WORKOUT_NOT_FOUND: 'workout',
  AI_NOT_CONFIGURED: 'service',
  AI_PROVIDER_REJECTED: 'service',
  AI_PROVIDER_UNAVAILABLE: 'service',
  MEAL_REVISION_NOT_SYNCED: 'service',
  UNAUTHORIZED: 'session',
  SESSION_CHANGED: 'session',
};

function referenceFrom(value?: string) {
  return value?.match(/（(?:排查号|参考号)：([0-9A-F]{12})）\s*$/)?.[1];
}

export function aiFailure(error: unknown): AiFailure {
  if (!(error instanceof ApiError)) return { reason: 'unknown' };
  const reason = reasons[error.code] ?? (error.status === 402 ? 'quota' : error.status === 401 ? 'session' : 'unknown');
  const reference = referenceFrom(error.message);
  return { reason, ...(reference ? { reference } : {}) };
}

export function aiFailureText({ reason }: AiFailure, context: 'coach' | 'meal'): string {
  const meal = context === 'meal';
  switch (reason) {
    case 'quota': return meal ? '餐食已保存。额度可用后，可继续估算。' : '当前档位的额度不足。可查看余额，或换一个档位。';
    case 'consent': return '请先在「我的」确认数据使用授权，然后重试。';
    case 'offline': return meal ? '餐食已保存。连上网络后可继续估算。' : '消息已保留。连上网络后可重试。';
    case 'processing': return meal ? '这餐仍在估算，请稍后查看。' : '回复仍在处理中，请稍后查看。';
    case 'checking': return meal ? '估算还在确认中。请稍后查询，餐食已保存。' : '这次回复还在确认中。请稍后查询原请求。';
    case 'released': return meal ? '这次估算未完成。原文已保存，可重新估算。' : '这次没有得到完整回复。可重试或修改请求。';
    case 'input': return meal ? '请检查食物名称、份量或备注，再保存估算。' : '请缩短或补充这次的内容，然后重新发送。';
    case 'planSize': return '这份计划超过一次可处理的大小。可在草案中手动调整，或分成较小的计划后导入。';
    case 'workout': return '这条训练记录暂时不可用。请重新选择要复盘的记录。';
    case 'service': return meal ? '暂时无法估算。餐食已保存，请稍后重试。' : '教练暂时无法回复。消息已保留，请稍后重试。';
    case 'session': return '请重新登录后继续。';
    default: return meal ? '暂时没有取到估算结果。餐食已保存，可稍后重试。' : '暂时没有取到回复。消息已保留，可稍后重试。';
  }
}

export function canRestartAiRequest(failure?: AiFailure) {
  return failure?.reason === 'released';
}

export function legacyMealFailure(error?: string): AiFailure {
  // Old records only contain the message. Only start a new revision when the old request was released.
  if (typeof error !== 'string') return { reason: 'unknown' };
  const reference = referenceFrom(error);
  const detail = error?.split(/（(?:排查号|参考号)：/)[0]?.trim().replace(/[。！!]$/, '');
  const released = [
    '模型结果格式不完整，额度已释放',
    '模型达到输出上限，未返回完整结果，额度已释放',
    '用量核对已结束，额度已释放',
    '这次估算未完成。原文已保存，可重新估算',
    '这次没能估算。请打开这餐并重新保存',
    '这次请求已结束。请重新提交',
    '这次未能得到完整结果，可以重试',
  ];
  let reason: AiFailureReason = 'unknown';
  if (released.some((message) => detail?.includes(message))) reason = 'released';
  else if (detail === '这项请求的用量需要核对，请保留原任务'
    || detail === '本次结果还在确认。请稍后重试原请求') reason = 'checking';
  return { reason, ...(reference ? { reference } : {}) };
}

export function mealFailure(meal: MealData): AiFailure {
  if (meal.status === 'quota' || meal.status === 'confirmed_quota') return { reason: 'quota' };
  const known = meal.estimationFailure;
  if (known) {
    const reference = /^[0-9A-F]{12}$/.test(known.reference ?? '') ? known.reference : undefined;
    return { reason: known.reason, reference };
  }
  return legacyMealFailure(meal.error ?? meal.errorMessage);
}
