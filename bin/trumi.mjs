#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Trumi, TrumiError } from '@trumi/sdk'
import { readSecret } from './input.mjs'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const args = process.argv.slice(2)
const json = args.includes('--json')
const help = [
  'Trumi CLI ' + version + ' · one-time passwords',
  '',
  '  trumi otp send --channel CHANNEL --to DESTINATION --purpose PURPOSE',
  '  trumi otp verify --id ID [--stdin] [--validate --tenant TENANT --client CLIENT --purpose PURPOSE]',
  '  trumi otp validate --id ID --tenant TENANT --client CLIENT --purpose PURPOSE [--stdin]',
  '  trumi otp resend --id ID',
  '  trumi otp cancel --id ID',
  '',
  'Use --json for machine-readable output, --help for this guide, or --version.',
  'Set TRUMI_API_URL (HTTPS origin), TRUMI_API_KEY and TRUMI_API_SECRET in the environment.',
  'Send via email, sms or whatsapp. Replace --to DESTINATION with --stdin for private input.',
  'Send and resend use --test by default. Use --live only with permission for real delivery.',
  'Both accept --idempotency-key KEY. The original challenge determines resend behavior.',
  'Verify and cancel act on the supplied challenge. Use an isolated test account.',
  'Enter codes and assertions at the hidden prompt or pipe one line with --stdin.',
  'Use verify --validate to check the assertion in memory. The CLI never prints it.'
].join('\n')

class CliError extends Error {
  constructor(code, message, exit = 2) {
    super(message)
    this.code = code
    this.exit = exit
  }
}

const binding = ['tenant', 'client', 'purpose']
const required = {
  send: ['channel', 'purpose'],
  verify: ['id'],
  validate: ['id', ...binding],
  resend: ['id'],
  cancel: ['id']
}

function parse() {
  const [group, command, ...tail] = args
  const invalid = () => { throw new CliError('USAGE', 'Check the command and options with trumi --help.') }
  if (group !== 'otp' || !Object.hasOwn(required, command)) invalid()
  const options = Object.create(null)
  const need = [...required[command]]
  const flag = { type: 'boolean' }
  const value = { type: 'string' }
  options.json = flag
  if (command === 'send' || command === 'resend') {
    options.test = options.live = flag
    options['idempotency-key'] = value
  }
  if (command === 'send') options.to = value
  if (['send', 'verify', 'validate'].includes(command)) options.stdin = flag
  if (command === 'verify' && tail.includes('--validate')) {
    options.validate = flag
    need.push(...binding)
  }
  for (const key of need) options[key] = value

  let parsed
  try {
    parsed = parseArgs({ args: tail, options, tokens: true })
  } catch {
    // Parser errors may quote the supplied value.
    invalid()
  }
  const { tokens, values } = parsed
  if (tokens.length !== Object.keys(values).length) invalid()
  if (need.some(key => !values[key]) || (values.live && values.test)) invalid()
  if (command === 'send' && Boolean(values.to) === Boolean(values.stdin)) invalid()
  for (const text of Object.values(values)) {
    if (typeof text === 'string' && (!text || text.trim() !== text || /[\x00-\x1f\x7f]/.test(text))) invalid()
  }
  return { command, values }
}

async function secret(label, pipe) {
  try {
    return await readSecret(label, pipe)
  } catch {
    throw new CliError('INPUT', 'Enter one value at the hidden prompt or pipe one line with --stdin.')
  }
}

function render(object, text) {
  console.log(json ? JSON.stringify(object) : text)
}

async function main() {
  const options = args.filter(arg => arg !== '--json')
  if (options.length === 1 && options[0] === '--version') return render({ ok: true, version }, version)
  if (!options.length || options.includes('--help') || options.includes('-h')) {
    return render({ ok: true, help }, help)
  }

  const { command, values: v } = parse()
  const { otp } = new Trumi({
    baseUrl: process.env.TRUMI_API_URL,
    apiKey: process.env.TRUMI_API_KEY,
    apiSecret: process.env.TRUMI_API_SECRET
  })
  const result = { ok: true, operation: command }
  const challenge = { challengeId: v.id }

  if (command === 'send' || command === 'resend') {
    const delivery = { testMode: !v.live, idempotencyKey: v['idempotency-key'] }
    const data = command === 'send'
      ? await otp.send({
          channel: v.channel,
          destination: v.to ?? await secret('Destination', true),
          purpose: v.purpose
        }, delivery)
      : await otp.resend(challenge, delivery)
    // Never forward the complete response. The destination may be in cleartext.
    const { challengeId, channel, expiresAt, cached } = data
    const mode = v.live ? 'live_requested' : 'test'
    const label = v.live ? 'Live request' : 'Test request'
    return render({ ...result, challengeId, channel, expiresAt, cached, mode },
      label + ' · ' + challengeId + ' · expires ' + expiresAt + (cached ? ' (cached)' : ''))
  }
  if (command === 'cancel') {
    const { challengeId, status } = await otp.cancel(challenge)
    return render({ ...result, challengeId, status }, 'Challenge cancelled · ' + challengeId)
  }

  let assertionToken
  if (command === 'verify') {
    const code = await secret('Code', v.stdin)
    const data = await otp.verify({ ...challenge, code })
    if (data.outcome !== 'verified') {
      throw new CliError('PREVIOUSLY_VERIFIED', 'Already verified. No new assertion was issued.', 3)
    }
    if (!v.validate) {
      return render({ ...result, ...challenge, outcome: 'verified', validated: false },
        'Code verified. The assertion was discarded without validation.')
    }
    assertionToken = data.assertionToken
  } else {
    assertionToken = await secret('Assertion', v.stdin)
  }
  const session = { ...challenge, tenantId: v.tenant, apiClientId: v.client, purpose: v.purpose }
  await otp.validate({ assertionToken }, session)
  render({ ...result, ...challenge, validated: true }, 'Assertion matches the session · ' + v.id)
}

main().catch(cause => {
  const sdk = cause instanceof TrumiError
  const local = cause instanceof CliError
  const code = sdk || local ? cause.code : 'UNEXPECTED'
  const guidance = {
    INVALID_CODE: 'Invalid code. Check the attempts remaining before trying again.',
    CHALLENGE_EXPIRED: 'The challenge expired. Start a new challenge.',
    RESEND_COOLDOWN: 'Wait before requesting another code.',
    OTP_PUBLISH_UNCONFIRMED: 'Check the outcome before requesting another code.',
    CONFIG: 'Set TRUMI_API_URL to an HTTPS origin and supply TRUMI_API_KEY and TRUMI_API_SECRET.'
  }
  const message = guidance[code] ?? (sdk || local ? cause.message : 'Unable to complete the operation.')
  const error = { code, message }
  if (sdk) {
    const { status, cached, attemptsLeft, retryAfterSeconds } = cause
    Object.assign(error, { status, cached, attemptsLeft, retryAfterSeconds })
  }
  if (json) console.log(JSON.stringify({ ok: false, error }))
  else {
    const details = [
      error.status === undefined ? '' : 'HTTP ' + error.status + '.',
      message,
      error.attemptsLeft === undefined ? '' : 'Attempts remaining ' + error.attemptsLeft + '.',
      error.retryAfterSeconds === undefined ? '' : 'Wait ' + error.retryAfterSeconds + ' seconds.',
      error.cached ? 'Cached response. Timing may be stale.' : ''
    ]
    console.error(details.filter(Boolean).join(' '))
  }
  process.exitCode = local ? cause.exit : sdk && ['config', 'input'].includes(cause.kind) ? 2 : 1
})
