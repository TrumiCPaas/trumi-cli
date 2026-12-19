// Codes and assertions never travel in argv. Preserve leading zeroes.
const limit = 16384

function checked(text) {
  if (!text || text.length > limit || /[\s\x00-\x1f\x7f\ufffd]/u.test(text)) {
    throw new Error('Invalid input')
  }
  return text
}

export async function readSecret(label, pipe, input = process.stdin, output = process.stderr) {
  if (pipe) {
    if (input.isTTY) throw new Error('Expected a pipe')
    input.setEncoding('utf8')
    let line = ''
    for await (const chunk of input) {
      line += chunk
      if (line.length > limit + 2) throw new Error('Input too long')
    }
    return checked(line.replace(/\r?\n$/, ''))
  }

  if (!input.isTTY || typeof input.setRawMode !== 'function') throw new Error('Expected a terminal')
  const wasRaw = input.isRaw
  input.setRawMode(true)
  try {
    if (!input.isRaw) throw new Error('Cannot hide input')
    input.setEncoding('utf8')
    output.write(label + ' (hidden) ')
    let value = ''
    for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      for (const c of chunk) {
        if (c === '\n' || c === '\r') return checked(value)
        if (c === '\x7f' || c === '\b') value = value.slice(0, -1)
        else if (c < ' ') throw new Error('Cancelled')
        else value += c
        if (value.length > limit) throw new Error('Input too long')
      }
    }
    throw new Error('Incomplete input')
  } finally {
    input.pause()
    input.setRawMode(wasRaw)
    output.write('\n')
  }
}
