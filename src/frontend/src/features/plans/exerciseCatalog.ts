export interface CatalogExercise {
  id: string
  area: string
  name: string
  equipment: string
  images?: readonly [string] | readonly [string, string]
  aliases: readonly string[]
  trainingArea?: string
  cues?: string
  searchTerms?: readonly string[]
  poseLabels?: readonly string[]
}

export function parseExerciseCatalog(table: string): CatalogExercise[] {
  const [, ...rows] = table.trim().split(/\r?\n/)
  return rows.map((row) => {
    const [id, area, name, equipment, firstImage, secondImage, aliases, trainingArea, cues, searchTerms, poseLabels] = row.split('\t')
    return {
      id, area, name, equipment,
      images: firstImage ? secondImage ? [firstImage, secondImage] : [firstImage] : undefined,
      aliases: aliases ? aliases.split('、') : [],
      trainingArea: trainingArea || undefined,
      cues: cues || undefined,
      searchTerms: searchTerms ? searchTerms.split('、') : undefined,
      poseLabels: poseLabels ? poseLabels.split('、') : undefined,
    }
  })
}

function normalized(text: string) {
  return text.normalize('NFKC').toLowerCase()
}

export function exerciseNameKey(name: string) {
  return normalized(name).replace(/\s+/g, '')
}

export function catalogExerciseNameKey(name: string) {
  return exerciseNameKey(name).replace(/[()._'’·‐‑–—-]/g, '')
}

export function findCatalogExercise(exercises: readonly CatalogExercise[], name: string, catalogId?: string) {
  if (catalogId) {
    const selected = exercises.find(({ id }) => id === catalogId)
    if (selected) return selected
  }
  const key = catalogExerciseNameKey(name)
  if (!key) return undefined
  return exercises.find((exercise) => catalogExerciseNameKey(exercise.name) === key)
    ?? exercises.find((exercise) => exercise.aliases.some((alias) => catalogExerciseNameKey(alias) === key))
}

export function filterExercises(exercises: readonly CatalogExercise[], area: string, query: string): CatalogExercise[] {
  const terms = normalized(query).split(/\s+/).map(catalogExerciseNameKey).filter(Boolean)
  const matches = exercises.filter((exercise) => {
    if (area && exercise.area !== area && exercise.trainingArea !== area) return false
    if (!terms.length) return true
    const fields = [exercise.name, exercise.equipment, exercise.area, ...exercise.aliases, ...(exercise.searchTerms ?? [])]
    if (exercise.trainingArea === '腹') fields.push('腹部', '腹肌')
    const keys = fields.map(catalogExerciseNameKey)
    return terms.every((term) => keys.some((key) => key.includes(term)))
  })
  const exact = findCatalogExercise(matches, query)
  return exact ? [exact, ...matches.filter((exercise) => exercise !== exact)] : matches
}

export function suggestCatalogExercises(exercises: readonly CatalogExercise[], name: string): CatalogExercise[] {
  const key = catalogExerciseNameKey(name)
  if (key.length < 2 || findCatalogExercise(exercises, name)) return []
  const related = exercises.filter((exercise) => exercise.searchTerms?.some((term) => catalogExerciseNameKey(term) === key))
  return (related.length ? related : filterExercises(exercises, '', name)).slice(0, 8)
}
