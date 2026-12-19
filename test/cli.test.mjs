import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const executable = fileURLToPath(new URL('../node_modules/@trumi/cli/bin/trumi.mjs', import.meta.url))
const preload = new URL('./local-fetch.mjs', import.meta.url).href
const destination = 'person@example.invalid'
const code = '0' + randomInt(10000, 100000)
const token = randomBytes(32).toString('hex')
const key = 'unique-test-attempt'
const id = 'challenge_1'
const send = ['otp', 'send', '--channel', 'email', '--purpose', 'login']
const verify = ['otp', 'verify', '--id', id, '--stdin']
const binding = ['--tenant', 'test-team', '--client', 'example-app', '--purpose', 'login']
const resend = ['otp', 'resend', '--id', id]
const challenge = {
  challengeId: id, expiresAt: '2030-01-01T00:05:00Z', destination, channel: 'email',
  appliedTtlSec: 300, contextToken: token
}
const proof = {
  challengeId: id, tenantId: 'test-team', apiClientId: 'example-app', purpose: 'login',
  valid: true, status: 'verified', verifiedAt: 1800000000
}
const verified = {
  status: 200, body: { challengeId: id, message: 'Challenge verified successfully', assertionToken: token }
}

async function run(args, replies = [], { input = '', exit = 0, plain = false, env = {} } = {}) {
  const child = fork(executable, plain ? args : [...args, '--json'], {
    execArgv: ['--import', preload],
    silent: true,
    timeout: 15000,
    env: {
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH,
      TRUMI_API_URL: 'https://api.example.invalid',
      TRUMI_API_KEY: 'synthetic-id', TRUMI_API_SECRET: 'synthetic-secret',
      ...env
    }
  })
  let stdout = '', stderr = ''
  const calls = []
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.on('message', call => {
    calls.push(call)
    child.send(replies[calls.length - 1] ?? { status: 500 })
  })
  child.stdin.on('error', err => { if (err.code !== 'EPIPE') throw err })
  const done = once(child, 'close')
  child.stdin.end(input)
  const [status] = await done
  for (const value of [destination, code, token, key, 'synthetic-id', 'synthetic-secret',
    'sha256=', 'sensitive-detail', 'test-team', 'example-app']) {
    assert.ok(!(stdout + stderr).includes(value), 'Protected data in command output')
  }
  assert.equal(status, exit)
  assert.equal(calls.length, replies.length, 'Unexpected request count')
  if (plain) {
    assert.equal(exit === 0 ? stderr : stdout, '')
    return { text: stdout || stderr, calls }
  }
  assert.equal(stderr, '')
  const data = JSON.parse(stdout)
  assert.equal(data.ok, exit === 0)
  return { data, calls }
}

test('Show help and version without credentials', async () => {
  const env = { TRUMI_API_KEY: '' }
  const { text } = await run(['otp', 'send', '--help'], [], { plain: true, env })
  for (const command of ['send', 'verify', 'validate', 'resend', 'cancel']) {
    assert.ok(text.includes('trumi otp ' + command))
  }
  assert.equal((await run(['--version'], [], { env })).data.version, '0.1.0-rc.4')
})

test('Send requests test mode by default, forwards the key and omits the destination', async () => {
  const { data, calls } = await run([...send, '--to', destination, '--idempotency-key', key],
    [{ status: 201, body: challenge }])
  assert.deepEqual(calls, [{
    path: '/v1/challenges/send', test: 'true', key,
    body: { channel: 'email', destination, purpose: 'login', verificationType: 'code' }
  }])
  assert.deepEqual(data, {
    ok: true, operation: 'send', challengeId: id, expiresAt: challenge.expiresAt,
    channel: 'email', cached: false, mode: 'test'
  })
})

test('Accept private destination input, mark cached responses and label live requests', async () => {
  const reply = { status: 201, body: challenge, headers: { 'X-Idempotency-Cached': 'true' } }
  const { text, calls } = await run([...send, '--stdin'], [reply], { input: destination + '\r\n', plain: true })
  assert.equal(calls[0].body.destination, destination)
  assert.match(text, /Test request.*cached/)
  const live = await run([...send, '--stdin', '--live'], [reply], { input: destination })
  assert.equal(live.calls[0].test, undefined)
  assert.equal(live.data.mode, 'live_requested')
})

test('Verify and validate in memory using all four fields of the expected session', async () => {
  const { calls, data } = await run([...verify, '--validate', ...binding],
    [verified, { status: 200, body: proof }], { input: code + '\r\n' })
  assert.deepEqual(calls.map(c => c.path), ['/v1/challenges/verify', '/v1/challenges/validate-assertion'])
  assert.equal(calls[0].body.code, code)
  assert.equal(calls[1].body.assertionToken, token)
  assert.deepEqual(data, { ok: true, operation: 'verify', challengeId: id, validated: true })
})

