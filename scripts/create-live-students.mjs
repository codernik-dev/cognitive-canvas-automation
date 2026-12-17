#!/usr/bin/env node
/**
 * Creates student accounts for the live sharing tests, all with one password,
 * the way the app's "Create student" button does: POST /api/iam/users/signup,
 * called as the QA teacher (who must be on a paid plan).
 *
 *   npm run live:students -- "<email with {n}>" <count>          shows what it would create
 *   npm run live:students -- "<email with {n}>" <count> --yes    creates them
 *
 * e.g. "you+ccstudent{n}@gmail.com" 3 -> you+ccstudent1@gmail.com … you+ccstudent3@gmail.com.
 * Use an inbox you own. The accounts are real and permanent (MuulOrigin has no
 * call to delete one), so make them once and reuse them, never one set per run.
 *
 * Reads CC_LIVE_EMAIL / CC_LIVE_PASSWORD (the teacher), CC_LIVE_STUDENT_PASSWORD
 * (the one password every student gets) and MO_CAPTCHA_TEST_KEY (the Security
 * Check test key, used by signin.mjs); prints no password, key, cookie or token.
 * MuulOrigin takes about 5 sign-ins and sign-ups a minute from one address: each
 * one here waits its turn (helpers/live/signinGuard.mjs), and a 429 waits a minute.
 * An email that already has an account is left as it is. Each student is then
 * signed in once (helpers/live/signin.mjs) to prove the password works, and the
 * CC_LIVE_STUDENTS line to set is printed: the students already set, plus the
 * ones that signed in.
 *
 * Not during a live run: signing the teacher in here can sign that run out.
 */
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { signInTurn, tooMany } from '../helpers/live/signinGuard.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(ROOT, 'package.json'))
const { request } = require('@playwright/test')

// As fixtures/live.ts.
const API = 'https://api.muulorigin.com'
const ORIGIN = 'https://cognitivecanvas.muulorigin.com'
const SIGNIN = path.join(ROOT, 'helpers', 'live', 'signin.mjs')

/** MuulOrigin's password rules, as the app's CreateSubUserModal checks them. */
const RULES = [
  ['at least 8 characters', (v) => v.length >= 8],
  ['an uppercase letter', (v) => /[A-Z]/.test(v)],
  ['a lowercase letter', (v) => /[a-z]/.test(v)],
  ['a number', (v) => /\d/.test(v)],
  ['a special character', (v) => /[^A-Za-z0-9\s]/.test(v)],
  ['no spaces', (v) => !/\s/.test(v)],
]

const fail = (message) => {
  console.error(message)
  process.exit(2)
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

const args = process.argv.slice(2)
const yes = args.includes('--yes')
const [template, countArg] = args.filter((a) => a !== '--yes')
const count = Number(countArg)
if (!template?.includes('{n}') || !/^\S+@\S+\.\S+$/.test(template.replace('{n}', '1')) || !Number.isInteger(count) || count < 1 || count > 100) {
  fail('usage: npm run live:students -- "<email with {n}>" <count 1-100> [--yes]\n  e.g. npm run live:students -- "you+ccstudent{n}@gmail.com" 3')
}

const teacher = process.env.CC_LIVE_EMAIL
const password = process.env.CC_LIVE_STUDENT_PASSWORD
if (!teacher || !process.env.CC_LIVE_PASSWORD) fail('Set CC_LIVE_EMAIL and CC_LIVE_PASSWORD (the teacher, on a paid plan) in this terminal.')
if (!password) fail('Set CC_LIVE_STUDENT_PASSWORD (the password every student gets) in this terminal.')
const unmet = RULES.filter(([, ok]) => !ok(password)).map(([rule]) => rule)
if (unmet.length) fail(`CC_LIVE_STUDENT_PASSWORD needs ${unmet.join(', ')} (MuulOrigin's password rules).`)

const emails = Array.from({ length: count }, (_, i) => template.replace('{n}', String(i + 1)))
if (emails.some((e) => e.toLowerCase() === teacher.toLowerCase())) fail('A student email is the teacher\'s own.')

if (!yes) {
  console.log(`Would create ${count} student account(s), each with CC_LIVE_STUDENT_PASSWORD:\n${emails.map((e) => `  ${e}`).join('\n')}`)
  console.log('\nThese are real, permanent MuulOrigin accounts (there is no way to delete one). Run again with --yes to create them.')
  process.exit(0)
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'cc-students-'))

