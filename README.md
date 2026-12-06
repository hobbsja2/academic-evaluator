# Course Grading Assist

Local-first React/Node application for faculty-reviewed grading against Canvas rubrics. Ollama performs inference locally; Neon stores course, roster, rubric, and review data. Roster import writes each student's real name to `students.display_name` unencrypted, so that column is identifiable data held under the 21-day cascading purge.

## Prerequisites

- Node.js 24+
- Ollama with `qwen3:4b-instruct`
- LibreOffice (required for legacy `.doc` files)
- A Neon PostgreSQL database for persisted workflows

## Configure

1. Run `npm run setup`. This creates a Git-ignored `.env` with a random student identity key without displaying it.
2. Open `.env` locally and add the Neon pooled connection string as `DATABASE_URL`. The backend uses Neon's official serverless Pool over WebSockets, so it works where raw PostgreSQL TCP/5432 is restricted. Never commit the connection string or paste it into chat.
3. Back up `STUDENT_IDENTITY_KEY` in a password manager. Losing it prevents deterministic pseudonym regeneration.
4. Initialize the empty Neon database with `npm run db:migrate`.

## Run

```powershell
npm install
npm run dev
```

Open `http://localhost:5173`. Vite listens on `::1` only, so `127.0.0.1:5173` does not answer. The API listens only on `127.0.0.1:8787`.

`npm run dev` starts a small supervisor (`scripts/dev-supervisor.ts`) that runs the API and Vite for you. It logs every stop of either one with its exit code and what the code means, and it starts a stopped child again after one second. If the API stops 5 times within 60 seconds, the supervisor stops trying and waits for you. It also restarts the API when you edit a file in `src/server` or `src/shared`. The same log lines go to the console and to `logs/dev-supervisor.log`, which is kept out of Git. When the file is over 5 MB at startup, it is renamed to `dev-supervisor.log.1` and a new one begins.

When the API stops, a notice appears at the top of the page:

- "The local service stopped. Restarting it now…" while the supervisor brings it back.
- "The local service is running again." once it answers, which hides itself after 5 seconds.
- "The local service stopped and could not restart on its own." after 5 stops in a minute, or when the API has not started listening 60 seconds after it was started. Select **Restart service** to start it again.
- "The local service is not responding. Restart the dev server (npm run dev)." when the supervisor itself is gone, for example after its terminal was closed. Run `npm run dev` again.

The notice also shows how the service last stopped, for example "Last stop: native crash, 10:56 PM", "Last stop: did not start listening within 60 s, 10:56 PM", or "Last stop: restarted by the supervisor, 10:56 PM" after an edit or a Restart service. If a request was cut off by the stop, a message next to the button you selected says whether the work may have been lost and what to check before trying again.

The ports come from `.env` or the environment: `PORT` for the API (default 8787), `SUPERVISOR_PORT` for the supervisor's local control endpoint (default 8786), and `UI_PORT` for Vite (default 5173). `SUPERVISOR_LOG_FILE` moves the log file. Press Ctrl+C once to stop everything; the supervisor waits up to 3 seconds for the API and Vite to stop, then ends any that are still running. `npm start`, `npm run dev:client` and `npm run dev:server` work as before and do not use the supervisor.

Grading a full-page submission against a large rubric on a CPU-only computer can take several minutes (around 3–4 minutes is normal); papers longer than about four pages can take 8–15 minutes because generation slows as the context fills. The default local inference timeout is 20 minutes and can be adjusted with `OLLAMA_TIMEOUT_MS` (30,000–1,800,000 milliseconds). A timeout is reported once rather than retried. Each run also returns an advisory AI-use score from 0 (more likely than not written solely by the student) to 10 (heavy AI use). The server keeps only model indicators whose quote appears verbatim in the submission and adds a repeatable stock-phrase scan. The score is saved with the run, is never evidence of misconduct, and never changes rubric points. The grading context window defaults to 16,384 tokens (about a 10-page paper) and can be adjusted with `OLLAMA_GRADING_NUM_CTX` (8,192–131,072); a submission that still does not fit returns a clear "too long" error instead of a retry. Model output is bounded so a submission cannot cause runaway generation. Known service errors are shown safely in the UI, while unexpected server errors remain masked.

## Canvas extension

1. Open `chrome://extensions` or `edge://extensions`.
2. Enable **Developer mode** and choose **Load unpacked**.
3. Select the repository's `extension` folder.
4. Open the local application and select the course that should receive the capture. The course card must report **Canvas extension target: Active**.
5. Open an authenticated Canvas assignment page. The extension popup displays the selected local course before enabling capture. With the assignment directions visible, click **Capture and import**. If Canvas exposes both directions and rubric, import completes immediately. If the popup reports **rubric pending**, select **Preview Rubric** in Canvas and click **Capture and import** again. The local server stages the first capture for up to 30 minutes and merges it into the rubric capture for that selected local course. Keep the local server running and do not switch courses between the two clicks.

The selected local course—not Canvas course-ID matching—is the authoritative import destination. Every import carries a short-lived server selection token; if the UI course changes before import, the server rejects the stale capture rather than saving it to the wrong course. Rubric lists are queried and displayed only for the selected course. Use **Refresh course rubrics** after returning to the UI from an extension capture.

The extension still supports a one-step capture when an expanded rubric and directions are simultaneously readable or Canvas's same-origin Assignment API returns both. Canvas HTML directions are converted to bounded plain text before import. A directions-only stage is never written to browser storage and is removed from server memory after the matching rubric import.

The popup reports the allowlisted local course label, a privacy-safe completeness summary with criterion/rating counts, whether assignment directions were found or merged, and warnings for missing ratings, explicit maximum points, rating descriptor text, or invalid point values. It never displays captured rubric or assignment text, Canvas identifiers, source URLs, API response content, or HTML.

