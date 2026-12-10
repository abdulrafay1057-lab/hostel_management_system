import assert from 'node:assert/strict'
import test from 'node:test'
import { money } from '../src/lib/sample.ts'

test('money formatter displays Pakistani Rupees without changing the numeric amount', () => {
  assert.equal(money(25000), 'Rs. 25,000')
  assert.equal(money(25000.5), 'Rs. 25,000.5')
})
