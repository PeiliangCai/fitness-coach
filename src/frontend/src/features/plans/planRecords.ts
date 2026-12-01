import { client } from '../../core/client'
import type { RecordEnvelope } from '../../core/types'
import type { Plan, PlanTemplate, Workout } from '../records/types'
import { schedulePosition } from '../training/workout'

export function activePlan(): RecordEnvelope<Plan> | undefined {
  const active = client.list<Plan>('plan')
    .filter(({ data }) => data.active)
    .sort((a, b) => (b.data.activatedAt ?? '').localeCompare(a.data.activatedAt ?? '') || b.id.localeCompare(a.id))
  return active[0]
}

export async function savePersonalPlan(
  id: string,
  template: PlanTemplate,
  startDate: string,
  today: string,
  activate: boolean,
) {
  const existing = client.get<Plan>('plan', id)?.data
  const position = existing
    ? schedulePosition(id, existing, client.list<Workout>('workout'), today)
    : undefined
  const movesStart = existing ? existing.startDate !== startDate : true
  const cursor = position && !movesStart ? Math.min(position.cursor, template.days.length) : 0
  const scheduledDate = position && !movesStart ? position.scheduledDate : startDate
  const activatedAt = activate && !existing?.active ? new Date().toISOString() : existing?.activatedAt
  const toDeactivate = activate
    ? client.list<Plan>('plan').filter((record) => record.id !== id && record.data.active)
    : []
  await client.saveMany([
    ...toDeactivate.map((record) => ({
      kind: 'plan' as const,
      id: record.id,
      data: { ...record.data, active: false },
    })),
    {
      kind: 'plan',
      id,
      data: {
        ...existing,
        ...template,
        startDate,
        scheduledDate,
        cursor,
        active: activate,
        ...(activatedAt ? { activatedAt } : {}),
      } satisfies Plan,
    },
  ])
}
