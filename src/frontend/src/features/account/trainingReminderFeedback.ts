import type { AndroidRestReminderStatus } from '../../platform/android-rest-reminder'
import type { TrainingAlertPreview } from '../../platform/rest-alert'

export function trainingReminderDeviceStatus(status: AndroidRestReminderStatus | null): string {
  if (status?.deviceMode === 'dnd') return '手机处于勿扰模式。关闭勿扰后可再次试听。'
  if (status?.deviceMode === 'silent') return '手机处于静音模式。切换到响铃或震动模式后可再次试听。'
  if (status?.volumeMuted) return status.volumeKind === 'alarm'
    ? '闹钟音量已静音。调高手机的闹钟音量可听到提示音。'
    : '媒体音量已静音。调高媒体音量可听到应用内提示音。'
  if (status?.mediaMuted) return '媒体音量已静音。调高媒体音量可听到应用内提示音。'
  if (status?.deviceMode === 'zero-volume') return '调高手机的通知音量可听到应用内提示音。'
  return ''
}

export function trainingReminderPreviewMessage(
  result: TrainingAlertPreview, status: AndroidRestReminderStatus | null,
): string {
  if (result.unavailable) return '当前版本暂无法试听。可在系统设置中检查声音和震动。'
  if (!status) {
    if (result.sound && result.vibration) return '已触发提示音和震动，请感受手机反馈。'
    if (result.sound) return '已触发提示音。'
    if (result.vibration) return '已向系统请求震动。'
    return '此次试听未触发。请检查设备的声音和震动设置。'
  }

  if (!result.sound && !result.vibration && (status.deviceMode === 'dnd' || status.deviceMode === 'silent')) {
    return trainingReminderDeviceStatus(status)
  }

  const sound = result.sound ? '已启动提示音。' : trainingReminderDeviceStatus(status)
  const vibration = result.vibration ? '已向系统请求震动。若未感到震动，可在手机的「声音与振动」中检查设置。'
    : status.hasVibrator === false ? '此设备未检测到震动马达。' : '此次未能发起震动。请检查手机的「声音与振动」设置。'
  if (sound) return `${sound}${vibration}`

  if (status.mediaMuted === undefined && status.volumeKind === undefined) {
    return result.vibration ? vibration : '此次试听未触发。请检查训练计时通知类别和手机的「声音与振动」设置。'
  }
  return `此次未能播放提示音。请检查音频输出后重试。${vibration}`
}
