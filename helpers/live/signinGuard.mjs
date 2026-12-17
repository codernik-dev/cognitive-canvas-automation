/**
 * What every real MuulOrigin sign-in in the suite shares (helpers/live/signin.mjs, the MoBrowser
 * fixture, scripts/create-live-students.mjs):
 *
 *   - The Security Check box. MuulOrigin gives testers a test key that the box accepts in place of the
 *     picture's code. It comes from MO_CAPTCHA_TEST_KEY only and is never written to a file, a log or a
 *     report: the box is made unreadable and kept out of form history before the key is typed, so no
 *     screenshot shows it, and no error message repeats it.
 *   - The pace. MuulOrigin lets about 5 sign-ins (and sign-ups) a minute through from one address and
 *     answers 429 past that. Every sign-in on this machine waits for its turn here, GAP_MS after the one
 *     before, in whatever process it runs; after a 429 nobody signs in for TOO_MANY_WAIT_MS. The turn is
 *     kept as a time in a file in the system temp folder (a time, nothing else).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** The Security Check box on every MuulOrigin page that has one (sign-in, sign-up, contact, the sign-in pop-up). */
export const CODE_BOX = 'input[placeholder="CODE"]'

/** At least this long between two sign-ins from this machine: 5 a minute allows 12 s; 15 s leaves room. */
export const GAP_MS = 15_000
/** After the site says "too many" (429): wait a full minute, as MuulOrigin asks. */
export const TOO_MANY_WAIT_MS = 60_000

/** The testers' key, or undefined. Read here and nowhere else in the plain-JS scripts. */
export const captchaTestKey = () => process.env.MO_CAPTCHA_TEST_KEY?.trim() || undefined

/** Said when the page asks for the code and no key is set (it names the variable, never a value). */
export const NO_KEY = 'The MuulOrigin sign-in page asks for the Security Check code: set MO_CAPTCHA_TEST_KEY (the testers\' key) in this terminal.'

/**
 * A page function (for page.evaluate or MoBrowser's eval) that makes every Security Check box on the
 * page unreadable (its text transparent, so a screenshot shows an empty box) and keeps the browser from
 * saving what is typed into it (autocomplete off). With `{ clear: true }` it also empties the boxes,
 * for a screenshot taken after the key was typed. Returns how many boxes there were.
 */
export const HIDE_CODE_BOX = `(opts) => {
  const boxes = [...document.querySelectorAll('input[placeholder="CODE"]')];
  if (!document.getElementById('e2e-hide-code-box')) {
    const style = document.createElement('style');
    style.id = 'e2e-hide-code-box';
    style.textContent = 'input[placeholder="CODE"]{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important}';
    (document.head || document.documentElement).appendChild(style);
  }
  for (const b of boxes) {
    b.setAttribute('autocomplete', 'off');
    if (b.form) b.form.setAttribute('autocomplete', 'off');
    if (opts && opts.clear) b.value = '';
  }
  return boxes.length;
}`

/** True when a page's own text says the site refused for too many tries (MuulOrigin's 429). */
export const saysTooMany = (text) => /too many|try again in a minute|rate limit/i.test(String(text ?? ''))

const TURN_FILE = path.join(os.tmpdir(), 'cognitive-canvas-qa-signin-turn.txt')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nextAllowed = () => {
  try {
    return Number(readFileSync(TURN_FILE, 'utf8')) || 0
  } catch {
    return 0 // no sign-in yet on this machine
  }
}

/** Wait until this machine may sign in again, then take the turn (the next one is GAP_MS later). */
export async function signInTurn() {
  for (let wait = nextAllowed() - Date.now(); wait > 0; wait = nextAllowed() - Date.now()) await sleep(Math.min(wait, 5_000))
  writeFileSync(TURN_FILE, String(Date.now() + GAP_MS))
}

/** The site answered "too many": no sign-in from this machine for a minute (the next signInTurn waits it out). */
export function tooMany() {
  writeFileSync(TURN_FILE, String(Date.now() + TOO_MANY_WAIT_MS))
}
