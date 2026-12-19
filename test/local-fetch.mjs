// Loaded only by the child processes in cli.test.mjs. The SDK still builds
// and signs its requests. No traffic leaves the process pair.
import { once } from 'node:events'

globalThis.fetch = async (url, init) => {
  const request = new URL(url)
  if (request.origin !== 'https://api.example.invalid' || init.method !== 'POST' ||
      init.redirect !== 'manual' || !init.headers['X-Signature']?.startsWith('sha256=') ||
      init.headers['X-API-Key'] !== 'synthetic-id') throw new Error('Unexpected request')

  const reply = once(process, 'message')
  process.send({
    path: request.pathname,
    test: init.headers['X-Test-Mode'],
    key: init.headers['Idempotency-Key'],
    body: init.body && JSON.parse(init.body)
  })
  const [{ status, body, headers }] = await reply
  return new Response(JSON.stringify(body), { status, headers })
}
