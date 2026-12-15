import table from './exercise-catalog.tsv?raw'
import { parseExerciseCatalog } from './exerciseCatalog'

export const bundledExerciseCatalog = parseExerciseCatalog(table)
