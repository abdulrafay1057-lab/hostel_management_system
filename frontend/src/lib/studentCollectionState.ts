export type StudentCollectionView<T> =
  | { status: 'loading'; records: T[] }
  | { status: 'error'; records: T[] }
  | { status: 'ready'; records: T[] }

export function studentCollectionView<T>(records: T[], loading: boolean, error: unknown): StudentCollectionView<T> {
  if (loading) return { status: 'loading', records: [] }
  if (error) return { status: 'error', records: [] }
  return { status: 'ready', records }
}
