import type { FeedbackActivity, FeedbackPage } from '../../core/feedback'

export const feedbackPageLabels: Record<FeedbackPage, string> = {
  login: '登录', training: '训练', running: '跑步', plans: '训练计划', meals: '餐食', coach: '教练', account: '我的',
}

export const feedbackActivityLabels: Record<FeedbackActivity, string> = {
  idle: '浏览页面',
  run_recording: '户外跑步',
  run_history: '查看跑步记录',
  training_today: '查看今日训练',
  training_free: '自由训练',
  training_session: '训练进行中',
  training_rest: '组间休息',
  plan_edit: '编辑训练计划',
  exercise_library: '浏览动作库',
  meal_edit: '编辑餐食',
  meal_review: '核对本餐',
  meal_estimate: '估算餐食',
  coach_chat: '教练对话',
  coach_generating: '教练生成中',
  training_draft: '查看训练草案',
  nutrition_draft: '查看营养草案',
  account_settings: '查看账号与设置',
  body_records: '查看身体记录',
  updates: '查看版本与更新',
  reminders: '查看训练提醒',
  login: '登录',
  other: '其他操作',
}

export function feedbackAvailable(development: boolean, flag: string | undefined, dailyUpdates: boolean, api: string): boolean {
  if (flag === 'false') return false
  if (development || flag === 'true' || dailyUpdates) return true
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(api).hostname)
  } catch {
    return false
  }
}

export function feedbackActivityAt(surface?: HTMLElement): string | undefined {
  const marked = [...(surface?.querySelectorAll<HTMLElement>('[data-feedback-activity]') ?? [])].reverse()
  return marked.find((element) => element.getClientRects().length)?.dataset.feedbackActivity
}
