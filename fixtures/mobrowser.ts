/**
 * `test` for LIVE tests in the real MoBrowser (tests/live/*.mobrowser.live.spec.ts).
 *
 * The browser is MoBrowser itself, driven over WebDriver BiDi
 * (helpers/mobrowser/bidi.ts) with real pointer and key input. It runs on a
 * DEDICATED test profile, never the user's own:
 *   CC_MOBROWSER_PROFILE, default %LOCALAPPDATA%\cognitive-canvas-qa\mobrowser-profile
 * That profile holds only what the QA owner connected to it once with
 * `npm run mobrowser:setup`: the test GitHub repository and the test folder.
 *
 * The build under test is served at the app's real address inside MoBrowser
 * (network interception), signed in with the QA account (CC_LIVE_EMAIL /
 * CC_LIVE_PASSWORD), so the real plan service unlocks GitHub and folder backup
 * and MoBrowser's real host bridge does the pushing, listing and reading.
 *
 * Safety: skipped when the user's own MoBrowser is running (two instances must
 * never share a session), when MoBrowser is not installed, or without the QA
 * account. Each test starts from an empty app (its site data cleared) and
 * cloud auto-sync is kept off, so nothing is uploaded to Muul Cloud.
 */
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test as base, expect } from '@playwright/test'
import { MoBrowser, MOBROWSER_EXE, find, profileLocked, userProfiles } from '../helpers/mobrowser/bidi.js'
import { ENV, DIST_DIR } from '../config/env.js'
import { LIVE_ORIGIN } from './live.js'
import { CODE_BOX, HIDE_CODE_BOX, NO_KEY, captchaTestKey, signInTurn, tooMany } from '../helpers/live/signinGuard.mjs'

export const MO_PROFILE = process.env.CC_MOBROWSER_PROFILE ?? path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'cognitive-canvas-qa', 'mobrowser-profile')
/** The only folder the folder-backup tests may write into (the QA owner adds it in the test profile). */
export const MO_TEST_FOLDER = process.env.CC_MOBROWSER_TEST_FOLDER ?? path.join(os.homedir(), 'Downloads', 'automation-backup')
/** The only repository the GitHub tests may push to, as owner/name. */
export const MO_TEST_REPO = process.env.CC_MOBROWSER_TEST_REPO ?? 'ShivangiYadav2005/backup'
const DIST = DIST_DIR
const APP_DB = 'cognitive-canvas'

/** The user's own MoBrowser is open when any of their profiles is locked. */
const userMoBrowserRunning = () => userProfiles().some(profileLocked)

export interface VaultEntry { id: string; name?: string; label?: string; owner?: string; repository?: string; repo?: string; branch?: string; path?: string }

/** The app inside MoBrowser, driven like a person would. */
export class MoApp {
  /** `note` records something worth knowing on the test (shown with its result). */
  constructor(readonly mo: MoBrowser, private readonly note: (text: string) => void = () => {}) {}

