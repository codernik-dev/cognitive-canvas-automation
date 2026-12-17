/**
 * PRF-009 — the live-share load benchmark, on the REAL MuulOrigin server: one teacher shares a project live
 * with a class of N students, pushes a few changes, and every step is timed, so the numbers can be compared
 * as N grows (CC_BENCH_STUDENTS, default 10; e.g. "10,25,50,100" once the MuulOrigin team agrees to the load).
 *
 *   npm run bench:live                          (one test per class size, one at a time)
 *
 * Who the students are: the first two accounts of CC_LIVE_STUDENTS are real app windows (fixtures/liveSharing.ts),
 * which prove the real app still receives the share at that size and give the time until it is on screen; the
 * rest are simulated students (helpers/live/virtualStudent.ts) that make exactly the app's calls, 3 s apart.
 *
 * What is measured, for the report (attached as bench-live-share-<N>.json and a readable table):
 *   - going live: Share to class -> the server's answer, then the time until each student had version 1;
 *   - each of PUSHES changes: the teacher's push answered -> each student had that version;
 *   - the students' 3-second overview checks, the version and file downloads and "seen": how long the server took;
 *   - the teacher's delivery view and live-share list, timed once the class is up to date;
 *   - every refused call (429, 5xx). More than 5 % refused stops the test: the server is being hurt, not measured.
 *
 * Everything this test makes carries the run tag and is removed afterwards: the class, the live share (stopped;
 * the server keeps stopped ones, DEF-516), and what each student received.
 */
import type { Browser, TestInfo } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { test, expect, bootLive, type StudentDevice } from '../../fixtures/liveSharing.js'
import { newLiveSession, LIVE_API } from '../../fixtures/live.js'
import { ENV } from '../../config/env.js'
import { FIND_PDF } from '../../data/files.js'
import { LiveApi, ANY_RUN_TAG, pageGet, pagePost } from '../../helpers/live/sharingApi.js'
import { VirtualStudent, type Call } from '../../helpers/live/virtualStudent.js'
import { SharingScreen } from '../../pages/SharingScreen.js'
import { projectRows } from '../../helpers/sharingFlows.js'
import { readStore } from '../../helpers/idb.js'
import { arrived, shareToClass, workspaceWithPdf } from '../../workflows/liveSharing.js'
import type { CognitiveCanvas } from '../../pages/CognitiveCanvas.js'

/** Real app windows among the students; the rest are simulated. */
const REAL = 2
/** Changes the teacher pushes after going live. */
const PUSHES = 3
/** The longest any student may take to have a version before the test calls it lost. */
const DELIVERY = 5 * 60_000
/** Overview checks kept running after the last push, to measure the server at rest with N students watching. */
const HOLD = 60_000
/** Refused calls (429, 5xx) above this share stop the benchmark. */
const MAX_REFUSED = 0.05

interface Spread { n: number; p50: number; p95: number; max: number }
const spread = (values: number[]): Spread => {
  const v = [...values].sort((a, b) => a - b)
  const at = (q: number) => (v.length ? v[Math.min(v.length - 1, Math.ceil(q * v.length) - 1)] : NaN)
  return { n: v.length, p50: at(0.5), p95: at(0.95), max: v.length ? v[v.length - 1] : NaN }
}
const ms = (s: Spread) => (s.n ? `${s.p50} / ${s.p95} / ${s.max} ms` : '—')

/** Signs each account in (15 s apart, helpers/live/signinGuard.mjs) as a simulated student following `title`. */
async function openSimulated(browser: Browser, accounts: { email: string; password: string }[], title: string, testInfo: TestInfo) {
  const out: VirtualStudent[] = []
  for (const account of accounts) {
    const session = await newLiveSession(account)
    const context = await browser.newContext({ storageState: session.file })
    session.dispose() // the session lives in the context now; its file is not kept
    const api = new LiveApi(context)
    const identity = await api.me()
    // Anything an earlier, interrupted run left for this student, as the real students' fixture sweeps.
    const swept = await api.removeReceived(ANY_RUN_TAG)
    if (swept !== 'nothing to remove') await testInfo.attach(`swept-${account.email}.txt`, { body: swept, contentType: 'text/plain' })
    out.push(new VirtualStudent(identity, context, api, title))
  }
  return out
}

