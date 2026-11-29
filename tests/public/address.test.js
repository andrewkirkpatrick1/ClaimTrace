import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readAddress, investigationAddress, DEMO_ADDRESS } from '../../public/investigation/address.js'
import { readInvestigationId } from '../../src/server/requestValidation.js'

// What the page shows for its address, and each investigation's own address

test('the address says which view to show', () => {
  assert.deepEqual(readAddress(''), { view: 'form' })
  assert.deepEqual(readAddress('?'), { view: 'form' })
  assert.deepEqual(readAddress('?something=else'), { view: 'form' })
  assert.deepEqual(readAddress('?demo'), { view: 'demo' })
  assert.deepEqual(readAddress('?demo=1'), { view: 'demo' })
  assert.deepEqual(readAddress(DEMO_ADDRESS.slice(1)), { view: 'demo' })
  assert.deepEqual(readAddress('?investigation=7'), { view: 'investigation', id: 7 })
  assert.deepEqual(readAddress('?utm_source=mail&investigation=12'), { view: 'investigation', id: 12 })
  // An id wins over ?demo
  assert.deepEqual(readAddress('?demo&investigation=7'), { view: 'investigation', id: 7 })
})

test('an investigation value that can\'t be an id is a bad address, with what it said', () => {
  for (const text of ['', '0', '-7', '07', '7.5', 'seven', ' 7', '1e3', '99999999999999999999']) {
    assert.deepEqual(readAddress(`?investigation=${encodeURIComponent(text)}`), { view: 'badAddress', text }, JSON.stringify(text))
  }
})

test('ids are read by the same rule as the server\'s', () => {
  const texts = ['1', '7', '42', '9007199254740991', '9007199254740992', '0', '-1', '+1', '01', '1.0', '1e3', ' 1', '1 ', 'x', '', '0x10']
  for (const text of texts) {
    const page = readAddress(`?investigation=${encodeURIComponent(text)}`)
    const server = readInvestigationId(text)
    assert.equal(page.view === 'investigation' ? page.id : null, server, JSON.stringify(text))
  }
})

test('an investigation\'s address reads back as that investigation', () => {
  assert.equal(investigationAddress(7), '/?investigation=7')
  assert.deepEqual(readAddress(new URL(investigationAddress(7), 'http://127.0.0.1').search), { view: 'investigation', id: 7 })
})
