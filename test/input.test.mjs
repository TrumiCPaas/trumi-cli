import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { readSecret } from '../node_modules/@trumi/cli/bin/input.mjs'

function terminal(wasRaw = false) {
  const input = new PassThrough()
  const modes = []
  let printed = ''
  input.isTTY = true
  input.isRaw = wasRaw
  input.setRawMode = mode => {
    input.isRaw = mode
    modes.push(mode)
  }
  const output = {
    write(text) {
      if (text !== '\n') assert.equal(input.isRaw, true)
      printed += text
    }
  }
  function check() {
    assert.equal(printed, 'Code (hidden) \n')
    assert.deepEqual(modes, [true, wasRaw])
    assert.equal(input.isPaused(), true)
  }
  return { input, output, check }
}

test('The terminal prompt hides input and preserves leading zeroes and backspaces', async () => {
  const { input, output, check } = terminal()
  const answer = readSecret('Code', false, input, output)
  input.write('01X\x7f')
  input.write('2345\r')
  assert.equal(await answer, '012345')
  check()
})

for (const [reason, suffix] of [['Ctrl+C', '\x03'], ['Ctrl+D', '\x04'], ['EOF', ''], ['overflow', 'x'.repeat(16385)]]) {
  test('Restore terminal mode on ' + reason, async () => {
    const { input, output, check } = terminal()
    const answer = readSecret('Code', false, input, output)
    input.end('synthetic' + suffix)
    await assert.rejects(answer)
    check()
  })
}

test('Restore a pre-existing raw terminal and reject interactive --stdin', async () => {
  const { input, output, check } = terminal(true)
  await assert.rejects(readSecret('Code', true, input, output))
  const answer = readSecret('Code', false, input, output)
  input.write('value\n')
  assert.equal(await answer, 'value')
  check()
})