Faculty can review and edit assignment directions in the application before grading. Directions are saved as part of a persisted rubric version, and the exact directions used by a persisted grading run are also snapshotted with that run. For memory-only rubrics, edits last only for the current browser session.

The extension has no Canvas host permission and stores no Canvas credentials, cookies, tokens, or request headers. It acts only on the active page after an explicit click, keeps visible DOM parsing as the first capture method, and limits the fallback to a same-origin `GET` on a standard assignment or SpeedGrader URL. For official use, proceed only when the capture reports zero completeness warnings, or have faculty verify the captured rubric directly against Canvas before grading.

## Introduction video feedback

The **Discussions** tab has an **Introduction video** section. It transcribes a student's introduction video on this computer and drafts a 2–3 sentence reply that addresses the student as "you" and does not use their name. Edit the reply, copy it, and post it yourself. Select **Show transcript** to read what the speech-to-text heard.

One-time setup, after `npm install` (which also installs a pinned, project-local ffmpeg):

```powershell
npm run setup:transcriber
```

This creates a Git-ignored `.venv` in the project folder, installs the pinned packages from `src/server/transcriber/requirements.txt` into it (about 290 MB; the global Python is never modified), and downloads the `small.en` speech-to-text model into the Git-ignored `models/whisper` folder (about 490 MB). It needs Python 3.12 (`py -3.12`). After setup, transcription runs offline. A 6–7 minute video takes about 1–1.5 minutes on this laptop's CPU.

Two ways to send a video:

- **From SpeedGrader:** in the extension popup choose **Introduction video only** and select **Capture and import**, then in the app select **Check for captured video** and **Transcribe and draft reply**. Keep the popup open until it reports that the video was sent. A capture waits for 30 minutes (`INTRO_VIDEO_CAPTURE_TTL_MS`) before its temp file is deleted.
- **Canvas Studio videos (extension 1.9.0):** press play on the student's video in SpeedGrader for a second, then capture as above. The extension downloads only the audio track of the stream the Studio player already loaded and sends it to the local app as an `.m4a` file. The first time, select **Allow access to Canvas Studio** in the popup and approve Chrome's one-time prompt for `erau.instructuremedia.com`.
- **Upload video:** choose a downloaded video or audio file and select **Transcribe uploaded video**. This always works, including for videos the extension cannot capture (YouTube, other hosts). Playlist files (HLS, DASH manifests, ffconcat lists) are refused; upload the media file itself.

If the popup says no video was found or the download was blocked, select **Copy report** and share it. The report holds only counts, host names, and masked URL paths. It never includes names, query strings, or tokens.

Limits: 300 MB (`INTRO_VIDEO_MAX_BYTES`) and 15 minutes (`INTRO_VIDEO_MAX_DURATION_SECONDS`) per video, one video at a time. All settings are documented in `.env.example`.

Privacy: the video, its audio, and the transcript never leave this computer and are never sent to Claude. Replies come from the local Ollama model only. Nothing about the video is written to the database or the browser's storage. Temp files live in a `cga-intro-video-*` folder in the system temp directory and are deleted when processing ends, fails, or is cancelled, and at server startup. Logs record only sizes, durations, counts, and timings. The extension still has no Canvas host permission; it downloads the video inside the Canvas page you are viewing, using your existing Canvas session. For Canvas Studio it holds one optional permission, `https://erau.instructuremedia.com/*`, requested only when you select **Allow access to Canvas Studio**. Studio's signed download links stay in the browser; the local app receives only the audio bytes. The local reply step refuses Ollama cloud models (names tagged `-cloud` or `:cloud`), and ffmpeg and the speech-to-text process receive only a minimal environment (no API keys or database URL).

## Privacy and retention

- Original submissions and filenames are processed in memory and are not stored in Neon.
- Neon stores each student's name from the imported roster alongside that student's course-specific pseudonym. Grading runs reference the student row, not the name, and no name is written to a grading run or a log line. The 21-day cascading purge below is the retention control for the name column.
- Course data is deleted with cascading relationships 21 days after the course end date. Cleanup runs at startup and every six hours while the server is running.
- Assignment directions may be stored as bounded plain text with a rubric and grading run. They provide supporting context only: the rubric remains the sole scoring authority, and directions cannot create independent deductions or override the APA setting.
- Rubric rating point values are scoring anchors, not exclusive allowed scores. The local grader may recommend any defensible value from zero through the criterion maximum—including values between anchors—while using the best-fitting qualitative rating label. The professor can edit both fields and makes the final determination.
- The tool suggests grades only. A professor must review/edit every criterion and manually enter approved results in Canvas.
- When APA evaluation is disabled, the grading prompt explicitly prohibits APA-based deductions or criticism.
- Earlier saved feedback is used only when **Final paper** is checked (a student must be selected). The newest 5 saved runs for that student in the same course are summarised into the grading prompt, including drafts of the same assignment and excluding runs saved as final papers. The comments then say whether the earlier advice was taken on board, and a professor-only **Feedback incorporation** panel lists each earlier point as addressed, partly addressed or not addressed; it is never part of a Canvas comment. The panel also names each earlier run it used (assignment title and graded date), so a final paper compared with a run of itself is easy to spot. On the local model the comments often leave out the earlier advice, and the panel says so. `PRIOR_FEEDBACK_MAX_CHARS` bounds how much earlier feedback is included (default 3,000 characters, doubled for Claude); `PRIOR_FEEDBACK_MAX_CHARS=0` disables it, and the panel then reports that no earlier feedback was found. Ordinary grading (box unchecked) never loads earlier feedback.
