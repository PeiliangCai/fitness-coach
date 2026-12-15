import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { ActiveTrainingAlert, SetCompletionReminder, TrainingAlertPreview } from './rest-alert'

export interface AndroidRestReminderStatus {
  channelSettings: boolean
  channelEnabled: boolean
  channelAudible?: boolean
  hasVibrator?: boolean
  soundEnabled: boolean
  vibrationEnabled: boolean
  deviceMode: 'normal' | 'silent' | 'vibrate' | 'dnd' | 'zero-volume'
  mediaMuted?: boolean
  volumeKind?: 'alarm' | 'media'
  volumeMuted?: boolean
}

interface AndroidRestReminderTarget {
  owner: string
  workoutId: string
  stamp: string
  dueAt: number
  exact: boolean
  action?: string
  voiceStartsAt?: number
}

interface AndroidRestReminderPlugin {
  sync(options: { target: AndroidRestReminderTarget | null; fresh: boolean; settleElapsed?: boolean; clearAlert?: boolean }): Promise<void>
  syncPreparationVoice(options: { deadline: number | null }): Promise<void>
  completeSet(options: SetCompletionReminder & { owner: string }): Promise<void>
  preview(): Promise<TrainingAlertPreview & { status?: AndroidRestReminderStatus; alert?: ActiveTrainingAlert | null }>
  getStatus(): Promise<AndroidRestReminderStatus>
  openSettings(options: { channel: boolean }): Promise<void>
  getAlert(): Promise<{ alert: ActiveTrainingAlert | null }>
  stopAlert(options: { id: string }): Promise<{ stopped: boolean }>
  acknowledgeWorkout(options: { owner: string; workoutId: string }): Promise<void>
  addListener(event: 'alertChanged', callback: (event: { alert: ActiveTrainingAlert | null }) => void): Promise<PluginListenerHandle>
}

const plugin = 'FitnessRestReminder'
export const androidRestReminder = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable(plugin)
  ? registerPlugin<AndroidRestReminderPlugin>(plugin) : undefined

// A page update can still run in an APK that only knows about rest deadlines.
type NativePluginHeaders = { PluginHeaders?: readonly { name: string; methods: readonly { name: string }[] }[] }
const methods = (Capacitor as NativePluginHeaders).PluginHeaders?.find(({ name }) => name === plugin)?.methods ?? []
export const androidSetReminders = Boolean(androidRestReminder && methods.some(({ name }) => name === 'completeSet'))
export const androidAlertPreview = Boolean(androidRestReminder && methods.some(({ name }) => name === 'preview'))
export const androidStoppableAlert = Boolean(androidRestReminder && methods.some(({ name }) => name === 'stopAlert'))
export const androidCountdownVoice = Boolean(androidRestReminder && methods.some(({ name }) => name === 'syncPreparationVoice'))