/** What signin.mjs said went wrong (its message holds neither credential). */
const reason = (e) => String(e.stderr ?? '').match(/Error: (.*)/)?.[1] ?? e.message

/**
 * Signs `email` in out of process, so the password stays out of this one's
 * output; returns the session file. A sign-in now and then does not complete:
 * tried three times, as fixtures/live.ts does.
 */
async function signIn(email, pass, name) {
  const file = path.join(tmp, `${name}.json`)
  for (let attempt = 1; ; attempt++) {
    try {
      await promisify(execFile)(process.execPath, [SIGNIN, file], { env: { ...process.env, CC_LIVE_EMAIL: email, CC_LIVE_PASSWORD: pass }, timeout: 360_000 })
      return file
    } catch (e) {
      if (attempt === 3) throw e
      await pause(20_000 * attempt)
    }
  }
}

const outcome = new Map()
let ctx
try {
  console.log('Signing the teacher in…')
  const session = await signIn(teacher, process.env.CC_LIVE_PASSWORD, 'teacher').catch((e) => { throw new Error(`The teacher could not sign in: ${reason(e)}`) })
  ctx = await request.newContext({ storageState: session, extraHTTPHeaders: { Origin: ORIGIN } })
  // The access token the sign-in set (as helpers/live/sharingApi.ts); refreshed only when absent.
  let token = decodeURIComponent((await ctx.storageState()).cookies.find((c) => c.name === 'mo_token' && c.domain.endsWith('muulorigin.com'))?.value ?? '')
  if (!token) {
    const res = await ctx.post(`${API}/api/iam/auth/refresh`, { data: { refreshToken: '' } })
    if (!res.ok()) throw new Error(`The teacher's session refresh answered ${res.status()}.`)
    token = (await res.json()).token
  }

  let stop = ''
  for (const [i, email] of emails.entries()) {
    if (stop) break
    for (let attempt = 1; ; attempt++) {
      await signInTurn()
      const res = await ctx.post(`${API}/api/iam/users/signup`, {
        headers: { Authorization: `Bearer ${token}` },
        data: { email, password, firstName: 'E2E', lastName: `Student ${i + 1}`, product: 'cognitive-canvas', appRole: 'viewer' },
        timeout: 60_000,
      })
      // Too many sign-ups a minute (429): nobody on this machine tries again for a minute (the next turn waits it out).
      if (res.status() === 429 && attempt < 3) {
        tooMany()
        continue
      }
      // The server shedding a burst: waited out, 10 s then 20 s.
      if (res.status() === 503 && attempt < 3) {
        await pause(10_000 * attempt)
        continue
      }
      const said = (await res.json().catch(() => null))?.message
      if (res.ok()) outcome.set(email, 'created')
      else if (res.status() === 409) outcome.set(email, 'already had an account (left as it is)')
      else if (res.status() === 402) stop = 'The teacher is not on a paid plan: only a paid account can create students.'
      else if (res.status() === 401) stop = 'The server did not accept the teacher\'s session (401).'
      else outcome.set(email, `not created: ${res.status()}${said ? ` ${said}` : ''}`)
      break
    }
    console.log(`  ${email}: ${outcome.get(email) ?? 'not created'}`)
  }
  if (stop) console.error(`Stopped: ${stop}`)

  console.log('Signing each student in once, to check the password works…')
  const usable = []
  for (const [i, email] of emails.entries()) {
    const status = outcome.get(email)
    if (!status || status.startsWith('not created')) continue
    try {
      await signIn(email, password, `student-${i + 1}`)
      usable.push(email)
      outcome.set(email, `${status}; signs in`)
    } catch (e) {
      outcome.set(email, `${status}; does NOT sign in with CC_LIVE_STUDENT_PASSWORD: ${reason(e)}`)
    }
  }

  console.log(`\n${emails.map((e) => `  ${e}: ${outcome.get(e) ?? 'not tried'}`).join('\n')}`)
  const set = (process.env.CC_LIVE_STUDENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const all = [...new Set([...set, ...usable])]
  if (usable.length) console.log(`\nSet in this terminal (PowerShell), with the same CC_LIVE_STUDENT_PASSWORD:\n  $env:CC_LIVE_STUDENTS = "${all.join(',')}"`)
  process.exitCode = usable.length === emails.length ? 0 : 1
} catch (e) {
  // Not process.exit: the finally below must still delete the session files.
  console.error(e.message)
  process.exitCode = 2
} finally {
  await ctx?.dispose()
  rmSync(tmp, { recursive: true, force: true })
}