  /**
   * Real MuulOrigin sign-in in MoBrowser (skipped when this profile already holds a session). The Security
   * Check box gets the testers' key (MO_CAPTCHA_TEST_KEY) on every try, after the box is made unreadable and
   * kept out of form history; tries wait their turn with every other sign-in on this machine, and a "too
   * many" waits a minute (helpers/live/signinGuard.mjs).
   */
  async signIn() {
    // The session is the shared refresh cookie; the sign-in page shows its form before it checks it, so ask the browser.
    if ((await this.mo.cookieNames('muulorigin.com')).includes('mo_refresh_token')) return
    for (let attempt = 1; ; attempt++) {
      await signInTurn()
      await this.mo.goto('https://www.muulorigin.com/signin')
      // Act only on a settled page: redirected away (a session after all), or the form shown for 3 s running.
      let formFor = 0
      for (const deadline = Date.now() + 45_000; ; ) {
        const s = await this.mo.eval<string>(`() => !/signin/.test(location.pathname) ? 'away' : (document.querySelector('form input[type="password"]') ? 'form' : 'wait')`)
        if (s === 'away') return
        formFor = s === 'form' ? formFor + 1 : 0
        if (formFor >= 12) break
        if (Date.now() > deadline) throw new Error('the MuulOrigin sign-in page did not settle')
        await new Promise((r) => setTimeout(r, 250))
      }
      await this.mo.click(find.placeholder, 'you@example.com', 'the email field')
      await this.mo.type(ENV.liveEmail!)
      await this.mo.click(find.selector, 'input[type="password"]', 'the password field')
      await this.mo.type(ENV.livePassword!)
      if (await this.mo.eval<number>(HIDE_CODE_BOX)) {
        const key = captchaTestKey()
        if (!key) throw new Error(NO_KEY)
        await this.mo.click(find.selector, CODE_BOX, 'the Security Check box')
        await this.mo.type(key)
      }
      // The form's own submit button (the page header also has a "Sign In" link).
      await this.mo.click(find.selector, 'form button[type="submit"]', 'the form\'s Sign In button')
      const outcome = await this.mo.waitFor<string>(
        `() => localStorage.getItem('mo_token') ? 'in' : /too many|try again in a minute|rate limit/i.test(document.body.innerText) ? 'too many' : null`,
        undefined, 60_000, 'the MuulOrigin session')
      // The box is emptied either way, so a later screenshot of this page cannot hold the key.
      await this.mo.eval(HIDE_CODE_BOX, { clear: true }).catch(() => undefined) // the page may have navigated away: then there is no box
      if (outcome === 'in') return
      tooMany()
      if (attempt === 3) throw new Error('MuulOrigin refused the sign-in 3 times for too many tries (429), a minute apart.')
      this.note(`MuulOrigin said too many sign-ins (try ${attempt}); waited a minute and tried again`)
    }
  }

  /** Open the app at its real address with nothing stored for it, cloud auto-sync off. */
  async openFresh() {
    await this.mo.goto(`${LIVE_ORIGIN}/`)
    await this.mo.eval(`async () => {
      for (const d of await indexedDB.databases()) await new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = () => r(null) });
      sessionStorage.clear();
      for (const k of Object.keys(localStorage)) if (!/^mo_/.test(k)) localStorage.removeItem(k);
      localStorage.setItem('cc2_cloud_sync_v1', JSON.stringify({ enabled: false, noticeShownFor: [] }));
    }`)
    await this.mo.goto(`${LIVE_ORIGIN}/`)
  }

  /**
   * Tap `pin` on the on-screen keypad, as a person does, checking that each digit lands.
   *
   * A person clicks into a window before using it; the test MoBrowser never has the system's focus. There, an
   * input on the PIN screen was now and then not taken, a typed key and a tap alike (2026-11-09: 1 of 6 dots
   * missing after tapping, none after typing all 6 at once, a probe's first key lost while later ones landed,
   * and once a first tap that filled nothing for 5 s), while the same steps passed in other runs and on 4 Nov.
   * So the screen's heading is clicked first, and each tap must fill the next PIN dot: one that does not within
   * 3 s is tapped once more, as a person would, and that is recorded on the test ("MoBrowser input"). A digit
   * that still does not land stops the test, saying which.
   */
  private async tapPin(pin: string) {
    const filledDots = `() => [...document.querySelectorAll('div')].filter((d) => d.classList.contains('w-3.5') && d.classList.contains('rounded-full') && d.classList.contains('bg-primary-600')).length`
    await this.mo.click(find.text, 'Welcome', 'the PIN screen heading')
    for (const [i, digit] of [...pin].entries()) {
      const landed = `(n) => (${filledDots})() === n`
      await this.mo.click(find.button, digit, `PIN key ${digit}`)
      const ok = await this.mo.waitFor(landed, i + 1, 3_000, `PIN dot ${i + 1}`).then(() => true, () => false)
      if (ok) continue
      this.note(`PIN digit ${i + 1} of ${pin.length} did not register on the first tap; tapped again`)
      await this.mo.click(find.button, digit, `PIN key ${digit} (again)`)
      await this.mo.waitFor(landed, i + 1, 5_000, `PIN dot ${i + 1} to fill after tapping ${digit} twice`)
    }
  }