test('Standalone verify discards the proof and standalone validate reads it privately', async () => {
  const { data } = await run(verify, [verified], { input: code })
  assert.deepEqual(data, { ok: true, operation: 'verify', challengeId: id, outcome: 'verified', validated: false })
  const result = await run(['otp', 'validate', '--id', id, '--stdin', ...binding],
    [{ status: 200, body: proof }], { input: token })
  assert.equal(result.data.validated, true)
  assert.equal(result.calls[0].body.assertionToken, token)
})

test('A previously verified challenge cannot grant access or trigger another request', async () => {
  const { data } = await run([...verify, '--validate', ...binding], [
    { status: 200, body: { challengeId: id, message: 'Challenge already verified' } }
  ], { input: code, exit: 3 })
  assert.equal(data.error.code, 'PREVIOUSLY_VERIFIED')
  assert.ok(!('validated' in data))
})

test('Fail closed on missing proof and session mismatches', async () => {
  const request = [...verify, '--validate', ...binding]
  const missing = { status: 200, body: { ...verified.body, assertionToken: undefined } }
  assert.equal((await run(request, [missing], { input: code, exit: 1 })).data.error.code, 'PROTOCOL')
  for (const field of ['challengeId', 'purpose', 'tenantId', 'apiClientId']) {
    const other = { status: 200, body: { ...proof, [field]: 'different' } }
    assert.equal((await run(request, [verified, other], { input: code, exit: 1 })).data.error.code, 'SESSION')
  }
})

test('Resend, report cooldown and cancel a pending challenge without a request body', async () => {
  const { calls, data } = await run([...resend, '--idempotency-key', key],
    [{ status: 200, body: { ...challenge, resendCount: 1 } }])
  assert.deepEqual(calls, [{ path: '/v1/challenges/' + id + '/resend', key, test: 'true' }])
  assert.equal(data.mode, 'test')
  const cooldown = {
    status: 429,
    headers: { 'Retry-After': '30', 'X-Idempotency-Cached': 'true' },
    body: { error: 'RESEND_COOLDOWN', message: token }
  }
  const error = (await run(resend, [cooldown], { exit: 1 })).data.error
  assert.equal(error.retryAfterSeconds, 30)
  assert.equal(error.cached, true)
  const warning = await run(resend, [cooldown], { exit: 1, plain: true })
  assert.match(warning.text, /30 seconds.*Cached/)
  const result = await run(['otp', 'cancel', '--id', id],
    [{ status: 200, body: { challengeId: id, status: 'CANCELLED', extra: token } }])
  assert.deepEqual(result.calls, [{ path: '/v1/challenges/' + id + '/cancel' }])
  assert.equal(result.data.status, 'CANCELLED')
})

test('Invalid, expired, unknown, uncertain and conflicting requests never retry or leak a body', async () => {
  const input = code + '\n'
  for (const [status, reason, expected] of [
    [401, 'INVALID_CODE', 'INVALID_CODE'], [410, 'CHALLENGE_EXPIRED', 'CHALLENGE_EXPIRED'],
    [403, 'sensitive-detail', 'HTTP'], [202, 'sensitive-detail', 'PENDING'],
    [409, 'sensitive-detail', 'HTTP'], [503, 'CONTRACT_STATUS_UNAVAILABLE', 'CONTRACT_STATUS_UNAVAILABLE']
  ]) {
    const response = { status, body: { error: reason, message: 'sensitive-detail', attemptsLeft: 2 } }
    const { data: { error } } = await run(verify, [response], { input, exit: 1 })
    assert.equal(error.code, expected)
    assert.equal(error.status, status)
    assert.equal(error.attemptsLeft, status === 401 ? 2 : undefined)
  }
})

test('Reject incomplete configuration, secret arguments and contradictory options before sending', async () => {
  for (const request of [
    [...verify, '--code', 'sensitive-detail'], [...verify, '--token', 'sensitive-detail'],
    [...verify, '--id', 'another'], [...verify, '--validate'], [...send, '--test', '--live', '--to', destination],
    [...send, '--to', destination, '--stdin'], [...send, '--to', destination, '--live', '--live'],
    ['otp', 'cancel', '--id', '../invalid'], ['otp', 'cancel', '--id', id, '--live']
  ]) {
    const { data } = await run(request, [], { input: code, exit: 2 })
    assert.ok(['INPUT', 'USAGE'].includes(data.error.code))
  }
  for (const env of [{ TRUMI_API_SECRET: '' }, { TRUMI_API_KEY: '' }, { TRUMI_API_URL: 'http://example.invalid' }]) {
    assert.equal((await run(verify, [], { input: code, env, exit: 2 })).data.error.code, 'CONFIG')
  }
})

test('Read a single bounded secret and reject an implicit pipe', async () => {
  for (const input of ['', code + '\n\n', code + '\nsecond', 'x'.repeat(16385), 'a b']) {
    assert.equal((await run(verify, [], { input, exit: 2 })).data.error.code, 'INPUT')
  }
  const { data } = await run(['otp', 'verify', '--id', id], [], { input: code, exit: 2 })
  assert.equal(data.error.code, 'INPUT')
})
