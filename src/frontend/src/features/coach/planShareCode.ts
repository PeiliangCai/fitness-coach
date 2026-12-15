const codePattern = /(?:^|[^A-Za-z0-9_-])([2-9A-HJ-NP-Za-hj-np-z]{10})(?=$|[^A-Za-z0-9_-])/g
const standalone = /^[2-9A-HJ-NP-Za-hj-np-z]{10}$/
const shareContext = /修身录|训练搭档|分享码|计划码|训练码|训练计划|健身计划|\bshare code\b/i
const chatContext = /计划|分享码|训练码|课表|修身录|导入/u
const adjustmentContext = /修改|(?:请|想|帮我)(?:帮我)?(?:调整|优化)|(?:调整|优化)(?:这份|这个|原|一下|[这该]|训练)?(?:计划|课表)|换[成掉为]|改[成为]|增加|添加|删除|移除|延长|缩短|(?:加|减)[一二两三四五六七八九十\d]+(?:组|次|分钟)/u
const codeLabel = /(?:分享码|计划码|训练码|share code)(?:\s*(?:是|为))?[\s=:【〔「("'‘“‘]*$/i
const linksAndMail = /(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|www\.)[^\s，。！？；（）、]+|[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+|[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:[/?#][^\s，。！？；（）、]*)?/g
const maxCopiedText = 4096

export interface PlanClipboardResult {
  code?: string
  ambiguous?: boolean
  blocked?: boolean
  checked?: boolean
}

// The native bridges use the same alphabet, context and link exclusions.
export function identifyPlanShare(text: string, explicit = false): PlanClipboardResult {
  if (text.length > maxCopiedText) return {}
  const normalized = text.normalize('NFKC').trim()
  if (standalone.test(normalized)) return { code: normalized.toUpperCase() }
  const content = normalized.replace(linksAndMail, ' ')
  if (!shareContext.test(content) && !(explicit && chatContext.test(content))) return {}
  const codes = new Set(Array.from(content.matchAll(codePattern)).flatMap((match) => {
    const candidate = match[1]
    const uppercase = candidate.toUpperCase()
    const before = content.slice(0, match.index + match[0].length - candidate.length)
    return /[2-9]/.test(candidate) || candidate === uppercase || codeLabel.test(before) ? [uppercase] : []
  }))
  if (codes.size > 1) return { ambiguous: true }
  const [code] = codes
  return code ? { code } : {}
}

export function planEditTextAlongsideCode(text: string, code: string) {
  const normalized = text.normalize('NFKC')
  if (!adjustmentContext.test(normalized)) return ''
  return normalized.replace(codePattern, (whole, candidate: string) =>
    candidate.toUpperCase() === code ? whole.slice(0, whole.length - candidate.length) : whole,
  ).trim()
}
