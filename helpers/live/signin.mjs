#!/usr/bin/env node
/**
 * Signs the QA account in on the real MuulOrigin sign-in page and saves the
 * session (the .muulorigin.com cookies) as a Playwright storage state file.
 *
 *   node automation/helpers/live/signin.mjs <out.json>
 *
 * Runs as its own process on purpose: Playwright Test records every typed value
 * in its traces and HTML report, so typing the password inside a test would put
 * it in both. Here nothing is recorded. Reads CC_LIVE_EMAIL / CC_LIVE_PASSWORD
 * and, for the Security Check box, the testers' key MO_CAPTCHA_TEST_KEY; prints
 * none of them, nor any cookie or token.
 *
 * Every try opens the page afresh and types the key again (a refused try empties
 * the box). Tries wait their turn with every other sign-in on this machine, and a
 * "too many" (429) waits a minute (helpers/live/signinGuard.mjs).
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CODE_BOX, HIDE_CODE_BOX, NO_KEY, captchaTestKey, saysTooMany, signInTurn, tooMany } from './signinGuard.mjs'

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'))
const { chromium } = require('@playwright/test')

const [out] = process.argv.slice(2)
const email = process.env.CC_LIVE_EMAIL
const password = process.env.CC_LIVE_PASSWORD
if (!out || !email || !password) {
  console.error('usage: CC_LIVE_EMAIL=… CC_LIVE_PASSWORD=… [MO_CAPTCHA_TEST_KEY=…] node signin.mjs <out.json>')
  process.exit(2)
}
const key = captchaTestKey()
/** Tries when the site says "too many": the first, then two more, each after a minute. */
const TRIES = 3

const browser = await chromium.launch()
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  let refusedTooMany = false
  page.on('response', (r) => {
    if (r.status() === 429 && new URL(r.url()).hostname.endsWith('muulorigin.com')) refusedTooMany = true
  })

  for (let attempt = 1; ; attempt++) {
    await signInTurn()
    refusedTooMany = false
    await page.goto('https://www.muulorigin.com/signin', { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.getByPlaceholder('you@example.com').fill(email, { timeout: 30_000 })
    await page.locator('input[type="password"]').fill(password)
    if (await page.locator(CODE_BOX).count()) {
      if (!key) throw new Error(NO_KEY)
      // Unreadable and out of form history before the key goes in; any failure is reported without it.
      await page.evaluate(`(${HIDE_CODE_BOX})()`)
      await page.locator(CODE_BOX).fill(key).catch(() => { throw new Error('Could not type the test key into the Security Check box.') })
    }
    await page.getByRole('button', { name: 'Sign In', exact: true }).click()

    // Signed in when the HttpOnly refresh cookie the products share is set.
    const deadline = Date.now() + 45_000
    let outcome = ''
    while (!outcome) {
      if ((await context.cookies()).some((c) => c.name === 'mo_refresh_token' && c.domain.endsWith('muulorigin.com'))) outcome = 'in'
      else if (refusedTooMany || saysTooMany(await page.locator('[role="alert"]').allInnerTexts().catch(() => []))) outcome = 'too many'
      else if (Date.now() > deadline) outcome = 'timed out'
      else await page.waitForTimeout(250)
    }
    if (outcome === 'in') break
    if (outcome === 'too many') {
      tooMany()
      if (attempt < TRIES) continue
      throw new Error(`MuulOrigin refused the sign-in ${TRIES} times for too many tries (429), a minute apart.`)
    }
    const shown = (await page.locator('[role="alert"]').allInnerTexts().catch(() => [])).join(' ').trim()
    // What the page said instead (its visible text holds no typed value, so no credential and no key).
    const said = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 300)
    throw new Error(`MuulOrigin sign-in did not complete${shown ? `: ${shown}` : ''} (at ${new URL(page.url()).pathname}; the page said: ${said})`)
  }
  await context.storageState({ path: out })
  console.log('signed in')
} finally {
  await browser.close()
}
