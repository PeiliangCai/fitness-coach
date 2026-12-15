import type { CourseSide } from '../../core/types'
import { catalogExerciseNameKey, findCatalogExercise, type CatalogExercise } from '../plans/exerciseCatalog'

export function sideInExerciseName(name: string): CourseSide | undefined {
  if (/左右|两侧|双侧/i.test(name)) return 'both'
  if (/左|\bleft\b/i.test(name)) return 'left'
  if (/右|\bright\b/i.test(name)) return 'right'
}

export function exerciseMatchesSide(exerciseName: string, side?: CourseSide) {
  const shownSide = sideInExerciseName(exerciseName)
  if (side === 'both') return shownSide === 'both' || shownSide === undefined
  return side === undefined || side === shownSide
}

export function workoutExerciseReference(exercises: readonly CatalogExercise[], name: string, catalogId?: string, side?: CourseSide) {
  const namedSide = sideInExerciseName(name)
  if (side && namedSide && side !== namedSide) return undefined
  const selectedSide = side ?? namedSide
  const sameSide = (exercise: CatalogExercise) => exerciseMatchesSide(exercise.name, selectedSide)
  const exact = findCatalogExercise(exercises, name)
  const key = catalogExerciseNameKey(name)
  const hasSearchTerm = (exercise: CatalogExercise) => exercise.searchTerms?.some((term) => catalogExerciseNameKey(term) === key)
  if (catalogId) {
    const entry = exercises.find(({ id }) => id === catalogId)
    if (entry && sameSide(entry) && (findCatalogExercise([entry], name) || hasSearchTerm(entry))) return entry
  }
  if (exact && sameSide(exact)) return exact
  if (selectedSide === 'left' || selectedSide === 'right') {
    const matches = exercises.filter((exercise) => sameSide(exercise) && hasSearchTerm(exercise))
    if (matches.length === 1) return matches[0]
  }
}

export function exerciseReferenceKey(account: string, name: string, side?: CourseSide) {
  return JSON.stringify([account, catalogExerciseNameKey(name), side ?? sideInExerciseName(name) ?? null])
}

const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif']

export async function prepareExercisePhoto(file: File) {
  if (!imageTypes.includes(file.type) || file.size > 15_000_000) {
    throw new Error('请选择 15 MB 以内的 JPG、PNG、WebP 或 AVIF 图片。')
  }
  const source = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = source
    try {
      await image.decode()
    } catch {
      throw new Error('无法打开这张图片，请换一张。')
    }
    const scale = Math.min(1, 1000 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const drawing = canvas.getContext('2d')
    if (!drawing) throw new Error('无法处理这张图片，请换一张。')
    drawing.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((photo) => {
      if (photo) resolve(photo)
      else reject(new Error('无法保存这张图片，请换一张。'))
    }, 'image/webp', .86))
  } finally {
    URL.revokeObjectURL(source)
  }
}