  async createPin(pin = ENV.testPin) {
    await this.mo.waitFor(`() => document.body.innerText.includes('Create a 6-digit PIN')`, undefined, 60_000, 'PIN setup')
    await this.tapPin(pin)
    await this.mo.click(find.button, 'Next', 'Next')
    await this.mo.waitFor(`() => document.body.innerText.includes('Confirm your PIN')`, undefined, 20_000, 'the confirm step')
    await this.tapPin(pin)
    await this.mo.click(find.button, 'Create Account', 'Create Account')
    // A fresh profile opens the real content catalog first.
    await this.mo.waitFor(`() => [...document.querySelectorAll('h1,h2')].some((h) => h.textContent.trim() === 'Explore Content')`, undefined, 60_000, 'the content catalog')
    await this.home()
  }

  async home() {
    await this.mo.click(find.button, 'Go to home', 'Go to home')
    await this.mo.waitFor(`() => !!document.querySelector('input[placeholder="New project name..."]')`, undefined, 30_000, 'Home')
  }

  async createProject(name: string) {
    await this.mo.click(find.placeholder, 'New project name...', 'the project name field')
    await this.mo.type(name)
    await this.mo.press('Enter')
    await this.mo.waitFor(`(n) => !!document.querySelector('[aria-label="Back to projects"]') && document.body.innerText.includes(n)`, name, 30_000, `project "${name}" to open`)
  }

  /** Upload a PDF into the open project. The OS file dialog cannot be driven, so the file goes to the upload input directly (BiDi input.setFiles). */
  async uploadPdf(file: string, pages: number) {
    const r = await this.mo.send('script.callFunction', {
      functionDeclaration: `() => document.querySelector('input[type="file"]')`,
      target: { context: this.mo.context }, awaitPromise: false,
    })
    const el = r.result as { sharedId?: string }
    if (!el?.sharedId) throw new Error('no upload input on the page')
    await this.mo.send('input.setFiles', { context: this.mo.context, element: { sharedId: el.sharedId }, files: [file] })
    await this.mo.waitFor(`(p) => new RegExp('^1 ?/ ?' + p + '$').test(([...document.querySelectorAll('button')].find((b) => /^\\d+ ?\\/ ?\\d+$/.test(b.textContent.trim())) || {}).textContent?.trim() || '')`, pages, 60_000, 'the PDF to open')
  }

  async backToProjects() {
    await this.mo.click(find.button, 'Back to projects', 'Back to projects')
    await this.mo.waitFor(`() => !!document.querySelector('input[placeholder="New project name..."]')`, undefined, 30_000, 'Home')
  }

  /** Home > the project's More actions > Delete > confirm in the Delete Project dialog. */
  async deleteProject(name: string) {
    await this.mo.click(`(n) => { const card = [...document.querySelectorAll('[data-tour="project-card"]:not([aria-hidden="true"])')].find((c) => [...c.querySelectorAll('*')].some((e) => e.children.length === 0 && e.textContent.trim() === n)); return card && card.querySelector('[aria-label="More actions"]') }`, name, `More actions on "${name}"`)
    await this.mo.click(find.button, 'Delete', 'Delete in the card menu')
    await this.mo.click(`() => { const d = [...document.querySelectorAll('[role="dialog"]')].find((x) => (x.getAttribute('aria-label') || x.textContent).includes('Delete Project')); return d && [...d.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Delete') }`, undefined, 'Delete in the Delete Project dialog')
  }

  /** Home > Backup & Restore (a project-list button) > mode > source card. */
  async openDataCenter(mode: 'Backup' | 'Restore', source: 'GitHub' | 'Local' | 'Cloud') {
    await this.home()
    await this.mo.click(find.button, 'Backup & Restore', 'Backup & Restore')
    await this.mo.waitFor(`() => [...document.querySelectorAll('h1,h2,h3')].some((h) => /^(Select backup destination|Select restore source)$/.test(h.textContent.trim()))`, undefined, 30_000, 'the Data Center chooser')
    await this.mo.click(find.button, mode, `the ${mode} mode`)
    // A card may carry a plan badge before its label ("Pro Cloud …"): match the label element itself.
    await this.mo.click(`(s) => [...document.querySelectorAll('button.dc-card')].find((b) => [...b.querySelectorAll('*')].some((e) => e.children.length === 0 && e.textContent.trim() === s))`, source, `the ${source} card`)
  }

