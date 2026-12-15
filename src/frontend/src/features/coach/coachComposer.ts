import { nextPlanStage, type CoachConversation, type CoachPreferenceStage } from './coachConversation'

export type CoachComposerContext = 'question' | 'planTopic' | CoachPreferenceStage
  | `revision:${'plan' | 'nutrition'}:${string}`

export function coachComposerContext(conversation: CoachConversation): CoachComposerContext {
  const { stage, askInstead, revision, preferences, planIntake } = conversation
  if (revision) return `revision:${revision.part}:${revision.draftId}`
  if (askInstead) return 'question'
  const current = stage === 'planReady' ? nextPlanStage(preferences, planIntake?.ability) : stage
  switch (current) {
    case 'planReady': return 'planNotes'
    case 'planTopic':
    case 'planGoal':
    case 'availability':
    case 'equipment':
    case 'planNotes':
    case 'nutritionGoal':
    case 'mealHabits': return current
    default: return 'question'
  }
}

export function writeCoachComposer(conversation: CoachConversation, value: string, context = coachComposerContext(conversation)) {
  const composerDrafts = { ...conversation.composerDrafts }
  if (value) composerDrafts[context] = value
  else delete composerDrafts[context]
  return { ...conversation, composer: '', composerDrafts: Object.keys(composerDrafts).length ? composerDrafts : undefined }
}

export function restoreCoachComposer(conversation: CoachConversation) {
  if (!conversation.composer) return conversation
  // Older versions could carry this field between topics, so recover it as a free-form question.
  return writeCoachComposer(conversation, conversation.composerDrafts?.question ?? conversation.composer, 'question')
}
