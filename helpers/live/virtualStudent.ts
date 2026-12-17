/**
 * A simulated student for the live-share load benchmark (tests/live/live-share-load.bench.spec.ts): a real
 * MuulOrigin account, signed in, that does on the server exactly what the student's app does for a live share,
 * without a browser page (a hundred of them fit on one machine, where a hundred app windows would not):
 *
 *   every 3 s   GET /api/sharing/overview                       (LiveAutoSync.tsx AUTO_SYNC_MS)
 *   a newer version of the share:
 *               GET /api/sharing/live/:id/mirror?version=v&format=2   the latest version only (liveSyncService
 *                                                                     syncSubscriptionInner, format 2 first)
 *               GET /api/sharing/live/:id/files/:sha            each listed file it does not hold yet
 *               POST /api/sharing/live/:id/seen {version}       (markLiveSeen)
 *
 * It keeps nothing but the hashes of the files it fetched (the app keeps them in IndexedDB), and it never adds
 * load the app would not: one poll at a time, 3 s apart. Every call is timed and kept, slow or refused.
 */
import type { BrowserContext } from '@playwright/test'
import { unzipSync, strFromU8 } from 'fflate'
import type { Identity, LiveApi } from './sharingApi.js'

/** As LiveAutoSync.tsx. */
export const POLL_MS = 3_000

export interface Call { at: number; ms: number; status: number; what: 'overview' | 'mirror' | 'file' | 'seen' }
/** When this student first saw a version in its overview, and when it had all of it and had said so. */
export interface Received { version: number; seenAt: number; doneAt: number; bytes: number; files: number }

interface Subscription { shareId: string; title: string; currentVersion: number }
interface ManifestFile { sha256: string; size: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The file list of a format-2 version (liveFiles.ts readLiveManifest), or null for a format-1 zip. */
function manifestOf(zip: Buffer): ManifestFile[] | null {
  try {
    const raw = unzipSync(new Uint8Array(zip), { filter: (f) => f.name === 'live-manifest.json' })['live-manifest.json']
    if (!raw) return null
    const m = JSON.parse(strFromU8(raw)) as { manifestKind?: string; files?: ManifestFile[] }
    return m.manifestKind === 'cognitive-canvas-live-manifest' && Array.isArray(m.files) ? m.files : null
  } catch {
    return null // not a zip the app could read either: counted as received bytes, no files
  }
}

export class VirtualStudent {
  readonly calls: Call[] = []
  readonly received: Received[] = []
  readonly errors: string[] = []
  private readonly held = new Set<string>()
  private merged = 0
  private running = false
  private loop: Promise<void> | null = null

  constructor(
    readonly identity: Identity,
    readonly context: BrowserContext,
    private readonly api: LiveApi,
    /** The live share to follow, by its title (the project name, which carries the run tag). */
    private readonly title: string,
  ) {}

  /** The newest version this student has completely. */
  get version() { return this.merged }

  start() {
    this.running = true
    this.loop = (async () => {
      while (this.running) {
        const started = Date.now()
        await this.tick().catch((e: Error) => { this.errors.push(`${new Date().toISOString()} ${e.message}`) })
        await sleep(Math.max(0, POLL_MS - (Date.now() - started)))
      }
    })()
  }

  async stop() {
    this.running = false
    await this.loop
  }

  private async call(what: Call['what'], method: 'GET' | 'POST', path: string, data?: unknown) {
    const at = Date.now()
    const { res, ms } = await this.api.timed(method, path, data)
    this.calls.push({ at, ms, status: res.status(), what })
    return res
  }

  private async tick() {
    const overview = await this.call('overview', 'GET', '/api/sharing/overview')
    if (!overview.ok()) return
    const subs = ((await overview.json()) as { liveSubscriptions?: Subscription[] }).liveSubscriptions ?? []
    const sub = subs.find((s) => s.title === this.title)
    if (!sub || sub.currentVersion <= this.merged) return
    const seenAt = Date.now()
    const id = encodeURIComponent(sub.shareId)
    const mirror = await this.call('mirror', 'GET', `/api/sharing/live/${id}/mirror?version=${sub.currentVersion}&format=2`)
    if (mirror.status() === 404) return // pruned before it was fetched: the next poll asks for the newer one, as the app does
    if (!mirror.ok()) throw new Error(`mirror v${sub.currentVersion} answered ${mirror.status()}`)
    const zip = await mirror.body()
    const version = Number(mirror.headers()['x-live-version'] ?? sub.currentVersion)
    let bytes = zip.length
    let files = 0
    for (const f of manifestOf(zip) ?? []) {
      if (this.held.has(f.sha256)) continue
      const file = await this.call('file', 'GET', `/api/sharing/live/${id}/files/${encodeURIComponent(f.sha256)}`)
      if (!file.ok()) throw new Error(`file ${f.sha256.slice(0, 12)} of v${version} answered ${file.status()}`)
      bytes += (await file.body()).length
      files++
      this.held.add(f.sha256)
    }
    const seen = await this.call('seen', 'POST', `/api/sharing/live/${id}/seen`, { version })
    if (!seen.ok()) throw new Error(`seen v${version} answered ${seen.status()}`)
    this.merged = version
    this.received.push({ version, seenAt, doneAt: Date.now(), bytes, files })
  }
}