/** The project's canvas items on a real student's device (a live copy keeps the teacher's ids). */
const itemsOn = async (student: StudentDevice, projectId: string) =>
  (await readStore<{ projectId?: string }>(student.page, 'workspaceItems')).filter((i) => i.projectId === projectId).length

/** Waits until `ready()` and returns when it first was, polling every 250 ms. */
async function whenReady(ready: () => Promise<boolean> | boolean, what: string, timeout = DELIVERY): Promise<number> {
  const deadline = Date.now() + timeout
  for (;;) {
    if (await ready()) return Date.now()
    if (Date.now() > deadline) throw new Error(`${what} within ${timeout / 1000} s`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

function refusedShare(calls: Call[]) {
  const refused = calls.filter((c) => c.status === 429 || c.status >= 500).length
  return { refused, total: calls.length, share: calls.length ? refused / calls.length : 0 }
}

/** Stops the benchmark the moment the server starts refusing: it is to be measured, not pushed over. */
function expectServerCoping(simulated: VirtualStudent[], phase: string) {
  const r = refusedShare(simulated.flatMap((s) => s.calls))
  expect(r.share, `${phase}: ${r.refused} of ${r.total} calls refused (429/5xx); the benchmark stops above ${MAX_REFUSED * 100} %`).toBeLessThanOrEqual(MAX_REFUSED)
}

/** The teacher's app: Home › the project › its PDF, ready for a note. */
async function backToWorkspace(app: CognitiveCanvas, name: string) {
  await app.home.reach()
  await app.home.openProject(name)
  await app.documents.openDocument(FIND_PDF.displayName)
  await app.viewer.expectDocumentOpen(FIND_PDF.displayName, FIND_PDF.pageCount)
}

test.describe('Live share load benchmark', { tag: ['@live', '@sharing', '@benchmark'] }, () => {
  for (const N of ENV.benchStudents) {
    test(`PRF-009 a live share to a class of ${N} students reaches every one; going live, each push and the server's answers are timed`, { tag: '@P3' }, async ({ app, page, teacher, students, nameTag, browser }, testInfo) => {
      test.setTimeout(90 * 60_000)
      test.skip(ENV.liveStudents.length < N, `Needs ${N} student accounts in CC_LIVE_STUDENTS (it has ${ENV.liveStudents.length}): npm run live:students`)

      const name = `Bench ${N} ${nameTag}`
      const className = `B${N}${nameTag}`.slice(0, 20)
      const real = await test.step(`${Math.min(REAL, N)} real student windows`, () => students(Math.min(REAL, N)))
      const simulated = await test.step(`${N - real.length} simulated students signed in`, () => openSimulated(browser, ENV.liveStudents.slice(real.length, N), name, testInfo))

      // The teacher's pushes as the server answered them: version -> when, and the share's id.
      const acked = new Map<number, number>()
      let shareId = ''
      page.on('response', async (r) => {
        const at = Date.now()
        const u = new URL(r.url())
        if (u.origin !== LIVE_API || r.request().method() !== 'POST' || !/^\/api\/sharing\/live(\/[^/]+\/push)?$/.test(u.pathname)) return
        const body = (await r.json().catch(() => null)) as { shareId?: string; version?: number } | null
        if (!r.ok() || !body?.version) return
        if (body.shareId) shareId = body.shareId
        if (!acked.has(body.version)) acked.set(body.version, at)
      })
      const newest = () => Math.max(0, ...acked.keys())

      try {
        const projectId = await test.step('the teacher\'s project with a PDF', async () => {
          await bootLive(app)
          await workspaceWithPdf(app, name)
          return (await projectRows(page)).find((p) => p.name === name)!.id
        })

        await test.step(`a class of ${N}, made on the server in one call`, async () => {
          // Adding N people one search at a time would measure the people search, not live sharing.
          const memberIds = [...real.map((s) => s.userId), ...simulated.map((s) => s.identity.userId)]
          const made = await pagePost(page, '/api/sharing/lists', { name: className, colorKey: 'teal', memberIds })
          expect(made.status, `the server made the class (${JSON.stringify(made.body)?.slice(0, 200)})`).toBeLessThan(300)
          await app.home.reach()
          const screen = new SharingScreen(page)
          await screen.open(teacher.name)
          await screen.tab('Classes & people').click()
          await screen.classCard(className).getByRole('button', { name: 'Manage' }).click({ timeout: 60_000 })
          // The app refreshes its classes every 20 s; share once the class shows everyone (DEF-515 is REG-945's).
          await expect(screen.managePanel(className), 'the class shows all its members').toContainText(`${N} people · `, { timeout: 60_000 })
        })

        for (const s of simulated) s.start()
        const clicked = Date.now()
        const shown = await test.step('Share to class › Live', () => shareToClass(app, className, 'Live'))
        expect(shown.button, 'what the teacher was shown').toBe(`Share live with ${N}`)
        const liveVersion = await test.step('the server answers', async () => {
          await whenReady(() => acked.size > 0, 'the server answered going live', 120_000)
          return Math.min(...acked.keys())
        })
        const liveAt = acked.get(liveVersion)!

        const realLive = await test.step(`every student has the project (version ${liveVersion})`, () => Promise.all([
          ...real.map((s) => arrived(s, name).then(() => Date.now() - liveAt)),
          whenReady(() => simulated.every((s) => s.version >= liveVersion), `all ${simulated.length} simulated students had version ${liveVersion}`),
        ]))
        expectServerCoping(simulated, 'going live')
        const base = await Promise.all(real.map((s) => itemsOn(s, projectId)))

        const pushes: { version: number; toSimulated: Spread; toRealOnScreen: number[] }[] = []
        await backToWorkspace(app, name)
        for (let k = 1; k <= PUSHES; k++) {
          await test.step(`push ${k} of ${PUSHES}: a note, to all ${N}`, async () => {
            const before = newest()
            await app.canvas.place('note', 0.2 + 0.15 * k, 0.3)
            await whenReady(() => newest() > before, `the server answered push ${k}`, 120_000)
            const version = newest()
            const at = acked.get(version)!
            const realTimes = await Promise.all([
              ...real.map(async (s, i) => (await whenReady(async () => (await itemsOn(s, projectId)) >= base[i] + k, `${s.email} showed note ${k}`)) - at),
              whenReady(() => simulated.every((s) => s.version >= version), `all ${simulated.length} simulated students had version ${version}`).then(() => -1),
            ])
            pushes.push({
              version,
              toSimulated: spread(simulated.map((s) => s.received.find((r) => r.version >= version)!.doneAt - at)),
              toRealOnScreen: realTimes.filter((t) => t >= 0),
            })
            expectServerCoping(simulated, `push ${k}`)
            await page.waitForTimeout(10_000) // a deliberate gap between pushes, so each is measured on its own
          })
        }

        await test.step(`${HOLD / 1000} s more with all ${N} watching`, () => page.waitForTimeout(HOLD))
        const teacherViews = await test.step('the teacher\'s views of the class, timed', async () => {
          let started = Date.now()
          const delivery = await pageGet<{ recipients?: { upToDate?: boolean }[] }>(page, `/api/sharing/live/${encodeURIComponent(shareId)}/delivery`)
          const deliveryMs = Date.now() - started
          started = Date.now()
          const mine = await pageGet<{ items: unknown[] }>(page, '/api/sharing/live/mine')
          return { deliveryMs, upToDate: (delivery.recipients ?? []).filter((r) => r.upToDate).length, recipients: (delivery.recipients ?? []).length, liveMineMs: Date.now() - started, teacherLiveShares: mine.items.length }
        })
        await Promise.all(simulated.map((s) => s.stop()))
        expectServerCoping(simulated, 'at rest')

        const calls = simulated.flatMap((s) => s.calls)
        const of = (what: Call['what']) => spread(calls.filter((c) => c.what === what && c.status < 400).map((c) => c.ms))
        const result = {
          students: N, real: real.length, simulated: simulated.length, date: new Date().toISOString(), share: name,
          goLive: { shareToServerMs: liveAt - clicked, version: liveVersion, toSimulated: spread(simulated.map((s) => s.received.find((r) => r.version >= liveVersion)!.doneAt - liveAt)), toRealOnScreen: realLive.slice(0, real.length) },
          pushes,
          server: { overview: of('overview'), mirror: of('mirror'), file: of('file'), seen: of('seen'), ...refusedShare(calls) },
          downloadedPerStudentKB: spread(simulated.map((s) => Math.round(s.received.reduce((n, r) => n + r.bytes, 0) / 1024))),
          teacher: teacherViews,
          errors: simulated.flatMap((s) => s.errors.map((e) => `${s.identity.email}: ${e}`)),
        }
        expect(teacherViews.upToDate, 'the teacher\'s delivery view has every student up to date').toBe(N)

        const table = [
          `Live share to a class of ${N} (${real.length} real windows, ${simulated.length} simulated) — times p50 / p95 / max`,
          `Share to class -> server answered        ${result.goLive.shareToServerMs} ms`,
          `Going live -> each simulated student     ${ms(result.goLive.toSimulated)}`,
          `Going live -> on a real student's screen ${result.goLive.toRealOnScreen.join(', ')} ms`,
          ...pushes.map((p, i) => `Push ${i + 1} (v${p.version}) -> simulated / real      ${ms(p.toSimulated)} / ${p.toRealOnScreen.join(', ')} ms`),
          `Server: overview check                   ${ms(result.server.overview)} (${result.server.overview.n} checks)`,
          `Server: version download / file / seen   ${ms(result.server.mirror)} / ${ms(result.server.file)} / ${ms(result.server.seen)}`,
          `Refused (429/5xx)                        ${result.server.refused} of ${result.server.total}`,
          `Teacher: delivery view / live-share list ${teacherViews.deliveryMs} ms (${teacherViews.upToDate}/${teacherViews.recipients} up to date) / ${teacherViews.liveMineMs} ms (${teacherViews.teacherLiveShares} shares)`,
          `Downloaded per student                   ${result.downloadedPerStudentKB.p50} KB`,
        ].join('\n')
        console.log(`\n${table}\n`)
        const file = testInfo.outputPath(`bench-live-share-${N}.json`)
        writeFileSync(file, JSON.stringify(result, null, 1))
        await testInfo.attach(`bench-live-share-${N}.json`, { path: file, contentType: 'application/json' })
        await testInfo.attach(`bench-live-share-${N}.txt`, { body: table, contentType: 'text/plain' })
        testInfo.annotations.push({ type: 'benchmark', description: table })
      } finally {
        // Simulated students: stop, remove what they received from this run, close. The real ones and the
        // teacher are cleaned up by their fixtures (the live share is stopped, the class deleted).
        const summary: string[] = []
        for (const s of simulated) {
          await s.stop()
          summary.push(`${s.identity.email}: ${await new LiveApi(s.context).removeReceived(nameTag).catch((e: Error) => `cleanup failed: ${e.message}`)}`)
          await s.context.close()
        }
        if (simulated.length) await testInfo.attach('cleanup-simulated-students.txt', { body: summary.join('\n'), contentType: 'text/plain' })
      }
    })
  }
})
