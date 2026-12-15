const secondsToSpeak = [3, 2, 1] as const
const cueGraceMs = 250

export interface VoiceCountdown {
  id: string
  endsAt: number
  beginsAt?: number
}

export function createCountdownVoice(play: (seconds: 1 | 2 | 3, current: () => boolean) => void, stop: () => void) {
  let schedule = ''
  let revision = 0
  let timers: ReturnType<typeof setTimeout>[] = []
  const spoken = new Set<string>()

  return (windows: VoiceCountdown[]) => {
    const key = JSON.stringify(windows)
    if (schedule === key) return
    schedule = key
    const expected = ++revision
    for (const timer of timers) clearTimeout(timer)
    timers = []
    stop()
    for (const { id, endsAt, beginsAt = -Infinity } of windows) {
      if (!Number.isFinite(endsAt)) continue
      for (const seconds of secondsToSpeak) {
        const at = endsAt - seconds * 1_000
        const wait = at - Date.now()
        if (at < beginsAt || wait < -cueGraceMs || wait > 2_147_483_647) continue
        const cue = `${id}|${endsAt}|${seconds}`
        if (spoken.has(cue)) continue
        timers.push(setTimeout(() => {
          const current = () => expected === revision && Date.now() <= at + cueGraceMs
          if (!current()) return
          spoken.add(cue)
          if (spoken.size > 24) spoken.delete(spoken.values().next().value!)
          play(seconds, current)
        }, Math.max(0, wait)))
      }
    }
  }
}
