export type TrainingPhase = 'main' | 'warmup' | 'cooldown'

const phaseSuffix = '(?:阶段|部分|环节|训练|跟练|动作|组)?'
const warmupLabel = new RegExp(`^(?:(?:训练|运动)前)?(?:全身|上肢|下肢|肩部|背部|胸部|腿部|动态|专项|有氧)*(?:(?:热身|暖身)(?:[与和及]?激活)?|warm[\\s-]?up)${phaseSuffix}$`, 'iu')
const cooldownLabel = new RegExp(`^(?:(?:训练|运动)后)?(?:全身|上肢|下肢|肩部|背部|胸部|腿部|静态|动态)*(?:拉伸(?:[与和及]?放松)?|(?:整理|放松|冷身|收操)(?:拉伸)?|cool[\\s-]?down|stretching)${phaseSuffix}$`, 'iu')
const mainLabel = /^(?:主练|主训练|正式训练|正式组|main (?:training|workout))(?:阶段|部分|环节)?$/iu

function trainingPhaseLabel(label: string): TrainingPhase | undefined {
  const text = label.normalize('NFKC').trim()
  if (warmupLabel.test(text)) return 'warmup'
  if (cooldownLabel.test(text)) return 'cooldown'
  if (mainLabel.test(text)) return 'main'
}

function phaseHeading(title: string) {
  return title.normalize('NFKC').trim().replace(/^\d+[.)、]\s*/u, '')
}

export function markedTrainingExercise(name: string): { name: string; phase: TrainingPhase } | undefined {
  const text = name.normalize('NFKC').trim().replace(/【/gu, '[').replace(/】/gu, ']')
  const prefix = /^(?:\(([^()]+)\)|\[([^\[\]]+)\]|([^:·]+)[:·]|(.+?)\s+[—–-]\s+)\s*(.+)$/u.exec(text)
  if (prefix) {
    const phase = trainingPhaseLabel(prefix[1] ?? prefix[2] ?? prefix[3] ?? prefix[4])
    if (phase) return { name: prefix[5].trim(), phase }
  }
  const suffix = /^(.+?)\s*(?:\(([^()]+)\)|\[([^\[\]]+)\]|·\s*([^·]+)|\s+[—–-]\s+(.+))$/u.exec(text)
  if (suffix) {
    const phase = trainingPhaseLabel(suffix[2] ?? suffix[3] ?? suffix[4] ?? suffix[5])
    if (phase) return { name: suffix[1].trim(), phase }
  }
}

export function trainingPhaseTitle(title: string) {
  const text = phaseHeading(title)
  if (text.split(/[+、/·与和及]/u).some((part) => trainingPhaseLabel(part) === 'main')) return 'main'
  return trainingPhaseLabel(text) ?? markedTrainingExercise(text)?.phase
    ?? trainingPhaseLabel(text.replace(/\s*\([^()]+\)\s*$/u, ''))
}

export function courseSectionTrainingPhase(title: string) {
  const phase = trainingPhaseTitle(title)
  if (phase) return phase

  // Section titles may name the exercise being warmed up or the light preparatory work.
  const text = phaseHeading(title)
  if (/(?:主练|主训练|正式)/u.test(text)) return
  const exerciseWarmup = /^[^+、，,;；与和及]+(?:热身|暖身)(?:组|阶段|部分)?$/u
  if (exerciseWarmup.test(text)) return 'warmup'
  const lightPreparation = /^(.+?)\s*[与和及+]\s*(?:轻重量|轻负荷|空杆|空杠)[^+、，,;；与和及]+$/u.exec(text)
  if (lightPreparation && trainingPhaseLabel(lightPreparation[1]) === 'warmup') return 'warmup'
}

export function progressionTrainingPhase(progression?: string) {
  if (!progression) return
  // An instruction involving warmup is not a phase label for the current exercise.
  return trainingPhaseLabel(progression.normalize('NFKC').trim()
    .replace(/^(?:用途|(?:训练)?阶段|(?:训练)?类型)\s*:\s*/u, '').replace(/[。.!]$/u, ''))
}
