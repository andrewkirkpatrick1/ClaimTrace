import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanText } from '../../src/extract/text.js'

test('cleanText collapses spaces, tabs and newlines and trims the ends', () => {
  assert.equal(cleanText('  Hello \n\t  world  \n'), 'Hello world')
})

test('cleanText returns an empty string for whitespace only', () => {
  assert.equal(cleanText(' \n\t '), '')
})
