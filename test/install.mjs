// Test the exact files an npm consumer will use, without a global install.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const npm = process.env.npm_execpath
const sdkArchive = process.argv[2]
assert.ok(npm && sdkArchive?.endsWith('.tgz'), 'Use npm run check -- <path-to-the-SDK.tgz>')
const pkg = JSON.parse(readFileSync('package.json'))
mkdirSync('tmp', { recursive: true })
const consumer = mkdtempSync('tmp/consumer-')
const [pack] = JSON.parse(execFileSync(process.execPath, [
  npm, 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', consumer
]))
assert.equal(pack.name, '@trumi/cli')
assert.equal(pack.filename, 'trumi-cli-' + pkg.version + '.tgz')
assert.deepEqual(pack.files.map(file => file.path).sort(), [
  'LICENSE', 'README.md', 'bin/input.mjs', 'bin/trumi.mjs', 'package.json'
])
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')
console.log(consumer, pack.filename, 'sha256', digest(join(consumer, pack.filename)))

copyFileSync(resolve(sdkArchive), join(consumer, 'sdk.tgz'))
writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'cli-consumer', private: true }))
const options = { cwd: consumer, stdio: 'inherit' }
execFileSync(process.execPath, [
  npm, 'install', '--cache', '.npm', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
  './sdk.tgz', './' + pack.filename
], options)

const modules = join(consumer, 'node_modules/@trumi')
const read = name => JSON.parse(readFileSync(join(modules, name, 'package.json')))
const cli = read('cli')
const sdk = read('sdk')
assert.equal(cli.private, true)
assert.equal(cli.license, 'MIT')
assert.equal(cli.bin.trumi, 'bin/trumi.mjs')
assert.equal(cli.version, pkg.version)
assert.equal(sdk.name, '@trumi/sdk')
assert.deepEqual(cli.dependencies, { '@trumi/sdk': sdk.version })
assert.deepEqual(sdk.dependencies ?? {}, {})
assert.ok(!readFileSync(join(consumer, 'package-lock.json'), 'utf8').includes('https://registry.npmjs.org/'))
assert.equal(digest('LICENSE'), digest(join(modules, 'cli', 'LICENSE')))

// Invoke only the local npm shim. No user input passes through a shell.
const version = process.platform === 'win32'
  ? execFileSync(process.env.ComSpec, ['/d', '/c', '.\\node_modules\\.bin\\trumi.cmd --version'], { cwd: consumer })
  : execFileSync('./node_modules/.bin/trumi', ['--version'], { cwd: consumer })
assert.equal(version.toString().trim(), pkg.version)

cpSync('test', join(consumer, 'test'), { recursive: true })
execFileSync(process.execPath, ['--test', 'test/cli.test.mjs', 'test/input.test.mjs'], options)
