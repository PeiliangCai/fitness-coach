const twoDigits = (value: number) => String(value).padStart(2, '0')

export function localDate(date = new Date()): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`
}

function fromLocalDate(date: string): Date {
  return new Date(`${date}T12:00:00`)
}

export function moveDate(date: string, days: number): string {
  const result = fromLocalDate(date)
  result.setDate(result.getDate() + days)
  return localDate(result)
}

export function displayDate(date: string, includeWeekday = false): string {
  const parsed = fromLocalDate(date)
  if (Number.isNaN(parsed.getTime())) return '选择日期'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    ...(includeWeekday ? { weekday: 'short' as const } : {}),
  }).format(parsed)
}

export function formatClock(seconds: number): string {
  return `${twoDigits(Math.floor(seconds / 60))}:${twoDigits(seconds % 60)}`
}

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const spareSeconds = seconds % 60
  return minutes > 0 ? `${minutes} 分 ${spareSeconds} 秒` : `${spareSeconds} 秒`
}
