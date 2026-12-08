import assert from 'node:assert/strict'
import test from 'node:test'
import { studentCollectionView } from '../src/lib/studentCollectionState.ts'

test('student operational forms receive no cached rows while the collection is loading', () => {
  const cached = [{ _id: 'student-1' }]
  assert.deepEqual(studentCollectionView(cached, true, null), { status: 'loading', records: [] })
})

test('student operational forms receive no cached rows after collection loading fails', () => {
  const cached = [{ _id: 'student-1' }]
  assert.deepEqual(studentCollectionView(cached, false, new Error('denied')), { status: 'error', records: [] })
})

test('a successful empty student collection remains distinguishable from loading or failure', () => {
  assert.deepEqual(studentCollectionView([], false, null), { status: 'ready', records: [] })
})

test('a successfully loaded collection exposes its current rows', () => {
  const records = [{ _id: 'student-1' }]
  const view = studentCollectionView(records, false, null)
  assert.equal(view.status, 'ready')
  assert.equal(view.records, records)
})
