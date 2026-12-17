# Start here

Read this first when you pull this repository on another computer. It says where the work stands, how to set up, and what to do next.

Last updated: 17 December 2026.

> **This repository is public.** Never write a password, the test key or a real email address into this file or any other file here. Type them only into your terminal.

## 1. Where things stand

| What | Status |
|---|---|
| App version under test | commit `032953b` (app branch `AbhishekNewFeatures`) |
| Live sign-in | Works again. MuulOrigin gave testers a test key for the "Security Check" box. The tests type it in from `MO_CAPTCHA_TEST_KEY`. |
| Student accounts | **50 made** on MuulOrigin: `<your-gmail-name>+ccstudent1@gmail.com` to `+ccstudent50`. They all share one password. They are permanent: **don't make them again.** |
| Run 16, live tests (second try) | 27 tests: 21 passed, 4 known defects, 1 failed, 1 skipped. The failure: **REG-905** (GitHub backup through MoBrowser) timed out. |
| New tests REG-964 and REG-965 | Built: one share to a whole class reaches every student (REG-964 a copy, REG-965 live). **Not run yet.** |
| Load benchmark (PRF-009, `npm run bench:live`) | Built, failed its first try with 10 students. You decided you don't want it: **to be deleted.** |

Run results live in `reports/`, which never goes to GitHub. Run 16's results are only on the old laptop, in `reports/run-16-live` and `reports/run-16-live-rerun`.

## 2. Set up a new computer (once)

The full guide is [SETUP.md](SETUP.md). In short:

1. Install **Git**, **Node.js 22 or 24** and **VS Code**.
2. Get this repository on the right branch:
   ```powershell
   git clone -b shivangi-CC-Automation https://github.com/codernik-dev/cognitive-canvas-automation.git
   cd cognitive-canvas-automation
   npm ci
   npm run setup
   ```
3. Get the app (the `app\` folder is never in git). Clone the Cognitive Canvas app repository into a **short path**, such as `C:\cc\Cognitive-Canvas`, because it has very long file names. Then check out commit `032953b`, build it and copy it in:
   ```powershell
   # in the app's folder
   git checkout 032953b
   npm ci
   npm run build
   # back in this repository's folder
   npm run sync-app -- C:\cc\Cognitive-Canvas
   ```
4. Check it works: `npm run smoke` should show **8 passed**.
5. Only for the MoBrowser tests: install MoBrowser, then run `npm run mobrowser:setup` once (see SETUP.md, section 8).

## 3. Every time you open a new terminal (live tests only)

These values disappear when you close the terminal. Paste this block, then replace each `<...>` with the real value:

```powershell
$env:CC_LIVE_EMAIL = "<teacher email>"
$env:CC_LIVE_PASSWORD = "<teacher password>"
$env:MO_CAPTCHA_TEST_KEY = "<the test key>"
$env:CC_LIVE_STUDENTS = (1..50 | ForEach-Object { "<your-gmail-name>+ccstudent$_@gmail.com" }) -join ","
$env:CC_LIVE_STUDENT_PASSWORD = "<the students' password>"
```

The fourth line writes all 50 student emails for you.

## 4. What to do next, in order

1. **Before you leave the old laptop:** ask Claude there to *"add the Run 16 live results to the docs"*. The results are only on that laptop.
2. **Delete the benchmark.** Ask Claude: *"delete the live-share load benchmark: helpers/live/virtualStudent.ts, tests/live/live-share-load.bench.spec.ts, the bench project, the bench:live script and every mention of it"*.
3. **Run the class test with 10 students** (about 30 minutes):
   ```powershell
   $env:CC_REPORTS_DIR = "reports/class-of-10"
   npm run live -- tests/live/class-share.live.spec.ts
   ```
4. **Then with 50 students** (about 3 hours, one student window at a time):
   ```powershell
   $env:CC_CLASS_SIZE = "50"; $env:CC_REPORTS_DIR = "reports/class-of-50"
   npm run live -- tests/live/class-share.live.spec.ts
   ```
   To make it about twice as fast, ask Claude for *"option A: check 3 student windows at once, as a setting that defaults to 1"*. Use 3 only if the computer has enough free memory (each window needs about 250 MB).
5. **Look into REG-905** (GitHub backup through MoBrowser timed out): run it again on its own with `npm run live -- -g "REG-905"`. If it fails again, ask Claude to trace it.
6. **The older to-do list** is in [docs/PROGRESS.md](docs/PROGRESS.md) under "Next". The first item is raising the open defects, written up for testers in [docs/10-BUGS-TO-RAISE.md](docs/10-BUGS-TO-RAISE.md).
7. **Only if you still want a 100-student load test later:** first get permission from the MuulOrigin team, and a separate teacher account. Live shares can't be deleted, and the QA teacher's list already takes about 48 seconds (DEF-516).

## 5. Rules to remember

- **One Claude window per project at a time.** Two windows editing the same files overwrite each other.
- **Secrets go only in the terminal.** Not in files, not in chat, not in screenshots.
- **Don't make the students again.** MuulOrigin accounts can't be deleted.
- **Sign-in limit:** MuulOrigin allows about 5 sign-ins a minute from one computer. The tests wait by themselves; never run two live runs at once.
- **Before a live run:** close your own MoBrowser and other heavy apps, keep the laptop plugged in and stop it from sleeping.
- **Work on the `shivangi-CC-Automation` branch,** never on `main`.

## 6. Save your work to GitHub

```powershell
git status                      # check you are on shivangi-CC-Automation
npm run typecheck               # must pass first
git add -A
git commit -m "<what you changed>"
git push
```

On another computer, get the latest with `git pull`.

## 7. If something goes wrong

| You see | Do this |
|---|---|
| Live tests are all "skipped" | The teacher's values from section 3 aren't set in this terminal. |
| Sharing tests skipped: "Needs N student account(s)" | `CC_LIVE_STUDENTS` or `CC_LIVE_STUDENT_PASSWORD` isn't set, or has fewer students than `CC_CLASS_SIZE`. |
| "asks for the Security Check code" | `MO_CAPTCHA_TEST_KEY` isn't set in this terminal. |
| Sign-in fails with the key set | Open https://www.muulorigin.com/assets/runtime-config.json. If it has no `captchaTestKeyHash` line, the key is switched off on the site. Otherwise check you pasted the whole key, or ask the MuulOrigin team whether it changed. |
| "Too many sign-in attempts" (429) | Nothing: the tests wait a minute and carry on. |
| `app\dist\index.html is missing` | Do step 3 of section 2 again. |
| The laptop gets very slow, many timeouts | Close other apps and Claude windows. Use 1 student window, not 3. |