  /** Rows of one IndexedDB store of the app, read in the page. */
  async store<T>(name: string): Promise<T[]> {
    return this.mo.eval<T[]>(`async ({ db, store }) => {
      const conn = await new Promise((res, rej) => { const r = indexedDB.open(db); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) });
      try {
        return await new Promise((res, rej) => { const q = conn.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result.map((row) => JSON.parse(JSON.stringify(row, (k, v) => (v instanceof Blob || v instanceof ArrayBuffer || ArrayBuffer.isView(v)) ? { __bytes: v.size ?? v.byteLength } : v)))); q.onerror = () => rej(q.error) });
      } finally { conn.close() }
    }`, { db: APP_DB, store: name })
  }

  /** What MoBrowser's vault holds for 'git' or 'local' (names and paths only). */
  async vault(type: 'git' | 'local'): Promise<VaultEntry[]> {
    return this.mo.eval<VaultEntry[]>(`async (t) => { const l = await window.credentialBridge.list(t); return (Array.isArray(l) ? l : []).map((e) => ({ id: e.id, name: e.name, label: e.label, owner: e.owner, repository: e.repository, repo: e.repo, branch: e.branch, path: e.path })) }`, type)
  }
}

interface MoFixtures { mo: MoBrowser; moApp: MoApp }

export const test = base.extend<MoFixtures>({
  mo: async ({ browserName: _unused }, provide, testInfo) => {
    test.skip(!existsSync(MOBROWSER_EXE), `MoBrowser is not installed at ${MOBROWSER_EXE}`)
    test.skip(!ENV.liveEmail || !ENV.livePassword, 'Live tests need CC_LIVE_EMAIL and CC_LIVE_PASSWORD (a dedicated QA account).')
    test.skip(userMoBrowserRunning(), 'Close MoBrowser first: the tests start their own MoBrowser on a separate test profile and never run beside yours.')
    test.skip(profileLocked(MO_PROFILE), 'The MoBrowser test profile is already in use (another test run, or npm run mobrowser:setup is open).')
    const mo = await MoBrowser.launch({ profileDir: MO_PROFILE, port: 9350 + testInfo.workerIndex, headless: process.env.CC_MOBROWSER_HEADLESS === '1' })
    expect(profileLocked(MO_PROFILE), 'the test MoBrowser runs on the test profile').toBe(true)
    // Every request goes to the network, never the profile's cache. MuulOrigin serves its runtime config with a
    // one-year cache lifetime, so a profile that cached it earlier keeps the old one: on 2026-12-17 the test
    // profile's copy predated the Security Check test key, and the sign-in page refused the key as a wrong code.
    await mo.send('network.setCacheBehavior', { cacheBehavior: 'bypass' }).catch((e: Error) => {
      // An older MoBrowser without this command: say so on the test; a stale profile cache then shows as a refused key.
      testInfo.annotations.push({ type: 'MoBrowser cache', description: `could not turn the cache off (${e.message}); clear the test profile's cache2 folder if the sign-in refuses the test key` })
    })
    await mo.serve(LIVE_ORIGIN, DIST)
    await provide(mo)
    // Evidence of the last screen; if MoBrowser already went away, record why instead. A Security Check box on
    // that screen is emptied and made unreadable first, so the screenshot can never show the test key.
    await mo.eval(HIDE_CODE_BOX, { clear: true }).catch(() => undefined) // MoBrowser gone or no page: the screenshot below says so
    const shot = await mo.screenshot().then((b) => ({ body: b, contentType: 'image/png' }), (e: Error) => ({ body: Buffer.from(`no screenshot: ${e.message}`), contentType: 'text/plain' }))
    await testInfo.attach('mobrowser-last-screen', shot)
    await mo.close()
    // Closed when the test profile's lock is released.
    // MoBrowser can take over a minute to save its session and quit on a busy machine.
    const deadline = Date.now() + 120_000
    while (profileLocked(MO_PROFILE)) {
      if (Date.now() > deadline) throw new Error('the test MoBrowser did not close within 2 minutes')
      await new Promise((r) => setTimeout(r, 500))
    }
    expect(mo.interceptErrors, 'every request for the build was answered from dist/').toEqual([])
  },
  moApp: async ({ mo }, provide, testInfo) => {
    await provide(new MoApp(mo, (text) => testInfo.annotations.push({ type: 'MoBrowser input', description: text })))
  },
})

export { expect }
