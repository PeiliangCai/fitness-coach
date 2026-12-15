// Vite bundles the supplied original recording with the app for offline use.
const recordings = import.meta.glob<string>('../../assets/quotes/xiaota.{m4a,mp3,wav}', {
  eager: true,
  import: 'default',
  query: '?url&no-inline',
})
const transcripts = import.meta.glob<string>([
  '../../assets/quotes/xiaota.txt',
  '../../assets/quotes/xiaota-excerpt.txt',
], { eager: true, import: 'default', query: '?raw' })

export interface XiaotaTranscript {
  text: string
  isExcerpt: boolean
}

export const xiaotaVoice = recordings['../../assets/quotes/xiaota.m4a']
  ?? recordings['../../assets/quotes/xiaota.mp3']
  ?? recordings['../../assets/quotes/xiaota.wav']

const fullText = transcripts['../../assets/quotes/xiaota.txt']?.trim()
const text = fullText || transcripts['../../assets/quotes/xiaota-excerpt.txt']?.trim()
export const xiaotaTranscript: XiaotaTranscript | undefined = text ? { text, isExcerpt: !fullText } : undefined
