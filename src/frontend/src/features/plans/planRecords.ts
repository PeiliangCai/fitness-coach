import { client } from '../../core/client'
import type { RecordEnvelope } from '../../core/types'
import type { Plan, PlanTemplate, Workout } from '../records/types'
import { planEditProgress, planRounds } from './planSchedule'

export function activePlans(): RecordEnvelope<Plan>[] {
  return client.list<Plan>('plan')
    .filter(({ data }) => data.active)
    .sort((a, b) => (b.data.activatedAt ?? '').localeCompare(a.data.activatedAt ?? '') || b.id.localeCompare(a.id))
}

export async function savePersonalPlan(
  id: string,
  template: PlanTemplate,
  startDate: string,
  today: string,
  activate: boolean,
  expected?: { userId: string; resetGeneration: number },
) {
  const existing = client.get<Plan>('plan', id)?.data
  const progress = existing
    ? planEditProgress(id, existing, client.list<Workout>('workout'), today)
    : undefined
  const movesStart = existing?.startDate !== startDate
  if (existing && progress && (
    (movesStart && progress.lockStartDate)
    || (progress.lockLength && template.days.length !== existing.days.length)
    || template.days.length * planRounds(template) < progress.used
  )) throw new Error('请保留已经开始的训练安排和轮数。')
  const cursor = !movesStart ? progress?.position.cursor ?? 0 : 0
  const scheduledDate = !movesStart ? progress?.position.scheduledDate ?? startDate : startDate
  const activatedAt = activate && !existing?.active ? new Date().toISOString() : existing?.activatedAt
  await client.saveMany([{
    kind: 'plan',
    id,
    expected: existing,
    data: {
      ...existing,
      ...template,
      repeatCount: template.repeatCount,
      startDate,
      scheduledDate,
      cursor,
      active: activate,
      ...(activatedAt ? { activatedAt } : {}),
    } satisfies Plan,
  }], expected?.userId, expected?.resetGeneration)
}
