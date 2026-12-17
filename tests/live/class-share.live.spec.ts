/**
 * LIVE, the real server: does a share to a class reach EVERY student? One teacher, one class of N students
 * (CC_CLASS_SIZE, default 10: the first N of CC_LIVE_STUDENTS; skipped with fewer), one share to the class:
 * REG-964 a copy, REG-965 live.
 *
 *   npm run live -- tests/live/class-share.live.spec.ts                       (10 students)
 *   $env:CC_CLASS_SIZE = "50"; npm run live -- tests/live/class-share.live.spec.ts
 *
 * Only one student's app is open at a time, and the server is asked about one student at a time, so a big class
 * adds time (about 1.5 minutes a student), not load.
 *
 *  1. The N students sign in (no app window yet) and the teacher's own session makes the class in one call
 *     (adding N people through the people search would run into that search's speed limit); the teacher's app
 *     then shows the class with all N and the teacher presses Share to class, once.
 *  2. On the server, each student's account: the share is there, from the teacher.
 *  3. Each student's real app, ONE AT A TIME (opened, checked, closed before the next): the project arrived
 *     with the same PDF (name and SHA-256 equal to the teacher's); for live, the teacher's next note too.
 *  4. A table, one row per student: received or not, on the server and in the app. Every student is checked
 *     even after one fails; the test fails at the end if any did not receive it.
 *
 * Sign-ins follow helpers/live/signinGuard.mjs (the test key, 15 s apart, a minute after a 429). Clean-up as the
 * other sharing tests: the teacher's class, copy and live share by the run tag (fixtures/liveSharing.ts), and
 * what each student received from this run.
 */
import type { Browser, BrowserContext, TestInfo } from '@playwright/test'
import { test, expect, bootLive } from '../../fixtures/liveSharing.js'
import { newLiveSession, installLiveRoutes, LIVE_ORIGIN } from '../../fixtures/live.js'
import { ENV } from '../../config/env.js'
import { FIND_PDF } from '../../data/files.js'
import { LiveApi, ANY_RUN_TAG, pagePost, type Identity } from '../../helpers/live/sharingApi.js'
import { documentDigests, projectRows } from '../../helpers/sharingFlows.js'
import { readStore } from '../../helpers/idb.js'
import { SharingScreen } from '../../pages/SharingScreen.js'
import { CognitiveCanvas } from '../../pages/CognitiveCanvas.js'
import { ARRIVAL, arrived, shareToClass, workspaceWithPdf } from '../../workflows/liveSharing.js'

const CLASS_SIZE = ENV.classSize
/** How long the server may take to show a share in every student's account (one round asks each in turn). */
const ON_SERVER = Math.max(3 * 60_000, CLASS_SIZE * 6_000)

