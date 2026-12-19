# Trumi CLI

Use `trumi` to test one-time password (OTP) flows from your terminal or a script. The [Node.js SDK](https://github.com/TrumiCPaas/trumi-node) signs the requests and checks that an assertion belongs to the expected session.

**Release candidate 0.1.0-rc.4** is available from source. Publication on npm is pending.

## Try the CLI without an account

Use Node.js 22 or 24 and npm. Start with sibling checkouts named `trumi-node` and `trumi-cli`. In a fresh SDK checkout, build the [matching SDK revision](https://github.com/TrumiCPaas/trumi-node/commit/cc25aaf600a0f18a3261257ac64442ccbb8a1a84).

```sh
cd trumi-node
git checkout --detach cc25aaf600a0f18a3261257ac64442ccbb8a1a84
npm ci --ignore-scripts
npm pack --offline

cd ../trumi-cli
npm run check -- ../trumi-node/trumi-sdk-0.1.0-rc.4.tgz
```

The check packs the CLI, installs both archives offline in a clean project and runs all five operations against simulated responses. The tests use synthetic data and never send messages.

To try the executable, start from the CLI checkout and install both archives in an empty directory.

```sh
npm pack --ignore-scripts --offline
mkdir tmp/try-cli
cd tmp/try-cli
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ../../../trumi-node/trumi-sdk-0.1.0-rc.4.tgz ../../trumi-cli-0.1.0-rc.4.tgz
node ./node_modules/@trumi/cli/bin/trumi.mjs --version
node ./node_modules/@trumi/cli/bin/trumi.mjs --help
```

Expect `0.1.0-rc.4`. The rest of this guide uses `trumi` as shorthand for the local executable. In a shell, use `./node_modules/.bin/trumi` on Linux or `.\node_modules\.bin\trumi.cmd` in PowerShell. This avoids accidentally running a different global tool.

## Connect to an authorized test account

The following commands make API requests. Use an isolated account and load these variables into the process through your secret manager.

| Variable | Value |
| --- | --- |
| `TRUMI_API_URL` | Authorized HTTPS origin without a path, query or fragment. The SDK adds `/v1`. |
| `TRUMI_API_KEY` | API key for the account |
| `TRUMI_API_SECRET` | Signing secret for that key |

Keep credentials, codes, tokens and personal data out of shell history and process arguments. The sample address below is fictional. For a private destination, replace `--to person@example.invalid` with `--stdin` and pipe one line from a trusted process. Keep the purpose and identifiers free of personal information.

### Create a challenge

```sh
trumi otp send --channel email --to person@example.invalid --purpose login --test --json
```

Use `email`, `sms` or `whatsapp` according to your account. Phone numbers must start with `+` followed by 8 to 15 digits. Save the returned `challengeId` and `expiresAt`. For example, a successful response looks like this.

```json
{"ok":true,"operation":"send","challengeId":"example_1","channel":"email","expiresAt":"2030-01-01T00:05:00Z","cached":false,"mode":"test"}
```

Send and resend request test mode by default. Test mode skips delivery and the API never returns the code. There is no universal test code. Use the local checks above to exercise the entire flow. Only use `--live` with explicit authorization for real delivery. `live_requested` records a request for delivery. Account settings may still enforce test mode.

### Verify and validate in memory

Use a challenge for which you have a code through an authorized channel. Replace `ID`, `TENANT`, `CLIENT` and the purpose with the expected values saved by your application.

```sh
trumi otp verify --id ID --validate --tenant TENANT --client CLIENT --purpose login --json
```

Enter the code at the hidden prompt. The CLI takes the new assertion directly to validation and checks the challenge, tenant, API client and purpose. Only a successful result with `validated: true` confirms the session. A previous verification can return HTTP 200 without a new assertion. This returns exit code 3 and stops before validation.

You can also run the operations separately.

```sh
trumi otp verify --id ID
trumi otp validate --id ID --tenant TENANT --client CLIENT --purpose login
```

Standalone `verify` consumes the attempt, discards any new assertion and returns `validated: false`. Standalone `validate` requires an assertion you already hold securely. The CLI never prints or saves the assertion. For non-interactive use, add `--stdin` to either command, pipe a single code or assertion line from a trusted process and close the pipe. Preserve leading zeroes. Never retry a code automatically.

### Resend or cancel

Use separate pending challenges for these examples.

```sh
trumi otp resend --id SECOND_ID --test
trumi otp cancel --id THIRD_ID
```

Resending keeps the original mode. A test resend on a live challenge returns HTTP 404. Observe the cooldown and save the updated expiration time. Verification and cancellation act on the supplied challenge and can change its state even if you previously used test mode for another command.

Supply `--idempotency-key KEY` on send or resend to identify one attempt. Use an opaque key and reuse it only for the same challenge, payload and mode. A cached response can contain stale timing information. On HTTP 202, a timeout or an uncertain delivery outcome, keep the key and check the operation status before proceeding. On HTTP 409, review the challenge and the previous use of the key.

## Automate a check

Add `--json` for one JSON object on standard output. The result includes `ok` and either the operation's fields or an `error` object with `code` and `message`. Check the process exit code and use the structured fields for decisions. A terminal prompt, if needed, goes to standard error.

| Exit | Meaning |
| --- | --- |
| 0 | Command completed. For a session, also require `validated: true`. |
| 1 | API, transport or session error. Check `error.status` when present. |
| 2 | Invalid arguments, input or configuration. |
| 3 | `PREVIOUSLY_VERIFIED`. No new assertion was issued. |

For `INVALID_CODE`, check `error.attemptsLeft`. On HTTP 410, start a new challenge. On HTTP 429, observe `error.retryAfterSeconds` when present. If `error.cached` is true, the original wait may be stale. Check the current state before another attempt.

[API specification](https://github.com/TrumiCPaas/trumi-openapi) · [Examples](https://github.com/TrumiCPaas/trumi-examples) · [Contributing](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md) · [MIT license](LICENSE)
