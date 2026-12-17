# First-time setup: Cognitive Canvas automation

This guide takes you from nothing to your first green test run, in about 20 minutes. Follow the steps in order and copy each command exactly. No account, password or secret is needed for the normal test runs.

## How it fits together

This repository stands alone. It holds the test scripts, test data and docs, its own Playwright, and a copy of the app to test:

```text
cognitive-canvas-automation\
├── tests\             <- the test scripts, one folder per kind of testing
├── docs\              <- the workbook, defect list and reports
├── app\               <- the app under test: its build and a few source files (never in git)
└── package.json       <- the short commands (npm run smoke, …)
```

The `app\` folder is made by `npm run sync-app` and is never committed, because this repository is public.

## 1. What you need

| Tool | Version | Check it with |
|---|---|---|
| Git | any recent | `git --version` |
| Node.js | 20.19 or newer (22 or 24 recommended) | `node --version` |
| Disk space | about 3 GB | |
| A built copy of the app (or access to its repository) | ask your lead | |

Windows 10/11, macOS and Linux all work. On Windows, use PowerShell, Git Bash or the VS Code terminal.

Only for some extras (skip these at first):
- **Python 3 with `openpyxl`:** to rebuild the Excel workbook and reports.
- **MoBrowser:** for the MoBrowser live tests.
- **The QA test account (from your lead):** for the live tests.

## 2. Get this repository and install its tools

```bash
git clone https://github.com/codernik-dev/cognitive-canvas-automation.git
cd cognitive-canvas-automation
npm ci
```

## 3. Copy in the app to test

You need a built checkout of the app somewhere on your machine. If it is not built yet, run this in the app's folder:

```bash
npm ci
npm run build
```

Then, from this repository, copy it in. Use your own path to the app:

```bash
npm run sync-app -- D:\github\Cognitive-Canvas
```

This only reads the app's folder. After it, the app's folder can be moved or deleted and the tests still run. When the app changes, build it and run `npm run sync-app` again. `app/snapshot.json` says which commit you are testing.

## 4. One-time setup of the test browsers

```bash
npm run setup
```

This downloads Playwright's test browsers: Chromium, WebKit (Safari's engine) and Firefox. These are separate test copies, never the browsers you use every day. On Linux, run `npx playwright install-deps` once afterwards.

## 5. Your first run

```bash
npm run smoke
```

You should see **8 passed** in about a minute. Then open the visual report:

```bash
npm run report
```

If you see 8 green tests, you are set up.

## 6. Everyday commands

Run every command from this repository's folder.

| You want to | Command | Tests | Time |
|---|---|---|---|
| Check the build is alive | `npm run smoke` | 8 | ~1 min |
| Check each module's key features, on desktop, phone, tablet, iPad, offline | `npm run sanity` | 84 | ~10 min |
| Run every P1 (most important) case | `npm run p1` | 178 | ~15-20 min |
| Run everything (full regression) | `npm run regression` | 870 | ~1 h |
| Check speed (machine quiet, nothing else running) | `npm run performance` | 8 | ~3 min |
| Check on Firefox and Safari's engine | `npm run cross-browser` | 16 | ~2 min |
| Watch tests run, pick them one by one | `npm run ui` | | |
| Open the last report | `npm run report` | | |
| Run one test case by its ID | `npm run all -- -g "REG-042"` | | |
| Run one module | `npm run all -- tests/regression/ocr.spec.ts` | | |
| Watch one test in a visible, slowed-down browser | PowerShell: `$env:CC_SLOWMO=600; npm run all -- --project=chromium --headed --workers=1 -g "REG-042"` | | |

Which test case is which, and what each checks, is in the workbook: `docs/Cognitive-Canvas-Test-Suites.xlsx` (sheet "All Test Cases").

Tips:
- **Fresh profile every time:** each test starts in a brand-new, empty browser profile, like a private window. That is why every test begins at the PIN screen.
- **Workers:** 2 browsers run side by side by default. Never start two test runs at once on one machine.
- **Long runs:** keep the laptop plugged in and stop it from sleeping, or the run freezes.
- **Keeping old results:** give each run its own folder. PowerShell: `$env:CC_REPORTS_DIR="reports/my-run"; npm run regression`.

## 7. Reading the results

Every run writes to `reports/`, which is never pushed to git:

| File | What it is |
|---|---|
| `reports/summary.md` | The quick read: totals, every failure with its line, known defects |
| `reports/html/` | The full visual report (`npm run report`) |
| `reports/test-results/<test>/` | For each failure: screenshot, video, trace and page snapshot |

How to read each result:
- **Passed:** the app did what the test case expects.
- **Expected to fail (known defect):** the test checks the correct behaviour, and the app has a known defect there, listed in `docs/08-DEFECTS-AND-LIMITATIONS.md`. It fails exactly where the app is wrong. That is normal until the defect is fixed.
- **Failed:** something is wrong. Open its screenshot and video first.
  - If the app is wrong, report it to your lead with the steps.
  - If the test itself is wrong, the machine was too busy, or the build is old, run it again on its own before reporting.
- **"Passed unexpectedly":** a known defect was fixed. Tell your lead, so the test can be switched back to a normal one.

## 8. Live tests against the real servers (only when your lead asks)

A small opt-in set (`tests/live/`) checks the app against the **real** MuulOrigin sign-in, Muul Cloud, sharing service and MoBrowser, using a dedicated QA account. Your lead gives you the account. Type it into your terminal only, never into a file:

```powershell
# PowerShell
$env:CC_LIVE_EMAIL = "<qa account email>"; $env:CC_LIVE_PASSWORD = "<qa account password>"
$env:MO_CAPTCHA_TEST_KEY = "<the testers' Security Check key>"
npm run live
```

The MuulOrigin sign-in page has a "Security Check" picture code. MuulOrigin gives testers a test key that the box accepts instead; ask your lead for it and keep it private, like a password. The tests type it into the box on every sign-in, make the box unreadable first so no screenshot shows it, and never write it to a file, log or report. MuulOrigin allows about 5 sign-ins a minute from one computer, so the tests leave 15 s between sign-ins and wait a minute if the site says "too many".

The sharing tests also need student accounts: real accounts on the Free plan that receive what the QA account (the teacher, on a paid plan) shares. Give at least two the same way, with their passwords in the same order:

```powershell
$env:CC_LIVE_STUDENTS = "<student 1 email>,<student 2 email>"; $env:CC_LIVE_STUDENT_PASSWORDS = "<student 1 password>,<student 2 password>"
```

If every student has the same password, set `CC_LIVE_STUDENT_PASSWORD = "<their password>"` instead.

Use students whose inbox is empty: a fresh test browser imports everything already shared with them.

To make more students, ask your lead first, because the accounts are real and can't be deleted. With the variables above set, the teacher account creates them, all with `CC_LIVE_STUDENT_PASSWORD`:

```powershell
npm run live:students -- "you+ccstudent{n}@gmail.com" 3          # shows the emails it would create
npm run live:students -- "you+ccstudent{n}@gmail.com" 3 --yes    # creates them, checks each can sign in, prints the new CC_LIVE_STUDENTS line
```

What the live tests do:
- sign in for real;
- back up to and restore from the real cloud;
- sync between two browsers;
- share copies and live shares from the teacher to the students, and check that every note, highlight, stroke, image, recording and document arrives identical;
- sign out;
- delete everything they created (cloud backups, shares, live shares, classes and received notes).

No password appears in a report or a trace.

For the MoBrowser tests (Windows, MoBrowser installed), set up once:
1. Run `npm run mobrowser:setup`.
2. In MoBrowser's credential manager, add the test GitHub repository (`ShivangiYadav2005/backup`, branch `main`, with a token that can push to it) and the folder the setup command printed (`Downloads\automation-backup`). Every backup the tests make there is described "Automation backup: …" with the run's tag.
3. Close MoBrowser.

Always close your own MoBrowser before `npm run live`.

## 9. Common problems

| You see | Do this |
|---|---|
| `app\dist\index.html is missing` | `npm run sync-app -- <app folder>` |
| `dist/ is older than src/` | You pulled new app code: `npm run build` in the app's folder, then `npm run sync-app -- <app folder>` |
| `playwright: command not found` or `Cannot find module '@playwright/test'` | Run `npm ci` in this folder |
| `Executable doesn't exist` for a browser | `npm run setup` |
| Accessibility tests fail with `Cannot find package '@axe-core/playwright'` | `npm ci` in this folder |
| Every test times out at the start | Port 4173 is busy: close the other program, or set `CC_PORT=4180` |
| Many unrelated timeouts, PDFs stuck on "Loading PDF…" | The machine is overloaded: close other heavy programs and test runs |
| Live tests are all "skipped" | `CC_LIVE_EMAIL` / `CC_LIVE_PASSWORD` are not set in this terminal |
| Live tests fail with "asks for the Security Check code" | `MO_CAPTCHA_TEST_KEY` is not set in this terminal |
| Live sign-in "did not complete" with the key set | Open `https://www.muulorigin.com/assets/runtime-config.json`: no `captchaTestKeyHash` line means the test key is switched off on the site; otherwise check the whole key was pasted, or ask whether it was changed |
| A run stopped halfway | The PC went to sleep: keep it plugged in and awake |

More detail: `docs/07-EXECUTION-GUIDE.md`.

## 10. Before you change or add a test

- Read `README.md` ("Writing a test in 60 seconds") and `docs/06-FRAMEWORK-ARCHITECTURE.md`.
- Every test has an ID (`REG-123 …`) matching a row in `data/test-inventory.csv`. Check with `npm run inventory -- --check`.
- Assert what was stored and what the user sees, not just that a click happened.
- No fixed waits (`waitForTimeout`), no forced clicks, no swallowed errors.
- Before you push, run `npm run typecheck`, then the tests you changed.
- Work on your own branch and open a pull request. Never push straight to `main`.

## 11. Safety

The suite only ever talks to the local build. Every request to another host is blocked, or answered by a simulated server inside the test. So it cannot touch a real account, repository or file store. The only exception is the opt-in live suite: it uses the dedicated QA account and the MoBrowser test profile, and removes what it creates.