interface Student { email: string; identity: Identity; context: BrowserContext; api: LiveApi; closed: boolean }
interface Row { student: string; server: string; app: string }
const received = (text: string) => text.startsWith('received')
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).replace(/\x1b\[[0-9;]*m/g, '').split('\n')[0].slice(0, 160)

/** Each account signed in, in its own browser context with no window yet (one is opened per student later). */
async function signInStudents(browser: Browser, accounts: { email: string; password: string }[], testInfo: TestInfo): Promise<Student[]> {
  const out: Student[] = []
  for (const account of accounts) {
    const session = await newLiveSession(account) // the test key, 15 s apart, a minute after a 429
    const context = await browser.newContext({
      baseURL: LIVE_ORIGIN, storageState: session.file, viewport: { width: 1366, height: 800 },
      locale: 'en-US', timezoneId: 'UTC', colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block',
    })
    session.dispose() // the session lives in the context now; its file is not kept
    await installLiveRoutes(context, false)
    const api = new LiveApi(context)
    const identity = await api.me()
    // Anything an earlier, interrupted run left: a fresh app would import it.
    const swept = await api.removeReceived(ANY_RUN_TAG)
    if (swept !== 'nothing to remove') await testInfo.attach(`swept-${account.email}.txt`, { body: swept, contentType: 'text/plain' })
    out.push({ email: account.email, identity, context, api, closed: false })
  }
  return out
}

/** Remove what this run sent to the student, then close their context. Safe to call twice. */
async function closeStudent(s: Student, nameTag: string): Promise<string> {
  if (s.closed) return ''
  s.closed = true
  const removed = await s.api.removeReceived(nameTag).catch((e: Error) => `cleanup failed: ${e.message}`)
  await s.context.close()
  return `${s.email}: ${removed}`
}

/** Ask the server, for every student, until each one's `check` says what it found (or the time is up). */
async function onServer(students: Student[], check: (s: Student) => Promise<string | null>, timeout = ON_SERVER): Promise<Map<Student, string>> {
  const found = new Map<Student, string>()
  const deadline = Date.now() + timeout
  for (;;) {
    for (const s of students) {
      if (found.has(s)) continue
      const said = await check(s).catch(() => null) // a busy answer is asked again on the next round
      if (said) found.set(s, said)
    }
    if (found.size === students.length || Date.now() > deadline) return found
    await new Promise((r) => setTimeout(r, 5_000))
  }
}

/** One student's real app, opened, checked and closed: the project with the teacher's PDF, and the note if given. */
async function inTheApp(s: Student, name: string, pdf: { name: string; sha256: string }[], noteId?: string): Promise<string> {
  const page = await s.context.newPage()
  try {
    const app = new CognitiveCanvas(page)
    await bootLive(app)
    const copy = await arrived({ app }, name)
    const got = (await documentDigests(page)).filter((d) => d.projectId === copy.id).map(({ name, sha256 }) => ({ name, sha256 }))
    if (JSON.stringify(got) !== JSON.stringify(pdf)) return `NOT the same PDF: ${got.map((d) => `${d.name} ${d.sha256.slice(0, 12)}`).join(', ') || 'no document'}`
    if (!noteId) return 'received: the project, same PDF'
    await expect.poll(async () => (await readStore<{ id: string }>(page, 'workspaceItems')).some((i) => i.id === noteId), { timeout: ARRIVAL, message: 'the teacher\'s note' }).toBe(true)
    return 'received: the project, same PDF, and the teacher\'s note'
  } catch (e) {
    return `NOT received: ${firstLine(e)}`
  } finally {
    await page.close()
  }
}

function report(rows: Row[], how: string, testInfo: TestInfo) {
  const w = Math.max(...rows.map((r) => r.student.length), 7)
  const sw = Math.max(...rows.map((r) => r.server.length), 13)
  const table = [
    `${how} to a class of ${CLASS_SIZE}: ${rows.filter((r) => received(r.server) && received(r.app)).length} of ${rows.length} students received it`,
    `${'Student'.padEnd(w)}  ${'On the server'.padEnd(sw)}  In the student's app`,
    ...rows.map((r) => `${r.student.padEnd(w)}  ${r.server.padEnd(sw)}  ${r.app}`),
  ].join('\n')
  console.log(`\n${table}\n`)
  testInfo.annotations.push({ type: 'per student', description: table })
  return testInfo.attach(`class-of-${CLASS_SIZE}-${how.toLowerCase()}.txt`, { body: table, contentType: 'text/plain' })
}

test.describe(`Live: a share to a class of ${CLASS_SIZE} reaches every student`, { tag: ['@live', '@sharing'] }, () => {
  for (const how of ['Copy', 'Live'] as const) {
    const id = how === 'Copy' ? 'REG-964' : 'REG-965'
    test(`${id} ${how === 'Copy' ? 'a copy' : 'a live share'} sent once to a class of ${CLASS_SIZE} reaches each student on the server and in their app${how === 'Live' ? ', and so does the teacher\'s next note' : ''}`, { tag: '@P1' }, async ({ app, page, teacher, nameTag, browser }, testInfo) => {
      // Sign-ins 15 s apart, then each student's app on its own: about 2 minutes a student, plus the teacher's part.
      test.setTimeout((20 + 2 * CLASS_SIZE) * 60_000)
      test.skip(ENV.liveStudents.length < CLASS_SIZE, `Needs ${CLASS_SIZE} student accounts in CC_LIVE_STUDENTS (it has ${ENV.liveStudents.length}): npm run live:students`)
      const name = `Class ${how} ${nameTag}`
      const className = `${how[0]}${CLASS_SIZE}${nameTag}`.slice(0, 20)

      const students = await test.step(`${CLASS_SIZE} students sign in`, () => signInStudents(browser, ENV.liveStudents.slice(0, CLASS_SIZE), testInfo))
      const rows: Row[] = students.map((s) => ({ student: s.email, server: 'not checked', app: 'not checked' }))
      const cleanup: string[] = []
      try {
        const pdf = await test.step('the teacher\'s project with a PDF', async () => {
          await bootLive(app)
          await workspaceWithPdf(app, name)
          const projectId = (await projectRows(page)).find((p) => p.name === name)!.id
          const docs = (await documentDigests(page)).filter((d) => d.projectId === projectId).map(({ name, sha256 }) => ({ name, sha256 }))
          expect(docs.map((d) => d.name), 'the teacher\'s project holds the PDF').toEqual([FIND_PDF.displayName])
          return docs
        })

        await test.step(`the class of ${CLASS_SIZE}, shown in the teacher's app with everyone`, async () => {
          const made = await pagePost(page, '/api/sharing/lists', { name: className, colorKey: 'teal', memberIds: students.map((s) => s.identity.userId) })
          expect(made.status, `the server made the class (${JSON.stringify(made.body)?.slice(0, 200)})`).toBeLessThan(300)
          await app.home.reach()
          const screen = new SharingScreen(page)
          await screen.open(teacher.name)
          await screen.tab('Classes & people').click()
          await screen.classCard(className).getByRole('button', { name: 'Manage' }).click({ timeout: 60_000 })
          // The app refreshes its classes every 20 s; share once the class shows all 10 (DEF-515 is REG-945's).
          await expect(screen.managePanel(className), 'the class shows all its members').toContainText(`${CLASS_SIZE} people · `, { timeout: 60_000 })
        })

        const shown = await test.step(`Share to class › ${how}, once`, () => shareToClass(app, className, how))
        expect(shown.button, 'what the teacher was shown').toBe(how === 'Copy' ? `Send a copy to ${CLASS_SIZE}` : `Share live with ${CLASS_SIZE}`)

        let noteId: string | undefined
        await test.step('on the server: each student has it, from the teacher', async () => {
          const found = await onServer(students, async (s) => {
            const o = await s.api.overview()
            if (how === 'Copy') {
              const note = o.inbox.find((n) => n.title === name)
              if (!note) return null
              return note.fromUserId === teacher.userId ? 'received, from the teacher' : `NOT from the teacher (from ${note.fromUserId})`
            }
            const sub = (o.liveSubscriptions ?? []).find((l) => l.title === name)
            if (!sub || sub.currentVersion < 1) return null
            return sub.ownerId === teacher.userId ? `received, from the teacher (version ${sub.currentVersion})` : `NOT from the teacher (owner ${sub.ownerId})`
          })
          students.forEach((s, i) => { rows[i].server = found.get(s) ?? `NOT received within ${ON_SERVER / 60_000} minutes` })
        })

        if (how === 'Live') {
          await test.step('the teacher adds a note while live: the server has the new version for each student', async () => {
            const before = Math.min(...(await Promise.all(students.map(async (s) => (await s.api.overview()).liveSubscriptions?.find((l) => l.title === name)?.currentVersion ?? 0))))
            await app.home.reach()
            await app.home.openProject(name)
            await app.documents.openDocument(FIND_PDF.displayName)
            await app.viewer.expectDocumentOpen(FIND_PDF.displayName, FIND_PDF.pageCount)
            noteId = (await app.canvas.place('note', 0.5, 0.3)) ?? undefined
            expect(noteId, 'the teacher\'s note was placed').toBeTruthy()
            const found = await onServer(students, async (s) => {
              const v = (await s.api.overview()).liveSubscriptions?.find((l) => l.title === name)?.currentVersion ?? 0
              return v > before ? `version ${v}` : null
            })
            students.forEach((s, i) => {
              if (received(rows[i].server)) rows[i].server += found.has(s) ? `; note: ${found.get(s)}` : '; NOT the note\'s version'
            })
          })
        }

        for (const [i, s] of students.entries()) {
          await test.step(`${s.email}'s app, alone`, async () => {
            rows[i].app = await inTheApp(s, name, pdf, noteId)
            cleanup.push(await closeStudent(s, nameTag)) // closed before the next student's app opens
          })
        }

        const missing = rows.filter((r) => !received(r.server) || !received(r.app) || r.server.includes('NOT'))
        expect(missing, `${missing.length} of ${CLASS_SIZE} students did not receive it (see the table)`).toEqual([])
      } finally {
        // The table even when the test stopped early: what was checked, and "not checked" for the rest.
        await report(rows, how, testInfo)
        for (const s of students) cleanup.push(await closeStudent(s, nameTag))
        await testInfo.attach('cleanup-students.txt', { body: cleanup.filter(Boolean).join('\n') || 'nothing', contentType: 'text/plain' })
      }
    })
  }
})
