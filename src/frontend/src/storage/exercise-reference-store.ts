import { openDB, type DBSchema, type IDBPDatabase } from 'idb'

export type SavedExerciseReference = { kind: 'photo'; photo: Blob } | { kind: 'catalog'; id: string }

interface ExerciseReferenceDatabase extends DBSchema {
  references: { key: string; value: SavedExerciseReference }
}

let database: Promise<IDBPDatabase<ExerciseReferenceDatabase>> | undefined

function references() {
  database ??= openDB<ExerciseReferenceDatabase>('fitness-coach-exercise-references-v1', 1, {
    upgrade(db) { db.createObjectStore('references') },
    terminated() { database = undefined },
  }).catch((error: unknown) => {
    database = undefined
    throw error
  })
  return database
}

export async function getExerciseReference(key: string) {
  return (await references()).get('references', key)
}

export async function saveExerciseReference(key: string, reference?: SavedExerciseReference) {
  const db = await references()
  if (reference) await db.put('references', reference, key)
  else await db.delete('references', key)
}
